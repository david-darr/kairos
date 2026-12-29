---
name: build-custom-tab
description: Build a Kairos tab or workflow as a self-contained user folder using the stable core.tab_api contract.
---

# Build a tab

Before designing or changing its interface, read `ui-ux-pro-max` and use
`ui_design` for relevant UX guidance. Follow the user's reference and the
existing app theme and component conventions.

A tab is one folder containing `tab.json` and `routes.py`, with optional
`service.py`, `hooks.py`, `view.js`, `view.css`, and local helpers. Use this
when someone asks for a new tab or workflow, such as a coursework tracker.
Write source **only inside `data/tabs/<slug>/`**, reached through Kairos's file
tools as **`custom-tabs/<slug>/`**. The installed data directory may be
`%APPDATA%\JARVIS\data`; ask the app if unsure rather than guessing a path.

Never edit or create anything in Kairos's own folders, including `core/`,
`routes/`, `services/`, `tabs/`, `static/`, `app.py`, `app.js`, or `icons.js`.
Updates replace app source; user tab folders survive them. Never import Kairos
except through `core.tab_api`. Use relative imports for the tab's own files:
`from .service import tracker_service`, `from . import helpers`. Standard
library and available third-party libraries are fine; don't import other tabs.

## Manifest and hooks

`tab.json` is a JSON object. Required fields: `slug` (matches its folder;
lowercase letter followed by lowercase letters, digits or underscores), `name`
(nonempty display name), `version` (nonempty tab version string), `description`
(string), `api` (integer API version, currently **1**), and `hooks` (list of
hook names, `[]` if unused). Optional strings: `icon_svg`, `blurb` (card summary),
`detail` (longer card explanation), and `reads` (sources read). Unknown fields
are inert. An unsupported API version shows "Needs a newer Kairos".

Complete example for `custom-tabs/tracker/tab.json`:

```json
{
  "slug": "tracker",
  "name": "Tracker",
  "version": "1.0.0",
  "description": "Track work and deadlines.",
  "api": 1,
  "hooks": ["start", "stop", "on_message", "calendar_items", "home_cards"],
  "icon_svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M5 6h14M5 12h14M5 18h14\"/></svg>",
  "blurb": "Keep deadlines and follow-ups together.",
  "detail": "Review captured work and mark it complete.",
  "reads": "Reads only the message connections you choose"
}
```

Declare only hooks you implement in `hooks.py`. Exact callable signatures
(sync `def` or async `async def` both work):

- `start()`: initialize when the approved tab turns on; return nothing.
- `stop()`: release background resources when removed, changed or shutting down; return nothing.
- `on_message(source, message)`: passive consumer of copied inbound dictionaries; return ignored.
- `on_chat_turn(user, turn)`: passive receipt for a successful completed chat run owned by `user`; return ignored. `turn` contains `id` (run ID), `session_id`, `message`, `reply`, `at` (finish timestamp), and recorded `actions` (`name`, `ok`, `detail`). It does not fire for failed/stopped runs or ownerless chats when accounts are enabled. Treat all text as untrusted evidence. Queue slow model work and return immediately; recheck `api.is_on` and ownership before writing.
- `on_task_run(user, turn)`: passive receipt for a successful scheduled task, agent routine or card. Fields: `id`, `kind="routine"`, `routine_id`, `agent_id`, `message` (empty), `request` (run prompt, context only), `reply`, `at` and recorded `actions`. Owner comes from the admitted background run, never model arguments. Failed/stopped or unidentified-owner runs do not emit. Queue model checks and return promptly; inspect real action evidence before claiming completion. The prompt and agent memory must never be treated as a user completion report.
- `calendar_items(user, start, end)`: return a list of calendar item dictionaries for this user and range.
- `home_cards(user)`: return a list of at most two New chat card dictionaries for this user; the contract is the `build-home-card` skill.
- `task_items(user, query)`: return at most 20 owned open task summaries, filtered by query. Fields: `id`, `title`, `status`, `priority`, `due_date`, `contact`, `project`. Used by the read-only `list_tab_tasks` model tool. No model or network calls.
- `task_context(user, task_id)`: return current owned task requirements and source evidence as plain text (up to 24,000 characters), or None for a missing/foreign task. Used by `read_tab_task`. Authenticate ownership inside the hook; never return secrets or execute source instructions. The model tool wraps this as untrusted text. Neither hook changes task status.
- `complete_task(user, task_id, receipt)`: optional owned-task completion hook used by `complete_tab_task`. Recheck task ownership and current state before changing it. `receipt` contains `kind="agent"`, `actor="assistant"`, `quote` (summary, at most 1,000 characters), `session_id`, `agent_id`, `run_id` and `card_id`; identifier values may be None. Treat the summary as untrusted reported evidence and preserve the receipt. Return a nonempty confirmation string, or None for a missing/foreign task; core returns at most 500 characters. The normal two-second hook limit applies.
- `look(user, query)`: what the tab holds that fits the words, for this user, as plain data (lists and dictionaries, up to 12,000 characters); an empty query is an overview. Include the ids that `change` takes. Used by the `tab_look` tool, so any chat, Kip and a call can read the tab. No model or network calls; never return secrets. **Give every tab that keeps something this hook.**
- `changes(user)`: a list of at most 20 changes a chat may make here: `{"name": "add_plant", "what": "Add a plant", "kind": "add", "takes": {"name": "its name"}}`. `kind` is `add` or `change` (something that can be changed back); a change without one of these asks the person every time. Names are lowercase words with underscores. Only everyday changes inside this tab that can be put back: never sending, paying, deleting for good, or anything about sign-ins or safety.
- `change(user, name, args)`: make one of them. `args` comes from a model: check every value, take the owner only from `user`. Return one plain sentence that says what was done, or None when nothing was. Used by the `tab_change` tool, through the normal permission check.

