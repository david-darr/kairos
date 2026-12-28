"""Email account CRUD + connection test + inbox list + send — the Email tab."""
import imaplib
import logging
import smtplib
import socket
import ssl

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from core import builtin_tasks, email_triage
from core.accounts import same_person
from core.auth import auth_manager
from core.middleware import require_recent_auth_if_accounts, require_user
from services.email_service import email_service

router = APIRouter(prefix="/api/email", tags=["email"])
logger = logging.getLogger(__name__)


def provider_message(error) -> str:
    """What a mail provider's failure may tell the caller (security review M4): its kind, never its own text, which can
    name hosts, addresses, user names and internal paths. The full error goes to the log."""
    text = error if isinstance(error, str) else ""
    if isinstance(error, (smtplib.SMTPAuthenticationError, imaplib.IMAP4.error)) or "auth" in text.lower() or "login" in text.lower():
        return "The mail server did not accept the sign-in. Check the address and password."
    if isinstance(error, (ssl.SSLError, ssl.CertificateError)) or "certificate" in text.lower() or "ssl" in text.lower():
        return "The secure connection to the mail server failed. Check the server and port."
    if isinstance(error, (socket.timeout, TimeoutError)) or "timed out" in text.lower():
        return "The mail server did not answer in time."
    if isinstance(error, (socket.gaierror, ConnectionError, OSError)) or "name or service" in text.lower() or "refused" in text.lower():
        return "Could not reach the mail server. Check the server name and port."
    return "The mail server could not complete that. Check the account's settings."


class CreateAccountRequest(BaseModel):
    email: str
    password: str
    imap_host: str
    imap_port: int = 993
    smtp_host: str
    smtp_port: int = 465
    smtp_security: str = "ssl"


class SendRequest(BaseModel):
    to: str
    subject: str
    body: str


def _can_see(account: dict, user: str) -> bool:
    # Members see only accounts they added; accounts with no owner (made
    # before ownership) belong to admins. Admins, and the single local user,
    # see all.
    return auth_manager.is_admin(user) or same_person(account.get("owner"), user)


def owned_account(account_id: str, user: str = Depends(require_user)) -> str:
    """Shared dependency for the /accounts/{account_id} routes: 404 when the
    account exists but is not the caller's (a missing id keeps its old answer)."""
    account = email_service.get_account(account_id)
    if account is not None and not _can_see(account, user):
        raise HTTPException(status_code=404, detail="account not found")
    return account_id


def _triage_for(user: str, payload: dict) -> dict:
    if auth_manager.is_admin(user):
        return payload
    mine = {a["email"] for a in email_service.list_accounts() if _can_see(a, user)}
    items = [i for i in payload.get("items", []) if i.get("account") in mine]
    return {**payload, "items": items}


@router.get("/accounts")
async def list_accounts(user: str = Depends(require_user)) -> list[dict]:
    return [a for a in email_service.list_accounts() if _can_see(a, user)]


# Every address agents can send from (send_email), Google sign-ins included,
# so the Email tab is where people look for and add sending accounts.
@router.get("/sending-accounts")
async def sending_accounts(user: str = Depends(require_user)) -> dict:
    from core import email_send, google_workspace
    return {"accounts": email_send.accounts(user), "google_configured": google_workspace.status(user)["configured"]}


# Daily importance triage (David's ask 2026-09-06). Registered before the
# /accounts/{account_id} routes below so "triage" can't be captured as an
# account id by the dynamic path.
@router.get("/triage")
async def get_triage(user: str = Depends(require_user)) -> dict:
    """`connect`: nothing to run it on, and what to do. `key`: the API key it runs on, which costs money each time."""
    from core import default_model
    model = builtin_tasks.triage_model()
    on = {"connect": default_model.CONNECT} if model is None else {"key": model.get("name")} if model.get("kind") == "api" else {}
    return {**_triage_for(user, email_triage.load()), **on}


