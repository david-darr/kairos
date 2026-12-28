# What a connected app returns, kept in the chat

A connected app (an MCP server) returns more than words: pictures, video, sound, files, links, structured data, and sometimes
a page of its own (the public MCP Apps extension, version 2026-01-26). Kairos keeps that as one record on the reply, the same
for every kind of model. Four host features:

- `chat_app_results` (on): the records and their files.
- `chat_app_pages` (off): an app's own page. It does nothing without the first.
- `connector_paid_calls` (on): the question before a call that is paid for, with the app's own price; the retry guard; files that leave.
- `higgsfield_connector` (on): Higgsfield as an ordinary connector instead of a provider behind `creative_tools`.

The model reads what it always read. The records are for the person.

| File | Part |
| --- | --- |
| `core/app_results.py` | the record, its place on the reply, its private side, the sweep |
| `core/app_media.py` | fetching and keeping a file |
| `core/app_views.py` | an app's page: reading, policy, its calls |
| `core/claude_app_results.py` | the same record from Claude Code's own calls |
| `core/mcp_client.py`, `core/mcp_bridge.py` | the untouched result and its progress, for every other model |
| `routes/app_result_routes.py` | the routes below |
| `core/app_spend.py` | what is paid for, the app's price and balance, the question, the retry guard |
| `core/app_uploads.py` | the tool `send_file_to_app`: a file of the chat to an address the app gave |
| `core/creative_move.py` | Higgsfield carried over to an ordinary connector |
| `static/js/appFrame.js`, `static/js/appShell.js` | the host side of a page in the browser |
| `addon_packages/_creative/runtime/creative_tools.py` | Higgsfield's results, with their job |

## The record

Saved on an assistant's reply as `app_results: [record, ...]`, beside `connectors` (chips) and `work` (steps). A turn's running
state has the same list as `appResults`.

```
{ "v": 1,
  "id": "ar_<32 hex>",               the same live, saved and copied
  "tool": "mcp__Made_up__make",
  "at": 1798256985.77,               the start of its step: the same `at` as its chip
  "app": {"product", "name", "mark", "color", "icon"?, "account", "kind"},
  "action": "Generated image",
  "state": "running" | "done" | "failed" | "stopped" | "uncertain",
  "progress": null | {"value", "total" | null, "message"},
  "text": "...",                     at most 2,000 characters
  "media": [{"key", "id", "kind": "image" | "video" | "audio" | "file", "name", "mime", "size",
             "state": "fetching" | "ready" | "refused" | "failed",
             "reason"?: "too_large" | "wrong_type" | "private_address" | "unreachable" | "expired",
             "url"?: "/chat-files/<id>", "width"?, "height"?}],
  "links": [{"title", "url", "host"}],
  "data": {...} | null, "data_size": 812,
  "view": null | {"state": "ready" | "unavailable", "border": true | false | null, "domains": [...], "can_call"},
  "job": null | {"id", "state": "pending" | "completed" | "failed" | "uncertain"},
  "cost": null | {"amount", "unit", "balance"?},
  "makes"?: true,                    its name says it makes something: give it its line before there is a file
  "expects"?: {"count"?, "kind"?: "picture" | "video" | "sound" | "3d", "ratio"?},
  "about"?: "ar_...",                an earlier record of this turn whose job this call asked after
  "asked"?: {"what", "words", "price": null | {"amount", "unit"}, "url"},   a paid call: what the person said yes to
  "looked"?: "none" | "cannot",      `uncertain` only: the person pressed Check, and the app does not show the call, or cannot be asked about it
  "answer"?: "went" | "not",         `uncertain` only: what the person saw in the app
  "undo"?: true,                     the answer can still be taken back: nothing like it was asked for since
  "left_out"?: 3,                    files that came but were over the limits below
  "need"?: "sign_in" | "connect", "connector"?: "<integration id>",
  "dropped"?: true,                  live only: nothing went out, the line can go; never saved
  "notes"?: [{"text", "at", "by"?: "app"}] }
```

