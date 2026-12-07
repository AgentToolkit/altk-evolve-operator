import asyncio
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from evolve_runtime.scheduler import SchedulerService


class SchedulerTests(unittest.IsolatedAsyncioTestCase):
    async def test_failure_stops_admission_and_close_preserves_client_ownership(self):
        client = Mock()
        fail = threading.Event()

        def run(**kwargs):
            kwargs["on_poll"]()
            fail.wait(3)
            raise RuntimeError("database unavailable")

        worker = Mock()
        worker.run.side_effect = run
        service = SchedulerService(lambda: client, "memory", poll_seconds=0.01)
        with patch("altk_evolve.retention.scheduler.RetentionScheduler", return_value=worker):
            await service.start()
        self.assertTrue(service.healthy())
        worker.run.assert_called_once()
        self.assertEqual(worker.run.call_args.kwargs["max_workers"], 1)
        pool = SimpleNamespace(failed=False, stop_admission=Mock())
        fail.set()
        for _ in range(100):
            if service.failed.is_set():
                break
            await asyncio.sleep(0.01)
        await service.monitor(pool, asyncio.Event())
        self.assertTrue(pool.failed)
        pool.stop_admission.assert_called_once()
        await service.close()
        client.backend.close.assert_called_once()

    async def test_drain_timeout_does_not_close_active_worker_connection(self):
        client = Mock()
        release = threading.Event()

        def run(**kwargs):
            kwargs["on_poll"]()
            release.wait(3)

        worker = Mock()
        worker.run.side_effect = run
        service = SchedulerService(lambda: client, "memory")
        try:
            with patch("altk_evolve.retention.scheduler.RetentionScheduler", return_value=worker):
                await service.start()
            with self.assertRaisesRegex(RuntimeError, "drain"):
                await service.close(grace=0.01)
            client.backend.close.assert_not_called()
            self.assertFalse(service.healthy())
        finally:
            release.set()
            await service.close()
        client.backend.close.assert_called_once()
