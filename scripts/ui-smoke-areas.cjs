// scripts/ui-smoke-areas.cjs: which UI checks cover which files (David, 2026-11-05:
// "Yes, make it"). The full ui-smoke takes about 30 minutes (four parts, ui-smoke-parts.cjs) and each run leaves about
// 120 MB of Windows kernel memory behind until a restart, so while working, run only
// the checks for what changed:
//
//   node scripts/run-electron-test.cjs ui-smoke --changed   the areas this branch touched
//   node scripts/run-electron-test.cjs ui-smoke --list      every area and its option
//
// The full run is still the bar once before a commit or merge.
//
// Rules, in order, for each changed file (paths relative to the repo, forward slashes):
//   1. SHARED: used by every screen, so the full run.
//   2. AREAS: the first area whose pattern matches runs its checks.
//   3. Any other renderer file (static/, demo/, a UI check script) is not mapped yet,
//      so the full run, and the report names the file. Add it to an area when that happens.
//   4. Everything else (Python, the Electron main process, docs, other tests) is not
//      ui-smoke's to check; its own tests cover it.

// A run: [suite, ...options] for run-electron-test.cjs.
const SHARED = [
  /^static\/js\/(app|api|auth|icons|kairosParts|layout|brand|menuFit|leaveGuard)\.js$/,
  /^static\/css\/(style|redesign|interface|redesign-parts|redesign-overlays|redesign-motion)\.css$/,
  /^static\/(index\.html|sw\.js)$/,
  /^demo\/fixtures\.js$/,
  /^scripts\/(ui-smoke|ui-smoke-parts|electron-exit)\.cjs$/,
  /^scripts\/fixtures\/(?!bots-|browse-)/,
];