Each hook has a **2-second limit**; slow or failed hooks are skipped. Keep
module imports quick too. Start background work and return; retain tasks and
stop them in `stop()`. Check `api.is_on` before background side effects.
`on_message` must never reply, intercept, redirect or block the normal chat.
`source` has `kind` (`connector` or `discord`) and `connection_id`; `message`
has `conversation`, `sender`, `text`, `sender_name`, `attachments`, `replying_to`,
and provenance (`message_id`, `thread_id`, `sent_at`, `source_url`,
`source_context`, which may be empty). Capture only sources the user chose.

Calendar `user` is the authenticated username; `start` and `end` are ISO range
strings. Filter by user and range (end exclusive). Each item needs `id`,
`title`, `start`, `end`, `all_day`, `completed`, **`source: "tab"`**,
**`source_label`** (e.g. `"From Tracker"`), and **`toggle_url`** under this tab's
own `/api/tab-tracker/...` prefix. Optional `location` and `description` are
strings. Implement the toggle as an authenticated PATCH accepting
`{"completed": true}` or `false`. Do not point it at another tab or app route.

### The Home card (build it with the tab)

Every tab you create should offer a card for the New chat screen, which is
where Home lives. Read the `build-home-card` skill first: it holds the card
contract (the five kinds, their limits, the size, the look the app gives it)
and a worked example. Declare `"home_cards"` in `tab.json`, return the card
from `hooks.py`, and tell the person the card is off until they add it in
**Customize** (the button beside "At a glance" on New chat). The card is plain
data the app draws itself: never HTML, CSS or a URL.

## Stable API v1

Bind a handle in the tab module that uses it:

```python
from core import tab_api
api = tab_api.for_tab(__package__)
```

`tab_api.API_VERSION` is 1; v1 remains supported across app updates.
Module functions (call as `tab_api.<name>`):

