"""Settings > Connectors (feat/connectors-page, 2026-12-02): a custom connector, each connector's tools with
Allowed / Ask / Off, and refreshing them. Removing one is /api/bots/mcp's DELETE. The directory and its one-click connect are the page's app list
(/api/bots/connections, bot_connections_routes.py). services/connector_page.py does the work.

Every route is the signed-in account's own: connectors live in the account's own integrations file, so another
account's id (an admin's included) is not found (404). Secrets go in and never come out: no response holds a token.
The messaging channels keep their own routes (/api/connectors, connector_routes.py); the import keeps
/api/bots/setup-import (bot_connections_routes.py).
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core import mcp_client, mcp_oauth
from core.middleware import local_api_base, require_user
from services import connector_page

router = APIRouter(prefix="/api/mcp-connectors", tags=["connectors"])


class CustomBody(BaseModel):
    name: str = Field(..., max_length=80)
    url: str = Field(..., max_length=connector_page.MAX_URL)
    auth: str = Field("none", max_length=8)
    token: Optional[str] = Field(None, max_length=connector_page.MAX_TOKEN)
    header_name: Optional[str] = Field(None, max_length=64)


class ModesBody(BaseModel):
    modes: dict[str, str] = Field(default_factory=dict, max_length=500)
    notice_shown: bool = False      # the screen has shown `notice` (core/app_spend.py CANNOT_TELL): it is not sent again


def _missing() -> HTTPException:
    return HTTPException(status_code=404, detail="No such connector.")


async def _added(item: dict) -> dict:
    """Check a new connector at once; an OAuth one that is not signed in gets its sign-in link."""
    checked = await mcp_client.check(item["id"]) or item
    out = {"connector": checked, "sign_in_url": None}
    if item.get("auth") == "oauth":
        try:
            started = await mcp_oauth.start_sign_in(item["id"], local_api_base() + mcp_oauth.CALLBACK_PATH)
        except (KeyError, ValueError) as error:
            out["sign_in_error"] = str(error)[:300]
        else:
            out["sign_in_url"] = started.get("url")
    return out


class ClaudeCheckBody(BaseModel):
    sign_in: str = Field("first", pattern=r"^(first|[0-9a-f]{10})$")   # one of this profile's Claude sign-ins


@router.post("/claude/check")
async def claude_connectors(body: Optional[ClaudeCheckBody] = None, user: str = Depends(require_user)) -> dict:
    """The connectors a Claude chat gets through one of this profile's Claude sign-ins (core/cli_sign_ins.py), from
    `claude mcp list`, with each one's state. A POST, run only when the person asks: it starts Claude Code, which
    checks each connector over the network. Another profile's sign-in, or a ChatGPT one, is not found (404)."""
    import asyncio
    from core import accounts, cli_sign_ins
    # Claude Code health-checks every server in that sign-in's setup, which starts its local commands on this computer:
    # only for an account with machine access (review S3), and one run per account at a time.
    try:
        accounts.require_machine_access("Checking Claude's connectors")
    except accounts.MachineAccessDenied as error:
        raise HTTPException(status_code=403, detail=str(error))
    sign_in = (body or ClaudeCheckBody()).sign_in
    try:
        if sign_in != cli_sign_ins.FIRST and cli_sign_ins.kind_of(sign_in) != "claude":
            raise KeyError(sign_in)
        homes = cli_sign_ins.homes_for_sign_in(sign_in)
    except KeyError:
        raise HTTPException(status_code=404, detail="No such Claude sign-in.")
    key = accounts.current_account() or ""
    if key in _claude_running:
        return {**_claude_last.get(key, {"available": True, "connectors": []}), "busy": True, "sign_in": sign_in,
                "error": "A check is already running. Try again when it finishes."}
    _claude_running.add(key)
    try:
        result = {**await asyncio.to_thread(connector_page.claude_connectors, None, homes), "sign_in": sign_in}
    finally:
        _claude_running.discard(key)
    _claude_last[key] = result
    return result


_claude_running: set = set()   # accounts with a `claude mcp list` in progress
_claude_last: dict = {}        # account -> its last result, answered while another run is in progress


class AccountBody(BaseModel):
    label: str = Field(..., max_length=60)
    token: Optional[str] = Field(None, max_length=connector_page.MAX_TOKEN)
    header_name: Optional[str] = Field(None, max_length=64)


@router.get("/accounts")
async def accounts(user: str = Depends(require_user)) -> dict:
    """Every connector with its accounts (core/connector_accounts.py), and the built-in integrations with the owner's
    connected accounts (core/connector_products.py), for chat + > Connectors. Names and states only."""
    from core import connector_accounts, connector_products
    return {"connectors": connector_accounts.groups(), "builtin": connector_products.builtin_products(user)}


