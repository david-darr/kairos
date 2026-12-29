"""Which routes the public address (Cloudflare Tunnel, core/remote_tunnel.py) may serve: one table, one rule.

Security review H3 (2026-12-11): the tunnel used to admit the whole `/api/` namespace minus a short deny list, so a
stolen administrator browser session reached backup, restore, wipe, remote-access settings, the Forge terminal,
software and integration management, "open this folder on the computer" and more. Now every route belongs to one of
six classes, and anything this table does not name is DESKTOP_ONLY on the public address.

    SHARED_VIEW       the /s/ routes (routes/share_routes.py, Share build 2026-12-13): a shared make or design for someone with
                      a share token in the address, or another Kairos with an access key. No account and no cookie; every
                      handler demands its own token or key, re-reads the grant on each request and applies its own rate
                      limits. Only the /s/ routes are in this class: no /api/ route is, so a token opens nothing else
    PUBLIC            sign-in, recovery, approved pairing, health, the app shell and its bundled assets, and
                      callbacks that carry their own proof (a provider signature, a webhook credential)
    REMOTE_ACCOUNT    ordinary account features: chats, calls, Library, notes, calendar, bots, the phone app
    REMOTE_SENSITIVE  account-security changes (review H4): password, two-step sign-in, recovery address, new
                      administrators, deleting an account, pairing or removing a device, adding or changing or removing a mail account
                      (a way into password recovery). They pass the gate, and each handler then demands a recent
                      re-authentication proof (core/middleware.py require_recent_auth): always, except that
                      creating an account and changing an administrator only ask when the change gives power. The
                      proof comes from POST /api/auth/reauth, is used once and belongs to one browser session, so
                      the follow-up steps of an enrolment a proof already started (totp/confirm, recovery/confirm)
                      are ordinary account routes. scripts/test_remote_tunnel.py walks every route of this class
                      through the public address and fails when one answers without a proof, or its handler no
                      longer asks for one. Handlers, not the gate, ask: a proof is spent by the check, and the
                      conditional routes need the request body to know whether they must
    DESKTOP_ONLY      installation security, backups and their secrets, machine administration, software and
                      integration management, execution policy. Refused (403) on the public address, untouched on
                      the local listener, the Tailscale listener and the desktop window
    INTERNAL          tool callbacks, render workers, desktop helpers. Refused (404) on the public address

How a route gets its class: the first rule below whose methods and pattern match wins. `classify()` answers None for
a route no rule names; the gate treats that as DESKTOP_ONLY, and scripts/test_route_access.py fails while any route
the app really serves is unclassified, so a new route cannot quietly become public. Put a new route in the narrowest
rule that fits, ahead of any broader one for its prefix.

Patterns are matched with `fullmatch` against the request path (a route template's `{name}` parts are any one
segment in the test). Only the path and method matter here: what each route then demands of the caller (sign-in,
admin, machine access) is still decided by its own dependencies.

A custom tab a person made is not in this table: its routes are not Kairos's own. `classify()` answers None for them, so
they are refused by default; core/remote_tunnel.py `_tab_may_answer` then lets one through only when the tab itself
declared it and the signed-in account can see that tab. Nothing this table names can be opened that way, and a tab's route under an
address this table does serve is judged the same way, never by the address (`user_tab_answering`).
"""
import re
from typing import Optional

PUBLIC = "public"
REMOTE_ACCOUNT = "remote_account"
REMOTE_SENSITIVE = "remote_sensitive"
DESKTOP_ONLY = "desktop_only"
INTERNAL = "internal"
SHARED_VIEW = "shared_view"
# The Forge: served on the public address only to a browser session that unlocked it with its password and code
# (core/remote_tunnel.py FORGE_LOCKED). Never a paired device's (core/phone_devices.py passes public and account only).
REMOTE_UNLOCKED = "remote_unlocked"

CLASSES = (PUBLIC, REMOTE_ACCOUNT, REMOTE_SENSITIVE, DESKTOP_ONLY, INTERNAL, SHARED_VIEW, REMOTE_UNLOCKED)
REMOTE_CLASSES = (PUBLIC, REMOTE_ACCOUNT, REMOTE_SENSITIVE, SHARED_VIEW, REMOTE_UNLOCKED)