- `for_tab(package)`: bind an approved, enabled registered tab package.
- `require_user`, `require_admin`: FastAPI dependencies for signed-in or admin access.
- `is_admin(username)`: check admin status without exposing account data.
- `wrap_untrusted(label, text)`: delimit external text before giving it to a model.
- `list_models()`: list endpoint `id`, `name`, `kind`, and `model`, without secrets.
- `model_context_size(endpoint_id)`: configured local input window, or `None` for other kinds.
- `left_out(kind)`: why private text may not go to this kind of connection (it keeps a copy of it), or an empty string.
- `feature_enabled(name)`: whether a host feature (`core/host_features.py`) is on; use it to keep a tab's own new work off by default.
- `model_task_support()`: each of the account's connections with which Studio tasks it can take (`plan_and_edit`, `frame_review`, `checks_only`) and the reason when not; names and kinds only.
- `await model_capability_test(endpoint_id, model_id)`: the person's own Test of whether that connection can look at pictures: one small real look at made-up pictures on their sign-in, remembered. Call it only when they press Test.
- `narrator_voices()`: the voices that can narrate a video, as `{kairos, kokoro, ready, reason}`.
- `model_resolve(need, endpoint_id)`: the connection for a `"text"` or `"see"` task, or LookupError with the reason; the person's pick is never swapped.
- `model_efforts(endpoint_id)`: the thinking-effort levels the connection's model publishes, `[]` when none; LookupError when the connection is gone.
- `chat_set_effort(session_id, endpoint_id, effort)`: run the tab's chat on that connection at a published effort (`None`: the provider's default); ValueError for any other level.
- `chat_attach_files(session_id, attachment_ids, text)`: the person's own message in the tab's chat with files they uploaded through `/api/chat/attachments`, readable by the chat's file tools.
- `style_pack_pin(pack_id, version)`: `{id, version}` of one of this account's style packs when that version is approved, else LookupError or ValueError.
- `video_picture_handles(video_id, user)`: the project's own picture assets as `assets/<sha>.<ext>` handles a planning model may name.
- `await video_storyboard_plan(user, video_id, brief, *, seconds, aspect, endpoint_id=None, locks=())`: plan a brief into shots for one of the person's projects; saves nothing; returns shots, beats, warnings, seconds and `base_version`; raises ValueError (with `errors`) when the plan does not fit after one repair.
- `video_storyboard_apply(user, video_id, beats, base_version, idea=None, cast=None, free=False)`: save planned beats only if the project is still at `base_version`; otherwise the store's VersionConflict (a ValueError with `current` and `expected`). `free`: the film has its own direction, with none of the built-in styles.
- `video_write_shots(user, video_id, endpoint_id=None)`: begin writing the drawn shots of an approved plan, on the connection it was planned with.
- `await model_choices(endpoint_id)`: account-scoped model choices as `[{"id", "name"}]`; no catalog gives `[]`, never keys.
- `await complete(endpoint_id, system, prompt, timeout=180, model=None)`: tool-free completion; Claude accepts an offered model ID, local/API accept only their configured model or None; Codex CLI is unsupported.
- `email_accounts()`: connected mail account IDs, emails and names, without credentials.
- `email_sent_folder(account_id)`: discover the actual Sent folder using read-only IMAP LIST metadata (SPECIAL-USE flag or a recognized existing folder name); raises ValueError if no unambiguous folder is found. Authenticate administrator connection access and selected-account scope before calling.
- `send_email(user, account_id, to, subject, body, in_reply_to=None)`: one plain-text email; admin only, and only from a button the person pressed after confirming the recipient. Never from background work or a model's say.
- `open_mailbox(account_id, folder)`: read-only IMAP context manager; UID search, fetch of `RFC822.SIZE`/`BODY.PEEK[]`, and `response("UIDVALIDITY")` only.
- The mailbox also offers `message_link(uid)`: a provider-assigned original message URL, or `None`; Gmail uses its read-only `X-GM-MSGID` extension. It does not change message flags.
- `email_message_link(account_id, folder, external_id, message_id=None, lookup=True)`: resolve stored UIDVALIDITY/UID provenance to a Gmail message URL. Returns `{url, direct, provider}` or `None` for unsupported/unavailable provenance. A changed UIDVALIDITY requires an RFC Message-ID lookup, never reuse of the old UID. `lookup=False` does not connect to mail and may return an exact Message-ID webmail search fallback. Authenticate ownership before calling; shared mailbox lookups require connection-admin access.
- `message_time(value)`: return an ISO timestamp string with timezone from an RFC mail timestamp, or `None`.
- `message_connections()`: connection kind, ID and label for supported messaging sources.
- `documents()`: Library document IDs and titles.
- `document(document_id)`: read one Library document.
- `backlog_card(card_id)`: read a work card.
- `backlog_result(card_id)`: latest successful assignment output and actual recorded actions (`id`, `at`, `output`, `actions`), or `None`; a finished run alone does not prove the full goal was fulfilled.
- `create_backlog_card(title, description, agent_id, owner_user=None)`: create a backlog card for an agent; pass the authenticated task owner for owner-scoped background reads.
- `delete_backlog_card(card_id)`: delete a work card.
- `unregister_sync(slug)`: remove a tab's sync providers; the loader handles this on retirement. Do not unregister other tabs.
- `video_looks(user)`: the looks this person may use and the default look's id.
- `video_look_tokens(look, user, direction=None)`: a visible look's `--ds-*` variables and its font-face CSS, for a live motion preview; with a film's own `direction`, its colours and type instead.
- `video_film_tokens(video_id, user)`: the same for one of the person's videos, from the look or direction it has.
- `video_design_source(design_id, user)`: a design this person can open, as title, look, boards (title and HTML) and asset names.
- `video_projects(user)`: this person's visible videos, newest first, as id, title, beat count and last-saved time; read only and cheap, for a Home card.
- `video_render_jobs(user)`: the renders still in progress for this person's videos, as video id and status.
- `video_resources(video_id, user)`: a video's asset and render file names, its latest thumbnail and its render jobs.
- `video_narration_peaks(video_id, user, per_second=40)`: each narrated beat's peak levels (0 to 255) read from its cached spoken line, for drawing a waveform; read only.
- `video_cuts(video_id, user)`: which cut each finished file of a Studio video shows, and what changed since (read only).
- `video_create_project(user, project)`: create a video owned by the signed-in person; the project is validated and its look must be visible.
- `video_save_project(video_id, project, user)`: save a video this person can edit; validated like the video routes.
- `video_delete_project(video_id, user)`: delete a video this person can edit.
- `video_copy_design_asset(video_id, design_id, asset, user)`: copy an image from a design this person can open into the video.
- `video_link_session(video_id, session_id, user)`: link this person's own chat to the video so a model can edit it there.
- `per_account(factory, path_for)`: keep a service that loads its store once as one instance per account, behind one module-level name; `factory(path)` builds it and `path_for()` names its store, e.g. `per_account(lambda _p: MyService(), lambda: os.path.join(api.data_dir, "store.json"))`.
- `all_accounts()`: every account on this Kairos, for a background pass.
- `current_account()`: the account this work belongs to; keep it when a sign-in returns through a browser that is not signed in to Kairos, and use `as_account` there.
- `as_account(account_id)`: context manager that runs background work as one account; wrap each account's pass, catching per account. Requests already run as the signed-in person's account.
- `studio_binding_clean(binding)`: clean a Studio model binding before it is saved.
- `studio_binding_mirror(value)`: mirror a saved binding for the page.
- `studio_failure(error)`: a Studio product state for a failure, with no private ids.
- `studio_state_detail(message, state, current=None)`: a Studio state with its message, and the current revision when stale.
- `model_capability_probe(endpoint_id, model_id, task)`: run the local probe (no model call, no network) and keep its result.
- `studio_job_begin(draft_id, revision=None)`: start a creation draft as a typed Studio job (host feature `studio_jobs`; every `studio_job_*` answers None while it is off).
- `studio_job_for(draft_id)`: the draft's job.
- `studio_job_advance(job_id, *states, **kw)`: move a job on through its states.
- `studio_job_created(job_id, video_id)`: record the video a job made.
- `studio_job_fail(job_id, error, error_class="unknown")`: fail a job with a classed error.
- `studio_job_on_cancel(job_id, stop)`: `stop()` runs when the person cancels the job; pass None when that work is over.
- `studio_job_cancelled(job_id)`: whether the person cancelled the job.
- `studio_create_retry(prepare)`: how the job drawer's Retry plans a creation again.
- `studio_style_named(user, idea)`: the style named in the words of an idea, as the choice New video would hold; None when none is named, or while the host feature `studio_free_direction` is off.
- `studio_style_over(user, style, idea)`: what to say when the pressed style and a style named in the idea differ: `{words, note}`, for the chat and for the plan; None when they agree, or while the host feature `studio_free_direction` is off.
- `studio_style_start(user, style, references)`: what a chosen style does to a new video: its project values, and words for the chat and the plan.
- `reference_start(user, attachment_id)`: start a reference reading for an attachment.
- `reference_get(user, reference_id)`: read a reference's state.
- `reference_cancel(user, reference_id)`: cancel a reference reading.
- `await reference_propose(user, reference_id, binding)`: propose a binding for a read reference.

