"""Supervise one initialized exclusive learning client per replica."""

import asyncio
from functools import partial

import anyio

from .diagnostics import failure
from .pool import ClientPool


class LearningWorker:
    def __init__(self, service, factory, namespace, *, poll_seconds=1):
        self.service, self.poll_seconds = service, poll_seconds
        self.pool = ClientPool(factory, namespace, size=1)
        self.stopped = asyncio.Event()
        self.task = None
        self.failed = False
        self.initialized = False

    async def initialize(self):
        if not self.initialized:
            await self.pool.start()
            initializer = getattr(self.service, "initialize", None)
            if initializer is not None:
                async with self.pool.borrow() as client:
                    await anyio.to_thread.run_sync(
                        partial(initializer, client=client), abandon_on_cancel=False
                    )
            self.initialized = True

    async def start(self, admission_pool):
        await self.initialize()
        self.task = asyncio.create_task(self.run(admission_pool))

    async def run(self, admission_pool):
        import uuid

        worker_id = str(uuid.uuid4())
        try:
            while not self.stopped.is_set():
                async with self.pool.borrow() as client:
                    await anyio.to_thread.run_sync(
                        partial(self.service.run_once, worker_id, client=client),
                        abandon_on_cancel=False,
                    )
                try:
                    await asyncio.wait_for(
                        self.stopped.wait(), timeout=self.poll_seconds
                    )
                except TimeoutError:
                    pass
        except Exception as exc:  # noqa: BLE001 - supervisor must fail admission closed on infrastructure failure
            failure(type(self.service).__name__, exc)
            self.failed = True
            admission_pool.failed = True
            admission_pool.stop_admission()

    async def close(self):
        self.stopped.set()
        if self.task is not None:
            # Keep client ownership until execution finishes. Process shutdown
            # remains the outer bound for a provider that ignores its timeout.
            await self.task
        await self.pool.close()
