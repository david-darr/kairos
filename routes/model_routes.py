"""Model endpoint registry — the "bring your own model" CRUD surface (Settings
tab's Models section). Each account has its own connections (sharing one stays admin); encryption of the
API key happens here, at the boundary, same as Discord's token in
settings_routes.py — core/model_endpoints.py itself never sees a plaintext
key from a caller that didn't already go through encrypt().
"""
import logging
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from core import cli_env, default_model, model_catalog, model_discovery, model_endpoints, model_marks, model_stats, quota_usage, runs, token_usage
from core.middleware import require_admin, require_user
from core.providers import openai_compatible

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/models", tags=["models"])


class CreateEndpointRequest(BaseModel):
    name: str
    base_url: str = ""
    model: str = ""
    api_key: Optional[str] = None
    kind: str = "api"  # "local", "api", "claude_cli", or "codex_cli" — David's
    # ask 2026-08-31, matching Odysseus's Settings > Add Models split between
    # local model servers (Ollama/llama.cpp/vLLM) and hosted API providers,
    # plus a third kind (2026-08-31 follow-up: "the user has to add their
    # own models first... claude code cli" — Claude is no longer a free
    # default, it's just another addable connection). local/api still share
    # one OpenAI-compatible client; claude_cli routes through core/brain.py
    # instead and needs neither base_url nor api_key. codex_cli (2026-09-11)
    # is the same shape, routing through core/codex_brain.py instead.
    num_ctx: Optional[int] = None  # local only — see model_endpoints.DEFAULT_LOCAL_NUM_CTX
    supports_images: bool = False


@router.get("")
async def list_endpoints(user: str = Depends(require_user)) -> list[dict]:
    # `mark` names the provider logo the UI shows beside each model
    # (core/model_marks.py); None keeps the generic icon.
    # `default`: what runs where the person picked nothing (core/default_model.py), so a picker can name it.
    default = (default_model.standing() or {}).get("id")
    return [{**endpoint, "mark": model_marks.mark_for(endpoint), "default": endpoint["id"] == default}
            for endpoint in model_endpoints.list_endpoints()]


@router.get("/tasks-default")
async def tasks_default(user: str = Depends(require_user)) -> dict:
    """What a task or a bot's routine without a pick runs on, which can be Claude Code itself, with no connection: `id` is None."""
    found = default_model.for_tasks() or {}
    return {key: found.get(key) for key in ("id", "name", "kind")}


@router.get("/choices")
async def model_choices(user: str = Depends(require_user)) -> list[dict]:
    """Model-picker metadata, without connection URLs or credential state. `sign_in` names the Claude or
    Codex sign-in a connection uses when the profile has more than one of that kind (core/cli_sign_ins.py)."""
    from core import cli_sign_ins
    names = cli_sign_ins.names_by_endpoint()
    default = (default_model.standing() or {}).get("id")
    return [{key: endpoint[key] for key in ("id", "name", "model", "kind", "supports_images")}
            | {"mark": model_marks.mark_for(endpoint), "sign_in": names.get(endpoint["id"]), "default": endpoint["id"] == default}
            for endpoint in model_endpoints.list_endpoints()]


@router.get("/catalog")
async def get_catalog(user: str = Depends(require_user)) -> dict:
    """Compatibility catalog for CLI models. The chat picker uses the
    connection-scoped route below for live model discovery.

    require_user, not require_admin like the rest of this router: picking a
    model for your own chat is a normal per-session action (see
    routes/session_routes.py's /model, also require_user), and this response
    carries no endpoint records, URLs, or keys — only public model names,
    effort levels, and context sizes. Adding or editing an endpoint stays
    admin-only.

    An empty list for a kind is a normal answer meaning "no catalog
    available here" (Codex's local cache absent, say) — the client keeps its
    custom model-ID field either way, so the picker degrades to exactly the
    pre-catalog behaviour rather than blocking.
    """
    return {kind: model_catalog.list_models(kind) for kind in model_catalog.CATALOG_KINDS}


@router.get("/{endpoint_id}/catalog")
async def get_endpoint_catalog(endpoint_id: str, refresh: bool = False,
                               user: str = Depends(require_user)) -> list[dict]:
    """Current account-scoped choices for one connection; never exposes its key."""
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None:
        raise HTTPException(404, "model endpoint not found")
    return await model_discovery.list_for_endpoint(endpoint, force=refresh)


@router.get("/usage")
async def get_usage(user: str = Depends(require_user)) -> dict:
    """Home tab's "AI Models" card (David's ask 2026-09-01). See
    core/token_usage.py's module docstring — best-effort, percentage is
    share of usage across endpoints that have reported any, not a percentage
    of a fixed budget/cap this app doesn't have."""
    return token_usage.get_usage_summary()