- Every string is the app's own: set it as text, never as markup. An unknown field or value is not an error.
- `uncertain`: the call went out and no answer came. It may have happened, and may have cost something. Never offer to repeat it. Also for
  a call that its server calls a read when the person was asked about its price; with the app's own error that one has `failed`.
  First there is Check and nothing else. With `asked`, and only once Check has set `looked`, the person can look in the app (`asked.url`, Kairos's own address for it, "" when it knows none) and say what became of it
  (`POST .../answer`). `price` null: it was not known. After "not" the same request is an ordinary question again; after "went" the next
  question says that it was paid for already. `state` stays `uncertain`: a later `POST .../check` can still bring the files.
- `key` names a media entry from the first packet on; `id` is empty until the file is kept.
- `width` and `height`: a ready picture's, mp4's or mov's own size as it is shown, so its place can be held before it loads. Absent when
  its headers do not say, for a webm, and on records from before.
- `url` is always Kairos's own and only on a ready file. It opens at `/api/chat/artifacts/content?session_id=&url=`.
- `links` are not fetched. One opens only on a press. Show `host`, the real one as the network reads it, never the title alone. Only
  http and https; one with a name and password in it, or with characters that turn the reading direction, is dropped.
- `cost` is only what the app itself said, never worked out by Kairos or a model.
- `expects` comes only from the call's arguments, and for `kind` the tool's name: enough for empty frames of the right shape.
- `view.still: true`: there is a picture of the page for an old chat (`GET .../still`).
- `job.state` is what the job was when the call ended. A job the person marked as checked is told by the creative jobs list.
- A connection's own key and a bot's held secrets are replaced by `[hidden]` wherever they stand.
- Kept as chat files: they are listed as generated files, go with a copy of the chat and into a backup, and are deleted when the
  last chat that names them is gone for good. The private side (the whole result, its `_meta`, the page) is a hidden chat file
  that is never listed or served as one.

Limits: 60 records a turn, 12 files and 20 links a record, 40 files and 800 MB a reply, 32 KB of data in a record and 256 KB a reply (above it `data` is null
and `/data` has the whole), 8 MB and 200,000 values for the private side. Files: pictures 25 MB, sound 60 MB, video 400 MB, others 50 MB.

One call is one record: when Claude Code sends a message again after a retry, or a turn is resumed, the same call id is known. A call
that was running when Kairos closed is `stopped`, or `uncertain` when it was paid for; the paid one is said in its chat at the next
start (`app_spend.after_a_stop`), and nothing is sent again.

Deleted and archived chats: an archived chat keeps its files. In the trash they stay until the trash is emptied or 30 days are over;
then the sweep (every start and daily) takes a file no chat names any more. Files are named by their content, so a copy of the chat
keeps them.

Who sees it: exactly who sees the chat's messages. A chat has no public link (only a make or a design has one). A conversation written
out as a file has one line for each result: the app, what it did, the names of its files. The routes below answer the chat's owner only.
A paired iPhone reads what its owner reads; there is no phone access that may only read. A turn that got a record is marked as
holding outside text just as before, also when only data or a page came.

Not recorded: a helper's calls, a run without a chat, and a reply's later background turns (as with chips).

## Files

Fetched at once, since many addresses expire within minutes, by `core/app_media.py` only:

- https, at most four redirects, each one checked again. `core/net_guard.py` resolves the name once, refuses it if any of its
  addresses is private or this computer's, and connects to a checked one. This holds for every account, the owner too.
- No cookie, token or referrer goes along.
- The type comes from the bytes. A picture, sound or video that is not one is refused; SVG is refused; anything not known to be
  harmless, HTML too, is kept with the ending `.bin`, so nothing of an app's runs when it is opened at its own address.
- A file Claude Code kept in its own folder is copied, never moved or deleted, and only when its real place (links and junctions
  followed) is inside this conversation's folder.
- What is fetched: what the app hands over as a file (a picture, sound, embedded file or `resource_link`), and an address that is
  a whole value in structured data and is a file by its ending or its name (`video_url`). An address inside a sentence only when
  the call was one that makes something. For mail apps only what is handed over: a picture in a message would tell its sender that
  it was read.

## Live packets (`/api/chat/live`)

- `{"type": "app_result", "sessionId", "turnId", "revision", "value": record}`: during the turn, the whole record each time it changes.
- `{"type": "app_result_saved", "sessionId", "runId", "value": record}`: a change after the reply was saved (a long video).

Replace the record with the same `id`.

## Routes

All need the chat's owner; a paired iPhone's token works on them. 404 for another account's chat, an unknown record, and pages
while `chat_app_pages` is off.

| Route | Gives |
| --- | --- |
| `GET /api/app-results/features` | `{"chat_app_results", "chat_app_pages", "connector_paid_calls"}` |
| `GET /api/app-results/{chat}/{record}` | the record now |
| `GET .../data` | `{"data"}`: the whole structured content |
| `GET .../view` | `{"protocol", "sandbox", "frame", "app", "tool", "arguments", "result", "state", "can_call", "unanswered"}` |
| `GET .../frame` | the app's page, with its policy in the header and in the document |
| `POST .../call` `{"name", "arguments", "press"}` | server-sent `data:` lines, below. `press`: the host's number for the press in the page that this call follows, `""` for none |
| `POST .../checked/{digest}` | the person looked at an unanswered call; the same request may be sent again |
| `GET /api/app-results/unanswered` | the account's paid requests without an answer: `{"requests": [{"digest", "server", "tool", "at", "session_id", "record_id", "connection", "asked"}]}` |
| `POST .../answer` | `{"went": true, false or null}`: the person's own press, only for whoever's chat it is (403), only after Check and while it is a question (409); null takes the answer back while the record has `undo` (409); `{"record"}`. Sends nothing |
| `POST /api/app-results/unanswered/{digest}/checked`, `POST .../checked` | the person looked in the app: the same request is asked for without the warning again |
| `POST .../check` | asks the app how it stands, with the app's own status tool and the job's number: `{"record"}`; 409 with words when the app cannot be asked, unless that makes it a question to the person: then the record has `looked`. An error of the app ("try later"), or none within 40 seconds, is no answer: 409, and Check stays; one that says there is no such job counts as "none". After `{"went": false}` it is the look before "Try again": when the app shows the job, the answer goes and what it made comes in; else the record is as it was, and the client sends the person's message. Never the request again |
| `POST .../note` `{"text", "by"?: "app"}` | the person's note under a result, 5 of 1,000 characters: `{"record"}`; 409 with words. With `by` it is what the app's page said for the chat (`ui/message`), 5 more, shown under the app's name. No model and no app reads either |
| `PUT .../still` (a PNG as the body, 2 MB) | a picture of the page as it looks, from Kairos's own window: `{"record"}` |
| `GET .../still` | that picture; also while pages are off |

`GET /api/mcp-connectors/accounts`: an account has `"credits": {"left", "unit"}` once its app's balance tool was asked (before a paid call, or
with `await app_spend.balance(id)` when its row opens: at most once a minute, only a tool that reads, is accepted and is Allowed).

