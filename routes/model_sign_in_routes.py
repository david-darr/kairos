"""Settings > Models > Model sign-ins: several Claude and ChatGPT (Codex) sign-ins per profile
(core/cli_sign_ins.py). Every route works on the caller's own profile only; there is no way to name another's."""
import asyncio
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from core import accounts, cli_env, cli_sign_ins
from core import phone_devices
from core.middleware import phone_device, require_user
from services import model_setup

router = APIRouter(prefix="/api/model-sign-ins", tags=["model-sign-ins"], dependencies=[Depends(require_user)])
Kind = Literal["claude", "codex"]


class AddRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Kind
    name: str = Field(min_length=1, max_length=cli_sign_ins.MAX_NAME)


class ChangeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=cli_sign_ins.MAX_NAME)
    default: Literal[True] | None = None


def _checked(sign_in: str) -> str:
    if sign_in != cli_sign_ins.FIRST and not cli_env.SIGN_IN_ID.fullmatch(sign_in):
        raise HTTPException(404, "sign-in not found")
    return sign_in


def _row(kind: str, sign_in: str) -> dict:
    row = next((r for r in cli_sign_ins.list_sign_ins(kind) if r["id"] == sign_in), None)
    if row is None:
        raise HTTPException(404, "sign-in not found")
    return {**row, **cli_sign_ins.details(kind, sign_in)}


def _machine(what: str) -> None:
    try:
        accounts.require_machine_access(what)
    except accounts.MachineAccessDenied as error:
        raise HTTPException(403, str(error)) from error


@router.get("")
async def list_sign_ins() -> dict:
    """Each sign-in with its name, default, connections, and whether it is signed in, with email and plan."""
    def build():
        return [{**row, **cli_sign_ins.details(row["kind"], row["id"])} for row in cli_sign_ins.list_sign_ins()]
    return {"sign_ins": await asyncio.to_thread(build)}


@router.post("")
async def add(body: AddRequest, request: Request) -> dict:
    # Like sign in, sign out and remove (phone_devices.DESKTOP_ONLY): a new Claude or ChatGPT login folder on this
    # computer is made from Kairos on the desktop, never from a paired phone (review N3). Listing stays open.
    if phone_device(request) is not None:
        raise HTTPException(403, phone_devices.DESKTOP_ONLY_MESSAGE)
    try:
        row = await asyncio.to_thread(cli_sign_ins.add, body.kind, body.name)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return await asyncio.to_thread(_row, body.kind, row["id"])


@router.patch("/{kind}/{sign_in}")
async def change(kind: Kind, sign_in: str, body: ChangeRequest) -> dict:
    sign_in = _checked(sign_in)
    try:
        if body.name is not None:
            await asyncio.to_thread(cli_sign_ins.rename, kind, sign_in, body.name)
        if body.default:
            await asyncio.to_thread(cli_sign_ins.set_default, kind, sign_in)
    except KeyError as error:
        raise HTTPException(404, "sign-in not found") from error
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return await asyncio.to_thread(_row, kind, sign_in)


@router.get("/{kind}/{sign_in}/usage")
async def usage(kind: Kind, sign_in: str, refresh: bool = False) -> dict:
    sign_in = _checked(sign_in)
    try:
        return await asyncio.to_thread(cli_sign_ins.usage, kind, sign_in, refresh)
    except KeyError as error:
        raise HTTPException(404, "sign-in not found") from error
    except Exception:
        # quota_usage's RefreshThrottled and friends: never a raw provider error in the answer
        return {"provider": kind, "windows": [], "status": "unavailable", "note": "Usage could not be read right now."}


@router.post("/{kind}/{sign_in}/sign-in")
async def sign_in_window(kind: Kind, sign_in: str) -> dict:
    """Open the CLI's sign-in window pointed at this sign-in's own folder."""
    sign_in = _checked(sign_in)
    _machine("Signing in opens a window on this computer")
    try:
        return await asyncio.to_thread(model_setup.open_sign_in, kind, None if sign_in == cli_sign_ins.FIRST else sign_in)
    except KeyError as error:
        raise HTTPException(404, "sign-in not found") from error
    except (ValueError, OSError) as error:
        raise HTTPException(400, str(error)) from error


@router.get("/{kind}/{sign_in}/wait")
async def wait(kind: Kind, sign_in: str, timeout: float = Query(default=120, ge=0, le=300)) -> dict:
    sign_in = _checked(sign_in)
    try:
        answer = await model_setup.wait_signed_in(kind, timeout, None if sign_in == cli_sign_ins.FIRST else sign_in)
        if answer.get("signed_in"):   # a bot's job that waits for this sign-in can use it at once
            from core import model_endpoints
            from services import bot_model_holds
            bot_model_holds.clear_down(*[e["id"] for e in model_endpoints.list_endpoints() if e["kind"] == cli_sign_ins.ENDPOINT_KIND.get(kind)
                                         and (e.get("cli_sign_in") or cli_sign_ins.FIRST) == sign_in])
        return answer
    except KeyError as error:
        raise HTTPException(404, "sign-in not found") from error


@router.post("/{kind}/{sign_in}/sign-out")
async def sign_out(kind: Kind, sign_in: str) -> dict:
    sign_in = _checked(sign_in)
    _machine("Signing out runs the sign-in app on this computer")
    try:
        return await asyncio.to_thread(cli_sign_ins.sign_out, kind, sign_in)
    except KeyError as error:
        raise HTTPException(404, "sign-in not found") from error
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@router.post("/{kind}/{sign_in}/remove")
async def remove(kind: Kind, sign_in: str) -> dict:
    """Forget an added sign-in, its connection and its own folder. The Settings page asks first."""
    sign_in = _checked(sign_in)
    if sign_in != cli_sign_ins.FIRST and cli_sign_ins.exists(kind, sign_in):
        # Chats signed in through it stop first, so nothing still runs in the folder being deleted.
        from services import chat_service
        await chat_service.close_sign_in_brains(sign_in)
    try:
        return await asyncio.to_thread(cli_sign_ins.remove, kind, sign_in)
    except KeyError as error:
        raise HTTPException(404, "sign-in not found") from error
    except (ValueError, PermissionError) as error:
        raise HTTPException(400, str(error)) from error
