# services/

Domain logic behind the routes. Routes stay thin and call these; these call
`core/`.

## Where things are

- **Chat:** `chat_service.py` (one live brain per session), `chat_live.py`
  (server-owned turns, broadcast to every open client), `chat_background.py`,
  `chat_summary.py`, `background_tasks.py`. The viewer's picture tools (Mark up, Comment, Remove background, Erase, Resize; host features `chat_media_tools`, `chat_media_cutout`; local edits in `core/image_edit.py`): `chat_media_edits.py`. Nested chats (a chat's child chats, their reports, the
  Session Rail's family, deleting a parent): `chat_family.py`. The Session Rail's Environment and Connectors: `chat_rail.py`. The header's permission mode and model: `chat_controls.py`
  (one path for the header and for words); `chat_text_controls.py` applies a typed header command or approval.
  A chat's read-only workspace (roots derived from the files its own tools wrote, tree, file, changes; owner only): `chat_workspace.py`; with host feature `workspace_line_ranges` a file too large to read whole is read as ranges of up to 2,000 lines (`read_range`, which also counts the file's lines within its scan limit); path confinement shared with Forge: `confined_files.py`. The person-only repository actions on that workspace's git repo, limited to the root (host feature `workspace_repo_actions`): `workspace_repo.py`. The Terminal's read-only "Kairos" tab, the shell commands this chat's replies ran (host feature `workspace_kairos_terminal`): `chat_kairos_ran.py`. The person's own terminals in a chat, started in the folder the Workspace card shows (host feature `workspace_terminal`; the Forge terminal engine, never over Remote Access): `chat_terminals.py`. The chat's running site (`forge_apps.py` `chat_suggest`, `chat_start`, approval first); host feature `workspace_website` marks its status read for the card's drawn Website section and names a plain page to open instead. With host feature `workspace_desktop_app` an Electron project's own script runs as a desktop app in its own window (no port, nothing previewed; `show_window` brings it forward on Windows). Host feature `workspace_launch_app` marks the status read so Code and Changes offer Start app; it uses the same `chat_start` and its once-only approval of the exact command and folder. What happens to each file a live turn writes (writing, saved, checking, passed or failed, from the turn's own events): `chat_file_status.py`.
- **Agents:** `agent_service.py`, `agent_handoff.py`, `agent_calls.py` (calls; with host feature `chat_calls` also a Chats session's call as Kairos, its lines written into the chat, its work run as the chat's own turn; with host feature `call_recap` a saved transcript kept 7 or 30 days or until deleted, swept hourly, and the recap on the call summary, which the person can edit),
  `agent_memory_upkeep.py`, `swarm_service.py`. Bots mode (2026-10-28): `bot_record.py`
  (fields, upgrade, defaults, presets, configured create), `bot_threads.py` (thread
  fields on sessions), `bot_names.py`.
- **Scheduled work:** `task_service.py` (tasks and board cards),
  `trigger_service.py` (webhooks), `hook_service.py` (lifecycle hooks).
- **Forge:** `forge_sessions.py`, `forge_projects.py`, `forge_git.py`,
  `forge_session_git.py`, `forge_apps.py`, `forge_terminals.py`,
  `forge_project_files.py`.
- **Skills and the store:** `skills_service.py` (seeds `skill_templates/`),
  `skill_curator.py`, `skills_guard.py`, `skill_linter.py`, `store_catalog.py`,
  `store_publish.py`, `remote_skill_source.py`.
- **Personal data:** `notes_service.py`, `calendar_service.py`,
  `email_service.py`, `documents_service.py`, `home_week.py`. Settings > Connectors: `connector_page.py`.
