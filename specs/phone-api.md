# Phone API (the desktop side of the Kairos iPhone app)

Last updated: 2026-11-12, branch `feature/phone-api` (not on `dev`; 2.3.0 is frozen)

The contract both sides build to is `docs/PHONE-API.md` in the `kairos-ios` repository. This note says what the
desktop built to it, every security choice and why, and each place the desktop differs from the contract or the
push relay's shapes do not fit. Nothing here has been run against a real phone or the real relay yet (see the end).

## Scope

`core/phone_devices.py`, `core/try_limits.py`, `core/phone_push.py`, `core/middleware.py`, `core/mobile_activity.py`,
`routes/phone_app_routes.py`, `routes/ring_routes.py`, `routes/auth_routes.py`, `services/phone_home.py`,
`services/mobile_notifications.py`, `services/rings.py`, `static/js/iphonePairing.js`. Tests: `scripts/test_phone_api.py`,
and additions to `scripts/test_auth.py` and `scripts/test_account_isolation.py`.

`/api/phone` is also the prefix of the telephone connection (`routes/phone_routes.py`, Twilio and Telnyx). The two
share the prefix and nothing else.

## Routes

| Route | Who | What it does |
|---|---|---|
| `POST /api/phone/pair/start` | a signed-in browser session, never a phone token | Makes the account's pairing code: `{code, expires_at, address, addresses, identity}`. Six digits, ten minutes, one use. A new code cancels the old one. `address` is the Tailscale remote access address, or `null` while it is off (kept for older apps). `addresses` and `identity`: see "Address list". |
| `POST /api/phone/pair/claim` | nobody signed in | Trades a code for `{token, device_id, device_kind, account, server, addresses, identity}`. Wrong or expired: `400`. Too many tries: `429`. `pairing_id` (optional, from `pair/start`) names the one pairing the code is for; a client that sends it is checked against that pairing alone. |
| `GET /api/phone/session` | any sign-in | `{account, device_id, server, addresses, identity}`. `device_id` is `null` for a browser. Read on every connect. |
| `GET /api/phone/devices` | any sign-in | The account's own paired phones; `current` marks the phone asking. |
| `DELETE /api/phone/devices/{id}` | any sign-in, own phones only | `204`. The token dies at once, its streams and websockets close, its push registration goes. Another account's phone: `404`. |
| `GET /api/phone/home` | any sign-in | `{usage, next_event, needs_you, running}` for the caller's account. |
| `GET /api/phone/tabs` | any sign-in | Returns `[{slug, name, icon_svg, kind, has_view, style, routes}]` for this account's enabled tabs whose mounted version is still approved. `kind` is `user` or `prebuilt` and `style` is `shared` or `own`. Each route is `{path, method}` for one HTTP method and path template. |
| `GET /api/phone/tabs/{slug}/page?look=night\|light` | any sign-in | Returns the app stylesheets and phone layout, then loads `/static/phone/phoneTabHost.js` to import the tab's view and call `render`. The page has no inline script or token. Unknown and inaccessible tabs return `404 This tab is not available in this account.`. For an accessible tab, off returns `409 This tab is off.`, pending approval returns `409 This tab needs your approval on the desktop.`, an approved version awaiting a restart returns `409` with the restart message, and a mounted tab without a view returns `404 This tab has no screen of its own.`. |
| `POST /api/phone/push/register` | a paired phone, for itself | `204`. Stores the phone's Apple tokens and its notice level (`detail`, optional: `generic` or `hideTitles`; missing or unknown counts as `generic`). One registration per phone; sending again replaces it. |
| `DELETE /api/phone/push/register` | a paired phone, for itself | `204`. Removes it (and asks the relay to forget the phone). |
| `POST /api/phone/push/activity` | a paired phone, for itself | `204`. A Live Activity's push token for one of the caller's own chat runs. Someone else's run: `404`. |
| `GET`, `PUT /api/phone/push/relay` | an admin in a browser session | The push relay's address (a setting of the whole install). Not in the contract: it is the desktop's own settings route. |
| `GET /api/rings/{ring_id}` | any sign-in, own rings only | `{id, agent_id, bot_name, status, seconds_left}`; status is `ringing`, `answered`, `declined` or `expired`. Never the reason for the call. |
| `POST /api/auth/login` | (changed) | Wrong tries are now limited; see "Sign-in try limit". |

Every other route takes the phone's token unchanged: `Authorization: Bearer kph_...` in place of the session cookie.

### Custom tabs on the phone

The list and page use the canonical mounted slug and verify the mounted fingerprint against current source and approval.
Approving a replacement leaves it unavailable on the phone until Kairos mounts that exact version. `has_view` is true
only when the approved source includes the tab's view file. Unknown tabs and tabs outside the caller's account use the same
page response before off or approval status is disclosed.

`/static/**` is public. `/tab-files/<slug>/view.js` and `view.css` require a sign-in and an approved, enabled tab.
The legacy `/custom-views/<slug>.js` also requires an active mounted legacy tab and applies the same account gate as its
routes. Legacy tabs belong to the first admin's account unless the mounted module declares `TAB_PER_ACCOUNT = True`.
The phone page's Content Security Policy blocks frames, form submissions, base URLs and embedded objects.

For each tab-owned request (D2), the iPhone scheme handler must match the normalized path and HTTP method against the
selected tab's `routes` and set `X-Kairos-Phone-Tab` to that tab's slug itself when forwarding the phone token. It must
discard page-supplied authorization and scope headers. A route descriptor applies only to its stated method. Treat path
parameters as single segments unless the router declares a path converter that spans segments. Kairos omits method and
template pairs that can overlap core or sibling routes and checks the actual first full router match on every scoped call.
Requests for another owner, ambiguous matches and paths requiring slash normalization return `404` before any endpoint runs.

