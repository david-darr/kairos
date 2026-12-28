# routes/

FastAPI routers, one file per area, mounted by `app.py`. Keep them thin: check
access, validate input, call `services/` or `core/`.

## Where things are

Chat: `chat_routes.py`, `session_routes.py`, `chat_archive_routes.py` (archived chats and the card for many; flagged), `chat_bot_routes.py` (a bot that answers in an ordinary chat; flagged), `background_task_routes.py`,
`run_routes.py`, `chat_media_routes.py` (the viewer's picture tools and their copies, flagged), `chat_workspace_routes.py` (a chat's read-only workspace, plus the flagged repository actions: save and create file, commit, discard; and the flagged terminals of a chat; every write here is desktop only, `core/route_access.py`, and a new one also calls `computer_only`). Agents and work: `agent_routes.py`, `task_routes.py`,
`trigger_routes.py`, `hook_routes.py`, `swarm_routes.py`. Forge:
`forge_routes.py`, `checkpoint_routes.py`. Skills and store: `skills_routes.py`,
`store_routes.py`, `addon_routes.py`. Integrations: `integrations_routes.py`,
`connectors_page_routes.py` (Settings > Connectors), `connector_routes.py`, `channels_routes.py`, `google_routes.py`,
`microsoft_routes.py` (Microsoft 365 accounts),
`email_routes.py`. Models: `model_routes.py`, `model_setup_routes.py`, `model_sign_in_routes.py`,
`cookbook_routes.py`. Accounts and settings: `auth_routes.py`,
`settings_routes.py`, `permission_routes.py`, `safety_routes.py` (kill switch, blocked recipients), `system_routes.py`,
`remote_routes.py`. Tools for Codex: `tool_routes.py`. A chat's makes, an app's sandboxed frame, Library > Makes, copies, an app's storage and the export: `make_routes.py`. What connected apps returned and their own pages: `app_result_routes.py` (flagged; `specs/connector-results.md`). The Kairos iPhone app:
`phone_app_routes.py` (pairing, session, paired phones, home, native push;
`specs/phone-api.md`) and `phone_tab_routes.py` (its tab list and the page a tab runs in; the page's one script is `static/phone/phoneTabHost.js`, outside `static/js` because it is not part of the web app or its demo). It shares the /api/phone prefix with the telephone
connection, `phone_routes.py`, and nothing else. A paired Mac's tool channel, Turn off and wipe: `device_routes.py`. The redesigned iPhone Chats screens' reads (workspace header, website status and preview, suggestions, compact estimate, limit card, Home words, a connector's Reconnect link; each flagged): `phone_chats_routes.py`.

## Rules

- Access comes from the dependencies in `core/middleware.py`: a signed-in user,
  or an admin for admin surfaces.
- A route that reads or changes per-person records checks that the caller owns
  them; an admin flag alone is not ownership.
- New request bodies are pydantic models with bounds; never trust a client path.

## Bots redesign, Phases 1 to 3

- `bot_access_routes.py`, `bot_approval_routes.py`, `bot_attention_routes.py`, `bot_automation_change_routes.py`, `bot_card_routes.py`.
- `bot_chat_routes.py`, `bot_connections_routes.py`, `bot_event_routes.py`, `bot_memory_routes.py`, `bot_recall_routes.py`.
- `bot_model_routes.py` (a bot's list of models, and the jobs waiting for one).
- `bot_resources_routes.py`, `bot_routine_routes.py`, `bot_skills_routes.py`.

Bots Phases 4-6 (teams, front desk, workbench, data, usage, lifecycle, voice, onboarding):
- `bot_data_routes.py`, `bot_department_routes.py`, `bot_lifecycle_routes.py`, `bot_onboarding_routes.py`, `bot_peer_routes.py`.
- `bot_room_routes.py`, `bot_team_routes.py`, `bot_teams_routes.py`, `bot_usage_routes.py`, `bot_voice_routes.py`.
- `bot_widget_routes.py`, `bot_workbench_routes.py`, `front_desk_make_routes.py`, `front_desk_routes.py`, `front_desk_watch_routes.py`.
- `front_desk_work_routes.py`.