`/call` answers `{"permission": request}` while the person is asked (answered at `POST /api/permissions/{id}/answer`),
`{"permission_closed": id}` when that was answered elsewhere (the question of a page's call is told in that call's own answer and nowhere
else, also while a reply runs and where a bot answers (no card in its conversation, no row in the Inbox, no notice), so it outlives the reply and the next one; it has `from_page: true`, and only then is it the page's press; whoever shows it closes the call when the question has been out of view for 30 seconds, and the page goes
or the chat is changed, and one that runs out goes to no Inbox: then nothing runs), and ends with `{"result": CallToolResult}` or
`{"error": words, "status": n}`: 403 not allowed or refused, 409 the connection is off or the same call is unanswered, 413 too
large, 429 too many, 502 the app cannot be reached, 504 no answer came. The words are for the person.

On the iPhone: number the presses that the page's first script reports, as `appFrame.js` does. Put the `/frame` document in an iframe with the `sandbox` value of `/view` (`srcdoc` works: the document carries its
policy itself), inside a web view with no stored data that refuses every navigation, and bridge as `static/js/appFrame.js` does: ask its
script before every message in either direction. No iPhone screen exists yet and
this was not tried there.

## An app's own page

A tool names it (`_meta.ui.resourceUri`, `ui://...`). Kairos says it can show one when it connects, reads the page once with the
result and keeps it, so an old chat shows what it showed.

- **Frame.** `sandbox="allow-scripts allow-forms"`, never `allow-same-origin`: an origin that is nobody's, with no cookie, token or
  storage of Kairos. The policy allows only the https addresses the page declared, never a private or local one, no frames of
  others, no form that leaves, no WebRTC.
- **It stays where it is.** The frame stands in a small page of Kairos's own (`mountAppFrame`) whose policy lets it go to one address, the
  one Kairos serves this page from. The browser refuses every other before anything is asked of it: a site, a local service, an address that
  never finishes loading, a form, `data:` and `blob:`. Any second load takes the frame down at once and says so (`onGone`).
- **Nothing passes unasked.** Before each message in either direction (a call, a link, words, a size, the result, an answer that comes
  later) the host asks Kairos's own script in the page (`{kairos: 'pulse', ask}`; the answer brings the `ask` back with the key that script
  made for this load). Only the document Kairos served can answer. No answer within 20 seconds (a page may be busy at its start; nothing passes meanwhile), or a page whose first word is not that
  script's: taken down, and nothing passes. While nothing is said it is asked every 5 seconds.
- **Two run at a time** in a window (`LIVE_PAGES`). A third takes the place of the one used longest ago, of one that is not in use first. The
  one that goes is told goodbye (`ui/resource-teardown`), taken down, and `onParked` is called: the screen shows its picture (`.../still`) and
  opens it again on a press. A screen takes a page down itself (`destroy()`) when it is closed or far out of sight.
