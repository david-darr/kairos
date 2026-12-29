"""For a suite that tests one host feature on its own (test_field_*, test_chat_filing).

These suites switch on only what they test, and mean "off" by an empty `host_features` setting. Since beta 2 (2026-12-22)
the features below are on for everyone, so in such a suite they start off again, in its own process only. The product's
real defaults are what every other suite runs with; test_beta_defaults.py checks that they work together."""
BETA2 = """task_connectors_unattended task_approval_park chat_card_inbox card_typed_keep alert_self_test watchdog_status
late_skip_alert watch_status_tool watch_backup_contact task_declared_tools bot_manage_from_chat routine_own_notes
sent_check_before_retry password_guard add_mcp_stdio_from_chat gmail_filters_tool connector_grants_from_chat
chat_filing_from_chat task_run_recovery routine_access_check limit_watch send_guard send_recipient_lists send_daily_limits
text_quiet_hours connector_tool_hold send_guard_block action_record morning_send_queue draft_means_draft
delete_after_send_guard contact_pronouns sent_proof deferred_by_request email_batches email_zip_open email_reply_checks
standing_rules chat_auto_handoff phone_chat_files remote_update call_keep_alive call_kept_notice""".split()

# What beta 3 turns on for everyone (David, 2026-12-22), by area; each name is added in the commit that switches it on.
# test_beta_defaults.py and test_run_attempts.py hold the product to this list.
BETA3 = {
    "the connector card answered on the owner's own paired iPhone": "connector_grants_on_phone",
    "an answer comes back whole after a dropped connection": "chat_item_ids chat_gap_fill chat_item_kinds chat_gap_fill_history",
    "replies answer first, and a routine turn ends in a short outcome": "direct_answers short_routine_outcomes",
    "pictures in replies, one card for each thing Kairos makes, formulas and note boxes": (
        "chat_reply_media chat_media_tools chat_media_cutout chat_deliverable_cards makes_side_card makes_revisions "
        "makes_evict_hidden chat_scoped_edits chat_maths chat_note_boxes reply_shapes"),
    "Kip's page, reminders, Inbox and quiet hours": (
        "kip_page kip_notices kip_reminders kip_quiet_hours kip_prep_status kip_routine_preview kip_schedule_rules "
        "kip_fair_tick"),
    "the new Bots pages, a bot from a sentence, hearing a voice": (
        "bots_redesign bots_briefing bots_make_page bots_archived_counts bot_profile_v2 bot_edit_impact "
        "bot_voice_preview routine_dry_run"),
    "Studio: the new editor, the Content pages, a video from an idea, and which models can do its work": (
        "studio_drafts studio_storyboard studio_references studio_style_traits studio_editor_v2 studio_compare "
        "studio_scoped_edits studio_clock studio_audio_edit studio_camera_checks studio_reviewer_packet "
        "studio_delivery_status delivery_digest studio_cache_keys studio_switch studio_cancel studio_jobs "
        "studio_sync studio_content_v2 studio_delete_forever studio_model_probes studio_binding studio_states "
        "studio_evidence studio_channel_delete studio_posts_per_week studio_reference_start "
        "studio_chat_videos studio_file_cuts studio_screen_recordings studio_free_direction"),
    "calls (C6)": (
        "chat_calls call_recap voice_transcript_control voice_turn_state voice_events voice_stop_results "
        "voice_capture_state voice_duplex_fallback call_captions call_finish_speaking call_browser_float"),
    "bots and Kip act on their own at Full, and a step that still asks waits while the rest goes on (C4)": (
        "full_autonomy parked_step_cards kip_settings_v2"),
    "shorter tool results, no repeated reads, safer long-chat summaries and smaller bot requests (C16)": (
        "tool_result_digest tool_result_range_merge result_reuse repeat_read_guard "
        "skip_exact_screenshots compaction_protected_facts compaction_fit_estimate compaction_cancel_stale "
        "bot_context_delta bot_context_insert_delta bot_context_rebuild bot_thread_reset_on_narrow"),
    "the new notch (C9)": "notch_redesign notch_actions notch_calls",
    "voices (C8)": (
        "pocket_voice voice_natural video_kairos_voices"),
    "iPhone reads (C18)": (
        "phone_chats_reads phone_website_preview phone_connector_reconnect phone_workspace_read phone_push_default step_times"),
    "rooms' Work tab and team safety": (
        "bots_room_work bots_room_review room_catch_up team_work_view team_work_fields card_state_flow "
        "handoff_partial_finish team_cost_ceiling team_token_reservations brief_invalidation room_private_takeover "
        "room_lead_ask room_simple_work room_guard_split card_lease_fencing card_heartbeat_reconcile "
        "card_write_serialize card_input_scope dispatch_checks dispatch_source_access review_evidence_v2 "
        "review_evidence_v3 team_memory_rules removal_revokes_queued room_private_copy_guard typed_unavailable"),
    "know-how": "know_how know_how_lookup know_how_profile know_how_calls side_jobs_any_model skill_sharing_by_level know_how_learner learning_offer",
    "usage and context screens (C14)": (
        "usage_screens context_inspector cli_added_context compaction_meter_guard attempt_rows_live "
        "review_turn_usage context_rebuild_queue"),
    "Kip gets things ready, and what he would tell you (a dry run)": (
        "kip_shadow kip_private_prep kip_contact_intents kip_flow"),
    "a message too big for the chat": "fit_offer",
    "the contained browser: a control by role and exact name in grouped steps": "computer_named_controls",
    "Studio: a clip from the chat put into a video by asking": "studio_clip_from_chat",
    "Undo in Kip's Recent activity": "kip_activity_undo",
    "texts in the morning send queue": "morning_queue_texts",
    "files in a room": "bot_room_files",
    "message bots": "bots_message_card",
    "an unused chat's Claude Code process closes (F155)": "chat_idle_close",
    "unused speech engines give their memory back (F154)": "speech_idle_release",
    "a bot copies a teammate's accepted design into its film (F156)": "bot_accepted_results",
    "a bot answers in an ordinary chat; a bot picks its model for each job": "chat_bot bot_model_choice",
    "archiving chats, one or many (F93)": "chat_archive chat_archive_from_chat",
    "a bot's outward switches: on at Full, off below (B2)": "bot_outward_switches",
    "a chat's Workspace (C13)": (
        "workspace_turn_changes chat_turn_card chat_file_status workspace_following workspace_file_marks "
        "line_comment_anchors workspace_line_notes workspace_repo_actions workspace_line_ranges "
        "workspace_large_repos workspace_reconnect workspace_kairos_terminal workspace_terminal workspace_website "
        "workspace_open_browser workspace_launch_app workspace_launch_recovery workspace_desktop_app chat_peek "
        "workspace_fill_window"),
    "routines and Kip's hand-offs (C19)": (
        "scheduled_check_skip event_version_coalesce kip_plans kip_job_correlation kip_solo"),
    "tabs a person added, over the web address (B6)": "tab_routes_remote",
    "changing a setting by asking in a chat (F65)": "settings_from_chat",
    "two-step sign-in extras (C17)": "two_step_signin",
    "a run that was cut off after it may have acted never does it again by itself (F176)": "rerun_guard",
    "a first message waits 3 seconds for its connectors, not for the slowest": "connector_first_wait",
    "a chat's folder is read for undo while the chat is open, before the first message": "folder_read_ahead",
    "what a connected app made stays on the reply, and what it charges for asks each time (F227)": "chat_app_results connector_paid_calls",
    "Higgsfield is a connector like any other, and films a shot of a Studio film (F229)": "higgsfield_connector studio_filmed_shots",
    "every model knows the app and does in it what a person does; a call does it itself (F275)": "app_map app_reach call_reach",
    "passages found in the vault for every model": "vault_passages",
}


def one_feature_at_a_time() -> None:
    from core import host_features
    for name in BETA2:
        assert host_features.FEATURES[name] is True, name
        host_features.FEATURES[name] = False


def without(*names: str) -> None:
    """For an older suite whose subject is something else: a send allowance, say, not today's limit per person. Each name
    here is checked with its real default by its own suite (test_field_*) and by test_beta_defaults.py."""
    from core import host_features
    for name in names:
        assert name in BETA2, name
        host_features.FEATURES[name] = False


def start_off(*names: str) -> None:
    """For a suite about these very features, which switches each one on where it tests it and checks what stays the same
    without it. They start off here, in its own process only; what a new Kairos has is test_beta_defaults.py's."""
    from core import host_features
    for name in names:
        assert name in host_features.FEATURES, name
        host_features.FEATURES[name] = False