- **Models and devices:** `model_setup.py`, `cookbook_service.py`,
  `mobile_notifications.py` (the one push sender: Web Push to browsers, the
  push relay to paired iPhones), `bot_push.py`, `github_account.py`,
  `phone_home.py` (the iPhone app's Home at a glance).

## Rules

- Every read of per-person data is scoped to its owner.
- Live turn state belongs to `chat_live.py`; the UI only mirrors it.
- Forge never runs a shell for git; it uses the fixed recipes in `forge_git.py`.

## Bots redesign, Phases 1 to 3

- `bot_app_adapters.py`, `bot_app_triggers.py`, `bot_attention.py`, `bot_automation_changes.py`, `bot_avatar_service.py`.
- `bot_cards.py`, `bot_chat_service.py`, `bot_connection_catalog.py`, `bot_connections.py`, `bot_goal_runs.py`.
- `bot_grants.py`, `bot_highlevel.py`, `bot_keys.py`, `bot_limit_resets.py`, `bot_logins.py`.
- `bot_mcp_config.py`, `bot_memory.py`, `bot_memory_capture.py`, `bot_memory_dream.py`, `bot_memory_entries.py`.
- `bot_memory_journal.py`, `bot_memory_recall.py`, `bot_memory_store.py`, `bot_memory_upkeep.py`, `bot_onepassword.py`.
- `bot_profile.py`, `bot_profile_history.py`, `bot_resource_fields.py`, `bot_routines.py`, `bot_setup_import.py`.
- `bot_side_jobs.py`, `bot_skill_import.py`, `bot_skill_learning.py`, `bot_skill_library.py`, `bot_skill_review.py`.
- `bot_skill_sharing.py`, `bot_skills.py`, `bot_turn_context.py`, `bot_x_research.py`.

Bots Phases 4-6 (teams, front desk, workbench, data, usage, lifecycle, voice, onboarding):
- `bot_apps.py`, `bot_audience.py`, `bot_backup.py`, `bot_browser_profiles.py`, `bot_chief.py`.
- `bot_data.py`, `bot_data_cards.py`, `bot_data_charts.py`, `bot_data_guard.py`, `bot_data_load.py`.
- `bot_departments.py`, `bot_fallback.py`, `bot_help.py`, `bot_incidents.py`, `bot_keep_warm.py`.
- `bot_onboarding.py`, `bot_package.py`, `bot_package_import.py`, `bot_package_sections.py`, `bot_peers.py`, `bot_report.py`.
- `bot_room_events.py`, `bot_room_goals.py`, `bot_room_guard.py`, `bot_room_holds.py`, `bot_room_turns.py`.
- `bot_rooms.py`, `bot_scout.py`, `bot_setup.py`, `bot_spend.py`, `bot_sweeps.py`.
- `bot_team_changes.py`, `bot_team_memory.py`, `bot_trace.py`, `bot_usage.py`, `bot_usage_alerts.py`.
- 2.4.0 stage 4 (host features, off by default): `bot_team_dispatch.py` (checks before delegated work is admitted, a card's input scope, its start against the job's input ceiling), `bot_room_catchup.py` (a room from the last read, one bot's evidence), `bot_team_work.py` (one job's read model).
- 2.4.0 stage 3, Token §2 (host features, off by default): `bot_context_plan.py` (a bot turn's resources planned per section; a resumed CLI thread gets only what changed), `bot_context_rebuild.py` (the same for an API or local model, decided from the message list Kairos holds; a removed section is cut out of that list).
- 2.4.0 stages 4 and 7 (host features, off by default): `kip_jobs.py` (one correlation id, the root assignment, from Kip's handoff to its job's outcome, reported once on the route card), `kip_plans.py` (Kip's plan id persisted before dispatch; a repeat does not hand on twice; cancel), `kip_contact.py` (Kip's contact intents, idempotent per opportunity revision and step; dry run unless `kip_outreach_live`, which sends through Reach me after the one gate as Kip, a bound approval and a recheck, and allows one urgent call (`urgent_call`); approvals bound to the payload digest; receipts and follow-ups), `kip_prep.py` (host feature `kip_private_prep`: private preparation: two open slots, a one-page brief, a reply draft tied to its thread, a validated helper result with one repair, swept when a source is revoked), `kip_flow.py` (the tick job joining prep to contact: intents, the owner's rules, follow-ups, the digest after Kairos was offline; text says only that something is ready, details only through the owner route; features `kip_flow`, `kip_contact_intents`), `kip_routine_preview.py` (host feature `kip_routine_preview`: a routine shown before it is enabled; creates nothing), `bot_brief_changes.py` (a changed brief invalidates only the cards that depend on the changed facts, with a receipt). `kip_settings.py` (host feature `kip_settings_v2`: Kip's Custom rules per kind and safety switches, judged inside `core/bot_policy.py`; export and forget his notebook; watch sources and cadence). `bot_room_review.py` (host feature `bots_room_review`: a room's work for the person: reassign with candidates, files for review posted in the room, pinned notes, approve releases only dependants, each file's revisions). `bot_make_draft.py` (host feature `bots_make_page`: a bot or team drafted from one sentence, one model call when the person presses Draft, nothing made). `bots_briefing.py` (host feature `bots_briefing`: Later on an inbox row, Stop all of the person's own bots, a working bot's progress, a review's picture from its run's checkpoint, a team's proposed fact as an inbox row).
- `bot_voice.py`, `bot_widgets.py`, `bot_workbench.py`, `front_desk.py`, `front_desk_brief.py`.
- `front_desk_cards.py`, `front_desk_onboarding.py` (Kip's scripted first run, no model call), `front_desk_drafts.py`, `front_desk_ledger.py`, `front_desk_make.py`, `front_desk_routing.py`.
- `kip_reminders.py` (Kip's reminders, host feature `kip_reminders`: set in words with `fd_remind` or from Today, posted as a Reminder notice by the minute tick in `core/front_desk_tick.py`, Done, snooze; /api/front-desk/reminders).
- `kip_full_access.py` (Kip's full access, on by default; the owner turns it off with `front_desk.save_full_access`, POST /api/front-desk/companion `{"full_access": false}`, kept in Kip's state.json; Kip cannot change it). With it on, Kip lists, reads and prompts the owner's chats, reads and changes the owner's settings and other bots, reaches every connector unless Access names his tools, reads every inbox whose read switch is on, tells the owner through Reach me when a task waits on them, and does what the person asks in his conversation without asking each time. Every change still goes through `core/permissions.py` on his revocable standing rules; a tainted turn asks; Stop everything stops him; each action is in his activity. Tools: `core/kip_tools.py`.)
- `kip_notices.py` (Kip's notices, host feature `kip_notices`: the Inbox read from Kip's own cards (Needs you, Update, Reminder, An idea, Your morning note), unread and the "New" line, snooze back unread with a device notice, hide; /api/front-desk/notices).
- `front_desk_panel.py` (what Kip's Details panel reads: accounts, quiet hours, devices, activity; read only, /api/front-desk/panel), `front_desk_suggestions.py`, `front_desk_tasks.py`, `front_desk_watch.py`, `front_desk_work.py`.
- Kip's identity lives in `front_desk.py` (`companion()` and `save_companion()`, served by /api/front-desk/companion): the display name ("Your Kip" until named), the look (the bot's own avatar, ink round by default; only Kip may use the ink body and the muted colours: `validate_avatar(..., kip=True)`) and the setup state (`onboarding`) in the account's front_desk/state.json.

## 2.4.0 audit gaps, Bots and Teams (host features, all off by default; tests `scripts/test_bots_gaps_work.py`, `scripts/test_bots_gaps_rooms.py`, `scripts/test_bots_provider_matrix.py`)

- Rooms: `bot_room_lead.py` (`room_lead_ask`: a room with no lead asks once with suggestions; `room_simple_work`: a question or simple work goes to one bot), `bot_room_quiet.py` (`room_guard_split`: visible posts vs internal state changes, silence vs stalled work, a held post's state in the inbox), `bot_room_takeover.py` (`room_private_takeover`), `bot_private_copy_guard.py` (`room_private_copy_guard`), `bot_room_work.py` (`bots_room_work`: the room Work card's one read).
- Work: `bot_card_states.py` (`card_state_flow`: proposed, ready, working, review, accepted; blocked with reason and party; decline bumps the generation), `bot_handoff_recovery.py` (`handoff_partial_finish`), `bot_cost_ceiling.py` (`team_cost_ceiling`), `bot_card_concurrency.py` (`card_write_serialize`: writes serialized by artifact revision), `bot_review_evidence.py` (`review_evidence_v3`, `review_format_checks`), `bot_access_revoke.py` (`removal_revokes_queued`), `bot_profile_card.py` (`bot_profile_v2`, `bot_outward_switches`), `bot_routine_dry_run.py` (`routine_dry_run`), `bot_edit_impact.py` (`bot_edit_impact`), `bot_archived_counts.py` (`bots_archived_counts`), `bot_provider_calls.py` (one delegation call from an Anthropic or OpenAI wire shape; typed unavailable answers via `core/unavailable.py`, flag `typed_unavailable`). Routes: `routes/bot_gaps_routes.py`.
