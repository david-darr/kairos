"""What this Kairos can do, for the clients that ask (2.4.0, shared contracts: feature negotiation).

Each 2.4.0 behaviour that a client must know about before it uses it is registered here once, with its default.
The host advertises every registered name and whether it is on (`advertised()`, sent in the `server` object of
GET /api/phone/session), and checks it itself before acting (`enabled()`). A client that finds a name absent, or
off, keeps the 2.3 behaviour and hides or disables the new action with a reason. An old client ignores the map; a
new client against an old host finds no map and treats every feature as absent.

Turned on or off for this whole Kairos with the install setting `host_features` ({name: bool}); a name not
registered here is ignored, so a stale setting can never switch on something that does not exist.
"""
from core import settings

# name -> default. A name is added by the change that builds its behaviour, never ahead of it.
FEATURES: dict[str, bool] = {
    # A plan decision must name the plan it read (routes/video_routes.py, R3). On since the render builder checked
    # every client (gaps-studio R3): Studio's page and the Approvals page both send the hash, the shipped iPhone source
    # has no plan decision, and a decision with no hash gets a 409 that still reads as plain text to an older client
    # and carries `current_hash` and `action: "refresh_plan"` for a newer one. Never a silent decision. Off: one that
    # names none decides on the plan as it is now (the pre-2.4.0 behaviour, kept as a switch for an install that needs it).
    "plan_approval_hash": True,
    # A bot can pick its model for each job from a list its owner allows (services/bot_model_choice.py). On: Access offers
    # the setting, which is off for every bot until its owner turns it on. Additive for older clients: they ignore
    # `model_pick`, `model_hold` and `model_choice`.
    "bot_model_choice": True,
    # Live chat packets carry kind, itemId and parentId (services/chat_live.py, Chat §1). Additive: a client that
    # does not know them ignores them.
    "chat_item_ids": True,
    # A viewer that missed packets of a live turn (a dropped connection, a revision gap) reads the turn's items and
    # fills in what it lacks by item id: the narration lines of ended text segments, steps and events, never twice
    # (GET /api/chat/live/items, services/chat_live.py items; needs chat_item_ids). A stopped turn is never reopened.
    "chat_gap_fill": True,
    # Each live item also says what it is, `category`: text, progress, check, file, proposal (an approval asked) or
    # error (a failed step or turn), with an `evidence` pointer of ids only (runId, callId, requestId), never output
    # (services/chat_live.py category_of, Chat §1; needs chat_item_ids). Additive.
    "chat_item_kinds": True,
    # A viewer can fill in an earlier turn too, not only the current one: GET /api/chat/live/items for a turn that ended
    # since Kairos started answers from that turn's saved reply (its text and work steps) and says it is settled, so it
    # is closed and never reopened (services/chat_live.py _earlier_items; needs chat_gap_fill).
    "chat_gap_fill_history": True,
    # Replies answer directly instead of narrating the work: the answer in the first sentence, no "I'll"/"Let me"
    # openers or step-by-step narration, failed checks named and never a claim of success they do not support
    # (core/system_prompt.py DIRECT_ANSWER_RULES, Chat §1; measured offline by evals/direct_answers).
    "direct_answers": True,
    # A per-section plan of each bot chat turn's resources, computed and compared only (services/bot_context_plan.py,
    # Token §2). Nothing sent changes; on, it fills counters for the context inspector.
    "bot_context_shadow": False,
    # Long command output reaches the model as its start, its failure-looking lines and its end, with the saved
    # original still readable (core/context_results.py digest, Token §3). Off: the first 16,000 characters, as before.
    "tool_result_digest": True,
    # Token §3 (audit row 12): the same digest for long file and document reads, app logs and connector (MCP) results:
    # start, end, failure-looking lines (not for a file), the revision, and the saved original to read on. Needs no
    # other switch; off: the first 16,000 characters, as before (core/context_results.py digest_kind). Off until a file's
    # digest fills those 16,000 characters and names the offset to read on from (today about a third of them, with no
    # offset), and its answers are compared with the plain excerpt's on several models.
    "tool_result_digest_more": False,
    # Token §3 (audit row 17): a batch of computer steps that pointed only by element ref is answered by the exact
    # text read after it, with no screenshot; a step that points by coordinates or scrolls still gets one
    # (core/computer.py _exact_without_picture). Off: the picture comes with every batch, as before.
    "skip_exact_screenshots": True,
    # Token §3 (audit row 16): on a large window too, optional tools (Google, Microsoft, Roblox, creative, standing
    # rules, batches and the like: core/tool_registry.OPTIONAL_TOOLS) are found through the tool search instead of
    # listed on every request; required tools stay immediately callable (core/external_brain.py). Measured offline by
    # core/tool_defer_measure.py. Off: every tool listed, as before.
    "defer_optional_tools": False,
    # Token §2 (audit row 9): when a bot loses a resource section its resumed provider thread already read (a skill
    # revoked, a login removed), the thread is reset before the turn and rebuilt from the authorized transcript,
    # since leaving the section out cannot take it back (services/bot_turn_context.narrowed_sections). Off: as before.
    "bot_thread_reset_on_narrow": True,
    # Token §2 (audit row 10): an API or local bot turn follows the task: the recent-statement lines and notebook topics
    # the message touches are kept whole, inactive topics are pointers (name only, openable), the stable index keeps
    # its order, and a recalled passage already in the request is not sent again (services/bot_context_scope.py).
    "bot_task_scoped_context": False,
    # Token §1 (audit row 7): on a Claude Code or Codex route the context inspector shows what Kairos added to the
    # person's messages apart from the provider's reported totals, never estimating the CLI's own split
    # (services/chat_context_inspect.py "added by Kairos"). Needs context_inspector.
    "cli_added_context": True,
    # Token §4 (audit row 19): when the next message cannot fit the window even after compaction, the chat offers to
    # split it or to pick references (POST /api/sessions/{id}/context/fit, services/chat_fit_offer.py). Read only.
    "fit_offer": True,
    # Token §4 (audit row 21): summaries written ahead and discarded (cancelled, found stale, replaced) are counted with
    # the provider's reported tokens, shown in the context inspector; a span of the chat is summarised at most once, so a
    # summary of the same span is never chained (services/compaction_meter.py).
    "compaction_meter_guard": True,
    # Token §4 (audit row 23): on the Direct reply setting, a routine turn calls its tools in a row and ends in one to
    # three sentences of outcome, not a recap of the steps the person already sees; depth, code, media and requested
    # formats are never shortened (core/system_prompt.py ROUTINE_OUTCOME_RULES). Kairos makes no automatic recap call
    # after a tool: none exists. Off: the reply guidance as before.
    "short_routine_outcomes": True,
    # Token and Context screens (audit rows 3, 6, 25, 31; Fable 2.4.0 "Where did my usage go?"): Chat details becomes a
    # right pane with Context, Usage and Controls (ring, parts strip, saved-result groups, projection, the last turn's
    # requests with Partial), and a team room's Usage shows one shared allowance, the task allowance settings and the
    # inline overrun decision (static/js/usageScreens.js, routes/usage_screens_routes.py). Each part still needs its own
    # data feature (context_inspector, team_work_view, team_token_reservations); this one only turns the screens on.
    "usage_screens": True,
    # One turn's changed files with their blob ids (GET .../workspace/changes?turn=), and the checkpoint and blob ids
    # in workspace_changed packets (services/chat_workspace.py, Chat §2). Additive.
    "workspace_turn_changes": True,
    # Line comments anchored to a file version and checked before sending: same, moved or changed, never guessed
    # (services/chat_line_anchors.py, Chat §2).
    "line_comment_anchors": True,
    # -- 2.4.0 field reports (a user's field report: unattended work, approvals, email, alerts) --
    # On by default since beta 2 (David, 2026-12-22), with the send safety block below, except full_tainted_sends: it asks
    # before sends at Full, which he later ruled out for bots and Kip.
    # A connector added in Kairos whose name holds a space or other sign is matched in scheduled tasks by the name
    # Claude gives its tools ("My Server" -> mcp__My_Server__...), so it is not refused as unnamed (core/brain.py
    # mcp_server). On by default since 2.4.0 field runs: a bug fix that restores what was meant. Off: only the exact
    # name matches, as before.
    "connector_space_names": True,
    # A plain scheduled task whose owner switched on "Allowed connectors run unattended" (the task's own
    # `connectors_run_unattended`, the owner's edit only) runs a connector tool set to Allowed in Settings > Connectors
    # without asking in the Inbox. A send, share, post, delete or the like still asks, and Allowed asks again once the
    # run read outside text (core/permissions.py decide, core/connector_modes.py). Off: every non-read asks, as before.
    "task_connectors_unattended": True,
    # A scheduled task's approval nobody answered within its hour parks the run instead of losing the step: the exact
    # step (tool and arguments) waits in the owner's Inbox for 7 days, the owner is told on their phone, and an OK
    # starts a resumed run with the earlier output, allowed that step once (services/task_park.py). Off: denied and
    # the run goes on without it, as before.
    "task_approval_park": True,
    # A live chat's approval card nobody answered in time moves to the owner's Inbox (7 days) and they are told on
    # their phone; the turn is denied as before, and approving starts the chat's next turn with that exact step
    # allowed once (services/chat_card_inbox.py). Off: the card is gone when it expires, as before.
    "chat_card_inbox": True,
    # Words the person typed into an approval card (a note on it, saved as they type: POST /api/permissions/{id}/typed)
    # stay on the card when it expires or parks: the Inbox row shows them under a "Parked" or "Expired" pill, and
    # the resumed run or chat is told them as the owner's own words. A plain "yes" typed in the chat that names an
    # expired card approves that exact card only (services/chat_text_controls.py). Off: typed words are lost, as before.
    "card_typed_keep": True,
    # Settings > Reach me gets "Send a test alert": one real test message through the person's own order that says which
    # way reached the phone, and a plain status line when no phone is paired and no phone way is set up
    # (services/alert_test.py, POST /api/reach-me/test). Off: no button, as before.
    "alert_self_test": True,
    # A long-lived watchdog token made in Settings (stored hashed, revocable) opens one read-only status route,
    # GET /api/system/watchdog: the scheduler's last tick, the last run per task and routine, and the failures and
    # stalls (services/watchdog.py). Off: no route and no token.
    "watchdog_status": True,
    # A scheduled run that is more than 12 hours late and so is skipped, a routine's as well as a plain task's, tells the
    # owner once (services/watchdog.py late_skip, task_service.skip_occurrence). Off: only the missed receipt, as before.
    "late_skip_alert": True,
    # A read-only status tool, automation_status, lists every routine and task with its last run and state. Only a bot
    # the owner marked "manager" or "security" in Settings > Reach me is offered it, and it refuses any other
    # (services/watchdog.py, core/tool_registry.py). A bot can never mark itself. Off: no tool.
    "watch_status_tool": True,
    # A code-only watchdog (no model) looks every 5 minutes for a stalled scheduler, an overdue or long-running task and
    # a failed run, and tells the owner; one the owner has not acknowledged within their chosen time is emailed, in fixed
    # words, to the backup contact set in Settings > Reach me (services/watchdog.py sweep). Off: no sweep, no contact.
    "watch_backup_contact": True,
    # A task declares the tools or connectors it needs (`needs`, the owner's own edit). Before each run they are
    # looked for; one that is missing makes the run FAIL with the name, and the owner is told once a day, so a run can
    # never finish as "nothing new" or "no results" because a connector was gone (services/task_needs.py). Off: as before.
    "task_declared_tools": True,
    # Managing bots from chat (Kairos's own chat and Kip): manage_bots proposes archive, unarchive, edits (name, job,
    # instructions, intro) and another model connection to any of the account's older bots, several in one request, as ONE preview card in the chat.
    # Nothing changes until the person presses Apply on the card (a route only they can reach); Undo restores what
    # changed while it is still as the batch left it. Access, approval level, grants, routines and connectors are never
    # in it. Also lets the owner set how many bots a chat may make an hour (default 5, 1 to 50) in Settings > Safety
    # (services/bot_manage.py). Off: as before, and the cap stays 5.
    "bot_manage_from_chat": True,
    # A routine writes its own notes (its notebook) without asking at any level, read-and-draft included (field report
    # item 31): core/bot_policy.py ROUTINE_OWN_NOTE_TOOLS. Only a routine run, only the bot's own notebook; sends,
    # changes elsewhere and money still ask. Off: as before.
    "routine_own_notes": True,
    # Before a plain task's failed run is tried again after it SENT email, Gmail's Sent folder is looked at
    # (services/sent_check.py, field report item 33): empty since the run began means the retry may go; anything there,
    # or no way to look, means no retry, so a retry never sends twice. Off: a run that acted outside is never retried.
    "sent_check_before_retry": True,
    # A password typed into a chat message ("my password is ...") is not sent to any model and not kept: the message is
    # saved with the password removed, and the reply points to the hidden field (Bots > Connections > Saved logins)
    # (services/password_guard.py, field report item 38). Off: as before.
    "password_guard": True,
    # add_mcp_server also adds a local (stdio) MCP server from chat (field report item 19): the owner's approval card
    # shows the exact command and arguments, the server is added with its tools held for review, and it is refused on a
    # turn that read outside content or outside a live chat. Off: add_mcp_server takes only an HTTP(S) address.
    "add_mcp_stdio_from_chat": True,
    # Gmail filters and a delivery check from chat (field report item 44, core/email_filters.py): list_email_filters and
    # email_delivery_check read; manage_email_filter creates or deletes one filter and always asks the person (also at
    # Full, also after outside content). A filter only labels, stars, marks read or skips the inbox: never forwards,
    # trashes, spams or un-spams. Needs the account to have granted Gmail's filter permission. Off: no such tools.
    "gmail_filters_tool": True,
    # Grant a plain task's Claude connectors from chat (field report items 47 and 48, services/connector_grants.py):
    # request_connector_grant proposes adding named connectors to one or several tasks or bots at once, as ONE card (a
    # bot's go through services/bot_grants.py save, the Access page's own check, and cover its routines). It
    # changes nothing; the signed-in owner presses Apply on the computer (a route no model, bot or email reaches), and
    # the change goes through services/task_service.py's own check. Only ever adds; never from a turn that read outside
    # content, from a bot, or from an unattended run. Off: connectors are chosen only in the task's own screen.
    "connector_grants_from_chat": True,
    # The same card answered in the iPhone app (GET and POST /api/phone/connector-grants, routes/connector_grant_routes.py):
    # the owner's own paired phone only, never a browser on the public address, a Mac, a model or a bot. The same checks and
    # Undo, and the card says which device answered. The iPhone app needs a build that draws the card.
    # On since 2026-12-27 (David). Off: 404.
    "connector_grants_on_phone": True,
    # File the person's own chats into a project, or take them out, from a chat (core/chat_filing_tools.py file_chats):
    # the chat menu's own change, up to 30 at once, never a bot's conversation. Off: no such tool, as before.
    "chat_filing_from_chat": True,
    # A plain scheduled task's failed run records its cause, advice and steps so far; a network or usage-limit failure
    # is retried after a wait (3 tries) unless the run already acted outside Kairos; a final failure tells the owner;
    # an occurrence missed while Kairos was off gets one catch-up run; one due while the task runs is queued behind it
    # (services/task_recovery.py). Off: failed runs just say failed, missed ones are skipped, as before.
    "task_run_recovery": True,
    # Work that a restart of Kairos cut off does not start again by itself when it may have done something outside Kairos, as
    # after a usage limit or a dropped connection: its steps are kept as they happen, so a killed run has them too
    # (services/task_recovery.py cut_off). Off: a killed run has no steps on record and starts again.
    "rerun_guard": True,
    # Turning a routine or scheduled task on checks what it depends on (its bot, model, connectors, a readable inbox)
    # and keeps what it cannot reach on the task (`access_check`); a run that finds it blocked does not start, the
    # routine pauses and the owner is told once (services/routine_access.py). Off: no check, as before.
    "routine_access_check": True,
    # The model connections scheduled work uses are looked at every 10 minutes: the owner is warned once at 90% of a
    # usage window and told once when it is blocked or its sign-in ran out; a plain task due while blocked is held
    # and runs once after the reset; a run that failed on a usage limit retries at the reset (services/limit_watch.py).
    # Off: runs start and fail, as before.
    "limit_watch": True,
    # Before send_email goes: a duplicate within 24 hours, more than 40 sends today or 3 to one address, money or
    # legal wording, or a wrong date holds it for the person's approval at the one gate with what was found on the
    # card; every send, hold and failure is in the owner's send ledger (services/send_guard.py). Off: as before.
    "send_guard": True,
    # A bot at Full that read outside content in this turn (an email, a web page, a file someone sent) still asks before
    # any send: text, email or a connector's send, built-in or not. Its daily send allowance (25 unless set) applies at
    # Full too; past it, a send asks (core/bot_policy.py authorize_operation). Reaching the owner themselves is unchanged.
    # Off: Full sends without asking and without the allowance, as before.
    "full_tainted_sends": False,
    # -- 2.4.0 field reports, send safety (core/send_rules.py; each refuses, never asks, and fails closed) --
    # Item 7: the blocked list takes phone numbers too (stored as E.164), and a bot may be limited to "only these
    # people": any email, text or connector send by it to anyone else, or to people Kairos cannot read, is refused.
    "send_recipient_lists": True,
    # Item 8: hard daily limits for emails and texts at every level, Full included: 10 a day to one person and 25
    # a day from one bot (or from your own chats and tasks). Only the owner changes them, in Settings > Safety.
    "send_daily_limits": True,
    # Item 9: quiet hours for texts to anyone but you (8 PM to 8 AM local unless the owner sets them), every level.
    "text_quiet_hours": True,
    # Item 10: every tool of a newly added connector is held until the owner accepts it (not pinned on first check);
    # the add card lists them. Off: the first check pins every tool, as before.
    "connector_tool_hold": True,
    # Items 12 and 22: the send guard covers texts and connector sends too, and refuses instead of holding: a weekday
    # that does not match its date, a nickname for the owner instead of their preferred name, Kairos or AI named in mail
    # to outsiders, an unfilled placeholder, a dotless or unverified address, or someone we wrote to in the last 72
    # hours (the ledger and Gmail Sent).
    "send_guard_block": True,
    # Item 16: one shared action record. Every chat, bot and routine writes what it drafted, sent, closed or
    # scheduled; new chats see a short read-only summary; the owner views and edits it in Settings > Safety.
    "action_record": True,
    # Item 17: the morning send queue. queue_send keeps a draft for the owner; each morning they approve with one tap,
    # and a step with no AI in it sends exactly what was approved after checking the lists, limits, quiet hours and the
    # kill switch again (services/send_queue.py, on services/email_batches.py).
    "morning_send_queue": True,
    # Texts wait in that queue too (queue_text): a draft for one existing chat in Messages on the person's paired Mac. It goes
    # only after their tap, exactly as shown, judged again right before (services/send_queue_texts.py). Needs the queue on.
    "morning_queue_texts": True,
    # Item 20: "draft" means draft. While the owner's latest message asks for a draft or for review, send, reply and
    # text tools are refused until a later owner message says send or approve. The owner's own address included.
    "draft_means_draft": True,
    # Item 21: in a turn that sent something, deleting a draft or trashing mail is refused until the sent message's id
    # has been read back from Gmail Sent.
    "delete_after_send_guard": True,
    # Item 23: contacts carry pronouns and a role; the model sees them when it names a person and is told not to guess
    # a pronoun when the field is empty.
    "contact_pronouns": True,
    # Item 25: "sent" means proven, for an owner who turns on "Approve every send" (Settings > Safety). The owner's approval of a send is bound to a hash of the exact recipients and body
    # (a change asks again, and no saved "always" stands in for a send); a reply that says "sent" without the message
    # id a send returned this turn is flagged to the owner.
    "sent_proof": True,
    # Item 18: when someone says "not before this trip" (or any "not yet"), defer_contact records them as Deferred by
    # request. Every send to them is refused, by any chat, bot or routine, until the date passes or the owner clears
    # it in Settings > Safety. A model can only add a deferral; only the owner removes one.
    "deferred_by_request": True,
    # Scheduled email and batch mailing: schedule_email, send_email_batch, list_email_batches, cancel_email_batch
    # (listed only while on). The person approves the exact list once at the one gate; the scheduler sends one message
    # at a time, spaced, skipping anyone who replied, never resending one Kairos closed on (services/email_batches.py).
    "email_batches": True,
    # An emailed .zip read with read_email_attachment is listed; one text file in it can be read (zip_entry) and the
    # whole zip unpacked into the account's own folder after an approval (zip_extract). Nothing in it is run; limits on
    # file count, unpacked size, packing ratio and paths (core/email_zip.py). Off: a zip is saved unopened, as before.
    "email_zip_open": True,
    # Before send_email sends: a new address, a domain one slip off a common provider's, an address whose earlier mail
    # bounced, and for a reply a newer message in the conversation or a reply already in Sent hold the send for the
    # person's approval; after, a bounce of recent mail tells the owner once (services/email_checks.py). Off: none
    # of these are checked, as before.
    "email_reply_checks": True,
    # The person's standing rules and corrections, saved in their own words through the gate (save_standing_rule),
    # load into every new chat (Claude, Codex, Antigravity, API and local models) and every voice call
    # (services/standing_rules.py). Off: a rule lives only in the chat where it was said, as before.
    "standing_rules": True,
    # A chat that grew long (600 messages, compacted 3 times, or its context 92% full) continues after a finished
    # turn in a new chat for the same owner, model and project, which starts with the old chat's summary (fenced as
    # data); the old chat gets a note and stays usable, and open windows get a chat_handoff packet
    # (services/chat_handoff.py). Off: a long chat only compacts, as before.
    "chat_auto_handoff": True,
    # What the next request of a chat carries, part by part, read only (services/chat_context_inspect.py).
    "context_inspector": True,
    # The person queues one rebuild of a chat's context for its next message, with Undo until it starts; no model call
    # (services/chat_context_queue.py, GET, POST and DELETE /api/sessions/{id}/context/rebuild). The screen for it is in
    # usage_screens, which also needs context_inspector.
    "context_rebuild_queue": True,
    # 2.4.0 stage 4, Bots §2: each card claim gets a lease epoch; a finish or failure from an older claim changes
    # nothing (services/task_service.py, core/task_scheduler.py _run_card).
    "card_lease_fencing": True,
    # 2.4.0 stage 4, Bots §3: review evidence also names the files the run changed with their blob ids and the
    # checks it ran with their outcome (core/bot_assignments.py evidence), and the reviewer sees them.
    "review_evidence_v2": True,
    # 2.4.0 stage 4, Bots §1 and Token §5: one delegated job's assignments as one read model with its usage, observe
    # only (services/bot_team_work.py, GET /api/bot-assignments/{id}/work).
    "team_work_view": True,
    # 2.4.0 stage 4, Bots §2: before delegated work is admitted, the assignee must have every tool the brief names,
    # be a member of the room it was asked from, and the job must have input left; a refused cycle names its edges
    # (services/bot_team_dispatch.py check, core/bot_assignments.py admit).
    "dispatch_checks": True,
    # 2.4.0 stage 4, Bots §2: a delegating bot may limit a card to the folders it needs; the card's bot tool calls,
    # reads included, stay inside them, and a scope only narrows down the chain (services/bot_team_dispatch.py,
    # core/permissions.py).
    "card_input_scope": True,
    # 2.4.0 stage 4, Bots §3: a delegator's review must name the card and round and give a reason for REVISE or
    # ESCALATE, an empty or moved result is held for the person without a model turn, and another bot's ACCEPT of a
    # result with actions outside Kairos goes to the person (services/agent_handoff.py checked_verdict).
    "review_verdict_checks": False,
    # 2.4.0 stage 4, Bots §2: a failed or lost card run is checked against what it did before a retry: steps that may have
    # acted outside Kairos block the card for the person; changed files are named to the retry
    # (services/task_service.py _check_before_retry).
    "card_heartbeat_reconcile": True,
    # 2.4.0 stage 4, Bots §4: a room's catch-up from the last read sequence, grouped by thread with one announcement
    # per result, and one bot's recorded evidence there without its private context (services/bot_room_catchup.py).
    "room_catch_up": True,
    # 2.4.0 stage 4, Bots §4: team facts carry source, expiry and who approved them; the same claim is not stored
    # twice; accepting a conflicting fact supersedes the other; retrieval drops expired, superseded and departed
    # members' facts (services/bot_team_memory.py).
    "team_memory_rules": True,
    # 2.4.0 stage 4, Token §5: a job may carry an input ceiling; a delegated card's start reserves its projected input
    # against it or waits, with a single-use override (core/bot_assignments.py reserve, /api/bot-assignments/{id}/budget).
    "team_token_reservations": True,
    # 2.4.0 stage 6, Voice §1: per-turn voice timings, server and call-screen marks, p50 and p95 per surface,
    # transport, device and route; no audio or words stored (services/voice_trace.py, GET /api/agent-calls/voice-trace).
    "voice_trace": False,
    # 2.4.0 stage 6, Voice §2: a call's one turn owner in its view (generation, primary state, turn, floor, tools)
    # (services/agent_calls.py voice_state). The optional interrupt `generation` is always honoured when sent.
    "voice_turn_state": True,
    # 2.4.0 step D: a call in a Chats session runs on the bot call engine as Kairos; what is said is written into the
    # chat as it is said, work runs as the chat's own turn, and one "Call ended" card closes it (services/agent_calls.py).
    "chat_calls": True,
    # 2.4.0 stage 7, Kip (S2, K1): a written note gives its try back (three tries a day are for failures), and Kip's
    # daily notes show when they last checked and why they are paused (services/front_desk_proactive.py).
    "kip_prep_status": True,
    # 2.4.0 stage 7, Kip §1 and the §3 dry run: opportunities recorded in shadow (references and counts only, a
    # fenced lease per account) and a preview of contacting the person that never sends (services/kip_opportunities.py,
    # GET /api/front-desk/opportunities). Kip's outreach itself stays off.
    "kip_shadow": True,
    # 2.4.0 stage 5, Studio change set C: creation drafts with revisions, one project per start request id, and the
    # per-task model capability read (tabs/studio/drafts.py, /api/tab-studio/drafts, /api/tab-studio/capabilities).
    "studio_drafts": True,
    # 2.4.0 Studio audit gaps (models): each connection's tasks probed per model with supported, unavailable or
    # unverified and a reason, a capability_revision, and an image-input adapter registry for Look and fix, with a
    # per-run read-only frame bridge for the file-tool CLIs (core/model_capabilities.py, core/frame_bridge.py,
    # core/video_lookfix.py; GET /api/tab-studio/capabilities).
    "studio_model_probes": True,
    # One binding {endpoint_id, model_id?, effort?} for style drafts, Ask and Look and fix, resolved on the server the
    # same way; an estimate carries estimate_id and a start on a stale one is refused 409 (core/studio_binding.py).
    "studio_binding": True,
    # Cancel an Ask run (POST /api/videos/{id}/agent/runs/{run}/cancel) and a Studio job (POST /api/studio/jobs/{job}/cancel):
    # what has not finished stops, the run records cancelled and a late result is never applied.
    "studio_cancel": True,
    # Failures answer as a stable product state {message, state, action} with no private ids (core/studio_states.py).
    "studio_states": True,
    # A model switch says what is sent and what never is, and a provider resume token from another connection or
    # model is never reused (core/studio_switch.py, GET /api/videos/{id}/agent/switch).
    "studio_switch": True,
    # One evidence record per Look and fix run: the exact render it checked, measured checks no model can mark
    # passed, visual findings and who reviewed (core/video_evidence.py, GET /api/videos/{id}/evidence).
    "studio_evidence": True,
    # 2.4.0 stage 5, Studio change set F: a delivery report certifies the exact bytes it checked (size and SHA-256),
    # so posting refuses a file changed since, whatever its time says (core/video_delivery.py publish_block).
    "delivery_digest": True,
    # 2.4.0 Studio change set E: an Ask names its scope (this shot, a selected range, the whole film). A change
    # outside it saves nothing; a whole-film change waits for Apply with a review (core/video_scope.py).
    "studio_scoped_edits": True,
    # 2.4.0 Studio change set E: a started draft is planned into shots (one model reply, at most one repair), shown to
    # the person, and saved into its project only on their Apply at the version it was planned for
    # (core/video_storyboard.py, POST /api/tab-studio/drafts/{id}/plan and .../plans/{request}/apply).
    "studio_storyboard": True,
    # 2.4.0 Studio change set E: test frames of one shot and before/after frames of a pending Kairos change, drawn
    # without saving (core/video_compare.py; GET /api/videos/{id}/shots/{beat}/frames and .../agent/runs/{run}/compare).
    "studio_compare": True,
    # 2.4.0 Studio change set G: a second device's read of one project on its host: revision, when it changed, whether
    # the device is behind, the renders running here and the host's name (core/video_sync.py, GET /api/videos/{id}/sync).
    "studio_sync": True,
    # Finished videos that an answer in a chat links from the generated files, beside the projects in Studio
    # (services/finished_videos.py, GET /api/videos/finished and /api/videos/finished/{id}/picture). Additive: /api/videos
    # stays projects only, so an older client never opens such a film as one.
    "studio_chat_videos": True,
    # Studio's Render, History and Delivery say which cut (project version) each finished file shows, that it is older than
    # the video now, and what changed since (core/video_cuts.py, GET /api/tab-studio/videos/{id}/cuts). Off: a file shows
    # its name and its checks only.
    "studio_file_cuts": True,
    # Clips keep their own frame rate (up to 60) and size (up to 1920 px), a film runs at 60 when something in it really moves,
    # and the checks name a layout shown three times or more in a row (core/video_smooth.py). Off: 30 a second, 1280 px.
    "studio_smooth_film": False,
    # A recording of the demo or of an app made in the chat, for a film (core/video_screen_recorder.py): from the
    # editor or by asking (the tool video_record_screen). Off: neither offers it, and a call is refused.
    "studio_screen_recordings": True,
    # A film without a style of ours: Kairos finds its look, layout, rhythm and ending from the subject, or is left wholly free, and may
    # draw a shot itself as a page that runs only in the closed recording window (core/video_drawn.py, core/video_direction.py).
    "studio_free_direction": True,
    # A shot filmed by the person's own Higgsfield account (core/video_filmed.py): offered in a plan and in a chat only while that account is
    # connected, and only after one question with the price. It films over the add-on's sign-in, or over the connector when
    # higgsfield_connector is on (core/video_film_service.py). Off: no such shot, tool or question, and nothing is asked of the service.
    "studio_filmed_shots": True,
    # Advertises a route that already exists (render mode "workprint", since 2.3.0) so a client never sends a workprint
    # to a host that would make it a master. Off like every name here: a client offers a workprint only when it is on.
    "video_workprint": False,
    # 2.4.0 Token §4: a compaction puts the person's latest request, their restrictions and unresolved tool failures
    # word for word ahead of the summary, and carries them into the next compaction (core/compaction_keep.py).
    "compaction_protected_facts": True,
    # 2.4.0 Token §4: whether a nearly full chat's next message waits for the summary counts its reference context,
    # pictures and the reply's room, not only its words (services/chat_service.projected_tokens).
    "compaction_fit_estimate": True,
    # 2.4.0 Token §4: a read that failed in this turn is not run again with identical arguments; the model gets the
    # earlier failure and what to do instead (core/repeat_reads.py). A new turn always runs it.
    "repeat_read_guard": True,
    # 2.4.0 Token §4: a background summary for a part of the chat that changed since is cancelled, not finished and
    # thrown away (services/chat_service._drop_if_stale); its side run still records the work as stopped.
    "compaction_cancel_stale": True,
    # 2.4.0 Token §2: the per-section plan decides what an owner chat turn of a bot sends. A provider thread that
    # provably read the rest gets only the changed sections, whole, and a tombstone for each removed one; an API or
    # local model, a new thread, an unsettled turn or a compaction gets everything (services/bot_context_plan.decide).
    "bot_context_delta": True,
    # 2.4.0 Token §2 (audit row 29): with bot_context_delta on, a resource section that only gained text (a notebook line
    # added) is sent to a resumed thread as that added text, fenced, with where it goes, not the whole section again; any
    # other change is still sent whole (services/bot_context_plan.insertion).
    "bot_context_insert_delta": True,
    # 2.4.0 Token §2: a bot chat on an API or local model is sent only the resource sections its own request does not
    # already carry in their current version; a removed section is cut out of the request's earlier messages and the
    # turn carries everything (services/bot_context_rebuild.py). Off: everything, in front of every message.
    "bot_context_rebuild": True,
    # 2.4.0 Token §3: read_tool_result does not return again the characters of a saved result it already returned in
    # this turn; it returns the part that is new and says which part was left out (core/context_results.py).
    "tool_result_range_merge": True,
    # 2.4.0 Token §3: GET .../workspace/changes?since=<cursor> answers with the files changed since that cursor, in at
    # most six areas, and the next cursor (services/chat_workspace.changes_since).
    "workspace_changes_cursor": False,
    # 2.4.0 Chat §2: file_status packets in the live feed: each file a turn writes goes writing, saved, checking,
    # passed or failed, from the turn's own tool events, with the row to reveal on a confirmed write
    # (services/chat_file_status.py).
    "chat_file_status": True,
    # 2.4.0 Chat §2: a chat's Follow preference, kept on the chat, off until the person turns it on
    # (GET and PUT /api/sessions/{id}/workspace/follow).
    "workspace_follow": False,
    # 2.4.0 Chat §2: a file too large to read whole opens in the Code view as a range of its lines (2,000 at a time, read
    # only), with the earlier and next lines a click away and a note when a line is cut off (services/chat_workspace.py
    # read_range, GET /api/sessions/{id}/workspace/file/lines). Off: "too large to show here", as before.
    "workspace_line_ranges": True,
    # Code and Changes can start the repository's app (Integrated Plan §3, David 2026-12-17): "Start app" there runs the
    # Website section's own start, through the same approval bound to the exact command and the chat's pinned folder
    # (services/forge_apps.py _start), then shows the Website section; a desktop app runs in its own window as there.
    "workspace_launch_app": True,
    # 2.4.0 Workspace card: the person-only actions on the git repository a chat's root sits in, limited to that root
    # folder: its uncommitted changes, one file's diff, save and create a file, commit, discard one file or all
    # (services/workspace_repo.py, routes under /api/sessions/{id}/workspace/repo and .../file). Owner only.
    "workspace_repo_actions": True,
    # 2.4.0 Workspace card, Terminal: the read-only "Kairos" tab, every shell command this chat's replies ran with the
    # request that started it and its result line, read from the runs' kept timelines (services/chat_kairos_ran.py,
    # /api/sessions/{id}/workspace/kairos-ran). Owner only; it names folders, so machine access is needed.
    "workspace_kairos_terminal": True,
    # 2.4.0 Workspace card, Terminal: the person's own terminals in a chat, started in the folder the card shows
    # (services/chat_terminals.py over the Forge terminal engine, /api/sessions/{id}/workspace/terminals). The chat's
    # owner, an admin with machine access, and only on the computer Kairos runs on: never over Remote Access.
    "workspace_terminal": True,
    # 2.4.0 Workspace card, Website as drawn (Designs/Chats "Website"): the chat's running site under one line (Reload,
    # the address, Desktop / Phone, Open in the browser, Stop) in a framed view, and "Nothing is running yet" with the
    # command found and Start. The status read says so (`website_card`) and the suggestion also names a plain HTML
    # page to open instead (`page_path`). Start, Stop and who may use them are unchanged (services/forge_apps.py).
    "workspace_website": True,
    # Chats Workspace row 23: the Website section's Open in the browser works (the desktop app opens the system browser through its
    # existing bridge, only for the chat site's own 127.0.0.1 address and a port the chat started).
    "workspace_open_browser": True,
    # Chats Workspace row 13: a repository with very many files: the tree draws only the rows near the screen (overscan 12) and a burst
    # of file-change events repaints once every 100 to 200 ms (static/js/virtualRows.js, changeBatch.js).
    "workspace_large_repos": True,
    # 2.4.0 Workspace §3: an app's launch logs hide environment values (secret-looking NAME=value and any value the app
    # was started with), and a failed launch says how: port clash, network, timeout or exited, each with its own recovery
    # words (X-Launch-Failure and X-Launch-Recovery headers; services/forge_apps.py LaunchError). Off: logs as written.
    "workspace_launch_recovery": True,
    # An admin signed in from another device can restart the computer's desktop app into an update it has already
    # downloaded and verified (services/remote_update.py). Refused while replies, tasks, renders or calls are going. Off: hidden.
    "remote_update": True,
    # The same restart asked for from the paired iPhone app (GET and POST /api/phone/update): an admin's own phone, and the
    # account's password (and two-step code) typed again each time. Needs remote_update too. Off: the phone gets 404.
    "phone_update_restart": False,
    # 2.4.0 Workspace §2: a chat whose pinned folder was deleted says so (GET .../workspace/root-state) and offers
    # Reconnect (POST .../workspace/reconnect): a folder the admin names, vetted
    # as pinning always is (services/chat_workspace.py root_state, reconnect). Off: 404.
    "workspace_reconnect": True,
    # 2.4.0 Workspace card, Website: a desktop app (Designs/Chats "Website: a desktop app"). An Electron project's own
    # script is offered first; once started it runs in its own window, never in the card, with no port to preview. The
    # status read says `desktop` and names the app; "Show window" brings its window forward (Windows), and
    # /workspace/app/show-window answers only while this is on. Approval, Stop and who may use them are unchanged.
    "workspace_desktop_app": True,
    # 2.4.0 Kip, Reminders (Kip spec): reminders made by telling Kip in words (its fd_remind tool, listed only while on)
    # or with + in Today, posted as a Reminder notice when due by Kip's minute tick, Done and "In 10 minutes"
    # (services/kip_reminders.py, /api/front-desk/reminders, Kip's owner only). Off: no tool, no routes, no tick.
    "kip_reminders": True,
    # Kip's notices: the Inbox (All, Needs you, Reminders, Ideas), unread and the "New" line, snooze and hide
    # (services/kip_notices.py, /api/front-desk/notices). Off: 404, and the tick wakes nothing.
    "kip_notices": True,
    # Quiet hours with days and "Still gets through" (Reminders I set, Things that need me, Calls): core/reach_me.py
    # quiet_until. Off: quiet hours hold every day and let nothing through, as before.
    "kip_quiet_hours": True,
    # 2.4.0 Bots pages as drawn (Designs/Bots/spec.md, the "Kairos Bots" canvas): the 248 px Bots list beside every Bots
    # page, the home briefing, the page buttons in the desktop app's top bar, and the later sets. Read by the desktop UI from
    # GET /api/bot-pulse/features. Off: today's Bots pages. UI only; every action still goes through today's routes.
    "bots_redesign": True,
    # 2.4.0 Kip page as designed (Designs/Kip "Kairos Kip"): the face with its name pill, notices as gold cards, Kip's
    # replies as bubbles, the "New" line, a piece of work as one line, the call ended card, the dock, the right side
    # cards (centred, only as tall as their content), Settings in six groups and the pages under More. Off: the page
    # as before. Read by the page from the companion record (`page`); nothing else changes on the server.
    "kip_page": True,
    # 2.4.0 Notch (Designs/Notch/spec.md): the notch's new look (one 12 px corner, a line border, tiles, the app font,
    # less text), one panel layout, the Home prompt bar with its folder and permission knobs, the model list with
    # usage and the notch's own drop panel (static/js/notchShell.js, static/css/notch-v2.css; GET /api/notch/features).
    # Off: the notch as in 2.3.
    "notch_redesign": True,
    # 2.4.0 Notch: Stop on Kip's card ends the running turn (POST /api/chat/live/stop) and a finished reply can be
    # answered from the notch (POST /api/chat/live on that chat). Needs notch_redesign.
    "notch_actions": True,
    # 2.4.0 Notch: a call shows in the notch instead of the floating call when the person turns on "Show calls in the
    # notch" in Call settings (electron/call-float.js). Needs notch_redesign.
    "notch_calls": True,
    # 2.4.0 Chats, "Kairos working on files" (Designs/Chats spec, approved by David 2026-12-17), the screens over the Chat §2
    # backends, one flag per item. Each is on only while the backend it reads is on too (GET .../workspace/working-files
    # says which): 1A, one card per turn under a reply and Changes scoped to "This turn" (needs workspace_turn_changes);
    "chat_turn_card": True,
    # 2 A+B, the Following / Paused switch on the editor's tab row and the "Follow again" chip (needs chat_file_status);
    "workspace_following": True,
    # 3A, a file's state as a mark at the end of its row: tree, Changes, tab, "Now editing" (needs chat_file_status);
    "workspace_file_marks": True,
    # 4A, line notes that wait in the Workspace and go together, pinned to the version they were written on, never
    # moved without the person (needs line_comment_anchors).
    "workspace_line_notes": True,
    # Chats items 5 and 6 (2.4.0, approved by David 2026-12-18; Designs/Chats spec "Deliverable cards and desktop
    # states"). 5A: one preview card per thing a chat makes, opening it in the Makes side card (GET /api/makes/features);
    "chat_deliverable_cards": True,
    # Chats §4: one revision model for a make (core/chat_makes.py): a change built on an older revision is kept as a
    # branch instead of refused or overwriting, Restore makes a new revision, an export names the revision it holds
    # (routes/make_routes.py: POST .../versions/{n}/restore, .../branches/{n}/adopt, GET .../export?v=).
    "makes_revisions": True,
    # Chats item 5B: the Makes side card as drawn: kind and name header, "r3 of 3", Go to the message, a scoped change box.
    "makes_side_card": True,
    # Chats item 5B: a hidden app tab lets go of its running frame (a thumbnail stays) and comes back when shown again.
    "makes_evict_hidden": True,
    # Chats §4: a change request names the part it may touch: a document paragraph, a design layer, a code version
    # (video: Studio's own scope), carried on the make_change reference and checked before the change is saved; a
    # change outside it saves nothing (core/chat_scope.py).
    "chat_scoped_edits": True,
    # Calls: share your screen in a call (Kip, bot and Chats calls): one still frame per turn, held in memory for that turn only
    # (services/agent_calls.py).
    "call_screen_share": False,
    # Live video: a paired phone's camera in its own call, one still per turn by the same path and rules as a shared screen
    # (services/agent_calls.py). Off until the owner says yes to sending camera pictures to a model.
    "call_live_video": False,
    # Files in a room: a room message takes the attachments a bot chat takes, shows them, and each bot that answers gets them
    # (services/bot_room_files.py).
    "bot_room_files": True,
    # -- 2.4.0 backend stages 3 to 8 (branch claude/backend-stages-3-8) --
    # Token §2: a scheduled routine occurrence whose checks name the same source revision its last successful model
    # run was given is skipped as "unchanged_source" with no model call (core/bot_routine_checks.py). A finding with
    # no revision, and a run the person started, always run. Off: any finding runs the model, as before.
    "scheduled_check_skip": True,
    # Token §1: each provider call's attempt row is written as its usage arrives (not only when the run ends), with
    # its status, duration and purpose; a primary that failed before a recovery leaves a "failed" row
    # (core/runs.py attempts, run_attempts status/seconds/purpose). The new columns are filled either way.
    "attempt_rows_live": True,
    # Token §2: events from a connected app or webhook about the same item at the same version (its version, revision,
    # etag or updated time) merge into the one this routine already queued or handled, whatever their delivery id,
    # with the count and reason kept (services/bot_routines._coalesce_versions). An event without a version always runs.
    "event_version_coalesce": True,
    # Token §3: on the API and local surface, a whole-document read (repo file, vault note, spec, Library document)
    # that returns exactly the text this chat was already given for the same call answers with a pointer; the same
    # call right after the pointer returns it in full (core/result_reuse.py). Off: every read returns its text.
    "result_reuse": True,
    # Token §3: measure only. Per API or local chat, how often the start of the request (system text, then tool
    # schemas) changed and where, and what the deferred tool search keeps out against the round trips it costs
    # (core/prefix_watch.py; a "stable request start" part in /context/inspect). Off: nothing is measured.
    "stable_prefix_watch": False,
    # Bots §1: the job's root assignment id is the correlation id of work Kip routed: on Kip's route card
    # (assignment_id, correlation_id), read back with GET /api/front-desk/jobs/{id}, and the card updated once when the
    # job ends (services/kip_jobs.py). Off: the route card as before.
    "kip_job_correlation": True,
    # Bots §3: a job's brief as named facts; a change sends back to Ready only the cards that depend on a changed fact
    # (and the cards waiting on those), keeps the rest, and leaves a receipt (services/bot_brief_changes.py).
    "brief_invalidation": True,
    # Kip §1: every account's Kip pass is its own task, one at a time per account, rotating start, bounded wait
    # (core/front_desk_tick.py). Off: accounts one after another, as before.
    "kip_fair_tick": True,
    # Kip: a routine shown before it is enabled: rule, sources, zone, limits, expiry, next runs (services/kip_routine_preview.py,
    # POST /api/front-desk/routine-preview). Creates nothing.
    "kip_routine_preview": True,
    # Kip §2: private preparation: two open slots for a conflict, a one-page brief for a missing agenda, a reply draft
    # tied to its thread, a validated helper result (services/kip_prep.py). Nothing is sent. Off: not prepared.
    "kip_private_prep": True,
    # Kip §4: when delegation is unavailable, the work is offered to Kip to do himself, under the same permissions
    # (services/front_desk_routing.py). Off: the refusal as before.
    "kip_solo": True,
    # Kip §3: sensitive details open only after sign-in; Reach me texts say only that something is ready, and the
    # digest of still-useful work after Kairos was offline (services/kip_flow.py). Off: neither.
    "kip_flow": True,
    # Kip §1: each minute pass's actual lateness against its due time (previous start plus a minute) and how long it
    # took, logged when 5 s or more late and shown in Kip's status (core/front_desk_tick.py lateness()). Off: not measured.
    "kip_tick_lateness": False,
    # Kip §1 and §2: the morning note's window as instants across clock changes (four hours long), and ranking by
    # score, urgency, evidence recency, id after the hard exclusions (services/front_desk_proactive.py).
    "kip_schedule_rules": True,
    # Kip §3 and §4: contact intents per occurrence and step with a recheck just before dispatch (a dry run unless
    # kip_outreach_live), approvals bound to a payload digest, recipients, actor and expiry, receipts and follow-ups
    # (services/kip_contact.py, /api/front-desk/contacts, /receipts).
    "kip_contact_intents": True,
    # Kip §3: lets a contact intent actually go out through Reach me. Stays off until David says yes.
    "kip_outreach_live": False,
    # Kip §4: Kip's routes belong to a plan persisted before dispatch; a repeat of the same plan, step and revision is
    # answered from the record; cancel stops what has not started (services/kip_plans.py, /api/front-desk/plans).
    "kip_plans": True,
    # Token §5: a delegated card's review turn (it runs in the delegator's chat) records its run on the assignment, and
    # the job's usage (services/bot_team_work.py) counts it, also apart as review_usage. Off: not counted, as before.
    "review_turn_usage": True,
    # Studio D: a reference's style one trait at a time, with what each is based on; the person's locks win; the same
    # file is read once per account (core/style_traits.py, /api/style-references/{id}/traits and /select).
    "studio_style_traits": True,
    # Studio D (gaps): a reference you upload, read as a job with measured progress, a cancel and the range read; proposing
    # a style from its report on a model binding; the sample set beside its source at matched points; temporary frames
    # revoked on expiry or account switch; links marked context only (core/studio_references.py, core/style_compare.py,
    # /api/tab-studio/references, /api/style-references/{id}/compare).
    "studio_references": True,
    # Studio: read a reference video from a chosen point instead of from its beginning (needs studio_references;
    # core/studio_references.py `start_at`, POST /api/tab-studio/references).
    "studio_reference_start": True,
    # Studio: a video, channel, style or character can be narrated by one of the eight Kairos voices, made ahead of time on
    # this computer (needs pocket_voice; core/narrator_voices.py). Kokoro stays the default.
    "video_kairos_voices": True,
    # Studio E-F: one clock (half-open beat frame ranges, a 48 kHz sample clock) and the sound mix's own key
    # (core/video_clock.py, /api/videos/{id}/clock; the sync read carries the mix key).
    "studio_clock": True,
    # Studio F-G: the job drawer's typed state machines, leases, restart and retry (core/studio_jobs.py,
    # /api/studio/jobs; the sync read carries the drawer).
    "studio_jobs": True,
    # Studio render builder (gaps-studio): the camera's continuity at each join and a 9:16 composition per shot, with
    # alternate framing for a failing crop and never a stretch (core/studio_camera.py, /api/videos/{id}/camera-checks).
    "studio_camera_checks": True,
    # Studio render builder: the reviewer packet, the short motion loops, the eight-sheet limit shown, what was covered and
    # what was left out (core/studio_reviewer.py, /api/videos/{id}/renders/{file}/reviewer-packet).
    "studio_reviewer_packet": True,
    # Studio render builder: a shot part's key names every visible dependency, a mix is kept under its own key, parts are
    # leased while a job reads them and only unleased ones are pruned (core/video_shotcache.py, core/studio_leases.py).
    "studio_cache_keys": True,
    # Studio render builder: audio solo and mute, a fade linked to a beat, snapping to a narrated word and the prompt for
    # a sound that runs short (core/studio_audio_edit.py, core/video_tracks.py).
    "studio_audio_edit": True,
    # Studio render builder: the delivery read says Ready to preview, Master checked, Review incomplete or Posting blocked
    # (core/video_delivery.py status_label). A missing reviewer is a limitation, never a pass.
    "studio_delivery_status": True,
    # Voice §2 and §4: capture and playback states on the call (mute recorded and a spoken turn refused while muted;
    # a lost audio route pauses playback until the person resumes; End releases both); /api/agent-calls/{id}/capture
    # and /route.
    "voice_capture_state": True,
    # Voice §4: what is kept of a call's words, shown with the call, and DELETE /api/agent-calls/{id}/transcript.
    "voice_transcript_control": True,
    # Two-step sign-in for Remote access (Designs/Two-factor/spec.md): 10 one-time recovery codes (hashes only),
    # tries left on a wrong code, "30 days on this browser" (off unless ticked), turning it off with the password and the
    # app's code. The Kairos computer itself asks too. A recovery code signs in, pairs the
    # iPhone app and, with the password, resets two-step (off, or a new app); nothing else. For five minutes after
    # signing in with the last one, that session sets up a new app with the password alone (F108). /api/auth/two-step...; the TOTP itself is core/auth.py's.
    "two_step_signin": True,
    # The Bots home briefing (Designs/Bots spec set 1; services/bots_briefing.py): Later on a needs-you row, Stop all,
    # a working bot's progress, a review's picture and a team's proposed facts in the inbox.
    "bots_briefing": True,
    # 2.4.0 Studio, the approved Editor design (Designs/Studio - Editor/spec.md, 2026-12-15): a video opens as Chat, Shot plan and
    # Timeline with one top line, the inspector and the prompt bar under every section (static/js/studioVideo.js). UI only.
    "studio_editor_v2": True,
    # 2.4.0 Studio, the approved Content design (Designs/Studio - Content/spec.md, 2026-12-15): channels as chips over the
    # sections, a Libraries menu by the Studio tabs, the Overview's tiles, Approvals as cards (static/js/studioContentV2.js). UI only.
    "studio_content_v2": True,
    # Delete forever for one character or style in Recently deleted, refused while anything still uses it
    # (core/content_trash.purge_item); the desktop asks first, naming it, and says it cannot be undone.
    "studio_delete_forever": True,
    # A room's work for the person to review (Designs/Bots spec, third set; services/bot_room_review.py): reassign with
    # candidates, files for review posted in the room, pinned notes, approve (releases only dependants) or feedback,
    # each file's revisions.
    "bots_room_review": True,
    # The Bots Make page's one sentence: a bot (the /api/agents/configured shape) or a team draft from one model call on
    # the person's own connection, only when they press Draft (services/bot_make_draft.py). Nothing is made.
    "bots_make_page": True,
    # The 2026-12-18 call screens (Designs/Call setup/spec.md, services/agent_calls.py): Keep it 7 or 30 days or until
    # deleted (an hourly sweep deletes the words), the recap on the summary (decided, saved, open, links, sent) and the
    # person's edits to it with PUT /api/agent-calls/{id}/recap.
    "call_recap": True,
    # Audit gaps, Voice (2026-12-19), each off by default:
    # Voice §3 natural sound: a spoken projection of a written answer (verbatim on request), a locale clause buffer,
    # prefetch and underrun handling, join silence, the person's pace and pronunciation guide, a calm Kip and one stable
    # voice per bot (core/voice_natural.py).
    "voice_natural": True,
    # Kairos Voice speaks with Pocket (core/pocket_voice.py): eight voices, Eve first, on any computer's processor, heard
    # while they are made. Kokoro stays the backup and keeps its voices. Needs its download; off: Kokoro as before.
    "pocket_voice": True,
    # Kokoro, Whisper (with its graphics card helper) and the Kairos voices give their memory back after ten minutes unused
    # and load again on the next use (services/speech_idle.py, core/engine_idle.py). Never during a call, Open Mic,
    # dictation, reading aloud, captions or a narration. Off: they stay loaded until Kairos closes.
    "speech_idle_release": True,
    # Voice §2 and §4 events: participant, sequence and consent scope on a call's voice view, "reconnecting" as its
    # primary state, the heard-boundary and stale-chunk generations on every transport (services/agent_calls.py).
    "voice_events": True,
    # Voice §2 "Stop a tool action": audio stopped and job cancelled as two separate results, the job only when its run
    # acknowledged the stop (services/agent_calls.py stop_work).
    "voice_stop_results": True,
    # Approving an action by voice: read-back, a confirm phrase, the paired device only, logged, one action per yes
    # (core/voice_approval.py). Goes through core/permissions.py; unclear audio never counts.
    "voice_approval": False,
    # Voice §3 interrupt key and push-to-talk fallback: Escape interrupts the voice, and when full-duplex listening cannot
    # work (no echo cancellation, or the voice keeps hearing itself) the call turns to hold to talk and says so.
    "voice_duplex_fallback": True,
    # Voice §4 browser call: the call on top in a Document Picture-in-Picture window, floating when you switch tabs, the
    # tab title "● Call · 2:14" (static/js/callBrowserFloat.js).
    "call_browser_float": True,
    # Voice §4 keep the call alive while switching Kairos tabs, for every call kind, and ask before the page is closed or
    # reloaded while one is on (static/js/callKeepAlive.js; scripts/test_call_keep_alive.cjs audits each kind).
    "call_keep_alive": True,
    # Voice §5 what is kept, shown before the call and as a chip after, and notification previews that say only
    # "Call in progress" (static/js/callKeptNotice.js).
    "call_kept_notice": True,
    # Voice §5 private captions in a Chats call: one card over the call bar with the line being said, this screen only
    # (static/js/chatCallCaptions.js).
    "call_captions": True,
    # Kip's call page "Finish speaking": sends what you have said now instead of waiting for a pause (static/js/kipCall.js).
    "call_finish_speaking": True,
    # Kip's reorganised Settings (Designs/Kip/spec.md; services/kip_settings.py): Custom rules per kind and the safety
    # switches, judged in core/bot_policy.py; export and forget; what Kip watches and how often.
    "kip_settings_v2": True,
    # The Workspace terminal over Remote Access (Tailscale, never the public address), only with two-step sign-in on
    # for that admin, in a browser (routes/chat_workspace_routes.py terminal_user). Off: the Kairos computer only.
    "workspace_terminal_remote": False,
    # 2.4.0 Chats, "Replies with pictures, video and files: like a document" (Designs/Chats, approved 2026-12-18): in a
    # Kairos reply, pictures and video players sit in place at the width of the text (up to 640 px), two pictures stack or
    # stand side by side, three or more show one large with thumbnails, a document shows its first page with Save and
    # Open, other files are gold links; and the viewer has its thumbnails down the left and the message box under it
    # (static/js/mediaReply.js, mediaViewer.js). The person's own attachments keep today's cards. GET /api/chat/media/features.
    "chat_reply_media": True,
    # The viewer's Mark up, Comment and Resize (services/chat_media_edits.py), each through core/permissions.py: marks are
    # attached to the message; Resize makes a new copy and leaves the original. Local only (Pillow). Needs chat_reply_media.
    "chat_media_tools": True,
    # The viewer's Remove background and Erase: a new copy, made on this computer by core/image_edit.py (a plain background
    # only; an area filled from around it), through core/permissions.py. No model and no paid service. Needs chat_reply_media.
    "chat_media_cutout": True,
    # Formulas in replies drawn as maths, from every model: $x$, $$x$$, \\(x\\), \\[x\\] and ```math blocks, never a price
    # (static/js/chatMath.js, chatMathModel.js; KaTeX from static/vendor/katex, loaded only when a reply has a formula).
    # Off: the source shows as text, as before. GET /api/chat/media/features `maths`.
    "chat_maths": True,
    # `> [!NOTE]`, tip, important, warning and caution (and "> **Note:**") in replies as a note box, the iPhone's look:
    # a gold bar on a gold tile (static/js/chatNotes.js). Off: a plain quote, as before. `notes` in the same read.
    "chat_note_boxes": True,
    # 6, peek A: hovering or holding the jump control while Kairos works shows "While you read" (the three newest steps);
    "chat_peek": True,
    # 6: Fill the window lays the Workspace card out as scope, editor and website, notes and checks, with "Back to the
    # chat" (Esc) and the "notes kept, not sent" card back in the chat (GET .../workspace/desktop-states says which).
    "workspace_fill_window": True,
    # -- iPhone Chats redesign (2026-12-19; routes/phone_chats_routes.py, specs/phone-api.md "Phone Chats") --
    # Read-only answers the phone's Chats screens draw: the workspace header (folder name and files changed, never
    # the path), the Website section's status, three new-chat suggestions from the person's own chats and calendar,
    # the context percent after compacting, which other model to switch to at a usage limit, and Home's words.
    # Off: each of those routes answers 404 and the phone leaves the piece out, as before.
    "phone_chats_reads": True,
    # The running site of a chat's Website section, proxied through the paired address for a paired phone only
    # (GET only, sandboxed, the chat's own port on 127.0.0.1). Start and stop stay on the computer. Off: 404.
    "phone_website_preview": True,
    # One read for the phone: a chat's files, its images and its drafts (documents and apps made in it), each with the
    # address of the existing route that opens it (field report item 36, GET /api/sessions/{id}/phone/library). Owner
    # only, read only, nothing new is served. Off: 404.
    "phone_chat_files": True,
    # A paired phone's Reconnect on a connector account: one OAuth account's sign-in link (the same link adding the
    # account makes). Adding, changing and removing connectors stay on the computer. Off: 404.
    "phone_connector_reconnect": True,
    # A paired phone reads one file of a chat's workspace and its change, read only, with the desktop's own owner check
    # and path confinement; when it cannot be shown the answer carries a reason (routes/phone_chats_routes.py phone_file).
    # Off: 404.
    "phone_workspace_read": True,
    # Tool steps carry started_at and ended_at (Unix seconds) in the live tool_step packets and in the saved reply's
    # work steps (services/chat_service.py, core/work_steps.py). Additive. Off: neither field, as before.
    "step_times": True,
    # -- 2.4.0 audit gaps, Bots and Teams (branch claude/gaps-bots-aa6fd5), each off by default --
    # Bots §1: a room with no lead asks the person once per conversation who should take an open request, with up to
    # three members suggested by the tools their grants allow and who is free (services/bot_room_lead.py). Off: "Mention
    # a bot with @", as before.
    "room_lead_ask": True,
    # Bots §1: a question, or work one bot can finish, sent in Goal mode goes to that one bot instead of a team goal
    # (services/bot_room_lead.py single_owner). Off: every Goal-mode message starts a team goal, as before.
    "room_simple_work": True,
    # Bots §1: the job read model's rows also carry account, team, room, goal, due time, cost ceiling and the card's
    # flow state (services/bot_team_work.py). Needs team_work_view. Additive.
    "team_work_fields": True,
    # Bots §2: before delegated work is admitted, the folders it is given must be readable by the assignee: inside the
    # room's folder for a room assignment, readable here, and allowed by its grant ceiling (services/bot_team_dispatch.py
    # source_denial). Off: folders are checked only by card_input_scope, as before.
    "dispatch_source_access": True,
    # Bots §2: cards that write the same artifact run one at a time and a write made on an older revision of it is
    # refused at finish; cards that only read run side by side within the lanes (services/bot_card_concurrency.py).
    "card_write_serialize": True,
    # Bots §2: a card's state as proposed, ready, working, review, accepted (blocked with its reason and who must act);
    # a declined result goes back to ready with a new generation, and a completion from an older one changes nothing
    # (services/bot_card_states.py, POST /api/bot-assignments/{id}/decline).
    "card_state_flow": True,
    # Bots §2: a failed or stopped handoff offers retry, reassign or finish with what is done; finishing settles the
    # job with its completed parts and names what is missing (services/bot_handoff_recovery.py).
    "handoff_partial_finish": True,
    # Bots §2 and Token §5: a job may carry a money ceiling beside its input ceiling; dispatch refuses and a card waits
    # once the job's priced runs reach it (services/bot_cost_ceiling.py, PUT /api/bot-assignments/{id}/cost-ceiling).
    "team_cost_ceiling": True,
    # Bots §3: review evidence names each artifact with its id and revision, the sources the run read and the items it
    # left unresolved, and the reviewer sees them (core/bot_assignments.py evidence). Needs review_evidence_v2.
    "review_evidence_v3": True,
    # Bots §3: before a model reviews, the result's files must be in the format the brief asked for (and JSON must
    # parse) and must have been written by this run; otherwise the card is held for the person
    # (services/bot_review_prechecks.py, from agent_handoff._review_precheck).
    "review_format_checks": False,
    # Bots §3 and §4, the room page: a Work side card with each assignment's review (files, revisions side by side,
    # pinned notes, approve or send notes), reassign and finish, brief changes with links to the accepted versions,
    # and the catch-up fold from /catch-up (static/js/botsRoomWork.js). UI only; reads bots_room_review, room_catch_up.
    "bots_room_work": True,
    # Bots §4: the post guard tells a visible message from an internal state change (which is recorded, never limited),
    # measures room silence apart from stalled work, and leaves a refused post's state in the owner's inbox
    # (services/bot_room_guard.py, services/bot_room_quiet.py).
    "room_guard_split": True,
    # Bots §4: the person taking a room's work over privately holds the room's other bots until they hand it back
    # (services/bot_room_takeover.py, POST/DELETE /api/bot-rooms/{id}/takeover).
    "room_private_takeover": True,
    # Bots §4: removing a bot from a room stops its queued work there at once; queued cards are checked again after a
    # bulk change; a change's Undo says which scopes it restores (services/bot_access_revoke.py).
    "removal_revokes_queued": True,
    # Individual bots: a profile with the last verified result, this month's spend and the outward switches
    # (services/bot_profile_card.py, GET /api/agents/{id}/profile-card).
    "bot_profile_v2": True,
    # Individual bots: the outward switches Post publicly, Spend money and Delete for good (services/bot_outward.py),
    # judged in core/permissions.py ceiling_denial. On for a bot at Full and off below, until the person sets one.
    "bot_outward_switches": True,
    # Individual bots: a routine is tried with sample inputs (no model call: the prompt it would send and the access it
    # needs); one with {blanks} to fill needs a clean try before its schedule turns on (services/bot_routine_dry_run.py).
    "routine_dry_run": True,
    # Individual bots: editing a bot shows the jobs, routines and rooms the change affects (services/bot_edit_impact.py).
    "bot_edit_impact": True,
    # Individual bots: a bot's room post that repeats the person's private words to a bot is held, never copied into
    # the room (services/bot_private_copy_guard.py, from services/bot_rooms.py add_row).
    "room_private_copy_guard": True,
    # Shared contracts: a capability another package has not supplied answers as a typed "unavailable" result with a
    # reason and a recovery instead of a bare 404 (core/unavailable.py).
    "typed_unavailable": True,
    # Bots pages: Archived shows how many conversations and routines each archived bot keeps (GET /api/agents/archived).
    "bots_archived_counts": True,
    # Bots pages: "Message bots" on the Team map (static/js/botsMessageCard.js, F105): one message from the person to several of
    # their bots, a team or everyone, each in its own main conversation, with what happened for each. UI only: each send is
    # POST /api/bot-chat/{id}/send as from that bot's own page, and no tool leads to it.
    "bots_message_card": True,
    # Bots pages: "Hear it" on a bot's Work card plays the voice it speaks with (POST /api/bot-voice/preview); without a
    # local voice it answers unavailable, never a paid call.
    "bot_voice_preview": True,
    # Desktop Home: the built-in Home figure can be any of five paintings, or Rotate through them every five minutes
    # (static/js/homeScenes.js; Appearance > Home scene; read through GET /api/field/features). ON BY DEFAULT because
    # David asked for it in 2.4.0-beta.1; the default scene stays the current figure, so nothing changes until a person
    # picks one. Off: the figure alone and no picker.
    "home_scenes": True,
    # Shared know-how (specs/know-how.md): one account-wide set of small how-to cards (services/know_how.py, /api/know-how),
    # the read_know_how tool, and the card routes. Off: no store is opened, no tool is listed.
    "know_how": True,
    # Needs know_how. At the start of a Chat, bot, Kip or routine turn, up to two matching cards (1,200 characters at most)
    # are added to that turn's message from local search, no model call. Off: the turn is byte-identical.
    "know_how_lookup": True,
    # search_vault (core/vault_tools.py) for every model, Claude and Codex too: it answers with the passages themselves,
    # their note and the names of the linked notes, 3,200 characters at most, from an index of its own
    # (core/memory/vault_passages.py). Off: API and local models get snippets of whole notes, the others search the files.
    "vault_passages": True,
    # Needs know_how_lookup. In a voice call the same matching cards stand beside the person's words for that one spoken
    # reply (know_how_lookup.for_call, services/agent_calls.py turn); never kept in the call or the chat, never in a
    # group call. Work a call starts looks cards up by itself, with or without this.
    "know_how_calls": True,
    # Needs know_how. After a turn or run that worked and used real tool steps, one cheap tool-free helper call drafts or
    # updates a card (services/know_how_learner.py). No helper model set: nothing happens.
    "know_how_learner": True,
    # Background text jobs (services/bot_side_jobs.py: learning, a bot's memory upkeep) also run on Codex and Antigravity
    # sign-ins, tools off; and learning picks from every model the person has connected (know_how_learner.engines):
    # Claude on Haiku first, then the others, the next one when one fails. Off: Claude, API and local models only, and
    # learning runs on the helper model alone.
    "side_jobs_any_model": True,
    # Needs know_how. Sharing a bot's own skill follows its approval level (services/bot_skill_shares.py): at Full it goes to
    # every bot at once, with a line and Undo in Bots > Inbox > Activity; below Full one line waits in the Inbox. A skill
    # written while outside text was in the turn always waits. Off: a bot's own request waits at the top of its Skills.
    "skill_sharing_by_level": True,
    # Needs know_how and know_how_learner. Offers to turn learning on, once per account (/api/know-how/offer): a card on Bots home, and a
    # switch, already on, on the last step of first run. Off: learning is turned on in Settings only.
    "learning_offer": True,
    # The one About you profile (services/bot_profile.py) also reaches Chats and Kip, capped at 1,500 characters.
    "know_how_profile": True,
    # The owner's decision of 2026-12-21: a bot at Full, and Kip at Full with his full access on, goes ahead without
    # asking except for the rows of one table (core/full_autonomy.py): money, a delete for good, security, a stranger or
    # a command after outside content, what the person asked to be asked or Settings promises to ask, and a used-up send
    # allowance. Such a step is parked (services/parked_steps.py) while the rest of the work carries on. Off: every decision is as before.
    "full_autonomy": True,
    # A custom tab a person made loads its data over the Kairos web address too: its own declared routes, for a signed-in
    # account that can see the tab (core/remote_tunnel.py _tab_may_answer). Off: only the CRM, School and Studio tabs do.
    "tab_routes_remote": True,
    # Archiving chats (core/chat_archive.py, /api/chat-archive): Archive in a chat's menu, Select, the Archived list and the
    # bar in an archived chat. Off: no such buttons and no route; a chat archived earlier stays archived.
    "chat_archive": True,
    # Needs chat_archive. The archive_chats tool (core/chat_archive_tools.py) for Kairos's own chats and Kip: one card to look
    # over, apply and undo; at Full it goes ahead and the card has Undo. Off: no such tool.
    "chat_archive_from_chat": True,
    # A bot that answers in an ordinary project chat (core/chat_bot.py, /api/chat-bot): "Bot" in the + card and Chat tools,
    # the bot's face and name on its replies, and the bot's own approvals and connections with this chat's project only.
    # Off: no such rows and no route, and Kairos answers in every ordinary chat.
    "chat_bot": True,
    # Notifications reach the iPhone app without anyone typing a relay address: the relay Kairos runs is used unless an
    # admin chose their own or off, and the pairing page says whether they work (core/phone_push.py). Off: an address must be set.
    "phone_push_default": True,
    # Any chat changes Kairos's settings when the person asks (services/settings_catalog.py, services/chat_settings.py; tools
    # find_settings and change_setting). Everyday settings change at once with Undo; safety, spending, permissions, night hours
    # and posting ask on one card every time, at Full too, and never in a run nobody watches; keys and passwords only open
    # their page. Off: the tools are not listed, and Kip keeps his own six settings.
    "settings_from_chat": True,
    # A call looks things up and makes everyday changes itself, at once, through the same tools and the one gate as a chat; the rest
    # goes to the chat's or Kip's own turn with all its tools (services/call_reach.py). Off: a call only hands work on.
    "call_reach": True,
    # Every model knows the app it is in: a short text of its areas at the start of each conversation, and the read tool app_map,
    # which says where a thing is, whether it is on and which tool does it, and finds the person's own chats, projects, bots and
    # notes by name (services/app_map.py). Off: neither is there, and a prompt is as it was.
    "app_map": True,
    # What else a person does in the app, for their own chats and for Kip: open a page in the window in use, see what a page shows,
    # a chat's name and star, projects, an automation now, a vault note, and any added tab through its hooks `look`, `changes` and
    # `change` (services/app_reach.py). A setting kept on a device changes in the window that holds the call. Off: none of these.
    "app_reach": True,
    # A step held that way also shows as a card in the bot's or Kip's own conversation, with Deny and Allow once
    # (services/parked_steps.py `cards_for`, GET and POST /api/bot-cards). Off: only its Inbox row, as before.
    "parked_step_cards": True,
    # Every model is told the same few shapes Kairos draws (a mermaid diagram, a note box, a formula, a table), so a
    # reply looks the same from any of them (core/system_prompt.py `reply_shapes`; evals/side_by_side); diagrams are
    # drawn in the colours of the theme (static/js/chatMermaid.js).
    "reply_shapes": True,
    # Studio > Content: Delete in a channel's Settings. It moves to Recently deleted for 30 days with its posts and
    # numbers, never while a post of it is on its way (core/content_trash.py, kind "channel").
    "studio_channel_delete": True,
    # Posts a week, chosen per channel in its Settings (0 to 21). The team plans within it and hands-off posting stops at
    # it; a channel without a choice keeps about one post a day (services/content_studio/store.py `post_cap`).
    "studio_posts_per_week": True,
    # Undo on a line of Kip's Recent activity whose change has a receipt (services/kip_full_access.py records it,
    # POST /api/bot-automation-changes/{id}/undo carries it out), with what became of it: undone, too late.
    "kip_activity_undo": True,
    # Leaner steps on the contained browser (core/computer.py, core/computer_driver.py): inside a group, one picture for a
    # step's end and the next one's start when nothing happened between them, and a short check instead of the 250 ms
    # between two texts typed into fields of a page where nothing listens for typing. Before every press the whole wait
    # stays: a button may start to work only then. Off: the fixed wait and a picture each time.
    "computer_quick_steps": False,
    # In a group of computer steps, a click or type may name its control by role and exact name instead of a ref, and a
    # wait may wait for one to appear, be enabled or go away (core/computer.py `_check_control`). Looked up fresh, it must
    # be the one visible, enabled match, and it goes through every check a ref does. Off: refs and coordinates only.
    "computer_named_controls": True,
    # A model puts a video from the chat into a Studio video at a time ("put this clip at 0:05", tool video_add_clip in
    # core/video_tools.py): only one the person attached there, one a connected app returned there, or a finished render of that chat's videos. Off: no
    # such tool, and a clip is added in Studio's editor.
    "studio_clip_from_chat": True,
    # The Claude Code process of a chat nobody uses closes after an hour, and the longest unused go first while more than
    # six are open; the next message resumes the same session and replays nothing (services/chat_idle_close.py). Never
    # with work, a question, a queued message or a call in the chat. Off: it stays open until Kairos closes.
    "chat_idle_close": True,
    # A bot that accepted a teammate's result may copy the pictures of the designs that work made into its own film, while
    # it goes on with the same job (services/bot_run_made.py `picture`): only as they stood in the version it accepted,
    # only within one team and one account, never a change to the design. Off: each bot reaches its own only.
    "bot_accepted_results": True,
    # What a connected app returned stays on the reply as it was, the same for every model: its pictures, video, sound and
    # files as the chat's own (fetched by the server once, checked and limited), its structured content, progress, app and
    # account (core/app_results.py, core/app_media.py; specs/connector-results.md). What the model reads is unchanged.
    # Off: a connector's step keeps only its chip and its text.
    "chat_app_results": True,
    # An app's own page in the chat (the public MCP Apps extension; core/app_views.py), in a sandboxed frame that reaches only
    # what its server declared; a call from the page goes through the permission gate as the app's own request and asks the
    # person each time unless it is a plain read. Needs chat_app_results. Off: servers are not told that Kairos shows pages.
    "chat_app_pages": False,
    # Before a connected app's tool spends credits or money, or carries a file of the chat away, the person is asked each time,
    # at Full access and in Auto too, with what the app's own price tool says it costs and what is left, else "price unknown"
    # (core/app_spend.py). A paid request that got no answer is not repeated without a question that says so. The same for the
    # calls Claude Code makes itself and for those of an app's own page. Needs chat_app_results. Off: a connector's tool is
    # judged by its mode and the chat's level alone, as before. Both on since 2.4.0 beta 2; chat_app_pages has its own switch.
    "connector_paid_calls": True,
    # Higgsfield as an ordinary connector on Settings > Connectors instead of a provider behind `creative_tools`, with its
    # sign-in and choices moved there at the next start, and back when it is off again (core/creative_move.py). It does nothing
    # without connector_paid_calls, so nothing of it runs without the question. Off: Higgsfield stays behind creative_tools, as
    # before.
    "higgsfield_connector": True,
    # A person's message to an API or local model waits at most 3 seconds for the chat's connectors together; one that has not
    # answered goes on connecting, the model is told which, and its tools join the search during the same reply or with the next
    # message (core/external_brain.py `_absorb`). A run nobody waits for waits for all. Off: every first message does.
    "connector_first_wait": True,
    # When a chat is opened or its folder chosen, that folder is read for undo before the first message, one folder at a time,
    # the newest first; a message takes over what was read (core/file_checkpoints.py `read_ahead`). Off: the first message
    # reads it. Either way no reply starts before the folder can be restored.
    "folder_read_ahead": True,
}


def _overrides() -> dict:
    stored = settings.get_setting("host_features")
    return stored if isinstance(stored, dict) else {}


def enabled(name: str) -> bool:
    if name not in FEATURES:
        return False
    value = _overrides().get(name)
    return value if isinstance(value, bool) else FEATURES[name]


def advertised() -> dict[str, bool]:
    overrides = _overrides()
    return {name: overrides[name] if isinstance(overrides.get(name), bool) else default
            for name, default in sorted(FEATURES.items())}