@router.get("/quotas")
async def get_quotas(user: str = Depends(require_user)) -> dict:
    """Account quota windows (`providers`) and every connected model with its
    quota or JARVIS-recorded tokens (`models`); see core/quota_usage.py. Each
    model also carries its measured speed and reliability over the last 7 days
    (`stats`, core/model_stats.py; null when it has no runs)."""
    overlay = await quota_usage.get_usage_overlay_async()
    try:
        measured = model_stats.stats()["endpoints"]
    except Exception:
        logger.exception("model stats could not be read")
        measured = {}
    return {**overlay, "models": [{**m, "stats": measured.get(m.get("id"))} for m in overlay.get("models") or []]}


@router.get("/stats")
async def get_model_stats(days: int = model_stats.DEFAULT_DAYS, user: str = Depends(require_user)) -> dict:
    """Each connection's and model's measured speed and reliability from this account's own runs
    (Session Usage and Model Tracking, unit 3): runs, median and p90 time to first output, median tok/s,
    failure and stop rates by error class, tool-call quality and tokens. 7 days by default, up to 90."""
    if not 1 <= days <= model_stats.MAX_DAYS:
        raise HTTPException(status_code=400, detail=f"days is 1 to {model_stats.MAX_DAYS}")
    return model_stats.stats(days)


class RefreshQuotaRequest(BaseModel):
    provider: str


@router.post("/quotas/refresh")
async def refresh_quota(body: RefreshQuotaRequest, user: str = Depends(require_user)) -> dict:
    """A click on one ring of the desktop usage overlay: read that provider
    now rather than waiting for the cache, at most once per short interval."""
    if body.provider not in quota_usage.READERS:
        raise HTTPException(status_code=400, detail="unknown provider")
    try:
        return await quota_usage.get_usage_overlay_async(force_provider=body.provider)
    except quota_usage.RefreshThrottled:
        raise HTTPException(status_code=429, detail="refreshed moments ago")


@router.post("")
async def create_endpoint(body: CreateEndpointRequest, user: str = Depends(require_user)) -> dict:
    try:
        return model_endpoints.create_endpoint(body.name, body.base_url, body.model, body.api_key, body.kind, body.num_ctx,
                                               body.supports_images)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/{endpoint_id}")
async def delete_endpoint(endpoint_id: str, user: str = Depends(require_user)) -> dict:
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None or endpoint.get("shared"):
        raise HTTPException(status_code=404, detail="endpoint not found")
    if endpoint.get("cli_sign_in"):
        raise HTTPException(status_code=400, detail="This connection belongs to a sign-in. Remove the sign-in instead.")
    model_endpoints.delete_endpoint(endpoint_id)
    return {"ok": True}


class SharesRequest(BaseModel):
    usernames: list[str]


@router.get("/{endpoint_id}/shares")
async def get_shares(endpoint_id: str, user: str = Depends(require_admin)) -> dict:
    """Who one of your own connections is shared with (D3: the admin shares on purpose)."""
    from core.auth import auth_manager
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None or endpoint.get("shared"):
        raise HTTPException(404, "endpoint not found")
    names = [auth_manager.username_for_account(a) for a in model_endpoints.shares_of(endpoint_id)]
    return {"usernames": sorted(n for n in names if n)}


@router.put("/{endpoint_id}/shares")
async def put_shares(endpoint_id: str, body: SharesRequest, user: str = Depends(require_admin)) -> dict:
    """Share one of your own connections with exactly these people ([] takes it back). They can pick it for
    their chats and bots; its key and address stay yours, and their usage is counted in their account."""
    from core.auth import auth_manager
    accounts_for = []
    for name in body.usernames:
        account_id = auth_manager.account_id(name)
        if account_id is None:
            raise HTTPException(400, f"no such person: {name}")
        accounts_for.append(account_id)
    try:
        model_endpoints.set_shares(endpoint_id, accounts_for)
    except KeyError:
        raise HTTPException(404, "endpoint not found")
    except ValueError as error:
        raise HTTPException(400, str(error))
    names = [auth_manager.username_for_account(a) for a in model_endpoints.shares_of(endpoint_id)]
    return {"usernames": sorted(n for n in names if n)}


class ImageSupportRequest(BaseModel):
    enabled: bool


@router.patch("/{endpoint_id}/image-support")
async def set_image_support(endpoint_id: str, body: ImageSupportRequest, user: str = Depends(require_user)) -> dict:
    try:
        return model_endpoints.set_image_support(endpoint_id, body.enabled)
    except KeyError:
        raise HTTPException(404, "endpoint not found")
    except ValueError as error:
        raise HTTPException(400, str(error))


