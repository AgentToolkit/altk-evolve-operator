"""Bounded, exclusive client ownership for synchronous Evolve HTTP operations.

Initialize all clients before admitting traffic: constructing Evolve clients can
replace process-global hook configuration. Never replenish clients while serving.
The ASGI server must finish active requests before lifespan shutdown.
"""

import asyncio
from contextlib import asynccontextmanager

import anyio
from fastapi import HTTPException

from .diagnostics import failure


class ClientPool:
    def __init__(self, factory, namespace, *, size=4):
        if not 1 <= size <= 32:
            raise ValueError("client pool size must be between 1 and 32")
        self.factory, self.namespace, self.size = factory, namespace, size
        self.clients = []
        self.available = asyncio.Queue(maxsize=size)
        self.accepting = False
        self.failed = False
        self.active = 0
        self.drained = asyncio.Event()
        self.drained.set()

    def ready(self):
        return self.accepting and not self.failed

    def live(self):
        # A failed connection requires process replacement. Reconstructing an
        # EvolveClient in a serving process would reset shared protection hooks.
        return not self.failed

    def stop_admission(self):
        self.accepting = False

    async def start(self):
        if self.clients:
            raise RuntimeError("client pool already initialized")
        try:
            for _ in range(self.size):
                client = await anyio.to_thread.run_sync(self.factory)
                self.clients.append(client)
                await anyio.to_thread.run_sync(client.ensure_namespace, self.namespace)
                self.available.put_nowait(client)
            self.accepting = True
        except BaseException:
            await self.close()
            raise

    @asynccontextmanager
    async def borrow(self):
        # No await between admission and accounting; all state belongs to the
        # ASGI event loop. Reject overload instead of accumulating unbounded work.
        if not self.ready():
            raise HTTPException(503, "Runtime unavailable")
        try:
            client = self.available.get_nowait()
        except asyncio.QueueEmpty:
            raise HTTPException(503, "Runtime at capacity", headers={"Retry-After": "1"}) from None
        self.active += 1
        self.drained.clear()
        try:
            try:
                healthy = await anyio.to_thread.run_sync(client.ready)
            except Exception as exc:
                failure("client_ready", exc)
                healthy = False
            if not healthy:
                failure("client_pool")
                self.failed = True
                self.stop_admission()
                raise HTTPException(503, "Runtime database unavailable")
            yield client
        finally:
            self.available.put_nowait(client)
            self.active -= 1
            if self.active == 0:
                self.drained.set()

    async def monitor(self, stopped, *, interval=5):
        """Check idle clients exclusively; never race SQL on a borrowed client."""
        while not stopped.is_set() and self.ready():
            for _ in range(self.available.qsize()):
                try:
                    async with self.borrow():
                        pass
                except HTTPException:
                    # Saturation is not a health failure. A failed health check
                    # latches failure and makes both probes fail for replacement.
                    break
            try:
                await asyncio.wait_for(stopped.wait(), timeout=interval)
            except TimeoutError:
                pass

    async def close(self):
        self.stop_admission()
        await self.drained.wait()
        errors = []
        for client in self.clients:
            try:
                await anyio.to_thread.run_sync(client.backend.close)
            except Exception as exc:
                errors.append(exc)
        self.clients.clear()
        while not self.available.empty():
            self.available.get_nowait()
        if errors:
            raise RuntimeError("Failed to close runtime clients") from errors[0]