DESKTOP_ONLY_MESSAGE = "This can only be done on the computer Kairos runs on."

_WRITES = ("POST", "PUT", "PATCH", "DELETE")


def _rule(methods, pattern: str, cls: str):
    return (None if methods is None else frozenset(methods), re.compile(pattern), cls)


# Routes the public address never serves at all, though they sit under an allowed prefix. Most already refuse
# anything that is not loopback; this keeps them shut even if one of those checks is ever loosened.
INTERNAL_PATTERNS = (
    r"/api/tools(/.*)?",                         # model tool callbacks (routes/tool_routes.py)
    r"/api/internal/.*",                         # desktop internals (routes/bot_approval_routes.py)
    r"/api/design-render/.*",                    # render workers (routes/design_routes.py)
    r"/api/content-studio/page-reads/.*",        # page-read workers (routes/content_studio_routes.py)
    r"/api/browse/passwords/desktop/.*",         # the desktop window's password filler (routes/browse_routes.py)
    r"/api/content-studio/desktop/.*",           # the desktop app's upload-page filler (routes/content_studio_routes.py)
    r"/api/content-trash/internal/.*",           # desktop internals (routes/content_trash_routes.py)
    r"/api/style-packs/internal/.*",             # desktop internals (routes/style_pack_routes.py)
    r"/api/bots/[^/]+/memory/open",              # open a bot's notebook on this computer (routes/bot_memory_routes.py)
    r"/api/auth/(setup|ui-code|ui-handoff)",     # first-run setup; the accounts-off window hand-off
    r"/api/auth/cli-pair(/.*)?",                 # terminal pairing (routes/cli_routes.py, core/cli_access.py)
    r"/api/auth/cli/.*",
    r"/api/cli/.*",
    r"/api/phone/(twilio|telnyx)/.*",            # telephone provider webhooks: a separate decision (plan 2.7)
    r"/api/phone/[^/]+/stream",
)