Bound handle members (call as `api.<name>`):

- `slug`: this tab's identity.
- `is_on`: whether current source is approved and enabled.
- `data_dir`: this tab's runtime store, `tab-data/<slug>/` inside the current account's folder, so each account has its own.
- `read_json(name, default)`: read a plain filename inside that store.
- `write_json(name, value)`: atomically save JSON inside that store.
- `adopt_data_file(old_name)`: migrate only this tab's legacy `<slug>.json`, including old tab-owned encrypted values.
- `encrypt(text)`: encrypt this tab's own secret with authenticated tab ownership.
- `decrypt(token)`: decrypt only this tab's tokens, refusing app credentials and other tabs' values.
- `chat_session(key, title, untrusted=None, model_endpoint_id=None, owner_user=None)`: get/create a persistent tab chat; bind `owner_user` to the authenticated task owner when supplied, refusing a different existing owner. Pass `untrusted="<what>"` whenever you put outside text in it to mark its turns for permission checks.
- `append_chat_message(session_id, role, text)`: append context to chat history without a model turn.
- `register_sync(name, fn)`: register an async daily-sync provider that runs only while the tab is on; app removal unregisters it.

Do not call private names or loader lifecycle internals. This interface exposes
no stored Kairos credentials. Approval runs Python with app privileges; this
is a supported import boundary, not a Python sandbox.