@router.post("/{item_id}/accounts")
async def add_account(item_id: str, body: AccountBody, user: str = Depends(require_user)) -> dict:
    """Add another account to a connector: its own sign-in (OAuth) or token, under a name the person gives it."""
    from core import connector_accounts
    try:
        item = connector_accounts.add_account(item_id, body.label, body.token, body.header_name)
    except KeyError:
        raise _missing()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return await _added(item)


@router.put("/{item_id}/account")
async def rename_account(item_id: str, body: AccountBody, user: str = Depends(require_user)) -> dict:
    from core import connector_accounts
    try:
        return {"connector": connector_accounts.rename_account(item_id, body.label)}
    except KeyError:
        raise _missing()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.post("/{item_id}/everywhere")
async def use_everywhere(item_id: str, user: str = Depends(require_user)) -> dict:
    """An added account becomes on in every chat that has not narrowed its connectors (it starts chosen-only)."""
    from core import connector_accounts
    try:
        return {"connector": connector_accounts.use_everywhere(item_id)}
    except KeyError:
        raise _missing()


class UseBody(BaseModel):
    look: Optional[str] = Field(None, pattern=r"^(allow|ask)$")
    new_chats: Optional[bool] = None
    credits: Optional[bool] = None


class CreditAppsBody(BaseModel):
    apps: list[str] = Field(max_length=200)


def _use_on() -> None:
    from core import turn_apps
    if not turn_apps.on():
        raise HTTPException(status_code=404, detail="Not available.")


@router.get("/use")
async def use(user: str = Depends(require_user)) -> dict:
    """Each app with its accounts and what the page's plain lines say of it (core/connector_use.py)."""
    from core import connector_use
    _use_on()
    return {"apps": connector_use.overview()}


@router.put("/credit-apps")
async def set_credit_apps(body: CreditAppsBody, user: str = Depends(require_user)) -> dict:
    """The apps the person says cost credits, as one whole list: how a chat sets it, after the person's answer to its card
    (services/settings_catalog.py). The page sets one app at a time."""
    from core import connector_use
    _use_on()
    try:
        return {"apps": connector_use.save_credit_apps(body.apps)}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.put("/{item_id}/use")
async def set_use(item_id: str, body: UseBody, user: str = Depends(require_user)) -> dict:
    """"Look things up" (Allowed or Ask), "Use in new chats" or "This app costs credits", for the whole app this account belongs to."""
    from core import connector_use
    _use_on()
    if sum(value is not None for value in (body.look, body.new_chats, body.credits)) != 1:
        raise HTTPException(status_code=400, detail="Send one of look, new_chats and credits.")
    try:
        if body.credits is not None:
            return {"app": connector_use.set_credits(item_id, body.credits)}
        return {"app": connector_use.set_look(item_id, body.look) if body.look else connector_use.set_new_chats(item_id, body.new_chats)}
    except KeyError:
        raise _missing()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.post("/{item_id}/first")
async def use_first(item_id: str, user: str = Depends(require_user)) -> dict:
    """The account a model takes when nobody names one."""
    from core import connector_use
    _use_on()
    try:
        return {"app": connector_use.use_first(item_id)}
    except KeyError:
        raise _missing()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.post("/{item_id}/credits")
async def ask_credits(item_id: str, user: str = Depends(require_user)) -> dict:
    """The app's row, after asking the app what its accounts have left: sent when the row opens."""
    from core import connector_use
    _use_on()
    try:
        return {"app": await connector_use.ask_credits(item_id)}
    except KeyError:
        raise _missing()


@router.post("/custom")
async def add_custom(body: CustomBody, user: str = Depends(require_user)) -> dict:
    try:
        item = connector_page.create_custom(body.name, body.url, body.auth, body.token, body.header_name)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return await _added(item)


@router.get("/{item_id}/tools")
async def tools(item_id: str, user: str = Depends(require_user)) -> dict:
    try:
        return connector_page.tools(item_id)
    except KeyError:
        raise _missing()


@router.put("/{item_id}/tools")
async def set_modes(item_id: str, body: ModesBody, user: str = Depends(require_user)) -> dict:
    try:
        connector_page.connector(item_id)
        from core import connector_modes
        if body.modes or not body.notice_shown:
            connector_modes.set_modes(item_id, body.modes)
        if body.notice_shown:
            from core import app_spend
            app_spend.shown_cannot_tell(item_id)
        return connector_page.tools(item_id)
    except KeyError:
        raise _missing()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.post("/{item_id}/refresh")
async def refresh(item_id: str, user: str = Depends(require_user)) -> dict:
    try:
        connector_page.connector(item_id)
    except KeyError:
        raise _missing()
    await mcp_client.check(item_id)
    return connector_page.tools(item_id)