_DESKTOP = r"""
# --- machine administration: backup, restore, wipe, diagnostics, tabs ---------------------------------------------
/api/system/backup(/.*)?
/api/system/wipe(-kinds)?
/api/system/(diagnostics|logs|logs/files)
# Making, listing and revoking a watchdog token (a new credential): this computer only. The status route itself is PUBLIC.
/api/system/watchdog-tokens(/.*)?
# The owner's hourly cap on bots a chat may make: a safety setting, changed on this computer only.
PUT /api/bot-manage/cap
# A setting only this computer changes, asked for in a chat: its card is pressed here (routes/chat_settings_routes.py).
/api/chat-settings/here/.*
# A connector grant is answered by the signed-in owner on this computer only (services/connector_grants.py).
/api/connector-grants(/.*)?
# Who may read the automation status, and the backup contact the watchdog emails: the owner's, on this computer only.
/api/system/watch-(roles|backup|alerts)(/.*)?
# The sidebar's list of installed tabs is an account read (_ACCOUNT); installing, approving and removing stay here.
POST,PUT,PATCH,DELETE /api/system/custom-tabs(/.*)?
GET /api/system/custom-tabs/pending-approvals
# Saving the Kairos Business brand turns its apps' tabs on: tab management, so here. Reading it is an account read.
PUT /api/business/brand
/api/system/tab-templates(/.*)?
/api/system/tabs/install
/api/system/tabs/[^/]+/export
# --- remote access itself, and the Forge machine settings (where projects live, the terminal over remote) ----------
/api/remote(/.*)?
/api/forge/root
/api/forge/terminal/settings
# --- opening folders and browsing this computer's files ---------------------------------------------------------
/api/notch(/.*)?
/api/workspace(/.*)?
/api/projects/[^/]+/folder
/api/bot-lifecycle/reports/open-folder
/api/vault/(sync|obsidian-url)
/api/sessions/[^/]+/workspace/app/(start|restart|stop|show-window)
# The repository a chat works in (host feature workspace_repo_actions), its folders and its files: a commit runs the
# repository's own hooks, and a hook can be a file these routes write. Every write under a chat's workspace is desktop
# only, one added later too; the exceptions only read a file for a line note, or keep the chat's own Follow choice.
/api/sessions/[^/]+/workspace/(open|reconnect|repo)(/.*)?
WRITE /api/sessions/[^/]+/workspace/(?!comments/(anchor|check)$|follow$).*
/api/sessions/[^/]+/workspace/roots
/api/sessions/[^/]+/workspace/locate
POST /api/sessions/[^/]+/workspace
# A chat's own terminals (host feature workspace_terminal): a shell on this computer, never over the public address.
/api/sessions/[^/]+/workspace/terminals(/.*)?
# --- backups of bots, and packages that bring code in ---------------------------------------------------------
/api/bot-lifecycle/backups/.*
POST /api/bot-lifecycle/packages/(import|scout)
/api/bots/setup-import
# --- software, add-ons and integration management ----------------------------------------------------------------
POST /api/addons/[^/]+
/api/store/(?!catalog$).*
WRITE /api/skills(/.*)?
WRITE /api/hooks(?!/pause$)(/.*)?
# A paired phone's Reconnect (host feature phone_connector_reconnect) is an account route, in _ACCOUNT.
WRITE /api/mcp-connectors(?!/[^/]+/reconnect$)(/.*)?
WRITE /api/bots/mcp(/.*)?
/api/bots/connections/.*
POST /api/integrations/(api-service|mcp-server|rea)
/api/integrations/rea/status
POST /api/integrations/[^/]+/(check|tools/accept)
/api/integrations/[^/]+/oauth(/start)?
/api/integrations/oauth/callback
WRITE /api/connectors(/[^/]+)?
POST /api/connectors/[^/]+/test
/api/creative/oauth/callback
WRITE /api/creative/.*
GET /api/creative/blender/addon
# --- credentials, keys and sign-ins for services the computer uses -----------------------------------------------
/api/bots/keys(/.*)?
/api/bots/logins(/.*)?
/api/browse(/.*)?
/api/model-setup(/.*)?
/api/model-sign-ins(/.*)?
WRITE /api/models(?!/quotas/refresh$)(/.*)?
WRITE /api/image-provider(/.*)?
WRITE /api/voice-engines/(elevenlabs|openai|voicebox|compatible)(/.*)?
WRITE /api/voice-engines/hd(?!/(preview|voice|pause)$)(/.*)?
/api/cookbook(/.*)?
WRITE /api/agents/avatar-provider
/api/google/(oauth/.*|client|connection|accounts(/.*)?)
/api/microsoft/(oauth/.*|device/.*|app|accounts(/.*)?|blocked/.*)
/api/content-studio/social/(callback/.*|apps/.*|[^/]+/connect|instagram/paste)
WRITE /api/settings/(agent-tools|computer-use|computer-steps|extra-allowed-tools|helpers|vault-dir|vault-setup)
/api/settings/discord-bots(/.*)?
PUT /api/phone/push/relay
# --- controlling this computer's screen, and machine access for accounts ---------------------------------------
/api/computer(/.*)?
WRITE /api/speech/(models|optional|runtime)(/.*)?
/api/auth/users/[^/]+/machine-access
/api/auth/account/desktop-sign-in
/(docs|redoc|openapi\.json|docs/oauth2-redirect)
"""

# Share tokens and access keys are URL-safe text; "a" is the other-Kairos namespace (a token is never that short).
_SHARED = r"""
GET /s/[A-Za-z0-9_-]+
GET /s/[A-Za-z0-9_-]+/(version|frame)
GET /s/[A-Za-z0-9_-]+/(board|asset)/[^/]+
GET /s/[A-Za-z0-9_-]+/font/[^/]+/[^/]+
POST /s/a/(request-code|verify-code|edit|leave)
GET /s/a/item
GET /s/a/asset/[^/]+
GET /s/a/font/[^/]+/[^/]+
"""

_PUBLIC = r"""
GET /api/health
# The watchdog's status carries its own proof: a bearer watchdog token, checked and rate-limited by the handler
# (routes/watchdog_routes.py). Read-only, names and times only; the token opens nothing else.
GET /api/system/watchdog
GET /api/auth/status
POST /api/auth/(login|logout|logout-all|forgot-password|reset-password|switch|sign-out-account)
GET /api/auth/device-accounts
POST /api/phone/pair/claim
POST /api/phone/desktop/sign-in
GET /api/phone/identity
# Webhooks and callbacks that carry their own proof: a provider signature, a webhook credential, a pending state.
POST /api/bot-webhooks/in/[^/]+(/[^/]+)?
GET,POST /api/connectors/[^/]+/webhook
POST /api/triggers/[^/]+
/
/sw.js
/usage-overlay
/static/.*
/custom-views/.*
/tab-files/.*
"""