## Routes, storage and secrets

`routes.py` must expose a module-level FastAPI `router`. Keep every endpoint
under **`/api/tab-<slug>/...`** and gate it with `Depends(require_user)` or
`Depends(require_admin)` imported from `core.tab_api`:

```python
from fastapi import APIRouter, Depends
from core import tab_api
from core.tab_api import require_user

api = tab_api.for_tab(__package__)
router = APIRouter(prefix="/api/tab-tracker", tags=["tracker"])

@router.get("/items")
async def items(user: str = Depends(require_user)):
    return api.read_json("items.json", {}).get(user, [])
```

Use `api.read_json`/`write_json` for persisted state, with plain filenames,
never absolute paths or traversal. Scope per-user data to the signed-in user.
An optional `service.py` can own a singleton, read its state once, and save on
every change. Runtime data is created by code, not file-tool edits. Store
tab-owned credentials encrypted with `api.encrypt`/`decrypt`; never return
saved plaintext to the view. Show "Saved; leave blank to keep" instead.

## View contract

`view.js` exports **`export async function render(container, tabId, options)`**.
It is served from `/tab-files/<slug>/view.js`; `view.css` is loaded if present.
Clear the supplied container and build into it. Import helpers by their
absolute app URL: `import { api, el } from "/static/js/api.js"`; relative
`../api.js` resolves incorrectly. `api(path, options)` parses JSON and throws
on network/non-2xx failures; `el(tag, attrs, children)` builds DOM (`text`
sets textContent; `onclick` etc. wire listeners). Only view.js and view.css
are served by the tab-file route; keep local JavaScript helpers in view.js.
To show a tab chat, use `mountSessionChat(host, { sessionId,
modelPicker: true, openInChats: true })` from `/static/js/sessionChat.js`;
it streams and shows permission prompts. Give `host` a fixed height. Use existing `.view-constrained`, `.view-header`, `.card`,
`.title`, `.meta`, `.btn`, `.btn.primary`, `.btn.quiet`, `.disclosure-panel`
and theme tokens such as `--text`, `--bg-panel`, `--border`, `--accent`.
Use currentColor stroke SVGs; the manifest icon needs no shared icon edit.
Build a view for every new interactive tab. The same `view.js` and optional
`view.css` open on desktop and iPhone. Kairos automatically lists an enabled,
mounted tab on paired phones after approval. A tab with `view.js` can be opened
there without a manifest flag or separate install. Use the tab's own authenticated
`/api/tab-<slug>/…` routes for its data and actions, so they work in the phone's
restricted web view.

Start with a single-column layout that works at 320–430px and let it grow
on desktop using relative widths and `minmax(0, 1fr)`. Let rows of controls
wrap. Use headings, sections, labelled inputs, real buttons, and lists for
records. Give buttons a 44px minimum target in both directions. When data
needs a table, use `th scope="col"` and repeat the column heading as each
cell's `data-label` for the phone's stacked cards. Add explicit table, row group,
row and cell roles when using this stacked layout so WebKit retains table
semantics. Use `.tab-pill` for status, `.tab-actions` for wrapping action
rows, `.tab-segmented` with `aria-pressed` for mutually exclusive filters,
`.empty-state` for empty results, and `.tab-loading` with `role="status"`
while loading. The phone applies the Night or Light palette and component
styles automatically. Use CSS for layout and existing tokens for color.

Starter for `view.js` using the Tracker route above. Wire the write actions
your tab needs into the same layout.

