"""One exclusive scheduler client per replica; durable claims coordinate replicas."""

import asyncio
import threading
import time

import anyio

from .diagnostics import failure


class SchedulerService:
    def __init__(self, factory, namespace, *, poll_seconds=10):
        self.factory = factory
        self.namespace = namespace
        self.poll_seconds = poll_seconds
        self.stop = threading.Event()
        self.polled = threading.Event()
        self.failed = threading.Event()
        self.last_poll = 0.0
        self.thread = None
        self.client = None

    def healthy(self):
        return bool(
            self.thread
            and self.thread.is_alive()
            and not self.failed.is_set()
            and not self.stop.is_set()
            and self.polled.is_set()
            and time.monotonic() - self.last_poll < max(30, self.poll_seconds * 3)
        )

    def _polled(self):
        self.last_poll = time.monotonic()
        self.polled.set()

    async def initialize(self):
        if self.client is None:
            self.client = await anyio.to_thread.run_sync(self.factory)
            await anyio.to_thread.run_sync(self.client.ensure_namespace, self.namespace)

    async def start(self):
        from altk_evolve.retention.scheduler import RetentionScheduler

        await self.initialize()
        scheduler = await anyio.to_thread.run_sync(RetentionScheduler, self.client)

        def serve():
            try:
                # Never share this client's entity connection between workers.
                scheduler.run(stop=self.stop, poll_seconds=self.poll_seconds, max_workers=1, on_poll=self._polled)
            except Exception as exc:
                failure("scheduler", exc)
                self.failed.set()
            finally:
                if not self.stop.is_set():
                    self.failed.set()

        self.thread = threading.Thread(target=serve, name="evolve-runtime-scheduler", daemon=True)
        self.thread.start()
        deadline = time.monotonic() + 30
        while not self.polled.is_set():
            if self.failed.is_set() or time.monotonic() >= deadline:
                raise RuntimeError("Scheduler failed initial database polling")
            await asyncio.sleep(0.05)
        if not self.healthy():
            raise RuntimeError("Scheduler unavailable")

    async def monitor(self, pool, stopped):
        while not stopped.is_set():
            if not self.healthy():
                failure("scheduler_poll_deadline")
                self.failed.set()
                self.stop.set()
                pool.failed = True
                pool.stop_admission()
                return
            try:
                await asyncio.wait_for(stopped.wait(), timeout=1)
            except TimeoutError:
                pass

    async def close(self, *, grace=90):
        self.stop.set()
        if self.thread is not None:
            await anyio.to_thread.run_sync(lambda: self.thread.join(timeout=grace))
            if self.thread.is_alive():
                self.failed.set()
                # Do not close a connection still owned by a worker. Kubernetes
                # enforces the process termination deadline for uncooperative work.
                raise RuntimeError("Scheduler did not drain before shutdown deadline")
        if self.client is not None:
            await anyio.to_thread.run_sync(self.client.backend.close)
            self.client = None
