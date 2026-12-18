# static/js/

The UI. Plain ES modules served as they are, with no build step. `app.js` boots
the shell; `api.js` holds the fetch helpers and `el()`; `views/` has one module
per tab (`views/chat.js`, `views/settings.js`, `views/tool-store.js` and so on).

## Where things are (by name prefix)

- `chat*`: the chat surface; `chatStream.js` mirrors live turns from the
  server, `chatActivity.js` draws the activity chip. Nested chats: `chatFamilyTree.js` (nesting and folding in
  every chat list), `chatSessionRail.js` (the always-on Session Rail shell; its sections are `chatRailSections.js`, Context in `chatRailContext.js`), `chatFamilyDelete.js`; styles in `../css/chat-family.css`. `chatUsageRing.js`: the Model usage button under the prompt, its popover (every account, plus a one-line context reading), the only meter there (`../css/chat.css`). `chatWorkspacePreview.js` over `chatWorkspacePreviewModel.js`: the running site in the workspace's Website view (Start through `forgeAppPreview.js`'s approval, Stop, Restart, Reload after changes). `chatWorkStrip.js` (with `chatWorkModel.js`, `../css/chat-work.css`): a reply's work: live, a "Working · …" header (spinner, kind icons, chevron) over a short list of steps; over, one quiet line that opens to the list; and the file cards under a reply (a file opens the workspace, never Chat files). The chat's ONE right-side panel is `chatSidePanel.js` (on the `sidePanel.js` shell): its views are Session (`chatSessionRail.js`), the other side panes (Makes, Browser, Computer, Files: `chatPaneLayout.js` hands them to `hostPane`) and Workspace (`chatWorkspacePane.js`, `chatWorkspaceTree.js`: roots follow the files the chat wrote, browser-style tabs, never opens by itself; offered only when `services/chat_workspace.py` `reason()` says so); placement and styles in `../css/chat-workspace.css`. A new right-side surface registers a view there, never a second panel.
- `mobile*` and `phone*`: the phone layout. `redesign*`: the desktop redesign. `sidebarNav.js`: the desktop sidebar; its Recent chats (past three days) are `sidebarRecent.js`, and every chat row menu's actions are `chatRowActions.js`.
- `iphonePairing.js`: "Pair the iPhone app" in Settings > Remote Access (the native app, not the phone layout). `settingsSignIns.js`: the Claude and ChatGPT sign-ins on Settings > Models and connections.
- Settings > Connectors: `botsSectionConnections.js` with `connectorTools.js`, `connectorsCustom.js`, `connectorsClaude.js`, `connectorsMessaging.js`, `connectorsAccounts.js` (a connector's accounts), `microsoftAccounts.js` (Microsoft 365 accounts, also Library > Microsoft 365). In chats: `chatConnectorsPopup.js` (+ > Connectors), `chatConnectorChips.js` (a reply's connector chips), `connectorMarks.js` (a product's mark) with `connectorIcons.js` (its Simple Icons file and brand colour; the files are in `static/vendor/simple-icons/`); styles in `../css/connectors.css`.
- `bots*` and `views/botsHome.js`, `views/botsShell.js`: the Bots mode (2026-10-28):
  `appModes.js` holds the three modes; `botsUi.js` the row kit; `static/css/bots.css` its tokens.
- `studioContent*.js`: the Content section of the Studio tab (Content Studio team: channels, pipeline, approvals, scoreboard, report).
- `forge*`, `agent*`, `vault*`, `design*`, `call*`, `notch*`, `swarm*`: one feature each.
- Kip's look (`mascot.js` draws it, `kipParts.js` is its pure data: look spec v4 `{shape, color, eyes, glasses, extra, texture}`; v3 reads as v4;
  the bite and the gold point are never parts). `scripts/build_kip_assets.cjs` writes the parts to `static/img/mascot/kip/parts.json` for the iPhone app.