- **Not in Chrome or Edge** (`pagesRunHere`). There a page's `<link rel="prerender" href=...>` fetches any address, a service of this computer
  too, with that address's cookies, whatever the page's policy says; no repair on our side is known. No page is loaded there, `onParked` comes at
  once, and the screen shows the picture. The desktop app does not follow such a link, not even from a page of its own without any policy (tried in a hidden and a
  visible window, 2026-12-26), and what it does fetch ahead (`prefetch`, speculation rules) the policy refuses (`scripts/app-page-checks.cjs`). Safari and
  Firefox do not know the link; no page was tried there.
- **What it may ask.** `ui/initialize`, `ping`, `tools/call`, `ui/open-link`, `ui/message`, a size, and "inline" as its only display mode.
  `resources/read` and `ui/update-model-context` are refused.
- **Its words are never the person's.** `ui/message` is only offered to the person as the app's text; nothing sends it.
  A link opens after a press in Kairos, and is asked about only after one in the page.
- **Only a press leads to a question.** A call that would ask the person is refused quietly (the page gets an ordinary error, the person
  sees nothing) unless it follows a real press in that page: mouse, touch, Enter or Space, at most 5 seconds ago. Kairos's own first
  script in the page (`_WATCH`) reports presses with a key that the page never sees; the host gives each a number, sends it as
  `press`, and the server takes each number once. One question of a page at a time in a chat; another one meanwhile gets a 409. So a
  page's second acting step after one press (confirm an upload, say) needs a press of its own. Plain reads and the page's own
  ticket need none, but where the person set that very tool to Ask they do. The gate itself holds this too (`may_ask`): without a press
  nothing of a page reaches a card or the Inbox. The same script reports an Escape the page did not use (`onEscape`)
  and answers `host.pulse()` while the page still runs (`onPulse`), before the app hears the question. `onGone`: the page went elsewhere;
  `onMoved`: Kairos itself moved the frame, which begins anew in another window; both take the frame down. `onDead(name)`: a page with
  `can_call: false` tried one of its app's tools.
- **Its calls** reach only the same app, only tools meant for a page (`visibility` holds `app`), only while the app is on for this
  chat (asked again after a question was answered) and the tool is accepted and not Off in Settings > Connectors. An app that is off in the chat and was
  chosen with "@" for one message (`core/turn_apps.py`) counts as on for that message's own records, and for nothing else, until the person sets the chat's
  connectors again (`integrations_set_at` on the chat, kept over a copy and a restore); never where a bot answers. A plain read goes through. Everything else asks every time
  in Kairos's own card, in every mode, Auto and Full access too, once, with the price as below.
- **Live updates.** A page may listen at an address it declared for connections (https or wss). The short-lived ticket for it comes from an
  app-only tool (`opens_a_stream`: only the page may use it, the page declared an address, its name says a token for a stream or a page,
  and nothing of a key, access or sharing). That call does not ask: it changes nothing of the person's. **What such a call returns reaches
  the frame only.** Hooks, the action record, the bots' log and the card get "(the answer went to the app's page only)"; in a page's
  arguments a value named token, ticket, secret or the like is shown as `[hidden]`. No model, log or saved record holds it.
- **What the page finished comes into the chat.** When an allowed call or a status call of the page answers about this record's own job, the
  files it names are kept on the record. A gallery the page browses is not.
- **No repeats.** A call is written down before it goes. If no answer comes, the same request is refused until the person says that
  they checked.
- A tool meant only for pages is not offered to a model.
- A page's call adds nothing to the conversation: no message, no step, nothing for the model.

## What it costs a chat that does not use it

- **The app's tool list** (hundreds of entries) is read once and serves every message, page and price question for ten minutes, 8 lists
  at most in memory. A check of the connector, a call that failed and a new sign-in read it again. A model is told of the app's
  tools only when it searches for them, so an ordinary message is as long as before.
- **An answer is taken as it came.** The library's own check read the whole list again after each call, and threw away an answer that
  did not fit the declared shape, paid for or not.
- **Opening a chat** gives the records only (about 2 KB each). A page, its arguments and the whole data come when a screen asks for them.
- **With a page end** its frame, its timers and its live updates; the host then holds nothing of it. Which pages are alive is the screen's.
- Measured with `scripts/bench_connected_apps.py` (OFF and ON in turn) and, for the window, `scripts/app-page-checks.cjs`.

## Before something is paid for (`connector_paid_calls`)

The same for a model's call through Kairos, Claude Code's own, and a page's. `core/app_spend.py`:

- **One rule for every surface** (`spends`): the gate of a chat, a bot's level, Claude Code's hook, a page's calls, Studio's question and
  the rows in Settings. It has two levels.
