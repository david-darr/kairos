"""A money ceiling per job, beside its input ceiling (2.4.0, Bots §2 and Token §5; host feature `team_cost_ceiling`,
off by default).

The ceiling is in US dollars on the job's root assignment. What the job spent is the priced cost of its runs, each
counted once (services/bot_team_work.py `_usage`): the same numbers the job view shows. A run whose provider gave no
price is not guessed; it is counted in `unpriced_runs`, and the view says the spend is a floor.

With the feature on: dispatch refuses new work for a job at or over its ceiling (services/bot_team_dispatch.py
check), and the board does not start a card of such a job (core/task_scheduler.py _card_startable); the person
raises the ceiling or clears it. Nothing already running is stopped.
"""
import time
from typing import Optional

FEATURE = "team_cost_ceiling"
MAX_USD = 100000.0


class Refused(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _table(db) -> None:
    db.execute("CREATE TABLE IF NOT EXISTS cost_ceilings (root_id TEXT PRIMARY KEY, usd REAL NOT NULL, set_at REAL NOT NULL)")


def set_ceiling(root_id: str, usd: Optional[float], *, now: Optional[float] = None) -> Optional[float]:
    """None clears it."""
    from core import bot_assignments
    now = time.time() if now is None else now
    with bot_assignments._db() as db:
        _table(db)
        if not db.execute("SELECT 1 FROM assignments WHERE root_id=?", (root_id,)).fetchone():
            raise KeyError(root_id)
        if usd is None:
            db.execute("DELETE FROM cost_ceilings WHERE root_id=?", (root_id,))
            return None
        if isinstance(usd, bool) or not isinstance(usd, (int, float)) or not 0 < float(usd) <= MAX_USD:
            raise Refused("A money ceiling is an amount in dollars above zero.")
        usd = round(float(usd), 2)
        db.execute("INSERT INTO cost_ceilings VALUES(?,?,?) ON CONFLICT(root_id) DO UPDATE SET usd=excluded.usd, "
                   "set_at=excluded.set_at", (root_id, usd, now))
    return usd


def ceiling(root_id: str) -> Optional[float]:
    from core import bot_assignments
    with bot_assignments._db() as db:
        _table(db)
        row = db.execute("SELECT usd FROM cost_ceilings WHERE root_id=?", (root_id,)).fetchone()
    return float(row[0]) if row else None


def spent(root_id: str) -> dict:
    """{cost_usd, unpriced_runs} of the job's card runs, each run once."""
    from core import bot_assignments
    from services import bot_team_work
    run_ids = []
    for node in bot_assignments.tree(root_id):
        run_ids += bot_team_work._run_ids(node.get("card_id"))
    usage = bot_team_work._usage(run_ids)
    return {"cost_usd": usage["cost_usd"], "unpriced_runs": usage["unpriced_runs"]}


def view(root_id: str) -> dict:
    limit = ceiling(root_id)
    used = spent(root_id)
    return {"ceiling_usd": limit, "spent_usd": used["cost_usd"], "unpriced_runs": used["unpriced_runs"],
            "left_usd": None if limit is None else round(limit - used["cost_usd"], 6),
            "floor": used["unpriced_runs"] > 0}


def over(root_id: Optional[str]) -> bool:
    """Whether this job has reached its money ceiling (only with the feature on)."""
    if not root_id or not enabled():
        return False
    limit = ceiling(root_id)
    return limit is not None and spent(root_id)["cost_usd"] >= limit


def refusal(root_id: Optional[str]) -> Optional[str]:
    if not over(root_id):
        return None
    v = view(root_id)
    return (f"this job has spent ${v['spent_usd']:.2f} of its ${v['ceiling_usd']:.2f} ceiling. Ask the person to raise "
            "it or finish with what is done.")