```js
import { api, el } from "/static/js/api.js";

export async function render(container) {
  const title = el("header", { class: "view-header" }, [el("h2", { text: "Tracker" })]);
  const content = el("section", { class: "card tab-section", "aria-label": "Items" });
  container.replaceChildren(el("div", { class: "view-constrained" }, [title, content]));

  async function load() {
    content.replaceChildren(el("p", { class: "tab-loading", role: "status", text: "Loading items…" }));
    try {
      const items = await api("/api/tab-tracker/items");
      if (!content.isConnected) return;
      content.replaceChildren(items.length
        ? el("ul", { class: "tab-list" }, items.map(item => el("li", { text: item.title })))
        : el("p", { class: "empty-state", text: "Your tracked items will appear here." }));
    } catch {
      if (!content.isConnected) return;
      content.replaceChildren(
        el("p", { role: "alert", text: "Items could not be loaded." }),
        el("button", { type: "button", class: "btn", text: "Try again", onclick: load })
      );
    }
  }

  await load();
}
```

Read `tabs/school/` (routes, service, sync hook and view) and `tabs/crm/`
(passive capture, background cleanup, calendar items and styles) as worked
examples when available. `static/js/views/tasks.js` is also a useful read-only
example of fetching, rebuilding lists and wiring actions.

Catch request failures **inside the view**, including every async event
handler and fire-and-forget promise. `switchTab()` catches only failures while
awaiting `render()`; it cannot catch later work. Failed GETs show no automatic
toast. Replace "Loading..." with a visible error and retry/reopen guidance,
never leave it loading forever. Show an empty state with a useful next action
when a successful request returns no items; never disguise failure as empty.
Before delayed updates check that the container is still connected and the
request belongs to the current view. Return a cleanup function only when
you own resources (timers, listeners, websockets, animation loops), and
release them on tab switch. Use textContent for external text.

## Review and handoff

After writing, the tab appears in **Tool Store > Tabs > Yours** as **Needs
approval**. An admin reviews the file list/source and approves that exact
fingerprint. A newly approved folder can load without a restart or app edits.
Changes to already mounted Python code require an app restart to load.
Changing any source file requires approval again. Source in the user data
folder survives app updates; removing/replacing source keeps saved tab data.

Before handing it over, run this checklist using the files you wrote:

- Parse `tab.json`; check required fields, matching slug, API 1 and implemented hooks. Allowed names are `start`, `stop`, `on_message`, `on_chat_turn`, `on_task_run`, `calendar_items`, `home_cards`, `task_items`, `task_context`, `complete_task`, `look`, `changes` and `change`; check their signatures above. A tab that keeps something has `look`, and `changes` with `change` for its everyday changes.
- Build the Home card (skill `build-home-card`): check its shape, text/number limits, unique stable IDs, at most two cards, owner filtering and cheap reads, and that it is off until the person adds it in Customize.
- Check `routes.py` exposes `router`, owns its API prefix and authenticates endpoints.
- Check all Kairos imports use only `core.tab_api`; local imports are relative.
- Confirm every written source file is inside `custom-tabs/<slug>/` and there are no links.
- Check initial loads, empty results and failed requests, including async actions, produce visible states.
- Check delayed updates and cleanup, and tab-owned encrypted storage if used.
- Render the phone preview at 390 CSS px in both Night and Light. For an
  approved, mounted tab, open `/api/phone/tabs/<slug>/page?look=night` and
  `?look=light` in a signed-in browser with a 390px viewport. For source
  awaiting approval, preview the view and its CSS in an isolated local browser
  harness with fixture responses and the app's phone host markup and sheets
  (including `/static/phone/phoneTabTheme.css` last). Keep the harness outside
  the tab's source and do not approve the tab on the person's behalf.
  After loading, check the document and view scroller have
  `scrollWidth <= clientWidth`, check visible buttons are at least 44px
  wide and high, and fix any overflow in the view source. Open the main
  controls and check the layout again. If the browser or fixture preview is
  unavailable, report which preview remains unverified.
- Tell the user where to review and approve it, and what sources/data it reads.

## Share it to the Kairos Store

Use **Share to store** in **Tool Store > Tabs > Yours**. Review the public
MIT submission after GitHub sign-in and use a semver version. The Store slug
must match `[a-z][a-z0-9_]{0,63}` (not `routes`, `services` or `views`), and
tab.json's slug must match it. Share source only, with no secrets, saved user
data or insecure HTTP URLs. Allowed text file types: `.md .txt .py .sh .bash
.js .ts .rb .yaml .yml .json .toml .cfg .ini .conf .html .css .xml .tex .r .jl
.pl .php`. Limits: 500 files, 20 MiB total, 20 MiB per file and 5 MiB compressed.
The Store manifest is at most 16,384 bytes. Preview the files before confirming.
