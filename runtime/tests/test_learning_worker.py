import asyncio
import threading

import pytest
from evolve_runtime.learning_worker import LearningWorker
from evolve_runtime.pool import ClientPool

pytestmark = pytest.mark.unit


class Client:
    def __init__(self):
        self.backend = self
        self.closed = False

    def ensure_namespace(self, namespace):
        pass

    def ready(self):
        return not self.closed

    def close(self):
        self.closed = True


def test_worker_keeps_exclusive_client_until_active_execution_finishes():
    async def exercise():
        started, release = threading.Event(), threading.Event()
        created = []

        class Service:
            def run_once(self, worker_id, *, client):
                assert not client.closed
                started.set()
                assert release.wait(timeout=5)
                assert not client.closed

        def factory():
            client = Client()
            created.append(client)
            return client

        admission = ClientPool(Client, "test", size=1)
        await admission.start()
        worker = LearningWorker(Service(), factory, "test")
        try:
            await worker.start(admission)
            for _ in range(100):
                if started.is_set():
                    break
                await asyncio.sleep(0.01)
            assert started.is_set()
            close = asyncio.create_task(worker.close())
            await asyncio.sleep(0.02)
            assert not close.done() and not created[0].closed
            release.set()
            await asyncio.wait_for(close, timeout=5)
            assert len(created) == 1 and created[0].closed
        finally:
            release.set()
            await admission.close()

    asyncio.run(exercise())


def test_worker_infrastructure_failure_stops_admission():
    async def exercise():
        class Service:
            def run_once(self, worker_id, *, client):
                raise RuntimeError("private infrastructure details")

        admission = ClientPool(Client, "test", size=1)
        await admission.start()
        worker = LearningWorker(Service(), Client, "test")
        await worker.start(admission)
        await asyncio.wait_for(worker.task, timeout=5)
        assert worker.failed and not admission.ready() and not admission.live()
        await worker.close()
        await admission.close()

    asyncio.run(exercise())