Disable automatic redirect following. Before forwarding credentials again, check the redirect against the same origin,
tab, normalized path and the method that will actually be sent, then attach the same scope header on the new request.
Kairos checks redirect destinations and strips disallowed redirects by returning `404`. Scoped redirects accept
root-relative or same-origin absolute destinations. `303` switches to GET except for HEAD, `307` and `308` preserve the
method, and `301` and `302` are allowed for GET and HEAD only. Apply the scheme handler's separate allowlist to
`/static/**`, the selected tab's assets and the chat-session routes. Keep redirect checks on those requests too.

## Address list

`addresses` (in `pair/start`, `pair/claim` and `session`; Cloudflare plan unit U8) lists every way to reach this Kairos
that is up right now, best first. A client tries them in order, keeps the list for when it is offline, and replaces it
with the newest one it reads.

```json
"addresses": [
  {"kind": "cloudflare", "url": "https://example.kairos-agents.com"},
  {"kind": "tailscale",  "url": "https://pc.example.ts.net:8422"}
]
```

- `kind` is `home`, `cloudflare` or `tailscale`; `url` is an https origin with no path. A client ignores a kind it does
  not know. `home` (unit U9, the same-network shortcut) is reserved: it goes first and will also carry `fingerprint`,
  the SHA-256 of its own certificate in hex. Nothing announces it yet.
- Only an address that is up is listed: `cloudflare` while the Kairos address is on, not revoked, and cloudflared is
  connected; `tailscale` while its listener runs. `[]` means nothing reaches this Kairos from outside. The list is built
  in `core/phone_addresses.py`; the routes keep their access class (`core/route_access.py`).
- `identity` is `{install, public_key}`: the SHA-256 fingerprint (hex) and the base64url Ed25519 public key of this
  install, the key `GET /api/phone/identity` signs with. A client keeps it from pairing; before it sends a token to an
  address it has not used before it asks `GET /api/phone/identity?nonce=...` there and checks the signature against it.
- What a client accepts: https only; a `cloudflare` entry only for `<name>.kairos-agents.com` on port 443; a `tailscale`
  entry only if the client already holds that address or read the list through its own signed-in session (never from the
  unauthenticated `pair/claim` answer, except for the address it claimed at).
- The old `address` field stays for apps that do not know the list.

## How a token signs in

`core/middleware.py` `get_current_user()` is the one place every route, stream and websocket asks "who is this".
It now reads a phone token before the session cookie. A valid token answers the account's user name and nothing
else, so everything after it (the account folder, ownership checks, `require_admin`, machine access) is exactly what
a browser session gets. There is no second code path and no stored "is admin" on the token: rights are read from
the account on every request, so demoting an account demotes its phones at that moment.

`AccountContextMiddleware` (the outermost layer) answers a request that carries a phone token itself in two cases,
before any route runs: `401 {"detail": "authentication required"}` when the token is unknown or removed, on every
`/api` path; and `403` when a valid token is aimed at a desktop-only route (below).

Streams and websockets opened with a token are registered with the same guard that ends a browser session's
connections (`_SessionGuard`), under `phone:<device id>`. Unpairing sets it at once (a websocket closes with code
4401, a stream ends); every connection is also re-checked every 15 seconds.

## Security decisions

Each is the stricter of the choices that were open.