@router.post("/triage/run")
async def run_triage(user: str = Depends(require_user)) -> dict:
    """Run the triage pass now instead of waiting for the 05:50 task — the
    same code the scheduled task runs, so the button can't drift from it."""
    from core import default_model
    if builtin_tasks.triage_model() is None:   # the scheduled run stays quiet; a person who presses is told
        raise HTTPException(status_code=409, detail=default_model.CONNECT)
    try:
        summary = await builtin_tasks.BUILTIN_TASKS["triage_email"]["run"]()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"triage failed: {str(e)[:300]}")
    return {"summary": summary, **_triage_for(user, email_triage.load())}


def _recent_auth(request: Request, user: str = Depends(require_user)) -> None:
    """Adding, changing or removing a mail account needs a recent re-authentication proof (security review H4: a mail
    account is a way into password recovery). Listed before the other dependencies so a missing proof is answered first."""
    require_recent_auth_if_accounts(request, user)


@router.post("/accounts", dependencies=[Depends(_recent_auth)])
async def create_account(body: CreateAccountRequest, user: str = Depends(require_user)) -> dict:
    return email_service.create_account(
        body.email, body.password, body.imap_host, body.imap_port,
        body.smtp_host, body.smtp_port, body.smtp_security, owner=user,
    )


@router.delete("/accounts/{account_id}", dependencies=[Depends(_recent_auth)])
async def delete_account(account_id: str = Depends(owned_account), user: str = Depends(require_user)) -> dict:
    email_service.delete_account(account_id)
    return {"ok": True}


class SwitchRequest(BaseModel):
    read_enabled: bool | None = None
    write_enabled: bool | None = None
    send_enabled: bool | None = None


@router.patch("/accounts/{account_id}", dependencies=[Depends(_recent_auth)])
async def update_account(body: SwitchRequest, account_id: str = Depends(owned_account),
                         user: str = Depends(require_user)) -> dict:
    """The per-account email switches (core/email_read.py, core/email_write.py): read, write and send. Kairos reads,
    writes and sends only in the owner's own accounts."""
    try:
        result = email_service.get_account(account_id)
        if result is None:
            raise KeyError(account_id)
        for kind, value in (("read", body.read_enabled), ("write", body.write_enabled), ("send", body.send_enabled)):
            if value is not None:
                result = email_service.set_switch(account_id, kind, value)
        return result
    except KeyError:
        raise HTTPException(status_code=404, detail="account not found")


@router.post("/accounts/{account_id}/test")
async def test_account(account_id: str = Depends(owned_account), user: str = Depends(require_user)) -> dict:
    try:
        result = await run_in_threadpool(email_service.test_connection, account_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="account not found")
    for key in ("imap_error", "smtp_error"):
        if result.get(key):
            logger.info("email test %s: %s", key, result[key])
            result[key] = provider_message(result[key])
    return result


@router.get("/accounts/{account_id}/messages")
async def list_messages(folder: str = "INBOX", limit: int = Query(20, ge=1, le=200), account_id: str = Depends(owned_account), user: str = Depends(require_user)) -> list[dict]:
    try:
        return await run_in_threadpool(email_service.list_messages, account_id, folder, limit)
    except KeyError:
        raise HTTPException(status_code=404, detail="account not found")
    except Exception as e:
        logger.warning("IMAP error: %s", e)
        raise HTTPException(status_code=502, detail=f"IMAP error: {provider_message(e)}")


@router.post("/accounts/{account_id}/send")
async def send_message(body: SendRequest, account_id: str = Depends(owned_account), user: str = Depends(require_user)) -> dict:
    try:
        await run_in_threadpool(email_service.send_message, account_id, body.to, body.subject, body.body)
    except KeyError:
        raise HTTPException(status_code=404, detail="account not found")
    except Exception as e:
        logger.warning("SMTP error: %s", e)
        raise HTTPException(status_code=502, detail=f"SMTP error: {provider_message(e)}")
    return {"ok": True}