_SENSITIVE = r"""
POST /api/auth/password
POST /api/auth/totp/(enroll|disable)
POST /api/auth/two-step/recovery-codes
POST,DELETE /api/auth/recovery
POST /api/auth/users
POST /api/auth/users/[^/]+/(admin|password)
POST /api/phone/pair/start
DELETE /api/auth/users/[^/]+
DELETE /api/phone/devices/[^/]+
POST /api/email/accounts
PATCH,DELETE /api/email/accounts/[^/]+
"""

_ACCOUNT = r"""
# Shared know-how cards (routes/know_how_routes.py): the person's own, behind the know_how host feature.
/api/know-how(/.*)?
# A setting changed by asking in a chat: the person's own card (/here, this computer only, is above).
GET /api/chat-settings/[^/]+
POST /api/chat-settings/[^/]+/(undo|cancel|claim|device)
# A window of the person's takes a page a chat of theirs asked to open (services/app_reach.py).
POST /api/app-reach/[^/]+/take
GET /api/system/custom-tabs
GET /api/business/(brand|asset/[^/]+)
GET /api/auth/users
GET /api/auth/recovery
# Finishing an enrolment that a recent-auth proof already started: the code goes to this session only.
POST /api/auth/(totp|recovery)/confirm
# Asking for the proof itself: the account's own password (and code) is what it checks.
POST /api/auth/reauth
# Two-step sign-in (host feature two_step_signin): its state, and turning it off, which checks the password and a
# code itself under the sign-in try limits (like reauth), so it needs no separate proof.
GET /api/auth/two-step
POST /api/auth/two-step/disable
PUT /api/auth/account/(color|switch-pin)
POST /api/auth/onboarding-complete
# A paired device swaps its own token (a device's token only, never a browser session).
POST /api/phone/token/rotate
POST /api/email/accounts/[^/]+/(test|send)
/generated-images/.*
/generated-files/.*
# Feature areas: whatever a signed-in account does with its own chats, bots, calls, notes and files.
/api/(agent-calls|agents|app-results|bot-[a-z-]+|bots|bots-approvals|bot-decisions\.csv|calendar|channels|characters|chat|chat-archive|chat-bot|chat-trash)(/.*)?
/api/(content-studio|content-trash|design-fonts|design-looks|design-systems|designs|devices|documents|file-checkpoints)(/.*)?
/api/(field|front-desk|home|library|makes|notes|notifications|permissions|phone|projects|reach-me|rings|runs|safety|shares|shared-with-me)(/.*)?
/api/(sandbox|sessions|swarm|tasks|triggers|vault|video-jobs|video-renderers|videos|style-packs)(/.*)?
/api/(studio/jobs|style-references)(/.*)?
/api/tab-(crm|school|studio)(/.*)?
# Restart to update from the owner's own sign-in (host feature remote_update): admin only, checked in the route.
GET /api/update/status
POST /api/update/restart
# Which Token and Context screens are on (host feature usage_screens): flag names only, no data.
GET /api/usage-screens/features
# Administration-flavoured areas: only what is named here is remote. A new route under them is desktop only.
GET /api/system/(status|tabs|events)
GET /api/settings
GET /api/settings/agent-tools
POST /api/settings/(auto-compact|design-model|onboarding-complete|reply-style|ring-preference)
GET /api/store/catalog
GET /api/integrations(/(catalog|contacts))?
POST /api/integrations/(caldav|carddav|ical|sync-all)
POST /api/integrations/[^/]+/sync
DELETE /api/integrations/[^/]+
GET /api/hooks
POST /api/hooks/pause
GET /api/skills(/[^/]+)?
GET /api/models(/.*)?
POST /api/models/quotas/refresh
GET /api/voice-engines(/.*)?
PUT /api/voice-engines/(choice|quality|pronunciations|hd/voice|pocket/voice)
POST /api/voice-engines/(notice/dismiss|hd/preview|hd/pause|pocket/preview)
GET /api/image-provider
GET /api/speech/(status|models/[^/]+/progress|optional/[^/]+/progress)
POST /api/speech/(transcribe|turn|partial|prepare|listening)
GET /api/email/(accounts|sending-accounts|triage)
GET /api/email/accounts/[^/]+/messages
POST /api/email/triage/run
GET /api/google/(status|calendar/.*|drive/.*|forms/.*|sheets/.*)
POST /api/google/(calendar|drive|forms|sheets)/action
POST /api/google/drive/upload
PATCH /api/google/calendar/settings
GET /api/microsoft/status
GET /api/(creative|mcp-connectors|addons|connectors)(/.*)?
# The iPhone Chats screens (routes/phone_chats_routes.py, each behind its host feature). Reads, plus one POST that
# only answers a connector account's sign-in link. The folder's path, starting or stopping the site and every other
# connector change stay desktop only (above).
GET /api/sessions/[^/]+/workspace/(summary|website)
GET /api/sessions/[^/]+/workspace/website/preview/.*
GET /api/sessions/[^/]+/workspace/phone/file
GET /api/sessions/[^/]+/context/compact-estimate
GET /api/sessions/[^/]+/limit
GET /api/chat/suggestions
GET /api/home/words
POST /api/mcp-connectors/[^/]+/reconnect
"""


