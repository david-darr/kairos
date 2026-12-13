"""What only the desktop shell asks the backend about itself (mac-plan-v2 unit H1, 2026-12-09).

GET /api/internal/desktop/quit-check: before Cmd-Q on a Mac stops everything (electron/mac-host.js quitQuestion), the
shell asks whether phones or Macs are paired and whether work is running. Counts only, for the whole computer, since
quitting stops every account's remote access and work; no names, ids or content. Reachable only from this computer
with the secret the shell gave this backend when it started (routes/bot_approval_routes._desktop_only), so no page,
paired phone, terminal or model tool can call it.
"""
from fastapi import APIRouter, Depends

from routes.bot_approval_routes import _desktop_only

router = APIRouter(tags=["desktop-shell"])


@router.get("/api/internal/desktop/quit-check", dependencies=[Depends(_desktop_only)])
async def quit_check() -> dict:
    from core import phone_devices, task_scheduler
    from services import chat_live
    return {"paired_devices": phone_devices.paired_count(),
            "running": chat_live.running_count() + task_scheduler.running_count()}