const AREAS = [
  // Home scenes (2.4.0 beta): the picker, the paintings and Rotate on the empty New chat screen.
  { name: 'Home scenes', runs: [['ui-smoke', '--home-scenes-only'], ['ui-smoke', '--boot-only']],
    files: [/^static\/js\/homeScenes\.js$/, /^static\/js\/chatBackdrop\.js$/, /^static\/img\/home\//, /^scripts\/home-scenes-checks\.cjs$/] },
  // Kairos working on files (2026-12-18): its own check and the two Workspace and work-strip checks it hooks into.
  { name: 'Deliverable cards', runs: [['ui-smoke', '--deliverables-only'], ['ui-smoke', '--makes-only']],
    files: [/^static\/js\/chatDeliverable(Card|Model)\.js$/, /^static\/css\/chat-deliverable\.css$/, /^scripts\/deliverables-checks\.cjs$/] },
  { name: 'Connected app screens', runs: [['ui-smoke', '--app-screen-only'], ['ui-smoke', '--app-load-only']],
    files: [/^static\/js\/(chatApp(Screen|ScreenModel|Pane|Result|ResultModel|Near|Awake)|appFrame|permissionPrice)\.js$/, /^static\/css\/chat-app-screen\.css$/, /^scripts\/app-(screen|load)-checks\.cjs$/, /^electron\/app-pages\.js$/, /^scripts\/fixtures\/app-screen-page\.html$/] },
  { name: 'A closed chat is let go', runs: [['ui-smoke', '--closed-chat-only']],
    files: [/^static\/js\/(views\/chat|chatCall|callSettings|chatComposerBar|sidebarNav)\.js$/, /^scripts\/closed-chat-checks\.cjs$/] },
  { name: 'Connected app results', runs: [['ui-smoke', '--app-results-only'], ['ui-smoke', '--bots-appresults-only']],
    files: [/^static\/js\/(chatAppResult(Model)?|chatAppStudio|permissionPrice)\.js$/, /^static\/css\/chat-app-results\.css$/, /^scripts\/(app-results|bots-appresults)-checks\.cjs$/] },
  { name: 'Desktop states', runs: [['ui-smoke', '--desktop-states-only'], ['ui-smoke', '--jump-latest-only'], ['ui-smoke', '--working-files-only']],
    files: [/^static\/js\/chatPeek(Model)?\.js$/, /^static\/js\/chatWorkspaceFill\.js$/, /^static\/css\/chat-(peek|workspace-fill)\.css$/, /^scripts\/desktop-states-checks\.cjs$/] },
  { name: 'Combined check 05', runs: [['ui-smoke', '--gate-05-only'], ['ui-smoke', '--chat-workspace-only']],
    files: [/^static\/js\/chat(WorkspaceKeep|ReadingPlace)\.js$/, /^scripts\/gate-05-checks\.cjs$/] },
  { name: 'Working on files', runs: [['ui-smoke', '--working-files-only'], ['ui-smoke', '--chat-workspace-only'], ['ui-smoke', '--chat-work-only']],
    files: [/^static\/js\/chatTurnCard\.js$/, /^static\/js\/chatWorkingFiles(Model)?\.js$/, /^static\/js\/chatFileMarks\.js$/, /^static\/css\/chat-working-files\.css$/, /^scripts\/working-files-checks\.cjs$/] },
  { name: 'Shared know-how', runs: [['ui-smoke', '--know-how-only']],
    files: [/^static\/js\/(knowHow[A-Za-z]*|botsSkillShare)\.js$/, /^static\/css\/know-how\.css$/, /^scripts\/know-how-checks\.cjs$/] },
  { name: 'A bot picks its model', runs: [['ui-smoke', '--bots-models-only']],
    files: [/^static\/js\/(botsModelChoice|botsChatModel|botsPageAccess)\.js$/, /^static\/css\/bots-model-choice\.css$/, /^scripts\/(bots-models-checks|fixtures\/bots-a-models-backend)\.cjs$/] },
  { name: 'Shared skills and the learning offer', runs: [['ui-smoke', '--bots-skillshare-only']],
    files: [/^static\/js\/(botsSkillCard|botsSkillShareModel|learningOffer|learningOfferModel)\.js$/, /^static\/css\/bots-skill-share\.css$/, /^scripts\/(bots-skillshare-checks|fixtures\/bots-skill-shares-backend)\.cjs$/] },
  // Jump to latest (2026-12-17): one control in every chat, so its own check and the other chats it sits in.
  { name: 'Jump to latest', runs: [['ui-smoke', '--jump-latest-only'], ['ui-smoke', '--bots-only'], ['chat-smoke'], ['chat-scroll-checks']],
    files: [/^static\/js\/jumpLatest\.js$/, /^static\/css\/jump-latest\.css$/, /^scripts\/jump-latest-checks\.cjs$/] },
  // Find in chat (2026-12-25): one bar in Chats, a bot's chat and Kip's page; its own check covers all three.
  { name: 'Find in chat', runs: [['ui-smoke', '--chat-find-only'], ['chat-smoke']],
    files: [/^static\/js\/chatFind\.js$/, /^scripts\/chat-find-checks\.cjs$/] },
  // Replies laid out like a document and the viewer's tools (2026-12-18): their own check and the viewer's.
  { name: 'Replies with media', runs: [['ui-smoke', '--media-reply-only'], ['ui-smoke', '--media-viewer-only']],
    files: [/^static\/js\/(mediaReply|mediaReplyModel|mediaViewerDock|chatMediaFeatures)\.js$/, /^static\/css\/media-reply\.css$/, /^scripts\/media-reply-checks\.cjs$/] },
  // Formulas and note boxes in replies (2026-12-23).
  { name: 'Formulas and notes in replies', runs: [['ui-smoke', '--reply-format-only'], ['chat-smoke']],
    files: [/^static\/js\/chat(Math|MathModel|Notes)\.js$/, /^static\/js\/vendor\/katex-vendor\.js$/, /^static\/vendor\/katex\//, /^scripts\/reply-format-checks\.cjs$/] },
  // Each model's replies to the same prompts, side by side (2026-12-23).
  { name: 'Look and fix', runs: [['ui-smoke', '--studio-lookfix-only']],
    files: [/^static\/js\/studioLookFix\.js$/, /^scripts\/studio-lookfix-checks\.cjs$/] },
  { name: 'A message too big for the chat', runs: [['ui-smoke', '--chat-fit-only'], ['chat-smoke']],
    files: [/^static\/js\/chatFitCard\.js$/, /^scripts\/chat-fit-checks\.cjs$/] },
  { name: 'Replies side by side', runs: [['ui-smoke', '--side-by-side-only']],
    files: [/^scripts\/side-by-side-checks\.cjs$/, /^scripts\/fixtures\/side-by-side-replies\.json$/, /^evals\/side_by_side\/prompts\.json$/] },
  { name: 'Workspace with a missing folder', runs: [['ui-smoke', '--chat-workspace-only']],
    files: [/^static\/js\/chatWorkspaceReconnect\.js$/, /^scripts\/chat-workspace-reconnect-checks\.cjs$/] },
  { name: 'Browse', runs: [['ui-smoke', '--browse-only']],
    files: [/^static\/js\/(views\/browse|browseHome|browseLook|browseWindow|browserPane)\.js$/, /^static\/css\/browse\.css$/, /^scripts\/(browse-(ui|media)-checks\.cjs|fixtures\/browse-)/] },
  { name: 'Bots', runs: [['ui-smoke', '--bots-only']],
    files: [/^static\/js\/(bots|botStatus|botNotifications|botChangesCard|views\/bots|settingsIntegrations|connector)/, /^static\/css\/(bots|connectors)/, /^scripts\/(bots-.+-checks\.cjs|fixtures\/bots-)/] },
  { name: 'Agents (bot conversations, call, village)', runs: [['ui-smoke', '--agents-call-only'], ['ui-smoke', '--agents-ecosystem-only'], ['ui-smoke', '--agents-messenger-only'], ['ui-smoke', '--agents-layout-only'], ['ui-smoke', '--agents-birth-only'], ['ui-smoke', '--agents-profile-only'], ['ui-smoke', '--agents-phone-only']],
    files: [/^static\/js\/(agent[A-Z]|agentsMessenger|ecosystem|views\/agents|sessionChat|permissionPrompt|routinesPanel|call[A-Z])/, /^static\/css\/(agent-ecosystem|agents-messages|redesign-agents)\.css$/, /^scripts\/(agents-.+-checks|ecosystem-model-checks)\.cjs$/] },
  { name: 'Design canvas', runs: [['ui-smoke', '--design-only'], ['ui-smoke', '--makes-only']],
    files: [/^static\/js\/(design[A-Z]|sharedDesignCanvas|makes[A-Z]|views\/design)/, /^static\/css\/(design-canvas|makes-pane|makes-gallery)\.css$/, /^static\/vendor\/makes\//, /^scripts\/(design-canvas|makes-app|makes-gallery|makes-stream)-checks\.cjs$/, /^scripts\/(makes_frame_server|api_stream_fixture)\.py$/, /^scripts\/fixtures\/api_tool_streams\.json$/, /^electron\/(makesFrameGuard|makes-guest-preload|designRender|content-trash)\.js$/] },
  { name: 'Page addresses and open tabs', runs: [['ui-smoke', '--routes-only'], ['ui-smoke', '--app-shell-only'], ['ui-smoke', '--window-tabs-only'], ['ui-smoke', '--tab-typing-only'], ['ui-smoke', '--layout-jank-only']],
    files: [/^static\/js\/(routes|router|windowTabs|tabSwitcher|chatWindowRoute|windowTabStrip|windowTabIcons|goToBox)\.js$/, /^static\/css\/window-tabs\.css$/, /^scripts\/(routes|window-tabs|window-tabs-forge|tab-motion|tab-carry|typing-after-switch|layout-jank)-checks\.cjs$/] },
  // Half of a tab's movement is in the pages it goes between.
  { name: 'Window tabs moving', runs: [['ui-smoke', '--tab-motion-only'], ['ui-smoke', '--tab-typing-only']],
    files: [/^static\/js\/views\/(chat|botsShell)\.js$/, /^static\/css\/redesign-shell\.css$/] },
  { name: 'Field-report screens (2.4.0)', runs: [['ui-smoke', '--field-reports-only']],
    files: [/^static\/js\/(field[A-Z][A-Za-z]*|views\/settingsStandingRules|botsScheduledEmails|chatHandoff)\.js$/, /^static\/css\/field-reports\.css$/, /^scripts\/field-reports-checks\.cjs$/] },
  // What a person has typed, kept across a page's own redraws: every page that uses it.
  { name: 'Typed text kept', runs: [['ui-smoke', '--send-safety-only'], ['ui-smoke', '--bots-roomwork-only'], ['ui-smoke', '--usage-panel-only']],
    files: [/^static\/js\/typedKeep\.js$/] },
  { name: 'Send safety screens (2.4.0)', runs: [['ui-smoke', '--send-safety-only']],
    files: [/^static\/js\/(views\/(settingsSendSafety|settingsSafety)|sendQueueModel)\.js$/, /^scripts\/send-safety-checks\.cjs$/] },
  { name: 'Mascot', runs: [['ui-smoke', '--mascot-only']],
    files: [/^static\/js\/mascot\.js$/, /^static\/css\/mascot\.css$/, /^scripts\/mascot-checks\.cjs$/] },
  { name: 'Kip (sidebar row, page and its one panel)', runs: [['ui-smoke', '--kip-only']],
    files: [/^static\/js\/(kipRow|kipRowModel|kipCompanion|kipPanel|kipPanelModel|kipAccess|kipAccessModel|views\/kip)\.js$/, /^static\/css\/(kip-companion|kip-access)\.css$/, /^scripts\/(bots-kip-checks|kip-access-flow|kip-full-access-flow|kip-looks-flow)\.cjs$/] },
  { name: 'What one sees and moves in a call (captions, lines, the floating call, working words)', runs: [['ui-smoke', '--call-screen-only']],
    files: [/^static\/js\/(chatCall|chatCallCaptions|chatCallFloat|chatCallLines|callWork|kipCall)\.js$/, /^static\/css\/chat-call\.css$/, /^scripts\/call-screen-checks\.cjs$/] },
  { name: "Kip's page as designed (kip_page: notices, work, calls, side cards)", runs: [['ui-smoke', '--bots-kippage-only']],
    files: [/^static\/js\/(kipPage|kipPageModel|kipDock|kipToday|kipSettingsGroups|kipSettingsGroupsModel|kipMore|kipCall|kipDecisions)\.js$/, /^static\/css\/kip-(page|call)\.css$/, /^scripts\/bots-kippage-checks\.cjs$/] },
  { name: 'Kip, appearance and Home', runs: [['ui-smoke', '--g1-only'], ['ui-smoke', '--agents-appearance-only']],
    files: [/^static\/js\/(kip|appearance|art[A-Z]|backgroundEffect|dither|views\/appearancePanel)/, /^static\/css\/(appearance|kairos-theme|redesign-welcome)\.css$/, /^scripts\/(g1|appearance|appearance-migration)-checks\.cjs$/] },
  // Home 1:1 with the Prompt bar boards (2026-12-18): its words, and its own check with the cards' and the centring checks.
  { name: 'Home prompt bar 1:1', runs: [['ui-smoke', '--home-1to1-only'], ['ui-smoke', '--home-only'], ['ui-smoke', '--home-centre-only']],
    files: [/^static\/js\/homeWords\.js$/, /^scripts\/home-1to1-checks\.cjs$/] },
  { name: 'Home (the New chat cards)', runs: [['ui-smoke', '--home-only'], ['ui-smoke', '--home-tab-cards-only']],
    files: [/^static\/js\/(homeCards|homeCardsModel|calendarWeek|layout|views\/(home|layoutPanel))\.js$/, /^static\/css\/redesign-newchat\.css$/, /^scripts\/home-redesign-checks\.cjs$/] },
  { name: 'Chat, artifacts and voice', runs: [['ui-smoke', '--g2-only'], ['ui-smoke', '--chat-references-only'], ['ui-smoke', '--chat-popups-only'], ['ui-smoke', '--side-chat-only'], ['ui-smoke', '--chat-family-only'], ['ui-smoke', '--sidebar-recent-only'], ['ui-smoke', '--chat-trash-only'], ['ui-smoke', '--chat-archive-only'], ['ui-smoke', '--chat-bot-only'], ['ui-smoke', '--chat-rail-only'], ['ui-smoke', '--window-controls-only'], ['ui-smoke', '--mac-lights-only'], ['ui-smoke', '--top-bar-only'], ['ui-smoke', '--chat-work-only'], ['ui-smoke', '--chat-call-only'], ['ui-smoke', '--chat-call-setup-only'], ['ui-smoke', '--call-top-only'], ['ui-smoke', '--chat-workspace-only'], ['chat-scroll-checks'], ['ask-user-checks']],
    files: [/^static\/call-float\.html$/, /^static\/js\/(chat[A-Z]|redesignChat|redesignConversations|popupKit|backgroundTasks|browserPane|designModelPicker|sideChat|artifact|pdfViewer|openMic|voice|dictationLive|speechSegments|screenCapture|sessionAttachments|slashCommands|composerKeyboard|questionPrompt|recordingReview|views\/(chat|speechPanel))/, /^static\/css\/(chat|chat-family|chat-archive|chat-bot|chat-call|chat-workspace-terminal|chat-workspace-site|redesign-chat|redesign-parts|redesign-overlays|background-tasks|question-prompt)\.css$/, /^scripts\/(g2-.+|artifact-.+|chat-.+|speech-segments|slash-help|ask-user|top-bar|side-chat)-checks\.cjs$/] },
  { name: 'Library and Vault', runs: [['ui-smoke', '--g5-only']],
    files: [/^static\/js\/(vault|views\/library|library(Frame|Tabs|Overview|Sources)\.js$)/, /^static\/css\/(vault|redesign-library|library)\.css$/, /^scripts\/(vault|library-docs)-checks\.cjs$/] },
  { name: 'A setting changed from a chat', runs: [['ui-smoke', '--setting-change-only']],
    files: [/^static\/js\/(settingChangeCard|deviceSettings)\.js$/, /^scripts\/setting-change-checks\.cjs$/, /^services\/settings_catalog\.py$/] },
  { name: 'Pair the iPhone app', runs: [['ui-smoke', '--pair-notices-only']],
    files: [/^static\/js\/iphonePairing\.js$/, /^scripts\/pair-notices-checks\.cjs$/] },
  // Gold words measured against their ground (gold-text.cjs), in the places no other check opens in both looks.
  { name: 'Gold text', runs: [['ui-smoke', '--gold-text-only']],
    files: [/^static\/css\/(kairos-theme|prompt-bar|background-tasks|studio-references)\.css$/, /^scripts\/gold-text(-checks)?\.cjs$/] },
  { name: 'Two-step sign-in', runs: [['ui-smoke', '--two-step-only']],
    files: [/^static\/js\/(twoStep(Code|Settings|SignIn)|recentAuth)\.js$/, /^static\/css\/two-step\.css$/, /^scripts\/two-step-checks\.cjs$/] },
  { name: 'First-run setup', runs: [['ui-smoke', '--setup-remote-only']],
    files: [/^static\/js\/onboarding\.js$/, /^scripts\/setup-remote-checks\.cjs$/] },
  { name: 'Google Drive and accounts', runs: [['ui-smoke', '--google-only']],
    files: [/^static\/js\/google(Workspace|Calendar)\.js$/, /^scripts\/google-workspace-checks\.cjs$/] },
  { name: 'Microsoft 365 accounts', runs: [['ui-smoke', '--microsoft-only']],
    files: [/^static\/js\/microsoftAccounts\.js$/, /^static\/css\/microsoft-accounts\.css$/, /^static\/img\/connectors\//, /^scripts\/microsoft-accounts-checks\.cjs$/] },
  { name: 'Notes and Email', runs: [['ui-smoke', '--g4-only']],
    files: [/^static\/js\/views\/(notes|email)\.js$/, /^static\/css\/redesign-(notes|email)\.css$/, /^scripts\/g4-(checks|backend)\.cjs$/] },
  { name: 'Calendar', runs: [['ui-smoke', '--g4-calendar-only']],
    files: [/^static\/js\/(calendarRepeat|views\/calendar)\.js$/, /^static\/css\/redesign-calendar\.css$/, /^scripts\/lifecycle-calendar-checks\.cjs$/] },
  { name: 'Tasks, Tool Store and Cookbook', runs: [['ui-smoke', '--g6-only'], ['ui-smoke', '--a13-detail-only']],
    files: [/^static\/js\/(views\/(tasks|taskBoard|taskTriggers|tool-store|cookbook)|redesignToolStoreMobile|runHistory|runTimeline|taskActivity|skillManager|storePublish)\.js$/, /^static\/css\/redesign-(tasks|toolstore|cookbook)\.css$/, /^scripts\/(g6|a13-detail)-checks\.cjs$/] },
  { name: 'Model setup', runs: [['ui-smoke', '--model-setup-only']],
    files: [/^static\/js\/modelSetup\.js$/, /^scripts\/model-setup-checks\.cjs$/] },
  { name: 'Model sign-ins', runs: [['ui-smoke', '--model-accounts-only']],
    files: [/^static\/js\/settingsSignIns\.js$/, /^scripts\/model-accounts-checks\.cjs$/] },
  { name: 'Remote accounts (other computers\' Kairos in the account switcher)', runs: [['ui-smoke', '--remote-accounts-only']],
    files: [/^static\/js\/(hostCheck|accountSwitcher)\.js$/, /^static\/css\/account-switcher\.css$/, /^electron\/shell-accounts\.html$/, /^scripts\/remote-accounts-ui-checks\.cjs$/] },
  { name: 'Settings', runs: [['ui-smoke', '--g7-only'], ['ui-smoke', '--a14-settings-only'], ['ui-smoke', '--g8-only'], ['ui-smoke', '--settings-patch-only'], ['ui-smoke', '--settings-integrations-only'], ['ui-smoke', '--settings-desk-only']],
    files: [/^static\/js\/(settingsKit|settingsIntegrations|views\/settings)/, /^static\/css\/(settings|redesign-settings|settings-desk)\.css$/, /^scripts\/(settings-.+|g8)-checks\.cjs$/] },
  { name: 'Forge', runs: [['ui-smoke', '--g10-only'], ['ui-smoke', '--interface-details-only']],
    files: [/^static\/js\/(forge|views\/forge)/, /^static\/css\/redesign-forge\.css$/, /^scripts\/(g10|forge.*)-checks\.cjs$/] },
  { name: 'Phone', runs: [['ui-smoke', '--mobile-only'], ['ui-smoke', '--mobile-shell-only'], ['ui-smoke', '--mobile-chrome-only'], ['mobile-tabs-checks']],
    files: [/^static\/js\/(mobile|phoneRowDetails|views\/mobileLaunch)/, /^static\/css\/(redesign-mobile|mobile-sidebar)\.css$/, /^scripts\/(mobile-.+|phone-header)-checks\.cjs$/] },
  { name: 'App shell and sidebar', runs: [['ui-smoke', '--app-shell-only'], ['ui-smoke', '--interface-only'], ['ui-smoke', '--desktop-layout-only'], ['ui-smoke', '--chrome-shell-only'], ['ui-smoke', '--shell-speed-only'], ['ui-smoke', '--sidebar-recent-only'], ['ui-smoke', '--layout-jank-only']],
    files: [/^static\/js\/(appModes|appMarks|appSwitcher|chatBackdrop|commandPalette|shortcuts|sidebar|sidebarNav|redesignShell|notch|workspace|floatingProgress|waitNotice)/, /^static\/js\/app\.js$/, /^static\/css\/(redesign-(shell|sidebar|tabbar|workspaces)|app-marks)\.css$/, /^scripts\/(app-shell|app-shell-gap|interface|interface-detail|desktop-layout|chrome-shell|shell-speed|sidebar-recent)-checks\.cjs$/] },
  { name: 'Restart to update from another device', runs: [['remote-update-checks']],
    files: [/^static\/js\/remoteUpdate\.js$/, /^scripts\/remote-update-checks\.cjs$/] },
  { name: 'Usage screens at phone widths', runs: [['usage-screens-width-checks']],
    files: [/^static\/(js\/usageScreens[A-Za-z]*\.js|css\/usage-screens\.css)$/, /^scripts\/usage-screens-width-checks\.cjs$/] },
  { name: 'Usage screens in the chat', runs: [['ui-smoke', '--usage-panel-only']],
    files: [/^static\/(js\/(usage(Screens|Rebuild)[A-Za-z]*|chatUsageRing)\.js|css\/usage-screens\.css)$/, /^scripts\/usage-(panel-checks|ring-buttons)\.cjs$/] },
  { name: 'Usage overlay', runs: [['usage-overlay-smoke']],
    files: [/^static\/(js\/usage-overlay\.js|css\/usage-overlay\.css|usage-overlay\.html)$/, /^scripts\/usage-overlay-smoke\.cjs$/] },
  // The notch redesign (2.4.0, host feature notch_redesign): its pictures and checks against the boards.
  { name: 'Notch redesign', runs: [['notch-redesign-checks'], ['usage-overlay-smoke']],
    files: [/^static\/css\/notch-v2\.css$/, /^static\/js\/notchComposerBar\.js$/, /^scripts\/notch-redesign-checks\.cjs$/] },
  // The Studio editor (tabs/studio, 2.4.0 shell behind studio_editor_v2): its own Electron checks.
  { name: 'Studio editor', runs: [['studio-checks']],
    files: [/^static\/js\/studio(Video|Timeline|Pages|Create|Gaps|EditorModel|Compare|Delivery)\.js$/, /^static\/css\/studio-(video|editor|pages)\.css$/, /^tabs\/studio\//, /^scripts\/studio-checks\.cjs$/, /^scripts\/test_studio_editor_model\.cjs$/, /^demo\/fixtures\.js$/] },
  { name: 'Studio Content', runs: [['studio-content-checks']],
    files: [/^static\/js\/studioContent(Model|V2)?\.js$/, /^static\/js\/studioReferences\.js$/, /^static\/js\/studioHandsOff\.js$/, /^static\/css\/studio-content(-v2)?\.css$/, /^static\/css\/studio-references\.css$/, /^scripts\/studio-content-checks\.cjs$/] },
  { name: 'CRM tab', runs: [['crm-smoke']],
    files: [/^tabs\/crm\//, /^scripts\/crm-smoke\.cjs$/] },
  // Companies (/teams): the form, the team page, the board and the map.
  { name: 'Companies', runs: [['swarm-smoke']],
    files: [/^static\/js\/swarm\w*\.js$/, /^static\/js\/views\/swarm\.js$/, /^static\/css\/swarm\.css$/, /^scripts\/swarm-smoke\.cjs$/] },
  { name: 'School tab', runs: [['school-smoke']],
    files: [/^tabs\/school\//, /^scripts\/school-smoke\.cjs$/] },
];

// Files ui-smoke draws: anything else is not its to check (rule 4).
const RENDERER = [/^static\//, /^demo\//, /^tabs\//, /^scripts\/.+-checks\.cjs$/, /^scripts\/fixtures\//];

// Returns { full: [files that need the full run], runs: [[suite, ...options]], areas: [names], skipped: [files] }.
function plan(changed) {
  const full = [], skipped = [], areas = new Set();
  for (const file of changed) {
    if (SHARED.some(re => re.test(file))) { full.push(file); continue; }
    const area = AREAS.find(a => a.files.some(re => re.test(file)));
    if (area) { areas.add(area); continue; }
    if (RENDERER.some(re => re.test(file))) full.push(file);
    else skipped.push(file);
  }
  const seen = new Set(), runs = [];
  for (const area of areas) for (const run of area.runs) {
    const key = run.join(' ');
    if (!seen.has(key)) { seen.add(key); runs.push(run); }
  }
  return { full, runs, areas: [...areas].map(a => a.name), skipped };
}

module.exports = { SHARED, AREAS, plan };
