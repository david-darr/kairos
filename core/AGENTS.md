# core/

The engine handles turns, model tools, permissions and state. Routes and services call it. It never imports `tabs/`.

## Where things are

- **Turns (one brain per provider):** `brain.py` (Claude Agent SDK), `codex_brain.py`,
  `external_brain.py` (API and local models), `antigravity_brain.py`. `providers/` holds the wire clients.
  `tool_stream.py` streams API or local tool rounds during live make drafts and reconstructs the plain request's exact reply.
  `system_prompt.py` is what every model sees first.
- **Tools:** `tool_registry.py` declares every model tool once, for all
  providers. `tool_search.py` is the search bridge for tools not listed directly;
  `tool_access.py` issues Codex's per-turn tool tokens; `hive_mind_server.py`
  serves the tools to Claude; `memory_tools.py` holds the shared-memory tools; `work_steps.py`: a reply's saved work strip (kinds, answer_from); `chat_family_tools.py`: start_chat, message_chat
  (`chat_watch.py`: which nested chats a window has open, so their turns ask there instead of the Inbox).
- **Safety:** `permissions.py` (the one approval gate), `own_files.py` (what in the data folder a model's own file tool may write: work folders only, a skill with `save_skill`'s question, a new store never; `scripts/test_own_files.py`), `turn_taint.py` and
  `untrusted.py` (outside content), `middleware.py` and `auth.py` (accounts; `app_pages.py`: which paths are app pages, served the shell),
  `phone_devices.py` (iPhone and Mac pairing, device tokens; a Mac's tools: `mac_channel.py`, `mac_tools.py`) and
  `try_limits.py` (limits on wrong sign-in and pairing tries), `remote_tunnel.py` (the public address's listener
  and its gate; `specs/auth-security.md`),
  `task_scope.py` (trusted owner of a background run), `workspace.py`,
  `secret_storage.py`, and the contained runtimes `sandbox.py` and `computer.py`. `git_read.py`: how Kairos asks Git about a folder it did not make (Kairos's own settings and the person's, never the folder's; `scripts/test_git_read.py`); a new read with Git goes through it.
  `text_controls.py` reads a typed header command ("switch to supervised", "use Opus", "yes" to an
  approval) from the person's own message; it changes nothing itself. `safety_controls.py`: the kill switch and the
  blocked-recipient list; a plain task or a chat's background turn asks in the owner's Bots Inbox (`permissions.py`).
- **Sessions and runs:** `session_manager.py` over `session_manager_store.py`
  (SQLite), `runs.py`, `chat_tasks.py`, `file_checkpoints.py`. Usage read from the runs:
  `session_usage.py` (one chat's sums, the context line in the Model usage popover, `compaction_point`: when it compacts itself), `model_stats.py` (each
  model's speed and reliability over recent days), `run_cost.py` (each run's cost and its status),
  `model_prices.py` (the bundled dated price snapshot), `price_feeds.py` (public price lists, daily),
  `context_breakdown.py` (what fills a local or API chat's window, by part). Token usage: `provider_usage.py`, `usage_upgrade.py`, `compaction_limits.py`, `codex_compaction.py`, `context_results.py`.
- **Integrations:** `integrations.py`, `mcp_client.py`, `mcp_bridge.py`, `connector_modes.py` (each MCP tool's
  Allowed / Ask / Off, Settings > Connectors), `connector_accounts.py` (several accounts per connector, one record each), `connector_products.py` (a call's product and account for the chat's chips; `register_product` for built-ins), `net_guard.py` (connections checked against private addresses), `mcp_oauth.py`, `connectors/`, `channels/`, `email_send.py`, `email_attachments.py`
  (reading one, attaching on send and draft), `google_workspace.py`, Microsoft 365: `microsoft_graph.py` (accounts, sign-in, Graph), `microsoft_chat_tools.py`, `microsoft_connector.py`; `dav_client.py`. Push to devices: `mobile_activity.py`
  (the outbox and enrollments), `web_push.py` (browsers), `phone_push.py` (the
  iPhone app, through the push relay; `specs/phone-api.md`).
- **Tabs contract:** `tab_api.py` (stable, versioned), `tab_hooks.py`,
  `tab_folders.py`, `tab_install.py`, `tab_checks.py`, `custom_tabs.py`, `home_cards.py`.
- **Background work:** `task_scheduler.py`, `helpers.py`, `swarm/`, `events.py`, `outbox.py`.
- **Models:** `model_endpoints.py`, `model_catalog.py`, `model_discovery.py`,
  `ollama_client.py`, `llamacpp_engine.py`, `claude_cli.py`, `codex_cli.py`; whose CLI sign-in a turn uses:
  `cli_env.py` (each profile's homes), `cli_sign_ins.py` (several named sign-ins, each its own folder and connection).
- **Design canvas:** the `design_*.py` files (`design_look.py`: each board back to the model as pictures with measured notes; `design_grounding.py` and `design_kits/`: real references, the Kairos kit; `design_turns.py`: a design chat's model). **Makes** (a chat's apps, documents, diagrams and code, with versions;
  an app runs in a sandboxed frame): `chat_makes.py` (store, frame policy and page, copies, an app's storage, the
  self-contained export, whose app stores data in the browser), `make_tools.py` (the tools) and `make_drafts.py`
  (shows a make live as the model writes it without saving the draft). **Computer use:** `computer*.py`.
- **Storage:** `settings.py`, `constants.py`, `atomic_io.py`, `vault.py`,
  `backup.py`, `system_admin.py`. Deleted characters, styles, makes and designs: `content_trash.py` (the
  account's trash, 30 days, the in-use guards; the person's own act only; an owner's Delete forever of one make or
  design, through the sweep's own removal).

## Rules

- Add each model tool with one `register(...)` in `tool_registry.py`. Set `core=True` only if most chats need it.
  Small and deferred tool lists show only core tools. Find the rest through the search bridge.
- Use `task_scope.py` or the session's owner for reads and writes. Never take the owner from a tool argument.
- Tool results that carry outside text are wrapped and taint the turn.
- Tests: `scripts/test_tools.py`, `scripts/test_chat.py`, `scripts/test_permissions.py`, `scripts/test_owner_isolation.py`.
- Read credentials only in `middleware.py`'s `get_current_user()`, which handles every sign-in via session cookie or paired phone token.
  Phone tokens cannot open `phone_devices.DESKTOP_ONLY` routes. Add any route that mints or manages a sign-in to that list.

## Bots redesign, Phases 1 to 3

- `bot_app_event_adapters.py`, `bot_app_events.py`, `bot_attention_store.py`, `bot_automation_tools.py`, `bot_chat_store.py`.
- `bot_codex_transport.py`, `bot_event_receipts.py`, `bot_held_secrets.py`, `bot_message_tree.py`, `bot_outbound.py`.
- `bot_policy.py`, `bot_routine_checks.py`, `bot_routine_resume.py`, `bot_routine_runner.py`, `bot_routine_steps.py`, `bot_schedules.py`, `bot_tool_catalog.py`, `bot_tool_results.py`.

Bots Phases 4-6 (teams, front desk, workbench, data, usage, lifecycle, voice, onboarding):
- `bot_assignments.py`, `bot_chief_tools.py`, `bot_delegation_tools.py`, `bot_loop_guard.py`, `bot_room_tools.py`.
- `bot_rooms_store.py`, `bot_team_tools.py`, `front_desk_checks.py`, `front_desk_tick.py`, `front_desk_tools.py`, `front_desk_watch_adapter.py`.
