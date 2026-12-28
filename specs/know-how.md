# Shared know-how (2.4.0, host features `know_how`, `know_how_lookup`, `know_how_learner`, `know_how_profile`; all on by default. Each person still turns know-how on for themselves)

Kairos forgot how a task was done once the chat or bot that did it was over. Know-how is one account-wide set of small
**cards** (title, when to use it, steps, tools, gotchas, source, use count, last result, status) that every Chat, bot,
Kip and routine of the same owner can find, learned in the background from turns that really worked.

## What is reused, and why a new table

| Existing | Used for | Why not the whole thing |
| --- | --- | --- |
| `services/bot_memory_recall.py` | Its FTS5 recipe (unicode61 index with its own rowids, stop words, term cap) and `bot_profile` stop-word logic | Its index is per bot and per owner and holds messages and notebook passages. A card is account-wide. |
| `services/bot_skill_library.py` + `bot_skills.py` | Nothing stored. A good card can later be **promoted** to a skill | A skill is a reviewed, immutable, assigned bundle: right for instructions a person approves, wrong for a note that is learned automatically, edited in place and found without a model call. Putting cards there would flood the reviewed library and need a review per card. |
| `services/bot_profile.py` About you | The one profile of the person; `know_how_profile` only makes Chats and Kip read it | No second profile. |
| `services/bot_side_jobs.py` | The learner's model call (no tools, isolated, run ledger, Home totals) | -- |
| `core/untrusted.py`, `turn_taint.py`, `permissions.py` | Cards are shown wrapped as data; a card learned from a tainted turn waits for approval; the read tool is a read, any write still goes through the one gate | -- |
| `core/accounts.py` | Data folder per account (`know-how/cards.sqlite`), survives updates like the rest | -- |

So the written reason for a third store: skills are reviewed instructions with a heavy lifecycle; the recall index is
per bot. Neither is "owner-wide, auto-learned, editable, merged". It is one small SQLite file, rebuildable index
included, and it holds no message bodies.

## Pieces (built in this order)

1. `services/know_how.py` store + `routes/know_how_routes.py` (`/api/know-how`): list, read, edit, approve, retire,
   forget, merge, export, settings. Caps: card text 3,000 chars, 200 live cards per owner (the least used is retired).
2. Sharing fix in `services/bot_skill_sharing.py`: a share to the library says plainly who it reached.
3. Lookup (`know_how_lookup`): local FTS, no model call; at most 2 cards, 1,200 characters, only above a relevance
   threshold; added to the **user turn** (never the system prompt), so the cached prompt start is untouched. Full steps
   by `read_know_how`. In a voice call (`know_how_calls`, on by default) the same cards stand beside the person's words for one
   spoken reply and are kept nowhere; the voice has no tools, so full steps reach only the work it starts.
4. Learner (`know_how_learner`): plain code decides first (succeeded, at least 3 real tool steps, not tainted-silent,
   daily cap, debounce), then one cheap tool-free helper call drafts or updates a card. Failed or corrected runs fix the
   card. Usage is recorded as purpose `learning`. An API key is asked only when the person chose it as the helper, or when
   keys are all they connected; the offer, first run (whose switch then starts off) and the page say that it costs money.
   When every connected sign-in fails, what was seen waits for them, an hour between tries and twelve hours at most.
5. Profile (`know_how_profile`): About you, capped at 1,500 chars, added to the Chat and Kip prompt after standing rules.
6. Token bench `scripts/bench_know_how.py`, offline.

## Safety

Owner comes from the session or trusted scope, never an argument. Cards are scrubbed (keys, tokens, emails, long
digit runs, URLs with queries). A tainted turn's card is `waiting` and invisible to lookup until the person approves it.
A bot set to keep learning private writes `private` cards only that bot sees.
A bot that answers in an ordinary chat (`chat_bot`) keeps its own setting there: off means nothing is looked up, read or
learned in its turns, and its private cards are never Kairos's or another bot's in the same chat. In a call in such a chat
its off counts too; its private cards stay out, because the voice there is Kairos. A card never grants a tool or approval.
Off means no extra bytes anywhere: no tool listed, no turn block, no profile block.

## Screens (Designs/Know-how; all behind `know_how`)

Settings > Know-how, the Learning row on a bot's Access page, and a skill's Share with card. **A chat shows nothing
about learning** (no note, button or toast): the count on the Settings row is the one place that says a card is
waiting, and it is read when Settings opens. Reading a card (`read_know_how`) is no step of a chat either, live, saved,
or on older replies, whoever answered: `core/quiet_steps.py`. The run's own record keeps it. The person's own on/off and learning switches are off until turned on:
`GET/PUT /api/know-how/status`. Which module draws what: `static/js/AGENTS.md`. Checks:
`scripts/test_know_how_ui.mjs`, `ui-smoke --know-how-only`.

## Sharing by a bot's level, and the one offer (host features `skill_sharing_by_level` and `learning_offer`, on by default)

`services/bot_skill_shares.py` over the same request store and library as `bot_skill_sharing.py`: at Full a reviewed skill is
shared at once (one Activity line, with Undo); below Full, and whenever outside text was in the turn that wrote it, one
Inbox line asks. The outside fact is `services/bot_skill_origin.py`, read from `core/turn_taint.py` when the skill is
written; unknown counts as outside. An undone or declined version's hash is remembered per bot. Learning is offered once
per account (`GET/POST /api/know-how/offer`): a card on Bots home, or first run's switch, which starts on (off when only an API key could do it).
Checks: `scripts/test_skill_shares.py`, `scripts/test_bots_skill_share_model.cjs`, `ui-smoke --bots-skillshare-only`.
