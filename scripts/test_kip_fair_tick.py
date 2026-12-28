"""Kip's minute pass is fair across accounts (core/front_desk_tick.py, host feature kip_fair_tick): one slow account
never holds the others back, never runs twice at once, and each pass runs as its own account. No model, nothing sent.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_fair_tick.py"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-fair-tick-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import accounts, front_desk_tick as tick, host_features  # noqa: E402


class FairTick(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tick._running.clear()
        tick._rotation = 0
        self.ran, self.now, self.most, self.slow = [], 0, 0, {}

    async def one(self):
        account = accounts.current_account()
        self.ran.append(account)
        self.now += 1
        self.most = max(self.most, self.now)
        try:
            await (self.slow[account].wait() if account in self.slow else asyncio.sleep(0))
        finally:
            self.now -= 1

    def passes(self, names, on=True):
        for p in (patch.object(tick, "_tick_one", self.one), patch.object(accounts, "all_accounts", lambda: list(names)),
                  patch.dict(host_features.FEATURES, {"kip_fair_tick": on})):
            p.start()
            self.addCleanup(p.stop)

    async def test_it_ships_on_and_every_account_gets_its_pass_as_itself(self):
        self.assertTrue(host_features.enabled("kip_fair_tick"))
        self.passes(["a", "b", "c"])
        await tick.tick()
        self.assertEqual(sorted(self.ran), ["a", "b", "c"])
        self.assertEqual(tick._running, {}, "finished passes are forgotten")

    async def test_a_slow_account_holds_nobody_back_and_is_not_run_twice(self):
        self.slow["a"] = asyncio.Event()
        self.passes(["a", "b", "c"])
        with patch.object(tick, "PASS_BUDGET", 0.05):
            for _ in range(2):
                await tick._fair_pass(["a", "b", "c"], budget=0.05)
        self.assertEqual((self.ran.count("a"), self.ran.count("b"), self.ran.count("c")), (1, 2, 2))
        self.slow["a"].set()
        await asyncio.gather(*tick._running.values())
        await tick._fair_pass(["a"])
        self.assertEqual(self.ran.count("a"), 2, "once its pass ended it gets the next one")

    async def test_a_different_account_goes_first_each_minute(self):
        self.passes(["a", "b", "c"])
        self.assertEqual([(await tick._fair_pass(["a", "b", "c"]))[0] for _ in range(4)], ["a", "b", "c", "a"])

    async def test_only_so_many_at_once(self):
        names = [f"u{i}" for i in range(10)]
        for name in names:
            self.slow[name] = asyncio.Event()
        self.passes(names)
        running = asyncio.ensure_future(tick.tick())
        await asyncio.sleep(0.05)
        self.assertEqual(self.most, tick.MAX_PARALLEL)
        for event in self.slow.values():
            event.set()
        await running
        self.assertEqual((sorted(self.ran), self.most), (sorted(names), tick.MAX_PARALLEL))

    async def test_off_is_one_after_another(self):
        self.passes(["a", "b", "c"], on=False)
        await tick.tick()
        self.assertEqual((self.ran, self.most), (["a", "b", "c"], 1))


if __name__ == "__main__":
    unittest.main()