class RealtimeRequest(BaseModel):
    provider: Optional[str] = None      # openai | xai | gemini; null clears it
    model: Optional[str] = None


@router.patch("/{endpoint_id}/realtime")
async def set_realtime(endpoint_id: str, body: RealtimeRequest, user: str = Depends(require_user)) -> dict:
    """Mark an API connection as a realtime speech-to-speech voice connection (Track A). The key stays in the connection."""
    try:
        return model_endpoints.set_realtime(endpoint_id, body.provider, body.model)
    except KeyError:
        raise HTTPException(404, "endpoint not found")
    except ValueError as error:
        raise HTTPException(400, str(error))


class FreeVoiceRequest(BaseModel):
    api_key: str


@router.get("/free-voice")
async def free_voice_status(user: str = Depends(require_user)) -> dict:
    """Is a free Gemini key connected for realtime voice (core/free_voice.py)? Never the key."""
    from core import free_voice
    return free_voice.status()


@router.post("/free-voice")
async def free_voice_connect(body: FreeVoiceRequest, user: str = Depends(require_user)) -> dict:
    """Check a pasted Gemini API key with Google, then save it as this account's free realtime voice connection."""
    from core import free_voice
    if len(body.api_key or "") > 400:
        raise HTTPException(status_code=400, detail="That key is too long.")
    try:
        return await free_voice.connect(body.api_key)
    except free_voice.FreeVoiceError as error:
        raise HTTPException(status_code=422, detail=str(error))


@router.post("/{endpoint_id}/test")
async def test_endpoint(endpoint_id: str, user: str = Depends(require_user)) -> dict:
    """Real reachability probe (David's ask 2026-08-31, matching Odysseus's
    Test/Probe buttons) — sends one minimal chat completion and reports
    whether it actually succeeded, not just whether the URL is well-formed."""
    ep = model_endpoints.get_endpoint(endpoint_id)
    if ep is None:
        raise HTTPException(status_code=404, detail="endpoint not found")
    started = time.monotonic()
    if ep.get("kind") == "claude_cli":
        # No base_url/api_key to probe — the real question is whether the
        # `claude` CLI itself is installed and logged in on this machine, so
        # the honest test is a real minimal turn through the same Brain path
        # a chat would use, not a fake "always ok" response.
        from core.brain import Brain
        brain = Brain(model=ep.get("model") or None)
        brain.cli_account = cli_env.account_for_endpoint(ep)
        try:
            await brain.connect()
            # Recorded as a labelled side run (Session Usage and Model Tracking unit 2).
            await runs.side_call(brain, "ping", "model_test", endpoint=ep)
            return {"ok": True, "latency_ms": round((time.monotonic() - started) * 1000)}
        except Exception as e:
            return {"ok": False, "detail": str(e)[:300]}
        finally:
            await brain.disconnect()
    if ep.get("kind") == "antigravity_cli":
        from core.antigravity_cli import probe
        import asyncio
        current = await asyncio.to_thread(probe)
        return {"ok": current['signed_in'], "detail": current['message'],
                "latency_ms": round((time.monotonic() - started) * 1000)}
    if ep.get("kind") == "codex_cli":
        # Same honest-test posture as claude_cli above: the real question is
        # whether the `codex` CLI is installed and logged in on this
        # machine, so run one real minimal turn through the actual path a
        # chat would use rather than faking an "always ok" response.
        from core.codex_brain import CodexBrain
        brain = CodexBrain(model=ep.get("model") or None)
        brain.cli_account = cli_env.account_for_endpoint(ep)
        try:
            await brain.connect()
            # Recorded as a labelled side run (Session Usage and Model Tracking unit 2).
            await runs.side_call(brain, "ping", "model_test", endpoint=ep)
            return {"ok": True, "latency_ms": round((time.monotonic() - started) * 1000)}
        except Exception as e:
            return {"ok": False, "detail": str(e)[:300]}
        finally:
            await brain.disconnect()
    base_url, model, api_key, num_ctx = model_endpoints.resolve_runtime(endpoint_id)
    try:
        with runs.SideRun("model_test", endpoint=ep, model=model) as side:
            side.text(await openai_compatible.run_turn(base_url, model, api_key, [{"role": "user", "content": "ping"}],
                                                       num_ctx=num_ctx, on_usage=side.usage))
        return {"ok": True, "latency_ms": round((time.monotonic() - started) * 1000)}
    except Exception as e:
        return {"ok": False, "detail": str(e)[:300]}
