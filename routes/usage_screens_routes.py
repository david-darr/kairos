"""Which Token and Context screens this Kairos shows (host feature usage_screens, on by default).

The web app has no general flag map, so the screens ask here before they draw anything. A read, no data, no model."""
from fastapi import APIRouter, Depends

from core import host_features
from core.middleware import require_user

router = APIRouter(prefix="/api/usage-screens", tags=["usage-screens"])

DATA_FEATURES = ("context_inspector", "fit_offer", "team_work_view", "team_token_reservations", "review_turn_usage",
                 "compaction_meter_guard", "context_rebuild_queue")


@router.get("/features")
async def screen_features(user: str = Depends(require_user)) -> dict:
    """{"on": [...]}: empty while usage_screens is off, else the screen's own data features that are on."""
    if not host_features.enabled("usage_screens"):
        return {"on": []}
    return {"on": ["usage_screens", *[n for n in DATA_FEATURES if host_features.enabled(n)]]}