def _parse(text: str, cls: str) -> list:
    rules = []
    for line in text.strip().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        methods = None
        head, _, rest = line.partition(" ")
        if rest and head.replace(",", "").isalpha() and head.upper() == head:
            methods = _WRITES if head == "WRITE" else tuple(head.split(","))
            line = rest.strip()
        rules.append(_rule(methods, line, cls))
    return rules


# Order matters: the first match wins. Internal, then the narrow desktop-only entries, then the share routes, then public and sensitive
# exceptions, then the broad account prefixes.
# The Forge runs code on this computer. On the public address it opens only after the account confirms its password and
# code (core/remote_tunnel.py FORGE_LOCKED, David 2026-12-13); the terminal still needs its own setting.
_UNLOCKED = r"""
/api/forge(/.*)?
"""

_RULES = (
    [_rule(None, p, INTERNAL) for p in INTERNAL_PATTERNS]
    + _parse(_DESKTOP, DESKTOP_ONLY)
    + _parse(_SHARED, SHARED_VIEW)
    + _parse(_PUBLIC, PUBLIC)
    + _parse(_SENSITIVE, REMOTE_SENSITIVE)
    + _parse(_UNLOCKED, REMOTE_UNLOCKED)
    + _parse(_ACCOUNT, REMOTE_ACCOUNT)
)


def classify(path: str, method: str = "GET") -> Optional[str]:
    """The class of a route, or None when no rule names it (the public address then treats it as DESKTOP_ONLY)."""
    method = (method or "GET").upper()
    if method == "HEAD":
        method = "GET"
    for methods, pattern, cls in _RULES:
        if (methods is None or method in methods or (method == "WS" and "GET" in methods)) and pattern.fullmatch(path):
            return cls
    if method == "GET" and is_page_address(path):
        return PUBLIC
    return None


# FastAPI's own pages: server routes, not app pages, and never served on the public address.
_NOT_PAGES = {"/docs", "/docs/oauth2-redirect", "/redoc"}


def is_page_address(path: str) -> bool:
    """An address of one of the app's own pages (/chats/<id>, /calendar, /settings/...; core/app_pages.py). Its only
    answer is the app's start page, exactly as for "/"; everything the page then shows needs a signed-in account."""
    from core.app_pages import RESERVED_PREFIXES, is_app_page_path
    if path == "/" or path in _NOT_PAGES or not is_app_page_path(path):
        return False
    folded = path.lower()   # /API/tools is not a page either, whatever the server's own routes make of it
    return not any(folded == prefix or folded.startswith(prefix + "/") for prefix in RESERVED_PREFIXES)


def effective_class(path: str, method: str = "GET") -> str:
    return classify(path, method) or DESKTOP_ONLY


def allowed_on_tunnel(path: str, method: str = "GET") -> bool:
    """May the public address serve this request? Only PUBLIC, REMOTE_ACCOUNT and REMOTE_SENSITIVE routes."""
    return effective_class(path, method) in REMOTE_CLASSES


def is_internal(path: str) -> bool:
    return any(re.fullmatch(p, path) for p in INTERNAL_PATTERNS)