- **An app that surely counts credits** (`counts_credits`) is strict as a whole. Sure is: Kairos knows it (`_OWN`); one of its tools is there
  for its credits, its balance or its price estimates (`get_credits`, `balance`, `buy_credits`, `estimate_video_cost`, or a declared
  answer that holds a number of credits); a tool about the account, the use, the prices or the models speaks of credits; a price tool stands
  beside one that makes a picture, a film or a sound; an answer named what a call cost; or the person marked it (`mark`; taking that back
  takes back only their own word, and where `seen_to_count` is true it changes nothing; it is set under More in Settings > Connectors, or on a
  card that the person presses on this computer: `core/connector_use.py` `set_credits`, `save_credit_apps`). Names and words are enough, since
  many servers declare no answer. Once seen it stays (`counts_rule` says by which reading; what an earlier, looser one kept is worked out
  once more). "Your
  account", a quote, a price, a checkout or `git_checkout` are no such evidence. There every call asks, unless it is known to be a look (`known_look`):
  - an app Kairos knows: its tools that look are known by name; or
  - any other: its server marks it read-only and not destructive; its name begins with list, get, show, search, read, find or status; nothing in
    its name or words speaks of making, starting, sending, moving, credits or money; none of its fields makes it do more (a `prompt`, a
    choice such as "generate", a field that says it creates something; `$ref`, `const` and every form of a field are followed, and its title and
    a field for free writing count too, and fields that cannot be read to the end count as doing more); its words are whole and in plain letters. A price or balance tool counts too when it declares its answer as such
    (`outputSchema`) and says nothing else;
  - and in both cases it is exactly what the person accepted, the server's marks included (`pinned_marks`), and its own answer never
    named a cost (`paid_seen`). A connector from before this rule holds no marks yet, so its looks would ask; the regular
    check writes them down with the scheduler's first pass after a start, in the background, as a check by hand would.
  Any doubt asks. What an app says of itself ("free", "no charge") only ever makes this stricter. No list, or an app nobody knows: it asks.
- **In every other app each tool is judged by itself** (`_costs_something`): any word about cost in its name, its words or its fields makes
  that tool ask each time, and no other: cost, fee, charge, billed, metered, premium, paid, credits, buying, an amount of money, "counts against your quota",
  "uses 40 tokens", "billing applies", "not free", "one of your 10 monthly generations". What a tool that surely only reads says of prices is what it finds, so a flight search
  does not ask for that: there only words that say that the call itself costs count ("uses 2 credits", "$0.40 per search"). An app's search that says "may consume up to 10
  credits" therefore asks each time, and the rest of that app does not: what spends credits asks. A tool that is no
  such read and whose words stand in another writing than the Latin one asks, since this rule cannot say that they speak of no cost. Where any
  tool of an app speaks of cost, one that makes a picture, a film or a sound asks as well. For all others the connector's own modes stand.
  Three things make no app strict in an app without a tool that makes a picture, a film or a sound: the credits of a film or a course ("cast and crew"),
  the balance of an account beside a tool that writes into somebody's books (`create_invoice`, `categorize_transaction`; not `scan_invoice` or
  `download_invoice`, which a paid app has as well), and a sum of money in the answer of a tool that writes an expense down. They count all the same
  where the words say what is left, remaining or prepaid; for a film or a course also balance, usage, quota or plan; and `track_credits` follows
  credits, it is no song.
- **Supabase, Vercel and Figma** cost something in a few tools and are everyday looks and changes otherwise. Those few are named (`_FEW`: a new project or
  branch; buying credits or a domain, a sandbox, the AI gateway; making pictures, a Weave run), the rest is judged tool by tool. A tool there that
  makes a picture, a film or a sound and is not named yet asks. They are known by their address's host, so a project or team in the address changes nothing, and by the names claude.ai gives them.