- Kip's page (2026-12-04): `kipCompanion.js` (one shared read of its companion record), `kipRow.js` over `kipRowModel.js` (its sidebar and drawer row), `views/kip.js` (its one
  conversation as a companion: `views/botsShell.js` with `options.companion`, inside Kairos mode; only `<body>` carries the Bots scope), `kipPanel.js` over `kipPanelModel.js` (its ONE right panel: Details, Look (the picker `kipLooks.js` over `kipLooksModel.js`: eight ready-made looks, "+" custom, pencil to the editor), Today, and Settings from the header gear: `kipSettings.js` over `kipSettingsModel.js`, its groups, standing instructions and Memory; the look editor's custom face is `kipPicture.js`; the access sheet "Let Kip look, not touch" is `kipAccess.js` over `kipAccessModel.js`, opened from Details and the setup card, `../css/kip-access.css`), `../css/kip-companion.css`.
- Shared chat parts (2026-12-04), one of each: `chatComposerBar.js` (the prompt bar; `views/chat.js` and `botsComposer.js` in bar mode both build it), `topBlur.js` + `../css/top-blur.css` (the top blur of Chats, bot chats and Kip), `sidePanel.js` + `../css/side-panel.css` (the right-side panel shell and its row kit; Kip and `chatSidePanel.js` use it; the side chat has the top blur too). `jumpLatest.js` + `../css/jump-latest.css` (2026-12-17: Jump to latest, the one scroll-down control of Chats, the side chat, bot chats, Kip and the Studio chat; a surface mounts it with `mountJumpLatest` and tells it working, streaming and finished replies; checks: `scripts/jump-latest-checks.cjs`, `ui-smoke --jump-latest-only`).
- Home is the New chat screen (2026-11-17): `views/home.js` renders the chat view's start screen (and the phone's launch page).
  The cards under the composer are `homeCards.js` (drawing, Customize, the leave animation) over `homeCardsModel.js` (pure: the
  packer, data shaping, a tab's card contract; tested by `scripts/test_home_cards.cjs`) and `static/css/redesign-newchat.css`. Model usage is one group per sign-in (`quotaReadings.js` `groupKey`, "Claude · Personal"; the chat ring and Bots plan use it).
  Card choice and order live in `layout.js` (`home`, `hiddenHome`). A tab's card is data from its `home_cards` hook, never markup
  (`skill_templates/build-home-card`). The kill switch's line over the cards: `safetyBanner.js` (Settings: `views/settingsSafety.js`). Weeks run Sunday to Saturday: `calendarWeek.js` is the one rule (Calendar tab and card). Page addresses (2026-12-09): `routes.js` (pure: the route table both ways and every old link form; `scripts/test_routes.cjs`), `router.js` (writes the address via `noteRoute`, never `history.pushState` directly; Back/Forward, Settings' address, leave guards), `windowTabs.js` (pure open-tab model), `tabSwitcher.js` (this window's tabs, saved per account, Ctrl+Tab switcher), `windowTabStrip.js` (the tabs in the desktop top bar, or the tab count and shelf; icons `windowTabIcons.js`, styles `../css/window-tabs.css`), `goToBox.js` (Ctrl+L). The server's reserved paths are one list, `static/reserved-paths.json` (app_pages.py, Electron and sw.js read it).
- `browserPane.js`: the side browser. In the desktop app its page is a native view drawn above the HTML, so anything shown over it must hide it.
- `vendor/`: third-party bundles, built by `scripts/build-chat-vendor.cjs` and `scripts/build-forge-vendor.cjs`. Do not edit by hand.
- The Makes pane: `makesPane.js` (the header, with a tab per open make), `makesViewer.js` (an app, document, diagram or code),
  `makesBridge.js` (an app's only door out of its sandboxed frame), `makesDraft.js` (a make the model is still writing,
  as text in the Code view), `makesExportStorage.js` (window.kairos in an exported app's file: its storage kept in
  the browser's localStorage, one entry per make, Kairos's limits). An app's libraries: `static/vendor/makes/`, built by `scripts/build-makes-vendor.cjs`.
  Library > Makes (every make from every chat, designs included, and one make full page): `makesGallery.js`.

## Rules

- After any change here, run `scripts/build_site_demo.py`; the website demo is generated from these files.
- Follow `specs/frontend-style.md`; colours and type come from the shared
  tokens in `static/css`.
- UI checks run against the mocked backend `demo/fixtures.js`.

## Bots redesign, Phases 1 to 3

- `botsActivity.js`, `botsApprovalCards.js`, `botsApprovalModel.js`, `botsArchived.js`, `botsAttentionHost.js`.
- `botsAutomationCalendar.js`, `botsAutomationChangeCard.js`, `botsAutomationEditor.js`, `botsAutomationEvents.js`, `botsAutomationModel.js`.
- `botsAvatarEditor.js`, `botsChat.js`, `botsChatAttachments.js`, `botsChatSearch.js`, `botsComposer.js`.
- `botsConnectionsModel.js`, `botsCreate.js`, `botsCreateModel.js`, `botsDrafts.js`, `botsGallery.js`.
- `botsGrantsModel.js`, `botsIcons.js`, `botsInbox.js`, `botsInspector.js`, `botsKip.js`.
- `botsLimitReset.js`, `botsMcpPaste.js`, `botsMemoryActivityModel.js`, `botsMemoryModel.js`, `botsMessageActions.js`.
- `botsNavigation.js`, `botsNotifications.js`, `botsPanel.js`, `botsPanelHost.js`, `botsPanelSections.js`.
- `botsPatchQueue.js`, `botsProfileDiff.js`, `botsRail.js`, `botsSectionAboutYou.js`, `botsSectionConnections.js`.
- `botsSectionGrants.js`, `botsSectionKeys.js`, `botsSectionLogins.js`, `botsSectionMemory.js`, `botsSectionMemoryActivity.js`.
- `botsSectionPermissions.js`, `botsSectionRoutines.js`, `botsSectionSkillLibrary.js`, `botsSectionSkills.js`, `botsSidebarModel.js`.
- `botsSkillCommands.js`, `botsSkillRequest.js`, `botsSkillsModel.js`, `botStatus.js`, `botsThreadMenu.js`.
- `botsTranscript.js`, `views/botsAutomations.js`, `../css/bots-attention.css`, `../css/bots-automation-calendar.css`, `../css/bots-automations.css`.
- `../css/bots-avatar.css`, `../css/bots-cards.css`, `../css/bots-chat.css`, `../css/bots-composer.css`, `../css/bots-connections.css`.
- `../css/bots-create.css`, `../css/bots-grants.css`, `../css/bots-kip.css`, `../css/bots-memory-activity.css`, `../css/bots-memory.css`.
- `../css/bots-panel.css`, `../css/bots-permissions.css`, `../css/bots-shell.css`, `../css/bots-sidebar.css`, `../css/bots-skills.css`, `../css/bots.css`.

Bots Phases 4-6 (teams, front desk, workbench, data, usage, lifecycle, voice, onboarding):
- `botsAppBridge.js`, `botsAppFrame.js`, `botsBackup.js`, `botsBrowserProfiles.js`, `botsCallBar.js`.
- `botsDataChart.js`, `botsDataChip.js`, `botsDataGrid.js`, `botsDataModel.js`, `botsDataSql.js`.
- `botsDelegationModel.js`, `botsFrontDesk.js`, `botsFrontDeskCards.js`, `botsFrontDeskModel.js`, `botsGoalCard.js`.
- `botsHandoffChip.js`, `botsHelpCard.js`, `botsHints.js`, `botsMakeModel.js`, `botsNewRoom.js`.
- `botsNewTask.js`, `botsNotices.js`, `botsPackageModel.js`, `botsPackagePreview.js`, `botsPeerApprovalCard.js`.
- `botsPlaceChooser.js`, `botsPlanMeters.js`, `botsPoint.js`, `botsPrefs.js`, `botsQuotaCard.js`, `botsReport.js`, `botsRichRows.js`, `botsRoomMembers.js`, `botsRoomModel.js`.
- `botsRoomPanel.js`, `botsRoomStream.js`, `botsRowKinds.js`, `botsSectionMake.js`, `botsSectionReach.js`.
- `botsSectionSites.js`, `botsSectionTeam.js`, `botsSectionUsage.js`, `botsSectionWatch.js`, `botsSectionWork.js`, `botsSettingsBots.js`, `botsSettingsComputers.js`, `botsSettingsPages.js`, `botsSettingsUsage.js`.
- `botsSetupCard.js`, `botsSetupChecklist.js`, `botsSpeak.js`, `botsSpotlight.js`, `botsTaskPage.js`.
- `botsTeamCanvas.js`, `botsTeamChips.js`, `botsTeamDialogs.js`, `botsTeamHost.js`, `botsTeamInstructions.js`.
- `botsTeamMapModel.js`, `botsTeamMemory.js`, `botsTeamSettings.js`, `botsTeamSetupCard.js`, `botsTemplates.js`.
- `botsTour.js`, `botsTraceView.js`, `botsTraceWaterfall.js`, `botsUsageModel.js`, `botsVoiceNote.js`.
- `botsWelcome.js`, `botsWidget.js`, `botsWidgetModel.js`, `botsWorkModel.js`, `botsWorkbenchBrowser.js`.
- `botsWorkbenchComputer.js`, `botsWorkbenchData.js`, `botsWorkbenchFiles.js`, `botsWorkbenchHost.js`, `botsWorkbenchModel.js`.
- `views/botsRoom.js`, `views/botsTeamMap.js`, `../css/bots-data.css`, `../css/bots-delegation.css`, `../css/bots-frontdesk.css`.
- `../css/bots-lifecycle.css`, `../css/bots-onboarding.css`, `../css/bots-prefs.css`, `../css/bots-rooms.css`, `../css/bots-teams.css`.
- `../css/bots-usage.css`, `../css/bots-voice.css`, `../css/bots-watch.css`, `../css/bots-widgets.css`, `../css/bots-work.css`, `../css/bots-workbench.css`.
