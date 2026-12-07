"""Swarm runtime lease recovery: a lapsed lease heals itself, safely and quietly.

Run: .venv/Scripts/python.exe scripts/test_swarm_lease.py
"""
import asyncio
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core.swarm.budget import BudgetLimit
from core.swarm.runtime import SwarmRuntime
from core.swarm.store import SwarmStore
from services import swarm_service
from services.swarm_service import SwarmService


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class LeaseRecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="jarvis-swarm-lease-")
        self.clock = Clock()
        self.starts = 0
        self.patches = [
            patch.object(swarm_service, "SwarmStore", lambda path: SwarmStore(path, clock=self.clock)),
            patch.object(swarm_service, "SCHEDULE_POLL_SECONDS", 0.02),
            patch.object(swarm_service, "RUNTIME_RETRY_SECONDS", 0.02),
            patch.object(SwarmService, "_new_runtime", lambda service: self._fast_runtime(service)),
        ]
        for item in self.patches:
            item.start()
        self.service = SwarmService(self.directory.name)

    async def asyncTearDown(self):
        await self.service.close()
        for item in self.patches:
            item.stop()
        self.directory.cleanup()

    def _fast_runtime(self, service):
        self.starts += 1
        return SwarmRuntime(service.store, service.directory / "systems", poll_interval=0.02, stop_timeout=1)

    async def until(self, condition, what):
        for _ in range(300):
            if condition():
                return
            await asyncio.sleep(0.02)
        self.fail(f"Timed out waiting for {what}")

    def started_attempt(self):
        store = self.service.store
        limit = BudgetLimit(10000)
        pool = store.create_pool("Fake account", limit)
        system, _ = store.create_system("owner", "Company", "Mission", pool_id=pool,
                                        system_limit=limit, lead_limit=limit)
        run = store.create_run(system, "Objective", limit)
        agent = store.add_agent(system, "Dev", "backend", pool, limit)
        task = store.create_task(system, run, agent, "Work", command_id="task:work")
        runtime = self.service.runtime
        attempt = store.reserve(task, runtime.runtime_id, runtime.generation, 10)
        self.assertTrue(store.begin(attempt, runtime.runtime_id, runtime.generation))
        return system, task, attempt

    async def test_stale_lease_is_logged_then_recovered_without_resuming_work(self):
        await self.service.start()
        old = self.service.runtime
        system, task, attempt = self.started_attempt()
        with self.assertLogs("core.swarm.runtime", level="ERROR") as logged:
            self.clock.now += 100  # a long standby: the lease lapses between heartbeats
            await self.until(lambda: self.service.runtime is not old
                             and self.service.status()["available"], "recovery")
        self.assertEqual(len(logged.records), 1)
        self.assertIn("Runtime lease is stale", logged.output[0])
        fresh = self.service.runtime
        self.assertNotEqual(fresh.runtime_id, old.runtime_id)
        self.assertGreater(fresh.generation, old.generation)
        self.assertTrue(old._monitor_task.done())
        self.assertIsNone(fresh.fault)
        # Work that may have had side effects is held for the owner, never resumed.
        self.assertEqual(self.service.store.get_attempt(attempt)["state"], "unknown")
        self.assertEqual(self.service.store.get_task(task)["state"], "blocked")
        self.assertIn("restart_recovery", self.service.store.get_system(system)["reason"])
        # The runtime keeps its lease afterwards and recovery happens exactly once.
        await asyncio.sleep(0.2)
        self.assertIs(self.service.runtime, fresh)
        self.assertEqual(self.starts, 2)
        self.assertTrue(self.service.status()["available"])

    async def test_live_lease_held_elsewhere_keeps_retrying_until_it_expires(self):
        await self.service.start()
        old = self.service.runtime
        self.clock.now += 100
        # No await between expiry and takeover: another process owns the lease.
        self.service.store.acquire_runtime("other-process", ttl=30)
        with self.assertLogs("services.swarm_service", level="INFO") as logged:
            await self.until(lambda: self.starts >= 4, "several held-lease retries")
            self.assertIs(self.service.runtime, old)
            self.assertFalse(self.service.status()["available"])
            await asyncio.sleep(0.2)  # many scheduler polls while down
            self.clock.now += 100  # the other lease expires
            await self.until(lambda: self.service.runtime is not old
                             and self.service.status()["available"], "recovery")
            await asyncio.sleep(0.1)
        messages = [record.getMessage() for record in logged.records]
        self.assertEqual(sum("Swarm is unavailable" in m for m in messages), 1)
        self.assertEqual(sum("schedule ticks resume" in m for m in messages), 1)
        self.assertTrue(all(record.exc_info is None for record in logged.records))
        self.assertIsNone(self.service.fault)

    async def test_non_conflict_failure_is_logged_and_given_up(self):
        await self.service.start()
        old = self.service.runtime
        attempts = []

        def failing(service):
            runtime = self._fast_runtime(service)

            async def boom():
                attempts.append(1)
                raise RuntimeError("disk gone")
            runtime.start = boom
            return runtime

        with patch.object(SwarmService, "_new_runtime", lambda service: failing(service)):
            with self.assertLogs("services.swarm_service", level="ERROR") as logged:
                self.clock.now += 100
                await self.until(lambda: self.service.fault is not None, "recovery to give up")
                await asyncio.sleep(0.2)
        self.assertEqual(len(attempts), 1)
        self.assertIsInstance(self.service.fault, RuntimeError)
        self.assertIn("giving up", logged.output[0])
        self.assertIs(self.service.runtime, old)
        self.assertFalse(self.service.status()["available"])
        self.assertTrue(self.service._recovery_task.done())

    async def test_storage_fault_is_not_recovered(self):
        await self.service.start()
        old = self.service.runtime
        self.service.store.fault = "Swarm persistence failed: database is locked"
        await asyncio.sleep(0.2)
        self.assertIs(self.service.runtime, old)
        self.assertIsNone(self.service._recovery_task)
        self.assertFalse(self.service.status()["available"])


if __name__ == "__main__":
    unittest.main()
