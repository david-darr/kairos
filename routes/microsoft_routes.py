"""Microsoft 365 accounts (core/microsoft_graph.py, 2026-12-03): the app registration (admin), each person's own
accounts, their per-account switches, the browser sign-in with its loopback callback, and the device-code sign-in.

Every account route resolves the id against the signed-in user's own accounts first: someone else's id is unknown."""
from __future__ import annotations

import html
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

from core import microsoft_graph as graph
from core.middleware import local_api_base, require_admin, require_user

router = APIRouter(prefix="/api/microsoft", tags=["microsoft-365"])
CALLBACK = "/microsoft/oauth/callback"
Capability = Literal["mail_read", "mail_write", "mail_send", "calendar_read", "calendar_write", "files_read", "files_write", "contacts_read"]


def redirect_uri() -> str:
    """Microsoft's portal registers http://localhost (any port) for a desktop app, not 127.0.0.1."""
    return local_api_base().replace("http://127.0.0.1:", "http://localhost:", 1) + CALLBACK


class AppRequest(BaseModel):
    client_id: str = Field(max_length=64)
    tenant: str = Field(default="common", max_length=260)


class SignInRequest(BaseModel):
    capabilities: list[Capability] = Field(default_factory=lambda: list(graph.FIRST_SIGN_IN), max_length=len(graph.CAPABILITIES))
    account: str | None = Field(default=None, max_length=64)   # reconnect, or add permissions to, this account
    login_hint: str | None = Field(default=None, max_length=254)


class SwitchRequest(BaseModel):
    capability: Capability
    enabled: bool


class DefaultRequest(BaseModel):
    account: str = Field(max_length=64)


def _fail(problem: graph.MicrosoftError):
    raise HTTPException(problem.status, str(problem)) from problem


@router.get("/status")
async def status(user: str = Depends(require_user)) -> dict:
    # What to register in the Azure portal: Microsoft ignores the port of a localhost redirect for a desktop app.
    return {**graph.status(user), "redirect_uri": "http://localhost/api" + CALLBACK}


@router.put("/app")
async def configure(body: AppRequest, user: str = Depends(require_admin)) -> dict:
    try:
        return graph.configure(body.client_id, body.tenant, user)
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.post("/oauth/start")
async def start(body: SignInRequest | None = None, user: str = Depends(require_user)) -> dict:
    body = body or SignInRequest()
    try:
        return {"url": graph.start_sign_in(redirect_uri(), user, body.capabilities, body.account, body.login_hint)}
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.post("/device/start")
async def device_start(body: SignInRequest | None = None, user: str = Depends(require_user)) -> dict:
    body = body or SignInRequest()
    try:
        return await graph.start_device_code(user, body.capabilities, body.account, body.login_hint)
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.get("/device/{device_id}")
async def device_poll(device_id: str, user: str = Depends(require_user)) -> dict:
    try:
        return await graph.poll_device_code(device_id[:64], user)
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.post("/accounts/{account_id}/switch")
async def switch(account_id: str, body: SwitchRequest, user: str = Depends(require_user)) -> dict:
    """Turning on a switch Microsoft has not granted yet answers {"url": ...}: Microsoft's page asking for just that
    permission on top of what the account has (incremental consent)."""
    try:
        ident = graph.resolve_account(user, account_id)
        if body.enabled and not graph.has(graph.record(ident), body.capability):
            return {"url": graph.start_sign_in(redirect_uri(), user, [body.capability], ident)}
        return graph.set_switch(ident, body.capability, body.enabled, user)
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.post("/accounts/default")
async def default(body: DefaultRequest, user: str = Depends(require_user)) -> dict:
    try:
        return graph.set_default(body.account, user)
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.delete("/accounts/{account_id}")
async def disconnect(account_id: str, user: str = Depends(require_user)) -> dict:
    try:
        return graph.disconnect(account_id, user)
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.delete("/blocked/{note_id}")
async def dismiss(note_id: str, user: str = Depends(require_user)) -> dict:
    try:
        return graph.dismiss_blocked(note_id[:64], user)
    except graph.MicrosoftError as problem:
        _fail(problem)


@router.get("/oauth/callback", response_class=HTMLResponse)
async def callback(state: str = "", code: str | None = None, error: str | None = None,
                   error_description: str | None = None) -> HTMLResponse:
    # No Kairos session here, deliberately (as Google's callback): the system browser has no Kairos cookie. The state is
    # unguessable, single use, expiring in ten minutes and bound to the user who started it, with PKCE behind it.
    from core import accounts
    started_by = graph.pending_account(state)
    try:
        with accounts.as_account(started_by or accounts.local_account()):
            address = await graph.finish_sign_in(state, code, error, (error_description or "")[:2000])
        message, code_out = f"Connected {html.escape(address)}. Return to Kairos.", 200
    except graph.MicrosoftError as problem:
        message, code_out = html.escape(str(problem)), problem.status
    return HTMLResponse(f"<!doctype html><meta charset=utf-8><title>Kairos Microsoft connection</title>"
                        f"<body style='font-family:system-ui;max-width:34rem;margin:4rem auto;padding:1rem'>"
                        f"<h1>Microsoft 365</h1><p>{message}</p></body>", status_code=code_out)