- **Atlassian's searches run without asking** (David, 2026-12-26), although `search` says that it may use up to 10 Rovo Credits: `search`, `searchConfluence`,
  `searchConfluenceUsingCql` and `searchJiraIssuesUsingJql`, only at `mcp.atlassian.com` and under claude.ai's own name for it. Everything else there that speaks of
  credits asks each time (`getGraphContext`), a search nobody named yet as well. A tool that the person set to Ask or Off stays so, "This app costs credits: ask me every
  time" makes `search` ask, and one whose words changed waits to be looked over. Settings > Connectors says it under "Look things up": "Searches may use Rovo Credits
  and run without asking." (`look_uses` on the row, core/connector_use.py).
  Its `executeRead` carries out another operation that the call names, so that name decides: the searches run; `getGraphContext`, and every operation
  whose words in the tool list or in an answer of `discover` spoke of credits, ask; so does a call without a name, with one that cannot be read, or that names another
  `execute` tool. **Any other look it names runs as before: Kairos cannot know what it costs** when neither the list nor `discover` ever said so. `executeWrite` and
  `executeDestructive` go by the ordinary rules for what changes something, and an operation that was said to cost asks through them as well, however its name is spelled
  (a name that cannot be read asks there too, and an operation inside an operation is read down to the last name). What `discover` said is true of the app (`told_costly`, core/app_spend.py): it holds for every
  account of it and outlives an Edit, a sign-out, a new sign-in and a restore (core/restore_access.py). An app of the list is the same one at every
  address of its host, any other at the same address (`told_place`); another address or a new connector begins anew. **The person's own Ask or Off for a tool holds through all three**
  (core/connector_modes.py `named_mode`, whatever the switches of this page say): Off is not run, Ask asks, and once any tool has one, a name that cannot be read asks.
  It is only ever stricter: an Allowed of the named tool opens nothing. An operation is known by its tool's name; one the app files under another name is not found.
  **A bot needs its own access to the named tool as well** (services/bot_grants.py `_named_refusal`), in its chat, a room and a run nobody watches; an operation the app
  does not list goes by the tool that carries it out, unless the bot's selection blocks it by name.
- **What stays open.** An app that never says that something costs, or says it in a language this does not read, cannot be told from a free one. Read, on tools that do something, are
  English and the usual words for cost in German, French, Spanish, Portuguese, Italian, Dutch, Polish, Turkish, Russian, Ukrainian, Arabic, Hindi, Chinese,
  Japanese and Korean; on a tool that only looks fewer words count, since they can be about what it finds. While a tool that makes or sends something in such an app stands on Allowed, every answer of
  `/api/mcp-connectors/{id}/tools` has `notice`: "Kairos can't tell whether this app charges for what it does. Allowed runs it without asking.", with
  `notice_tools`, their names. Once a screen has shown it, it sends `{"notice_shown": true}` to the same address, and it comes no more for that connector.
  On Auto such a tool runs without having been set to Allowed, and nothing is said. Apps on Kairos's own connector list do not get it. A claude.ai connector shows Kairos no fields, so there only names and words count.
- A mark that changes later holds the tool for review like a changed description.
- In such an app renaming, moving or sharing asks each time too, also on Allowed.
- **It asks every time**: not for a saved rule, a tool set to Allowed, Auto or Full access. A bot at Full, or a run nobody watches, leaves
  the question in the Inbox; what the person presses in an app's own page is asked on that page, also at Full (`/call`). A yes there is for that request, that price and those warnings; another price is another question.
- **The price** is the app's own: `quote(config, tool, arguments, item=, allowed=)` gives `{"amount", "unit", "left"}`. It finds the one tool of
  the same server that prices this call and asks it with the same arguments; the person's words go as letters of the same length, since
  they have not said yes yet. By itself Kairos calls only the price and balance tools of its own list, or those `is_price_tool` and
  `is_balance_tool` know, and only on Allowed; without `item` it calls none. Amount null, "price unknown": no such tool, two would do,
  an address or a file in the request, any argument the price tool does not know, or an answer that is not surely the whole (a part, a price for one
  of several, "from", "at least", a most, two different ones). Never a guess, never added up.
  The paid tool itself is never asked for its price: a field of its own such as `get_cost`, declared or only described, may be ignored by
  the server, which would then make the thing before the yes. If a price tool's answer shows that something was started or charged, the
  card says so (`made`), the request stands among the unanswered ones (`"made": true`), that tool counts as paid for, and Kairos never asks
  that connection for a price again (`price_made_something` on the connector).
  A price of 0 is shown when it is surely that, and asked about like any other. Where the app names an exact price beside a rounded one, the higher stands. `used`: what the app says it would use in place of the asked
  values; the price is for those, and the card says so.
- **Shown is what is sent.** After the yes the price is asked again when the question waited longer than a minute; if it moved, the
  person is asked again (three times at most).
- **No repeats.** A request is written down before it leaves (`connector_paid_calls.json`). While it is out the same one is refused. If no
  answer comes, the next one like it asks with the time it was sent and that it may already have been made and paid for. The key is the
  Kairos account, the connector (each account of an app is one), the tool and its arguments; for a tool that carries out another by name
  (`executeRead`) that operation and its own arguments, so the direct call and the named one are the same request here. That is for the warnings
  only: a yes is for the call as it was shown, never for the other form. One guard for every chat, bot, window and
  resumed turn, kept on disk over a restart. A new yes, or the person's "checked", clears it. It is looked at again after the yes: two windows that say yes to the same request send it once. Each one keeps its account and its connection:
  the store is the account's own, so nobody else, an admin included, sees or clears it, and a page's own unanswered call says 403 to them.
