import asyncio
import unittest
from types import SimpleNamespace

from fastapi import HTTPException

from evolve_runtime.pool import ClientPool


class PoolTests(unittest.IsolatedAsyncioTestCase):
    def factory(self):
        client = SimpleNamespace(closed=False)
        client.ensure_namespace = lambda namespace: None
        client.ready = lambda: True

        def close():
            client.closed = True

        client.backend = SimpleNamespace(close=close)
        return client

    async def test_exclusive_bounded_clients_and_drain(self):
        pool = ClientPool(self.factory, "memory", size=2)
        self.assertFalse(pool.ready())
        await pool.start()
        async with pool.borrow() as first, pool.borrow() as second:
            self.assertIsNot(first, second)
            with self.assertRaises(HTTPException) as raised:
                async with pool.borrow():
                    self.fail("overload admitted")
            self.assertEqual(raised.exception.status_code, 503)
            closing = asyncio.create_task(pool.close())
            await asyncio.sleep(0)
            self.assertFalse(pool.ready())
            self.assertFalse(closing.done())
            self.assertFalse(first.closed)
        await closing
        self.assertTrue(first.closed)
        self.assertTrue(second.closed)

    async def test_failed_start_closes_every_created_client(self):
        created = []

        def factory():
            client = self.factory()
            created.append(client)
            if len(created) == 2:

                def fail(namespace):
                    raise RuntimeError("initialization failed")

                client.ensure_namespace = fail
            return client

        pool = ClientPool(factory, "memory", size=3)
        with self.assertRaisesRegex(RuntimeError, "initialization failed"):
            await pool.start()
        self.assertFalse(pool.ready())
        self.assertEqual(len(created), 2)
        self.assertTrue(all(client.closed for client in created))

    async def test_request_exception_returns_client(self):
        pool = ClientPool(self.factory, "memory", size=1)
        await pool.start()
        try:
            with self.assertRaisesRegex(RuntimeError, "request failed"):
                async with pool.borrow() as original:
                    raise RuntimeError("request failed")
            async with pool.borrow() as next_client:
                self.assertIs(original, next_client)
        finally:
            await pool.close()

    async def test_database_failure_stops_admission_and_requires_replacement(self):
        pool = ClientPool(self.factory, "memory", size=1)
        await pool.start()
        client = pool.clients[0]
        client.ready = lambda: False
        with self.assertRaises(HTTPException) as raised:
            async with pool.borrow():
                self.fail("unhealthy client admitted")
        self.assertEqual(raised.exception.status_code, 503)
        self.assertFalse(pool.ready())
        self.assertFalse(pool.live())
        client.ready = lambda: True
        with self.assertRaises(HTTPException):
            async with pool.borrow():
                self.fail("failure must remain latched until process replacement")
        await pool.close()
        self.assertTrue(client.closed)

    async def test_monitor_detects_idle_connection_failure(self):
        pool = ClientPool(self.factory, "memory", size=1)
        await pool.start()
        stopped = asyncio.Event()
        pool.clients[0].ready = lambda: False
        await pool.monitor(stopped, interval=0.001)
        self.assertFalse(pool.live())
        await pool.close()