1. **Only a hash is kept.** The token is `kph_` plus 256 random bits. `data/phone_devices.json` holds its SHA-256,
   never the token. Guessing is not a practical attack at that size, so wrong tokens are not counted (a count would
   let anyone lock a phone's address out).
2. **A token is bound to the user name and the account's folder id.** A deleted account's token never opens a later
   account that reuses the name.
3. **Header only.** The token is read from `Authorization` alone. Never a query string (addresses reach logs and
   history), never a cookie, never another header.
4. **A token is judged alone.** A request that shows a phone token is never also judged by a cookie beside it. A
   dead token with a live cookie is `401`, not that cookie's account.
5. **Accounts must be on.** With accounts off a token opens nothing and no code can be made.
6. **Codes live in memory only**, one per account, six digits, ten minutes, single use. A restart cancels them.
7. **Wrong codes, per address.** Five wrong codes from one address inside ten minutes: `429`, and that address is refused
   (even with the right code, even for a new code) until its ten minutes are over. Other people's waiting codes are not
   touched (security review M6, 2026-12-12). IPv6 is counted by /64.
8. **Wrong codes, per pairing.** Every pairing is its own transaction with a high-entropy id (`pairing_id`). The phone of
   build 32 sends only a code, so a wrong try cannot be pinned on one pairing: it counts against each waiting pairing, but
   only for the network it came from (at most five per network). A pairing that has seen thirty wrong tries from all networks
   together is cancelled, so it faces at most thirty guesses in a million. An outsider can no longer cancel a person's
   pairing from one address; it takes thirty guesses spread over at least six networks. A QR code carrying `pairing_id`
   and the code would need the phone's support and is not built.
9. **A wrongly shaped code is a wrong try**, not a validation error that costs nothing. Spaces typed with the code
   are dropped first (the settings page shows it as "482 913").
10. **Codes are compared in constant time**, against every waiting code, with no early exit.
11. **Desktop-only routes.** A phone token never opens: `POST /api/phone/pair/start`, `/api/phone/push/relay`, all
    of `/api/auth/*` except `GET /api/auth/status`, all of `/api/remote/*`, `/api/system/backup/*`,
    `/api/system/wipe` and `/api/system/wipe-kinds`, all of `/api/browse/passwords*` (the saved website passwords:
    list, add, edit, import, unlock and the plain-text reveal) and all of `/api/forge/sessions/{id}/terminals*` (a
    shell with the account's rights). The reason for the first is that a stolen token must not be able
    to pair a second phone that survives the first being removed. The rest mint or manage sign-ins (passwords,
    two-step codes, users, the switcher), open or close the door itself, export or erase the whole install, or
    would hand a lost phone the computer rather than the account. One switch is judged in its own route:
    `PUT /api/forge/terminal/settings` answers a phone `403` for `enabled: true` and still lets it turn the
    terminal over Remote Access off. The
    list is `DESKTOP_ONLY` in `core/phone_devices.py`; `get_current_user()` enforces it too, so a route is refused
    even where the middleware is not mounted. On top of that list, a device opens only what a positive list names
    (security review M2): the routes `core/route_access.py` classes public or remote-account, plus `DEVICE_ALSO`, the
    machine-side screens the app shows (Forge, computer view, models, hooks and the like), method by method. An
    desktop-only route that is not listed, an account-security route and an internal one answer `403`. A device of an admin account passes
    `require_admin` only on `DEVICE_ADMIN`, not on every admin route.
    A standing approval (`POST /api/permissions/{id}/answer` with an "always", "in this chat", saved-command or team
    choice) from a device is sent twice: the first answer is `428` with `{detail, code: "confirm_required", confirm}`, the
    same answer sent again with `confirm` goes through, and the audit records it as made from a device. "Allow once" and
    "Deny" are answered at once as before. Tokens end after ninety days unused (using one keeps it alive) and
    `POST /api/phone/token/rotate` swaps a token without ending the old one for a week.
12. **What ends a token.** Unpairing it (from the phone or the desktop), a password change, an admin's password
    reset, a reset by emailed code, and deleting the account. The last four end every phone of the account. A
    password change is the moment to assume a sign-in was exposed, and browser sessions already end there.
13. **At most ten phones per account.**
14. **Requests from another site.** `pair/start`, removing a phone from a browser and setting the relay address
    refuse a request whose `Origin` or `Sec-Fetch-Site` says another site (the cookie is `SameSite=Lax` already).
15. **Nothing is logged.** No code path logs a token, a code, an Apple token or the relay secret, and tests check
    it. As a net under that, `core/logs.py` masks anything shaped like `kph_...` in every log line.
16. **Names a phone gives itself are cleaned** (control characters out, bounded) before they are stored or shown.
17. **Unknown user names cost a password check.** `verify_password` used to answer at once for a name that does not
    exist, which told a caller which names do. It now spends the same bcrypt check.
18. **Members.** Any signed-in account may pair its own phone through the routes. The settings section sits on the
    Remote Access page, which only admins see, so today a member has no screen to do it from. That is a gap in the
    UI, not a restriction in the routes; moving the section is a design decision left open.
19. **`pair/start` shows the remote address to whoever is signed in**, admin or not. They need it to pair, and they
    are already signed in to this Kairos.

## Sign-in try limit

`POST /api/auth/login` counts failures only, over ten minutes, in memory:

- five wrong tries from one address (IPv6 by /64), whatever names it tried;
- ten wrong tries for one user name from every address together. This second count never locks out this computer
  itself (loopback), so someone on the network cannot keep the owner out of their own desktop. Loopback is still
  held to the per-address count.

A locked caller gets `429` with `Retry-After` before the password is looked at, so a locked try can never be the
right guess and adds to neither count. A wrong two-step code counts. A missing one does not: the sign-in page
sends the password alone first and shows the code field on that answer. A wrong recovery code (`recovery_code`, sent in
place of `totp_code`; host feature `two_step_signin`) counts as a wrong two-step code, here, at `/api/phone/desktop/sign-in`
and at `/api/auth/reauth` with `purpose: "pairing"`, the confirmation that pairing asks for. It is looked at only after the
right password, and is spent once. A confirmation made with one opens `/api/phone/pair/start` and nothing else, and the code
that makes pairs an iPhone only: a Mac claiming it gets `403`. A right sign-in clears nothing, so holding
one valid account buys no guesses at another. A restart clears the counts.

Not changed here: session cookies are still not marked `Secure`, and the "current password" checks on
`/api/auth/password` and `/api/auth/account/switch-pin` (which need a live session) are not limited.

## Home at a glance

`usage`: each connected plan's fullest window, `{provider, percent, resets_at}`; a plan with no reading is left
out. `next_event`: the soonest event that has not ended, within fourteen days, from the same sources as the
Calendar page (local events, due notes, tab hooks, Google for admins), with a six-second limit so a slow Google
answer cannot stall a widget. `needs_you`: the Bots inbox's needs-you rows plus model chats stopped on a permission
prompt. `running`: the caller's chats with a turn in progress. A part that cannot be read is left empty (`[]`,
`null`, `0`) and logged; the read never fails as a whole.

## Push

The desktop holds no Apple key and never talks to Apple. A paired phone's registration is a row in the same
`devices` table and outbox Web Push uses (`core/mobile_activity.py`), so every notification kind, the preferences,
expiry, coalescing and every check at send time (still paired, the chat is the owner's, the ring is still ringing,
the permission is still waiting) apply to it unchanged. Only the last hop differs: `services/mobile_notifications.py`
posts to the Kairos push relay (`phone_push.relay_url`).

- **Which relay.** `phone_push_relay_url` is an admin's own address, `"off"`, or unset. Unset is the relay Kairos runs
  (`phone_push.DEFAULT_RELAY`) while the host feature `phone_push_default` is on, and no relay while it is off. A saved
  address that would not pass the check is off, never the default. `GET /api/phone/push/relay` (admins) answers `url`
  (the admin's own, or `""`), and with the feature on also `mode` (`default`, `own`, `off`) and `default_available`;
  `PUT` takes `mode` and `url` (without `mode`: an address is `own`, an empty one is `off`). With the feature on, each
  phone in `GET /api/phone/devices` has `notifications`: `on`, `off`, `not_allowed` (no push token sent yet) or
  `refused` (the relay did not take its token). `KAIROS_DEFAULT_PUSH_RELAY` replaces the default for one process.
- **No relay: nothing is queued for a phone and nothing is sent**, including the "forget this phone" calls.
- **Registration with the relay is lazy.** `push/register` only stores the tokens here. The first time a push is
  due, the desktop calls `POST /v1/installs` and keeps the `install_id` and the `secret`; the secret is encrypted
  with the install key (`core/secret_storage.py`), never logged, never returned by any route. New tokens are sent
  with a signed `PUT` before the next push. Unpairing, `DELETE push/register` and a `410` queue a signed `DELETE`,
  retried with backoff for up to a week, and only sent to the relay address currently in settings.
- **Signing** is the relay's: `X-Kairos-Timestamp` and `X-Kairos-Signature` = HMAC-SHA256 over
  `"<ts>\n<METHOD>\n<path>\n<sha256hex(body)>"`, keyed with the hex text of `sha256(secret)`.
- **The relay address** must be `https://host[:port]` with no path, sign-in, query or fragment (plain `http` only
  for this computer itself). Redirects are never followed and proxy settings are not used.
- **What the relay is told:** the phone's tokens once, then per alert its kind, who it is from (the bot's name, or
  the model's name as the model picker shows it for a model chat, such as "Opus 5.5", else "Kairos"), the chat's title
  unless the phone is set to Private, a `kairos-agents://` link and opaque
  ids (session, request, turn). Never a message, a file name or the reason for a call. The relay turns these into the
  notification (relay `README.md` in `kairos-ios`): the name is the title, a fixed line says what kind ("Wants your
  approval", "Your reply is ready") and never repeats the name, the chat's title is the subtitle.
- **Privacy level.** The phone sends its notice level as `detail` with `push/register`, and registers again when the
  person changes it. With `hideTitles` (Private) the desktop leaves the chat's title out of every relay call, checked
  when the push is queued and again when it is sent (`phone_push.hides_titles`). An older phone that sends no level
  is treated as `generic`. "Show a preview" is not offered on the phone: the relay never reads message text.
- **Quieter replies.** A "reply ready" push to a phone goes only when the turn ran 30 seconds or longer, or a
  paired phone started it (`mobile_activity.QUIET_REPLY_SECONDS`, `from_phone` on the turn). A short turn started at
  the desktop finished while the person was there. Model chats have no presence or focus signal here, hence the
  timer; bot chats follow the same rule (a turn a bot starts from the phone counts as a desktop one, since it goes
  through the Bots admission door). Approvals, questions, failures, bot pushes and rings always go. Browsers (Web
  Push) are not affected.

| Desktop kind | Relay push (`notice`, and the old `what` kept for an older relay) |
|---|---|
| chat reply ready (`completed`) | alert `replyReady` (`message`) |
| chat needs a permission (`permission`) | alert `approval` (`approval`) |
| chat asks a question (`permission`, kind question) | alert `question` (`needs_you`) |
| chat failed (`failed`) | alert `workFailed` (`needs_you`) |
| bot needs you, or needs a sign-in (`bot_needs_you`) | alert `question` (`needs_you`) |
| a bot's failure with no chat run behind it, or a step nobody could be asked about (`failed`) | alert `workFailed` (`needs_you`), opens the bot, no run to try again |
| bot results (`bot_results`) | alert `workDone` (`done`) |
| a bot rings (`bot_call`) | `ring` with `ring_id`, `expires_at`, `who`; once, not the browser's three |
| a ring ended (`bot_call_end`) | nothing yet (see below); the phone asks `GET /api/rings/{id}` |
| a chat run changes state | `activity` `update` or `end` to that Live Activity's own token |

One finished turn is one notification. A bot's turn in its chat answers the person, so its chat run sends the
"reply ready" (or "could not finish") push and the bot's own result for that turn sends nothing
(`mobile_activity.enqueue_bot` with the turn's id); `bot_results` is for work the bot ran on its own. An `end` is
silent and carries a `dismissal_date`: five minutes for done or stopped, thirty for failed (`phone_push.ACTIVITY_DISMISS_SECONDS`).

`who` is the bot's name (looked up in the owner's own account) or "Kairos". A bot's push goes only to phones of the
account the bot belongs to.

### Built to the phone's native contract

The phone's side is `docs/coverage/native.md` in `kairos-ios` ("Push payload"). `core/phone_push.py` `message_for()`
builds each push in full to that contract, then keeps only the fields the relay accepts (`RELAY_KINDS`,
`RELAY_FIELDS`). When the relay learns a field or a kind, it is added to those two constants and nothing else changes.

- **Live Activity content state** is the phone's `KairosActivityAttributes.ContentState`, every key it decodes:
  `{"phase", "step", "detail", "stage", "helpers", "startedAt", "muted"}`. Phase: running is `running`, waiting on a
  permission is `waiting`, completed is `done`, failed is `failed`, stopped or interrupted is `stopped`. `step` is
  one of five fixed phrases ("Working", "Waiting for you", "Done", "Couldn't finish", "Stopped"); `detail` is empty,
  `helpers` is empty, there is no `progress`: those would be the chat's own words. `startedAt` is seconds since
  2001-01-01, which is how ActivityKit reads a date. Updates go out on a change of phase, not per step or per word.
- **Which activities.** The desktop follows chat turns (the phone's `reply` kind). `push/activity` takes the
  phone's kind names (`reply`, `task`, `team`, `render`, `forge`, `call`, and `chat_run` from the contract's example)
  for an `activity_id` that is one of the caller's own chat turns; any other id answers `404`. Task, team, render,
  forge and call activities have nothing on the desktop that pushes their state yet.
- **Push-to-start.** The phone sends its push-to-start token as activity `push-to-start`, kind `start`. It is stored
  with the phone and not used: the desktop sends no `start` push. Open decisions: when a turn is long enough to start
  one, and what title and link may go to the relay in the activity's attributes.
- **The end of a ring** is built as a background push, `{"kind": "ring_end", "ring_id", "outcome"}`, never a call
  (VoIP) push, because every call push must show an incoming call. The relay has no background push, so `ring_end`
  is not in `RELAY_KINDS`: nothing is queued or sent for a phone today. The relay request shape is the desktop's
  proposal; the Apple payload the phone reads is `{"kind": "bot_call_end", "ring_id", "outcome"}` with outcome
  `answered`, `declined` or `missed`.
- **Alerts.** For each alert the desktop sends what the phone reads (`native_alert()`): `notice`, the phone's kind
  (`replyReady`, `workFailed`, `approval`, `question`, `workDone`; the relay makes the category `kairos.<notice>`,
  which gives Allow, Deny and Reply, and the interruption level), the link a tap opens (`kairos-agents://chat/<id>`,
  `bot/<id>`, and `approval/<request>?bot=<id>` for a bot's approval or question; a model chat's opens the chat),
  `thread_id` (`bot-<id>` or `chat-<id>`, so one chat's notifications group), `request_id` for Allow, Deny and
  Reply, `activity_id` and `activity_kind` for Try again, and `title`. A ring sent as an alert (no VoIP token) stays
  the old "Kip needs you".
- **Rings.** The phone reads `ring_id`, `agent_id`, `bot_name`, `expires_at`. The desktop builds all four; the relay
  takes `ring_id`, `expires_at` and `who`.

Relay answers: `200` sent; `401` forget the install and register again on the retry; `409`, `422` and other `4xx`
dropped; `410` drops the phone's push registration (for an activity push, only that activity's token); `429`, `5xx`
and no answer retry with backoff, at most five times.

## Header changes typed in words (2026-11-30)

`POST /api/chat/live` reads a plain message such as "switch to supervised", "use Opus" or "set permission mode to
auto" before any model (`services/chat_text_controls.py`). The phone needs nothing new to see such a change:

- the send answers `{turn_id, text_control}` (the phone's `ChatStartDTO` reads `turn_id` and ignores the rest);
- the live stream carries the usual `started`, a `chunk` with the line ("Permission set to Supervised."), an
  `update` with `textControl`, then an `update` with status `done`. The phone reads the chat again when a turn ends,
  and `GET /api/sessions/{id}` then has the new `permission_mode`, `model_endpoint_id` and `model_override`, and the
  line as a display-only assistant message (`kind: "text_control"`, with the change itself in `text_control`);
- no push is sent for it.

Security review rules (2026-11-30), which the phone must follow to use the rest:

- **Raising never happens in words.** "set permission mode to auto" answers a line whose `text_control` has
  `confirm: "auto"` and `changed: false`; the mode stays. Casual words ("set it to auto", "use auto", "go auto")
  are ordinary messages. To raise, the person presses a button, which is the header's own route:
  `POST /api/sessions/{id}/permission-mode {"mode": "auto"}` (admins only, as in the header). Lowering in words
  applies at once.
- **A typed answer names the card on screen.** While a turn runs and an approval waits, "yes" or "no" answers it only
  when the send carries `approval_id`: the `id` of the approval the phone is showing (`run.request.id`, from the
  live run's `permission`). The server answers that approval only while it is the one waiting.
  - **The card is the one showing when the draft began, not when Send is pressed** (re-review R-H1). The server
    cannot see typing, so this rule is the client's: see step 1 below.
  - While a turn runs, a send with `approval_id` answers `200 {text_control: {kind: "approval", outcome, line}}` and
    never starts a turn. `outcome` is `allow` or `deny` (answered, as Allow once or Reject), `not_an_answer` (not a
    yes or no: keep the words in the box and show `line`), `stale` (the card shown is no longer the one waiting;
    `line` names the one that is, and `waiting_id` is its id), `gone` (nothing waits any more) or `ambiguous` (two
    wait at once).
  - Once the turn has ended, a "yes" or "no" with `approval_id` is `gone` (it is never sent to the model as a new
    prompt); any other words are an ordinary message and answer `{turn_id}` like any send (re-review R-L2). A header
    command (permission or model) is applied as usual and answers `{turn_id, text_control: {kind: "permission" or
    "model", ...}}`: it was applied, not refused (re-review 2 R2-L3).
  - Without `approval_id`, "yes" or "no" gets `409` ("this app did not say which approval it was showing") and any
    other message gets the usual `409` busy. Nothing is approved.
  - Only the chat's owner can answer (`403` otherwise).
- **`origin`** says how the words came: `"typed"` (the default), `"voice"` (dictated and sent without the person
  reviewing it: it may lower the mode or change the model, never raise or answer an approval) or `"script"` (never
  read as a command). While a chat's Open Mic is on, every message counts as voice.
- A resent send (same `request_id` after a lost answer) is the turn it started, never a typed answer; the same
  `request_id` with other words is `409`.

**The iPhone app's change (kairos-ios, not built here):** today `ChatStore.send` queues text while `isBusy`, so it
never answers in words. To answer in words:

1. **Bind the draft when it begins** (re-review R-H1, the same rule as the desktop composer and the terminal). When
   the composer goes from empty to non-empty, record the id of the approval card showing in this chat at that moment,
   if it has been on screen for at least one second, else none. Keep that record until the composer is empty again;
   a send that fails and leaves the text in the box keeps it.
   - **The second counts from when the person can see the card** (re-review 2 R2-L1): the app is in the foreground
     (`scenePhase == .active`) with this chat and its card on screen. A card that arrived while the app was in the
     background, or while another screen covered the chat, starts its second again when the app comes back to the
     foreground with the card showing.
   - **Only typed text begins a bound draft** (re-review 2 R2-M1). Text the app put in the box itself (a queued
     message brought back to edit, a restored draft, a recalled message, the app's own mic filling the box) begins
     an unbound draft: it can never answer a card.
   - **Replacing all of the text begins a fresh draft** (R2-L2): select all, then type or paste. It is bound by the
     same rule as a draft begun in an empty box, so "type your answer again" works without clearing the box first.
     It counts only if none of the old text is left in the box afterwards (re-review 3): an insert that keeps the old
     words, such as a drop or a dictation reported over a stale selection, leaves the draft unbound.
2. **Send or hold** (re-review R-H1). In `ChatStore.send`, while `run?.request` is an approval
   (`kind == .approval`, channel `.permission`) and is showing:
   - if the draft's recorded card is that same `run.request.id` and the text is plain (no staged files), send it now
     instead of queueing: `POST /api/chat/live` with `session_id`, `message`, `approval_id` (the recorded id),
     `origin: "typed"` and a fresh `request_id`;
   - otherwise (the draft began with no card showing, or under a card that has since been replaced) send nothing and
     queue nothing: keep the text in the composer and show one line, "A request is waiting. Answer it with the
     buttons, or type your answer again." The person answers with the buttons, or clears the box or types over it
     and answers again.
   Never fill `approval_id` from whatever card shows when Send is pressed: a "continue" begun before a card appeared,
   or a "yes" written for card A after card B replaced it, would then approve a card nobody read.
3. Decode the answer with `turn_id` optional and an optional `text_control {kind, outcome, line, waiting_id?}`
   (`ChatStartDTO` today requires `turn_id`). `allow` or `deny`: clear the composer; the card clears from the live
   stream (`permission` becomes null). Any answer with a `turn_id` (the turn ended first) was sent: with no
   `text_control` it went out as an ordinary message (R-L2); with a `text_control` of kind `permission` or `model`
   the header command was applied, and its own line arrives on the live stream (R2-L3). Clear the composer and show
   no error. Any other outcome: keep the text in the composer and show `line` as the notice. A `409` keeps the text
   and shows its `detail`.
4. Dictated text the person did not review before it was sent must go with `origin: "voice"`.
5. A line whose `text_control.confirm == "auto"` gets a "Switch to Full access" button that posts
   `POST /api/sessions/{id}/permission-mode {"mode": "auto"}` (re-review R-L1):
   - only on a line that arrived on the live stream while the chat was open, never on one read back from
     `GET /api/sessions/{id}` (a reload, a reopened chat, another device catching up);
   - only for `text_control.confirm_seconds` (600, ten minutes) counted from when the line arrived on this phone,
     not from any timestamp, so a wrong clock cannot stretch it;
   - only while the chat's `permission_mode` is still the line's `previous`.
   When the offer ends, replace the button with "Offer ended. Use the permission control."

Tests: `scripts/test_text_controls.py`, `scripts/test_text_controls_phone.py`.

## Phone Chats (2.4.0, 2026-12-19)

The reads and one link the redesigned iPhone Chats screens need (`kairos-ios` branch `claude/ios-chats-build`).
`routes/phone_chats_routes.py`; tests `scripts/test_phone_chats_routes.py`. Every route is the signed-in account's own
(owner from the session or the phone's token, never from the request), answers `Cache-Control: no-store`, is
`REMOTE_ACCOUNT` in `core/route_access.py`, and answers `404` while its host feature (in `server.features`) is off.
Another account's chat: `404`. Times are Unix seconds.

| Route | Feature | Answer |
|---|---|---|
| `GET /api/chat-bot/bots` | `chat_bot` | Admins only (`403` otherwise). A paired device gets `{bots: [{id, name, color, avatar, avatar_image, mascot, mascot_expression}]}`, a picture's fields only where set; the job, model and state are in `GET /api/agents`. Send `Content-Type: application/json`. A device may also read `GET /api/chat-bot/bots/{id}/chats` (the chats the bot answers in) and `GET /api/chat-bot/chats/{id}/access?bot_id=` (what it can reach there), read only, since 2026-12-24; an older desktop answers `403`. Changing a bot's access stays closed to a device. |
| `POST /api/chat/live` with `replace_from` | `chat_bot` (`replace_from: true` in `GET /api/chat-bot/chats/{id}`) | The number of the chat's newest question: it and its reply are replaced by this turn in one request. `409` when the chat has changed or a reply is running; refused for any reason, the old reply is still there. Once accepted, the question is saved in its place at once, so a Stop or an error before the reply begins leaves the question, as with any message. Not for a bot's own conversation. |
| `GET /api/sessions/{id}/workspace/summary` | `phone_chats_reads` | `{folder, kind, branch, files_changed, folders}`. `folder` is the display name only (the folder's own name, `Vault`, `Generated files`), never the path; `kind` is `folder`, `vault`, `generated` and so on; `files_changed` counts the files this chat changed in every root; `folders` how many roots. `workspace/roots` (with paths) stays desktop only. |
| `GET /api/sessions/{id}/workspace/website` | `phone_chats_reads` | Admins only (`403` otherwise, as on the desktop). `{running, ready, desktop, app_name, started_at, exit_code, preview}`. `preview` is the path to open (`/api/sessions/{id}/workspace/website/preview/`) while the site is up, is not a desktop app and `phone_website_preview` is on; `null` otherwise. Never the computer's own address. Start, restart and stop stay desktop only. |
| `GET /api/sessions/{id}/workspace/website/preview/{path}` | `phone_website_preview` | The site's answer for `/{path}?{query}`, fetched from `127.0.0.1` on the port Kairos started it on. GET only (`405` otherwise); a paired phone's token only (`403` for a browser session); `409` while the site is not up; `413` over 25 MB; `502` when it does not answer. Passes only `content-type`, `content-language`, `last-modified`, `etag` and `location` (a redirect to the site's own address is rewritten into the preview path); never its cookies or CORS headers. Always `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads` (no `allow-same-origin`): the site runs as an opaque origin and never as Kairos. The phone loads it through a custom URL scheme handler that adds its `Authorization` header to every subresource request and maps the scheme's root to the preview path (absolute paths such as `/assets/app.js` then resolve inside the preview). |
| `POST /api/mcp-connectors/{id}/reconnect` | `phone_connector_reconnect` | `{connector: {id, name, account_label}, signed_in, sign_in_url}` for one of the account's own OAuth connector accounts: the link adding it makes (`_added()` in `routes/connectors_page_routes.py`). `signed_in: true` and no link when its stored sign-in still works. Not OAuth: `400`. Unknown or another account's: `404`. Recorded in the permissions audit trail. Every other write under `/api/mcp-connectors` stays desktop only. |
| `GET /api/chat/suggestions` | `phone_chats_reads` | `{suggestions: [{kind, text, at, session_id or event_id}]}`, at most three, no model asked: the person's next timed calendar event in the coming day (`kind: calendar`, "Get ready for ..."), then the chats they worked in this week, newest first (`kind: chat`, "Pick up ..."). Untitled chats, Forge chats and empty chats are left out. May be fewer than three. |
| `GET /api/sessions/{id}/context/compact-estimate` | `phone_chats_reads` | `{available, estimated, percent_now, percent_after, used_tokens, tokens_after, capacity_tokens, can_compact}`; `{available: false}` while the chat has no measured occupancy. An estimate: the measured tokens, less what compacting folds and the summary it replaces (characters over four), plus a summary of a tenth of that (2,000 to 24,000 characters). `can_compact: false` (and `percent_after` = `percent_now`) when there is not enough new conversation to fold. |
| `GET /api/sessions/{id}/limit` | `phone_chats_reads` | `{limited, endpoint_id, name, resets_at, switch_to: [{endpoint_id, name, kind, model, same_kind, near_limit, shared}]}`. `limited` when the chat's model connection is blocked or its last reply failed on a usage limit. `resets_at`: when the blocked window resets, else the soonest window reset, else `null`. `switch_to`: up to four of the account's other connections that are not blocked, another sign-in of the same kind first, then those not near their limit. Readings are the usage rings' cached ones. Switching is the existing model change. |
| `GET /api/sessions/{id}/phone/library` | `phone_chat_files` | `{files: [{id, name, origin, url, size, exists, at}], images: [{id, url, at}], drafts: [{id, title, type, updated, url, versions}]}`, each list at most 200. Read only and the chat owner's only (another account's chat: `404`; the same check the workspace reads make). It names things and gives the address of the route that already opens each, and serves nothing itself: a file opens through `url` (`/chat-files/...` or a generated link), an image through `/api/chat/images/{session}/{id}`, a draft (a document or app made in the chat) through `/makes/{id}`, so every open keeps its own authorization. `REMOTE_ACCOUNT`. |
| `GET /api/home/words` | `phone_chats_reads` | `{headings, placeholders, greetings: [{from_hour, text}]}`. A heading `{greeting}` is replaced by the `text` of the last entry whose `from_hour` is at or before the phone's local hour. The list lives in `core/home_words.py`; the desktop's copy is `static/js/homeWords.js`, and the suite fails when the two differ. |

**Step times** (`step_times`): live `tool_step` packets carry `started_at` (`ended_at: null` on `phase: started`) and
`started_at` and `ended_at` on `phase: finished`; a saved reply's `work.steps[]` carry `started_at` and `ended_at`
(`null` for a call that never finished). Off: neither field.

Known gap: the reconnect link's return address is the desktop's own (`http://127.0.0.1:.../api/integrations/oauth/callback`,
desktop only), the same as when the link is made on the computer. Opened in Safari on the phone, the provider's sign-in
works but its last step cannot reach the desktop, so the phone should say "Finish on your computer" or open it there.
Finishing on the phone needs a return address through the paired address, a separate security decision.

**What a connected app returned** (`chat_app_results`, on; an app's own page: `chat_app_pages`, off): a reply carries `app_results`,
the live feed `app_result` and `app_result_saved`, and `/api/app-results/...` has the rest, for a phone's token as for the
desktop page. The record, packets, routes and what a page may do: `specs/connector-results.md`. A file opens at
`/api/chat/artifacts/content` like any chat file. An app's page has not been tried on an iPhone. With `connector_paid_calls` (on) a
permission request for a paid call also has `app`, `makes`, `price`, `files` and `from_page`, with the choices "once" and "reject" only;
show the price, or "price unknown" when `price.amount` is null. A phone that does not know these fields shows the card as before: its
description says the same in words.

## Where the desktop differs from PHONE-API.md

1. **Desktop-only routes** (decision 11). The contract says a token has "the same rights as that account's browser
   session, on every `/api` route". It does, except those routes, which answer `403`.
2. **`401` comes from the middleware on every `/api` path**, including ones that need no sign-in (`/api/health`),
   when the request carries an unknown or removed phone token. `pair/claim` is the one exception.
3. **A locked-out address stays locked for its ten minutes** even after a new code is made. The contract's message
   ("Make a new code on your desktop") stays as written; it is true for the per-code limit, and for the per-address
   limit the person also has to wait. `429` carries `Retry-After`.
4. **`next_event.starts_at` is a date (`YYYY-MM-DD`) when `all_day` is true**, and a UTC time otherwise.
5. **`GET /api/phone/session` answers a browser session too**, with `device_id: null`.
6. **`locale` is stored and not used.** The relay writes the sentence and has no locale.
7. **`push/activity` takes more kinds than the contract's example**: the phone's own (`reply`, `task`, `team`,
   `render`, `forge`, `call`), `chat_run`, and `start` with the id `push-to-start`. Except for `push-to-start`,
   `activity_id` must be a chat turn's id (`turnId` on the live stream) for a run the caller owns, else `404`.
8. **`server.version` is the full version string**, for example `2.3.0-beta.4`.

## Where the relay carries less than the phone asks for

The phone's contract (`native.md`) and the relay were written apart. These are the places they do not meet. Each is
a change to the relay or the phone, not to the desktop, which already builds the missing fields.

1. **Alerts are carried in full since 2026-11-12** (relay `notice`): a tap opens the exact chat or approval, the
   buttons show, approvals and questions are time sensitive, and a chat's notifications group. A relay older than
   that ignores the new fields and sends the old generic line, so nothing breaks while it is redeployed.
2. **Only five of the phone's kinds.** The phone has eleven more (team, posted, spend, calendar, usage and so on).
   The desktop has no source yet for them. A test push still goes out as the old `message`.
3. **The call screen gets no bot id and the wrong key for the name.** The relay's call payload is
   `{kind, ring_id, expires_at, caller}`. The phone reads `agent_id` and `bot_name`, so it shows "A bot" and treats
   the caller as Kip.
4. **The end of a ring cannot be pushed.** The relay has no background push. Until it has, a phone's call screen
   for a ring answered elsewhere ends when the phone asks `GET /api/rings/{id}` or the ring's own time runs out.
5. **A ring needs a VoIP token.** A phone that registered none gets a `needs_you` alert instead of a call.
6. **Live Activity details.** The phone's content state has a step in the work's own words, a detail line, progress
   and helper chips. The desktop sends fixed words and leaves the rest empty, on purpose (the relay's own rule is "a
   phase name, a percentage"). Whether the person may opt in to more is a product decision; nothing reads the phone's
   "Show a preview" setting on the desktop.
7. **Push-to-start is not used** (see above), and the relay's `start` adds its own alert text, "<who> is working".
8. The relay accepts no locale, so alert text is English.
9. The relay limits 30 pushes a minute per phone. The desktop sends well under that, but does not count for itself.
10. `POST /v1/installs` is open and limited to 10 an hour per address; a desktop that keeps getting `401` would
    re-register on each retry. The desktop retries a push at most five times, so this is bounded.
11. The install id is part of the request address, so it appears in `httpx`'s request log lines. It is an
    identifier, not a secret: requests still need the signature.

## Restart to update from the iPhone (host feature `phone_update_restart`, off; also needs `remote_update`)

A device token is refused by `/api/update/status` and `/api/update/restart`, and it has no browser session for `/api/auth/reauth`
to tie a proof to. So the iPhone app has its own address, for an admin account's paired iPhone only (not a Mac's or another
desktop's token). `features.phone_update_restart` in the server's description says whether it is there.

- `GET /api/phone/update` answers `{enabled: true, current, ready, requested, busy, two_step}`. `ready` is the downloaded version
  or `null`; `requested` a restart already asked for, or `null`; `busy` a list of plain phrases; `two_step` whether to ask for a code.
- `POST /api/phone/update` takes `{version, password, totp_code?}`: `version` is the `ready` value the person saw, `password` the
  account's own, `totp_code` when `two_step` is true. It answers `{ok: true, version}`; Kairos then closes, updates and opens again.
- `403` with a sentence: a wrong password or code (the answer never says which), or not an admin's iPhone. `404`: off. `409` with a
  sentence: nothing downloaded, the version changed, or work is going on; no try is spent. `422`: the password is missing.
  `429` with `Retry-After`: too many wrong tries, counted together with the browser's `/api/auth/reauth`.

The password is asked every time and is not kept. The app must not store it, and must send it only in the body.

## The connector card on the iPhone (host feature `connector_grants_on_phone`, on; also needs `connector_grants_from_chat`)

A chat message `{type: "connector_grant", connector_grant: {batch_id, ...}}` is a card that gives tasks or bots connectors.
`/api/connector-grants` is refused to every device token, so the iPhone app has its own address, for the paired iPhone of the
account the card belongs to (not a Mac's or another desktop's token, not a browser session).
`features.connector_grants_on_phone` in the server's description says whether it is there. The app must draw the whole card
(every row, its level and its notes) before it offers Allow.

- `GET /api/phone/connector-grants/{batch_id}` answers `{id, state, items, answered_on?, undone_on?}`; `state` is `preview`,
  `applied`, `undone` or `cancelled`; an item is `{kind, name, added, before, level?, notes?, result?}`. `answered_on` and
  `undone_on` are words that follow the state: "Applied" + "on Ana's phone".
- `POST .../{batch_id}/apply` is sent twice, as every approval that lasts (see "A standing approval" above): the first answer
  is `428` with `{detail, code: "confirm_required", confirm}` and nothing is allowed yet; the same call with the body
  `{"confirm": "<that code>"}` allows it and answers the record. A code is for one card and one phone, works once and lasts 90
  seconds; a wrong or late one gets `428` with a new code. The app sends the second call only for the person's own press of Allow.
- `POST .../{batch_id}/cancel` and `/undo` take no body, go through at once and answer the same record.
- `403`: not a paired iPhone. `404`: off, or not this account's card. `409` with a sentence: answered already; read it again.

## Not verified

- No real phone has paired, signed in, held a stream or a call. The Swift side has not been run against this.
- No real relay and no Apple delivery: the sender is tested against a local stand-in written from the relay's
  README (same routes, same signature check, the same refusals), not against the deployed Worker.
- The Live Activity content state was written from the phone's Swift source by reading it; no phone has decoded one.
- The settings section was looked at once, in the offline website demo with made-up answers for its routes (remote
  access on and off, a code showing, two phones listed). It has not been used against a real backend in the app window,
  and the Electron checks `test_changed.py` picks for the settings files (boot, g7, g8, a14-settings, app-shell,
  bots-connections, bots-onboarding, g1, mascot) were not run. Run them before this merges.
- The other sign-in routes were not given try limits: `/api/auth/reset-password` allows five guesses per emailed code
  and a new code every minute, and that is unchanged.
- Tailscale's real listener: the try limits were tested with addresses the test client supplies, not over the tailnet.
- No Cloudflare Tunnel exists yet. Behind any proxy every caller would share the proxy's address, and the
  per-address limits would need the proxy's forwarded address, trusted only from that proxy.