- **A stop holds.** The price, the person, a sign-in and a slow connection are waited for. Directly before the request leaves Kairos asks
  whether it is still wanted (`still_wanted`): the turn still runs and is not being stopped, its tool access stands, the kill switch is off.
  If not, nothing is sent and nothing is written down as sent. Claude Code gets no yes after its turn was stopped.
- **Publishing, sharing, deleting, members, secrets and limits** ask by default even when the server calls the tool a read. In an app that
  counts no credits the person's own Allowed stands there.
- **A yes is for the account it was asked for** (`account_of`: the connector's sign-in, key or password). When another one is signed in before
  the request goes out, the person is asked again, with a line that says so; also for a yes kept in the Inbox. The request goes out with the very
  sign-in that was compared. A Claude chat keeps the sign-in it was connected with, so there the request waits for the person's next message.
  An operation that `executeRead` carries out is held to it like any other paid request. A look that runs without asking has no yes, so it goes to
  the account that is signed in when it leaves. **Of claude.ai's own connectors Kairos does not know the account**: their sign-in is Claude's, so
  a change of it is not noticed there, and nothing is guessed.
- **An Off or Ask set while a question waits counts** (`connector_modes.stricter`): each further question reads the tool's mode anew, that of a
  named operation too, and what was turned off meanwhile is not run after the yes, nor anything of an app that was switched off or removed. An Allowed set meanwhile opens nothing.
- **A yes to a card without a price is none to a call that costs.** When it becomes known only while an ordinary question waits (the person marks
  the app, `discover` speaks of a cost), the question with the price comes next and nothing goes out before; also after a yes from the Inbox.
- **A No counts wherever it is given**: the card, typed words, the terminal, the Inbox, a bot's card, the phone, the notch, a call. The refusal is
  called "reject" as in every other request of Kairos.
- **A file of the chat** in a request is named on the card.

The permission request (`/api/chat/live`, the Inbox) then has, besides what it had:

```
"app": {"name", "mark", "color", "icon"?}, "makes": {"what": "1 video, 8 seconds, 16:9, 1080p", "words": the prompt},
"price": {"amount": number | null, "unit": text | null, "left": number | null, "used"?: {"duration": 5}, "made"?: true, "url"?: the app's site}, "files"?: [names],
"says": [{"about": "price" | "made" | "used" | "again" | "account" | "files", "text": one whole line of `description`}],
"again"?: the warning about the same request without an answer,
"from_page"?: true, "choices": ids "once" and "reject"
```

`says` names the gate's own lines in `description`: each is one whole line of it, in this order; for a page's call the line about the page
stands before them, and the tool's own words come after them. A card with a place for the price and the files leaves out those two lines,
each once, and shows every other line of `description` as it is. When the price is above what is left, the line about the price says so
("…costs 1,000 credits, and only 214 are left."), "reject" is the only choice, on every surface, also for a question kept in the Inbox, and
words, voice or an earlier yes cannot allow it either; `price.url` is then the app's site from Kairos's own connector list, for
"Open <app>". An app that is not in the list has none: an address is never taken from an app's answer, whose word is no proof of where to pay.

A connector's tool rows (Settings > Connectors) have `"spends": true` for such a tool.

A claude.ai connector is signed in at Claude, so Kairos cannot ask for its price: it says "price unknown". Nothing of it is pinned, so every
call of one that counts credits, or whose list does not come within 8 seconds, asks. A tool that may be paid for is on no list of
allowed tools, and a rule in Claude Code's own settings cannot stand in for the question: the tool hook answers "ask"
(`scripts/test_app_spend_program.py` runs the real program).

## Every tool of an app

- A tool list that comes in pages is read to its end (at most 2,000 tools; a longer one is said in the log).
- A new or changed tool is held in Settings > Connectors until the person accepts it, and is named there.
- Every accepted tool that a model may use is found by every model in every chat the connector is on for, through the tool search.
  Tools the app keeps for its own page are offered to no model.
- **Sending a file.** Where an app gives a one-time address for an upload, `send_file_to_app` puts one file of the chat there, for models
  without a shell too. Only an address an app itself returned in this chat within the hour, as a whole value of its data (never one inside somebody's words); asked each time with the file's name.

What does not work, and why:

| Part | Why |
| --- | --- |
| An upload helper made for attachments of another chat app | it takes that app's own file object; the address way above does the same |
| Camera, microphone, location and clipboard in a page | the frame is given no permission; a page asks for them through the person's browser, and that yes would be Kairos's |
| Frames inside a page, workers, a page's own fixed origin | another site inside the frame could not be held to the declared addresses; the frame's origin is nobody's, so a server that insists on one refuses it |
| Full screen or a floating page | only "inline" is offered until its screen exists |
| `ui/update-model-context`, `resources/read` from a page | a page's words would reach the model as if they were part of the chat |
| A page of a claude.ai connector pressing its buttons | Kairos has no sign-in there; it is shown |
| The price of a claude.ai connector | the same |

## Claude Code

Claude Code calls connectors itself; Kairos reads the typed result beside the text (`UserMessage.tool_use_result`). Measured with
2.1.310, a made-up connector and a scripted stand-in model:

| Part | Reaches Kairos |
| --- | --- |
| structured content, `_meta`, `resource_link`s | yes |
| pictures | yes; a large one is made smaller by Claude Code |
| sound, video, embedded files | as a path in Claude Code's own folder; used only inside that conversation's `tool-results` |
| text beside structured content | no: dropped by Claude Code |
| progress | no |

Claude Code tells a server that pages can be shown only with `CLAUDE_CODE_MCP_APPS_HOST=1`, which is not in its public reference;
Kairos sets it while `chat_app_pages` is on. Measured with 2.1.310: Claude Code itself takes it out of the environment of the MCP servers, hooks
and shell commands it starts. A Claude Code that does not know it, or treats it otherwise, still gives text and files, which are kept as
above; only the page is missing. For an app from Settings > Connectors Kairos reads the page and makes its calls over
its own connection. For a claude.ai connector it has none: the page is read through Claude Code and `can_call` is false.

## Higgsfield

With `higgsfield_connector` off, `creative_tools` gives the same record with `job`. Its approval, its pins, its job list and its rule that a
paid request is never sent twice are unchanged. Its page can be shown; the page's buttons cannot call (`can_call` is false), since every
paid step belongs to that approval and job.

With it on, Higgsfield is a connector like any other at `https://mcp.higgsfield.ai/mcp`, and all of the above holds for it. `creative_tools`
keeps Blender. Both ways happen at the next start (`core/creative_move.py`), and each carries what it finds once:

- **On:** the sign-in, the tools that were accepted and are unchanged, and the requests without an answer. The connector is one that is on
  only where it was chosen (`chat_opt_in`): the chats and bots that had Higgsfield have it, no other one gets it until the person presses
  "Use in every chat". One that used every connector gets the ones it has now by name, as when a person turns such a connector on there.
- **Off again:** the sign-in as it was renewed since, and the requests without an answer; the connector stays, turned off.
- **One place renews.** The sign-in is moved, never copied, so two refresh tokens of one sign-in are never in use. Switched while Kairos
  runs, neither side has it until the next start. If it was signed out, refused or removed meanwhile, the Tool Store says "Sign in to
  Higgsfield again".
- A connector the person had already added for that address keeps its own sign-in, and the old one stays where it was.
- After a restore nothing is carried: the person connects it again.
- **An older Kairos** (2.3.5) knows neither the move nor the question with the price, and in Auto or for a bot at Full it would spend unasked.
  So `integrations._save` keeps this connector on disk as kind `mcp_server_2_4`, which 2.3.5 passes over, and `_load` reads it back as
  `mcp_server`. There the add-on is as it was but says "Sign in to Higgsfield again"; after the next update the connector goes on as before.
  To take the sign-in along, switch `higgsfield_connector` off and start Kairos once before the older version is installed.
- **Without a connection** nothing of it shows: `video_film_shot` is offered to no model, no plan has a filmed shot, Studio says nothing.
- **Studio's filmed shots** (`studio_filmed_shots`) go over whichever of the two is on (`core/video_film_service.py`): one question for all shots
  of a film with the shared price (`quote`), then each call once, written down among the requests without an answer like any paid call.

It does nothing without `connector_paid_calls` (`creative_move.moved`). Kairos signs in as Kairos, never as another client; what that server gives a client it does
not know is for the first real try to show.

## Tests

`scripts/test_app_results.py` (every kind of model, files, a chat copied, restored and deleted, pages, Higgsfield with a stand-in),
`scripts/test_app_spend_rule.py` (every kind of tool against every surface, level and switch: ask or run; `KAIROS_APP_TABLE=<file>` writes the
table), `scripts/test_app_spend_program.py` (the real Claude Code program and the hook), `scripts/test_app_spend.py` (prices, the question on every path, the retry guard, tickets, every tool, uploads), `scripts/test_creative_move.py`,
`scripts/test_app_frame.cjs`, `node scripts/run-electron-test.cjs app-page-checks` (a real window), and by hand
`scripts/app_page_try.py`. Made-up app: `scripts/fixtures/made_up_app_server.py`.
