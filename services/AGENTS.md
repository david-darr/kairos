# services/

Domain logic behind the routes. Routes stay thin and call these; these call
`core/`.

## Where things are

- **Chat:** `chat_service.py` (one live brain per session), `chat_live.py`
  (server-owned turns, broadcast to every open client), `chat_background.py`,
  `chat_summary.py`, `background_tasks.py`. Nested chats (a chat's child chats, their reports, the
  Session Rail's family, deleting a parent): `chat_family.py`. The Session Rail's Environment and Connectors: `chat_rail.py`. The header's permission mode and model: `chat_controls.py`
  (one path for the header and for words); `chat_text_controls.py` applies a typed header command or approval.
  A chat's read-only workspace (roots derived from the files its own tools wrote, tree, file, changes; owner only): `chat_workspace.py`; path confinement shared with Forge: `confined_files.py`.
- **Agents:** `agent_service.py`, `agent_handoff.py`, `agent_calls.py`,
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
- `bot_voice.py`, `bot_widgets.py`, `bot_workbench.py`, `front_desk.py`, `front_desk_brief.py`.
- `front_desk_cards.py`, `front_desk_onboarding.py` (Kip's scripted first run, no model call), `front_desk_drafts.py`, `front_desk_ledger.py`, `front_desk_make.py`, `front_desk_routing.py`.
- `front_desk_panel.py` (what Kip's Details panel reads: accounts, quiet hours, devices, activity; read only, /api/front-desk/panel), `front_desk_suggestions.py`, `front_desk_tasks.py`, `front_desk_watch.py`, `front_desk_work.py`.
- Kip's identity lives in `front_desk.py` (`companion()` and `save_companion()`, served by /api/front-desk/companion): the display name ("Your Kip" until named), the look (the bot's own avatar, ink round by default; only Kip may use the ink body and the muted colours: `validate_avatar(..., kip=True)`) and the setup state (`onboarding`) in the account's front_desk/state.json.
