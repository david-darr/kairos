import { chatDraftBox, readChatDraft, writeChatDraft } from '../chatDrafts.js';
import { followPictures, keepReadingPosition } from '../chatScrollAnchor.js';
import { backToReadingPlace, hasReadingPlace, leaveReadingPlace } from '../chatReadingPlace.js';
import { mountBackgroundTasks } from '../backgroundTasks.js';
import { mountChatPaneToolbar } from '../chatPaneToolbar.js';
import { mountSessionRail } from '../chatSessionRail.js';
import { mountChatSidePanel } from '../chatSidePanel.js';
import { mountChatDetails, usageFeatures } from '../usageScreens.js';
import { compactWaits } from '../usageRebuild.js';
import { askFit, fitCard, partText } from '../chatFitCard.js';
import { familyOrder, placeRow, foldButton, onFoldChange, familyCaption } from '../chatFamilyTree.js';
import { deleteFamilyChoice } from '../chatFamilyDelete.js';
import { chatTrashToggle, chatTrashChanged, deletedLine } from '../chatTrash.js';
import { showConversationMenu, closeConversationMenu } from '../redesignConversations.js';
import { mountMobileVoiceRow } from '../mobileVoiceRow.js';
import { openConnectorsPopup, closeConnectorsPopup, connectorSummary } from '../chatConnectorsPopup.js';
import { connectorMark } from '../connectorMarks.js';
import { savedConnectorChips } from '../chatConnectorChips.js';
import { mountAppResults, withAppPages } from '../chatAppResult.js';
import { chipsBeside } from '../chatAppResultModel.js';
import { liveWorkStrip, savedWorkStrip } from '../chatWorkStrip.js';
import { mountTurnCard } from '../chatTurnCard.js';
import { splitSaved } from '../chatWorkModel.js';
import { api, apiRecent, atHand, el, toast, confirmDialog, modelMark, openPanelDialog, clearSharedReads, warmValue } from "../api.js";
import { openModelSetup } from "../modelSetup.js";
import { ICONS } from "../icons.js";
import { ICON as KAIROS_MARK } from '../brand.js';
import { runSlashCommand, mountSlashSuggestions } from "../slashCommands.js";
import { isComposingKey, shouldSendOnEnter } from '../composerKeyboard.js';
import { registerMobileDrawer } from '../mobileDrawers.js';
import * as chatStream from "../chatStream.js";
import { noteRoute } from "../router.js";
import { formatRoute } from "../routes.js";
import { activeTab, readdressTab } from "../tabSwitcher.js";
import { deferBody, worthDeferring, drawDeferredBodies } from "../chatLazyBodies.js";
import { atTime, clockTime } from '../clockTime.js';
import { renderMessageBody, copyText, hideArtifact, mountArtifactPane, setArtifactContext, showArtifactPane, openDesignTab, openArtifact } from "../chatContent.js";
import { openBrowser, closeBrowser } from "../browserPane.js";
import { openChatFiles, closeChatFiles, refreshChatFiles } from "../chatFilesPane.js";
import { openChatComputer, closeChatComputer, updateChatComputer } from "../chatComputerPane.js";
import { openChatWorkspace, closeChatWorkspace, hasWorkspace, refreshWorkspace, workspaceTotals } from "../chatWorkspacePane.js";
import { mountComputerHistory, computerDetail } from '../runTimeline.js';
import { createRecorder, transcribeBlob, getSpeechStatus, isRecordingSupported } from "../voiceInput.js";
import { dictationDraft, liveDictation, liveRecognition } from "../dictationLive.js";
import { createOpenMic } from "../openMic.js";
import { chatCallsOn, liveChatCall, mountChatCall, mountCallTranscript, callEndedCard } from "../chatCall.js";
import { createRealtimeOpenMic } from "../openMicRealtime.js";
import { createChatActivity } from '../chatActivity.js';
import { showPermissionPrompt, dismissPermissionPrompt, visiblePermission } from '../permissionPrompt.js';
import { mountSideChat, openSideChat, closeSideChat, mainOpened, sideChatSessionId, canSplit, SESSION_MIME } from '../sideChat.js';
import { mountChatFind } from '../chatFind.js';
import { openWebCapture } from '../screenCapture.js';
import { addAppChips, mountChatReferences, renderReferenceChips } from '../chatReferences.js';
import { withReferenceLines, withoutReferenceLines } from '../chatReferenceText.js';
import { mountChatTimeline } from '../chatTimeline.js';
import { createModelButton } from '../modelEffortPopup.js';
import { newestPerFamily } from '../modelEffortModel.js';
import { mountChatBackdrop } from '../chatBackdrop.js';
import { renderAgentHandoff, watchAgentHandoffs } from '../agentHandoff.js';
import { paneIsOpen } from '../chatPaneStack.js';
import { fitMenu } from '../menuFit.js';
import { menuKeys, menuRows, menuRow, openerNow, iconButton, restoreFocus } from '../popupKit.js';
import { renderUsage } from '../usageMeter.js';
import { adviceNote, rankAlternatives, switchCostText, switchSuggestion } from '../modelAdvice.js';
import { mountRedesignChat } from '../redesignChat.js';
import { mountMobileComposer } from '../mobileComposer.js';
import { createComposerBar, paintSend, sendMoved, BAR_ICONS } from '../chatComposerBar.js';
import { mountTopBlur } from '../topBlur.js';
import { mountMobileModelSheet, appendEndpointCatalogs } from '../mobileModelSheet.js';
import { mountMobileChat, clearMobileDraft, isPhoneShell } from '../mobileShell.js';
import { createMascot } from '../mascot.js';
import { BOT_EVENT, BOT_ICON, chatBotIsOn, chatBotOn, mountChatBot, replyModel, stoppedLine } from '../chatBot.js';
import { archiveBar, archiveChats, archiveIsOn, restoreChat, ARCHIVE_EVENT, ARCHIVE_ICONS, ARCHIVED_PLACEHOLDER } from '../chatArchive.js';
import { openChatHistory, closeChatHistory } from '../chatHistoryPopout.js';
import { attachmentMedia } from '../mediaInline.js';
import { mountJumpLatest } from '../jumpLatest.js';
import { handoffNote, handoffSummary, handoffMoved } from '../chatHandoff.js';
import { mountPeek } from '../chatPeek.js';
import { desktopStateNow, desktopStates } from '../chatWorkspaceFill.js';
import { openFailedStep } from '../chatWorkingFiles.js';
import { mediaKind, isInlineMedia, contentURL, formatBytes } from '../mediaItems.js';
import { openMediaViewer, closeMediaViewer } from '../mediaViewer.js';
import { motionMs, motionCurve } from '../motionTokens.js';
import { mountUsageRing, contextReading, MODEL_EVENT, REPLY_EVENT, CONTEXT_EVENT } from '../chatUsageRing.js';
import { rollHomeWords, currentHomeWords } from '../homeWords.js';

// Composer rebuilt to match Odysseus's actual chat-input-bar structure
// (David's ask 2026-08-31, cross-checked against the real repo at
// ~/odysseus/static/index.html + static/js/chat.js + workspace.js — not
// guessed): two-row bar (textarea + inline model picker on top; a left icon
// strip led by a "+" overflow menu, right side the send button, on the
// bottom), attach-strip above the bar for staged files, real folder-scoped
// "Workspace" via core/workspace.py (ported from Odysseus's
// src/tool_execution.py's vet_workspace/browse), and "Use a skill" backed by our
// existing Skills service rather than Odysseus's separate preset system.
// "Documents" (David's ask 2026-09-01, Phase 7) now inserts a real library
// document's content into the composer. The @ picker also offers documents
// as bounded references, and selects skills without pasting their bodies.

const ICON_ATTACH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
const ICON_CAPTURE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><rect x="7" y="8" width="10" height="8" rx="1"/></svg>';
const ICON_DOC = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
const ICON_WORKSPACE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const ICON_PROMPT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3c-1 1-2.5 1-3.4 0l-.6-.6c-1-1-1-2.5 0-3.4L15 5"/><path d="m9 11 4 4"/></svg>';
const ICON_PLUS = BAR_ICONS.plus;
const ICON_MIC = BAR_ICONS.mic;
// 2026-11-30: a waveform, so Open Mic (a live conversation) no longer looks like Dictate (the microphone) beside it in the prompt.
const ICON_OPENMIC = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="10" x2="4" y2="14"/><line x1="8" y1="6" x2="8" y2="18"/><line x1="12" y1="3" x2="12" y2="21"/><line x1="16" y1="7" x2="16" y2="17"/><line x1="20" y1="10" x2="20" y2="14"/></svg>';
const ICON_FILE_TILE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
const ICON_X = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>';
// 2.4.0 visual pass: pickers name their current value; no small dropdown arrow (Codex's Neutral notes).
const ICON_COPY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
// Under your own messages (Chats spec, 2026-12-16): Edit and Fork are icons beside Copy, the words their tooltips.
const ICON_EDIT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const ICON_FORK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="12" cy="19" r="2"/><path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7"/><path d="M12 12v5"/></svg>';
const ICON_PLUG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2v6"/><path d="M15 2v6"/><path d="M12 17v5"/><path d="M6 8h12a2 2 0 0 1 2 2v2a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6v-2a2 2 0 0 1 2-2z"/></svg>';
const ICON_GLOBE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
const ICON_CHATS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H8l-4 4V5z"/></svg>';
// Compact (David's ask 2026-09-21) — inward-pointing arrows, "shrink this".
const ICON_COMPACT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
// "Done" marker (David's ask 2026-09-02: a clear indicator for when a reply
// has fully finished, distinct from mid-turn pauses that can look frozen).
const ICON_DONE = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
// Projects (David's ask 2026-09-12).
const ICON_FOLDER = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h5l2 2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>';
const ICON_PLUS_SMALL = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_GEAR = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

// Message, Claude-style (David's ask 2026-09-03) — replaced the previous
// Odysseus-style bordered card that carried a status-dot + role + timestamp
// header on every single message. Claude shows no per-message header at
// all: the user's turn is a rounded bubble on the right, the assistant's is
// plain unboxed text, and chrome (copy, timestamp) only appears on hover.
// Dropping the header is what makes a long conversation read as one
// continuous document instead of a stack of forms.
//
// ts is a unix-seconds float (session_manager.append_message) or omitted
// for a card being built live during streaming (uses "now").
// A message sent or received just now rises in (chat.css .msg-enter); ones
// loaded from history appear at once.
function entering(card) { card.classList.add('msg-enter'); return card; }

// The messages of a chat a window tab is about to bring in, made while the page before still stands and nothing moves (app.js
// tabFade), so the frame that puts them in only has to put them in. A bot's replies wait for the chat to say who answers in it.
let cardsAhead = null;
export function prepare(sessionId) {
  cardsAhead = null;
  const messages = warmValue(`/api/sessions/${sessionId}`)?.messages;
  if (!Array.isArray(messages)) return;
  const was = activeSessionId, cards = new Map();
  activeSessionId = sessionId;   // whose files and links the cards carry
  try {
    messages.forEach((msg, index) => {
      if (msg.kind || msg.display_only || msg.call_summary_id || msg.call_line || msg.handed_off_to || msg.handoff_summary || msg.answered_by) return;
      cards.set(index, { key: `${msg.role}|${msg.ts}|${msg.status}|${msg.content}`, card: savedCard(sessionId, msg, index < messages.length - TAB_EAGER) });
    });
    cardsAhead = { sessionId, count: messages.length, cards };
  } finally { activeSessionId = was; }
}
function cardAhead(session, index) {
  const msg = session.messages[index], made = cardsAhead?.sessionId === session.id && cardsAhead.count === session.messages.length ? cardsAhead.cards.get(index) : null;
  return made?.key === `${msg.role}|${msg.ts}|${msg.status}|${msg.content}` ? made.card : null;
}
// What needs the page's sizes. In a page a window tab is just bringing in (app.js tabFade) it is done once all of the page is in it, just
// before the browser lays it out for its first picture. Asked for in the middle, the page was worked out twice, and a frame was lost.
function onceBuilt(node, work, { now: atOnce = false } = {}) {
  if (atOnce || !document.documentElement.classList.contains('wt-fade-wait')) { work(); return; }
  const now = () => { cancelAnimationFrame(frame); observer.disconnect(); clearTimeout(latest); work(); };
  const frame = requestAnimationFrame(now), latest = setTimeout(now, 120);   // a hidden window draws no frame
  const observer = new ResizeObserver(now); observer.observe(node);          // asked for in a frame's own scripts: still in that frame
}
const savedCard = (sessionId, msg, defer) => messageCard(msg.role, msg.content, msg.ts, msg.status,
  (msg.image_attachment_ids || []).map(id => `/api/chat/images/${encodeURIComponent(sessionId)}/${encodeURIComponent(id)}`), msg, { defer });

function messageCard(role, text, ts, status = 'complete', imageSources = [], failure = null, { defer = false } = {}) {
  const agent = failure && renderAgentHandoff(failure, activeSessionId);
  if (agent) { agent.dataset.ts = String(ts || Date.now() / 1000); return agent; }
  const time = clockTime(ts || Date.now() / 1000);
  const body = el("div", { class: "msg-body" });
  // An old reply in a long chat: its text now, its Markdown and its Kip a moment later (chatLazyBodies.js).
  const later = defer && role === 'assistant';
  const kip = role === 'assistant' ? createMascot({ state: 'idle', size: 34, decorative: true, later }) : null;
  const shown = role === 'assistant' && failure?.work ? splitSaved(text, failure.work).answer   // the notes sit in the work strip
    : role === 'user' ? withoutReferenceLines(text, failure?.references, ['artifact_comment']) : text;   // the chips say these; a file's comment has none
  if (later && worthDeferring(shown)) {
    const sessionId = activeSessionId;
    body._rawText = shown; body.classList.add('chat-prose'); body.textContent = shown;
    deferBody(body, () => { renderMessageBody(body, shown, sessionId, true); kip.drawNow(); });
  } else if (later) {
    renderMessageBody(body, shown, activeSessionId, true);
    deferBody(body, () => kip.drawNow());
  } else renderMessageBody(body, shown, activeSessionId, role === 'assistant');
  const withApp = role === 'user' && addAppChips(body, failure?.references);   // the app chosen for it, in its own line
  if (role === 'user' && !shown && text && !withApp) body.hidden = true;   // only chips were sent
  const copyBtn = el("button", { type: "button", class: "msg-action-btn msg-action-icon msg-copy", title: "Copy", "aria-label": "Copy" });
  copyBtn.insertAdjacentHTML("beforeend", ICON_COPY);
  copyBtn.addEventListener("click", async () => {
    await copyText(body._rawText || (role === 'user' ? text : '') || '');
  });
  // Timestamp moved off the (now removed) header into the hover row, so the
  // information is still there without putting a label on every message.
  const actions = el("div", { class: "msg-actions" }, [copyBtn, el("span", { class: "msg-time", text: time })]);

  const card = el("div", { class: `msg ${role}` }, [body, actions]);
  if (failure?.background_followup) card.insertBefore(el('div', { class: 'bg-followup-caption', text: 'After background work' }), body);
  // A nested chat's brief or report (chatFamilyTree.js): says which chat sent it, not the person.
  const family = role === 'user' && familyCaption(failure, id => openSessionById(id));
  if (family) { card.classList.add('msg-family', family.classList.contains('is-report') ? 'msg-child-report' : 'msg-parent-brief'); card.insertBefore(family, body); }
  if (role === 'assistant') {
    const mark = el('span', { class: 'chat-author-mark', 'aria-hidden': 'true' });
    mark.innerHTML = KAIROS_MARK;
    const phoneKip = el('span', { class: 'rd-chat-author-kip', 'aria-hidden': 'true' }, [kip]);
    // A reply by the bot that answers in this chat carries its face, name and job (chatBot.js).
    const botHead = failure?.answered_by && activeChatBot?.head(failure.answered_by, time);
    if (botHead) card.prepend(botHead);
    else card.prepend(el('div', { class: 'chat-author' }, [mark, phoneKip, el('span', { text: 'Kairos' }), el('span', { class: 'rd-chat-author-time', text: ` · ${time}` })]));
  }
  if (role === 'user' && failure?.references?.length) card.insertBefore(renderReferenceChips(failure.references), actions);
  if (role === "user") {
    const media = attachmentMedia(attachmentItems(activeSessionId, imageSources, failure));
    if (media) card.insertBefore(media, actions);
  }
  if (status === 'interrupted') card.append(el('div', { class: 'msg-interrupted', text: 'Response interrupted · Partial reply saved' }));
  if (status === 'failed') {
    card.classList.add('msg-failed');
    const label = failure?.failure_model_name || 'The selected model';
    const partial = !!text || !!failure?.failure_had_tools;
    const limit = failure?.failure_limit;   // the account's usage limit, with its reset when known
    card.append(el('div', { class: 'msg-interrupted', role: 'status',
      text: failure?.failure_text ? failure.failure_text : failure?.failure_kind === 'rate_limited'
        ? `${label} ${limit ? `reached its usage limit${limit.resets_at ? `, which resets ${atTime(limit.resets_at)}` : ''}` : 'is rate limited'}. ${partial ? 'The partial attempt was saved; choose another model to continue.' : 'Choose another model to retry.'}`
        : failure?.failure_kind === 'request_error'
        ? 'The message could not be completed. Check its attachments and references before retrying.'
        : `${label} failed. ${partial ? 'The partial attempt was saved; choose another model to continue.' : 'Choose another model to retry.'}` }));
  }
  card.dataset.ts = String(ts || Date.now() / 1000);
  return card;
}

// The message of a turn begun elsewhere, or not saved yet, from the live turn itself: its words, and its chips.
const liveMessageCard = entry => messageCard('user', entry.prompt, undefined, 'complete', [], entry.references?.length ? { references: entry.references } : null);

// A file card under a reply opens that file in the workspace pane; with no workspace listening it opens Chat files.
function openWorkFile(sessionId, path, view = null) {
  if (document.dispatchEvent(new CustomEvent('kairos:open-workspace-file', { detail: { sessionId, path, view }, cancelable: true }))) openChatFiles(sessionId);
}

// Your attachments in the bubble (the media viewer, 2026-11-07): pictures in
// the order sent, then other files. A saved attachment carries its chat-file
// link, so the viewer can show its details and offer it to the Documents pane;
// older messages have only their pictures.
function attachmentItems(sessionId, imageSources, message) {
  const saved = Array.isArray(message?.attachments) ? message.attachments : [];
  const imageIds = Array.isArray(message?.image_attachment_ids) ? message.image_attachment_ids : [];
  const linked = att => typeof att?.url === 'string' && /^\/chat-files\/[a-f0-9]{24}$/.test(att.url) && sessionId;
  const items = imageSources.map((src, index) => {
    const att = saved.find(entry => entry.id === imageIds[index]);
    return { kind: 'image', name: att?.filename || 'Attached image', src, url: linked(att) ? att.url : '', sessionId: linked(att) ? sessionId : '' };
  });
  for (const att of saved) {
    if (imageIds.includes(att.id) || !linked(att)) continue;
    const kind = mediaKind(att.filename);
    items.push({ kind, name: att.filename || 'Attachment', url: att.url, sessionId, src: isInlineMedia(kind) ? contentURL(sessionId, att.url) : '' });
  }
  return items;
}

// Edit and regenerate (David's ask 2026-09-25, after Hermes). Both cut the
// chat back on the server (POST /api/sessions/{id}/rewind) and send again:
// Regenerate re-sends the last question, Edit puts a question back in the box
// with everything after it removed. The model then gets the trimmed chat
// replayed as text, which costs one full cache miss and, for Claude and
// Codex, keeps earlier tool calls only as what the replies said about them.
// Any message can be cut back to, a compacted one too (2026-11-07: compaction
// is invisible, so it must not take Edit away; the server drops a fold the cut
// reaches into). Forking keeps the source intact and can begin at any saved
// message.
function addRewindActions(messages, session) {
  const history = session.messages || [];
  const cards = [...messages.querySelectorAll(':scope > .msg')];
  if (cards.length !== history.length) return; // not a plain rendering of this history
  const lastAssistant = history.map((m) => m.role).lastIndexOf('assistant');
  history.forEach((msg, index) => {
    if (msg.role === 'assistant' && msg.run_id && !cards[index].querySelector('.chat-computer-step')) {
      mountComputerHistory(cards[index], session.id, msg.run_id);
    }
    const strip = msg.role === 'assistant' && msg.work?.steps?.length && !cards[index].querySelector('.work-strip')
      && savedWorkStrip(msg.work, { runId: msg.run_id, notes: splitSaved(msg.content, msg.work).notes, onOpenFile: (path, view) => openWorkFile(session.id, path, view) });
    if (strip) {
      const body = cards[index].querySelector('.msg-body');
      cards[index].querySelector('.msg-connectors')?.remove();
      cards[index].classList.add('has-work-strip');
      cards[index].insertBefore(strip.node, body);
      if (strip.files) body.after(strip.files);
      // One card for the turn in place of the file cards, while host feature chat_turn_card is on (chatTurnCard.js).
      if (strip.steps.some(step => step.kind === 'edit')) mountTurnCard({ sessionId: session.id, host: cards[index], after: body }).saved(msg);
    } else if (msg.role === 'assistant' && !msg.work?.steps?.length && msg.connectors?.length && !cards[index].querySelector('.msg-connectors:not([hidden])')) {
      cards[index].querySelector('.msg-connectors')?.remove();
      const body = cards[index].querySelector('.msg-body');
      const put = options => {
        const chips = chipsBeside(msg.connectors, msg.app_results, options);
        if (body && chips.length && !cards[index].querySelector('.msg-connectors:not([hidden])')) cards[index].insertBefore(savedConnectorChips(chips, { runId: msg.run_id }), body);
      };
      if (msg.app_results?.some(record => record.view)) withAppPages(put); else put();      // never the chip and the app's own page
    }
    // What a connected app made stands under the words of the reply that asked for it (chatAppResult.js).
    if (msg.role === 'assistant' && msg.app_results?.length) {
      const here = cards[index].querySelector('.app-results')?.appResults, results = here || mountAppResults({ sessionId: session.id, surface: { words: true } });
      if (!here) cards[index].querySelector('.msg-body')?.after(results.node);
      results.update(msg.app_results);
    }
    const row = cards[index].querySelector('.msg-actions');
    if (!row) return;
    // A bot that picks its model for each message (chatBot.js): which one and why, under its reply.
    const used = msg.role === 'assistant' && replyModel(msg, { latest: () => index === lastAssistant && chatStream.getInFlight(session.id)?.status !== 'processing',
      runAgain: activeChatBot?.canChange && history[index - 1]?.role === 'user' ? key => rewindTo(session, index - 1, history[index - 1], { edit: false, modelKey: key }) : null });
    if (used) { cards[index].querySelector('.bmc-line-btn')?.remove(); row.before(used); }
    const mine = msg.role === 'user';
    // Under your own messages the actions are icons (pencil, fork, then Copy), the words their tooltips; a reply keeps words.
    const action = (cls, title, word, svg, onclick) => {
      const button = el('button', { type: 'button', class: `msg-action-btn ${cls}${mine ? ' msg-action-icon' : ''}`, title, onclick,
        ...(mine ? { 'aria-label': word } : { text: word }) });
      if (mine) button.insertAdjacentHTML('beforeend', svg);
      return button;
    };
    row.prepend(action('msg-fork', 'Fork chat from this message', 'Fork', ICON_FORK, () => forkFrom(session, index)));
    if (msg.display_only) return;
    if (mine && msg.content) row.prepend(action('msg-edit', 'Edit and resend', 'Edit', ICON_EDIT, () => rewindTo(session, index, msg, { edit: true })));
    if (index === lastAssistant && index > 0 && history[index - 1]?.role === 'user') {
      if (msg.status === 'failed' && ['model_error', 'rate_limited'].includes(msg.failure_kind)) {
        row.prepend(el('button', { type: 'button', class: 'msg-action-btn msg-fallback',
          title: 'Choose another model after this failure',
          text: msg.content || msg.failure_had_tools ? 'Switch model' : 'Try another model',
          onclick: () => offerFallback(session, index, cards[index]) }));
        suggestSwitch(session, index, cards[index]);
      }
      row.prepend(el('button', { type: 'button', class: 'msg-action-btn msg-regenerate', title: 'Regenerate this reply', text: 'Regenerate',
        onclick: () => rewindTo(session, index - 1, history[index - 1], { edit: false }) }));
    }
  });
}

// After a live reply the cards on screen were built as it streamed; put the
// buttons on them from the saved history once it is saved.
async function refreshRewindActions(sessionId, messages) {
  let session;
  try { session = await api(`/api/sessions/${sessionId}`); } catch { return; }
  if (sessionId !== activeSessionId || !messages.isConnected) return;
  messages.querySelectorAll('.msg-edit, .msg-regenerate, .msg-fork, .msg-fallback, .chat-fallback-panel, .chat-switch-suggestion')
    .forEach((node) => node.remove());
  addRewindActions(messages, session);
  activeTimeline?.update(session);
}

async function forkFrom(session, index) {
  if (!composerRefs || session.id !== activeSessionId) return;
  if (chatStream.getInFlight(session.id)?.status === 'processing') {
    toast('Wait for the reply to finish first', 'error');
    return;
  }
  try {
    const fork = await api(`/api/sessions/${session.id}/fork`, {
      method: 'POST', body: JSON.stringify({ through_index: index }),
    });
    if (session.id !== activeSessionId) return;
    const { messages } = composerRefs;
    const sessionsList = document.getElementById('sessions-list');
    await openSession(fork.id, sessionsList, messages);
    toast('Chat forked from this message', 'success');
  } catch (problem) {
    toast(problem.message.replace(/^\d+: /, ''), 'error');
  }
}

// Each connection's recent speed and reliability (unit 3), read at most once a minute, for advice only.
// `fresh` skips the cache: a failed reply is itself a new run, so figures cached before it was seen
// (the model picker fills the cache when a chat opens) cannot count it (2026-11-09).
let statsCache = { at: 0, value: null };
async function recentModelStats({ fresh = false } = {}) {
  if (!fresh && statsCache.value && Date.now() - statsCache.at < 60000) return statsCache.value;
  try { statsCache = { at: Date.now(), value: (await api('/api/models/stats'))?.endpoints || {} }; }
  catch { return statsCache.value || {}; }
  return statsCache.value;
}
// Failed replies already read against fresh stats in this page, so a re-render reuses the cache.
const statsReadForFailure = new Set();

// A model that keeps failing: say so under its failed reply, with what a switch costs. Advice only; the
// person chooses (unit 7).
async function suggestSwitch(session, index, card) {
  const failed = session.messages[index];
  const failureKey = `${session.id}:${index}:${failed.ts ?? ''}`;
  const fresh = !statsReadForFailure.has(failureKey);
  statsReadForFailure.add(failureKey);
  const stats = await recentModelStats({ fresh });
  if (!card.isConnected || session.id !== activeSessionId || card.querySelector('.chat-switch-suggestion')) return;
  const text = switchSuggestion(stats[failed.failure_model_endpoint_id], failed.failure_model_name,
    session.context_state?.used_tokens);
  if (!text) return;
  card.append(el('div', { class: 'chat-switch-suggestion', role: 'note' }, [
    el('span', { text }),
    el('button', { type: 'button', class: 'btn quiet', text: 'Choose another model', onclick: () => offerFallback(session, index, card) }),
  ]));
}

async function offerFallback(session, failedIndex, card) {
  if (!composerRefs || session.id !== activeSessionId) return;
  if (chatStream.getInFlight(session.id)?.status === 'processing') {
    toast('Wait for the reply to finish first', 'error');
    return;
  }
  card.querySelector('.chat-fallback-panel')?.remove();
  const failed = session.messages[failedIndex];
  const original = session.messages[failedIndex - 1];
  const switchOnly = !!failed.content || !!failed.failure_had_tools;
  const panel = el('div', { class: 'chat-fallback-panel', role: 'group', 'aria-label': 'Other models' }, [
    el('div', { class: 'chat-fallback-head' }, [
      el('strong', { text: switchOnly ? 'Continue with another model' : 'Retry with another model' }),
      el('button', { type: 'button', class: 'btn quiet', text: 'Close', onclick: () => panel.remove() }),
    ]),
    el('p', { text: switchOnly
      ? 'This attempt has a partial reply or tool activity. Switching keeps it in the chat; you can ask the new model to continue.'
      : 'The failed attempt will be replaced and your message sent again. Actions already taken by the failed model cannot be undone.' }),
  ]);
  const choices = el('div', { class: 'chat-fallback-choices' });
  panel.append(choices);
  card.append(panel);
  let endpoints, stats;
  try { [endpoints, stats] = await Promise.all([apiRecent('/api/models/choices'), recentModelStats()]); }
  catch (error) { choices.textContent = `Couldn't load models: ${error.message}`; return; }
  if (!panel.isConnected || session.id !== activeSessionId) return;
  const source = endpoints.find(endpoint => endpoint.id === failed.failure_model_endpoint_id);
  const needsImages = !!original.image_attachment_ids?.length;
  const alternatives = endpoints.filter(endpoint => endpoint.id !== failed.failure_model_endpoint_id &&
    (!needsImages || endpoint.supports_images || ['claude_cli', 'codex_cli', 'antigravity_cli'].includes(endpoint.kind)));
  alternatives.sort((a, b) => Number(a.kind === source?.kind) - Number(b.kind === source?.kind));
  if (!alternatives.length) {
    choices.append(el('span', { class: 'meta', text: needsImages
      ? 'No other image-capable model is configured. Add one in Settings > Models and voice > Models and connections.'
      : 'No other model is configured. Add one in Settings > Models and voice > Models and connections.' }));
    return;
  }
  // Best first by recent success and speed (unit 7); the person still chooses.
  panel.insertBefore(el('p', { class: 'chat-fallback-cost', text: switchCostText(session.context_state?.used_tokens) }), choices);
  for (const { endpoint, note } of rankAlternatives(alternatives, stats)) {
    const button = el('button', { type: 'button', class: 'btn quiet chat-fallback-choice', 'data-endpoint-id': endpoint.id }, [
      el('span', { text: `${endpoint.name} · ${endpoint.model || 'CLI default'}` }),
      el('small', { class: 'chat-fallback-note', text: note }),
    ]);
    button.addEventListener('click', async () => {
      if (session.id !== activeSessionId || chatStream.getInFlight(session.id)?.status === 'processing') return;
      let latest;
      try { latest = await api(`/api/sessions/${session.id}`); }
      catch (error) { toast(error.message, 'error'); return; }
      if (session.id !== activeSessionId || !panel.isConnected) return;
      if (latest.messages.length !== failedIndex + 1 || latest.messages[failedIndex]?.status !== 'failed') {
        toast('This chat changed since the failure. Reopen it before retrying.', 'error'); return;
      }
      if (!switchOnly && (composerRefs.input.value.trim() || stagedAttachments.length || chatReferences?.getSelected().length)) {
        toast('Finish or clear the current draft before retrying the failed message.', 'error'); return;
      }
      button.disabled = true;
      try {
        if (switchOnly) {
          await api(`/api/sessions/${session.id}/model`, { method: 'POST',
            body: JSON.stringify({ model_endpoint_id: endpoint.id }) });
          if (session.id === activeSessionId) await refreshModelPicker(endpoint.id);
          panel.remove();
          toast(`Switched to ${endpoint.name}. The partial attempt remains in this chat.`, 'success');
        } else {
          await rewindTo(latest, failedIndex - 1, latest.messages[failedIndex - 1],
            { edit: false, fallbackEndpointId: endpoint.id });
        }
      } catch (error) {
        if (!/^\d+: /.test(error.message)) toast(error.message, 'error');
      }
      finally { button.disabled = false; }
    });
    choices.append(button);
  }
}

async function rewindTo(session, keep, userMessage, { edit, fallbackEndpointId = null, modelKey = null }) {
  if (!composerRefs || session.id !== activeSessionId) return;
  if (chatStream.getInFlight(session.id)?.status === 'processing') { toast('Wait for the reply to finish first', 'error'); return; }
  const removed = (session.messages || []).length - keep;
  const hadAttachments = !!userMessage.sent && userMessage.sent !== userMessage.content && /attach/i.test(userMessage.sent);
  const retryAttachments = fallbackEndpointId ? (userMessage.attachments || []) : [];
  if (fallbackEndpointId && hadAttachments && !retryAttachments.length) {
    toast('The original attachments are unavailable for retry. Reattach them and send with a new model.', 'error');
    return;
  }
  const retryImageFiles = new Map();
  for (const id of userMessage.image_attachment_ids || []) {
    if (!fallbackEndpointId) break;
    try {
      const response = await fetch(`/api/chat/images/${encodeURIComponent(session.id)}/${encodeURIComponent(id)}`);
      if (response.ok) retryImageFiles.set(id, await response.blob());
    } catch { /* The saved image still sends; only the immediate preview is missing. */ }
  }
  const notes = [];
  if (edit && removed > 2) notes.push(`The ${removed - 1} messages after it will be deleted.`);
  if (hadAttachments && !fallbackEndpointId) notes.push("Its attachments aren't sent again; attach them anew if the reply needs them.");
  if (notes.length) {
    const ok = await confirmDialog({ title: edit ? 'Edit this message?' : 'Regenerate this reply?', message: notes.join(' '),
      confirmLabel: edit ? 'Edit message' : 'Regenerate' });
    if (!ok) return;
  }
  if (fallbackEndpointId && (session.id !== activeSessionId || composerRefs.input.value.trim() ||
      stagedAttachments.length || chatReferences?.getSelected().length)) {
    toast('Finish or clear the current draft before retrying the failed message.', 'error');
    return;
  }
  if (modelKey) return runAgainWith(session, keep, userMessage, modelKey);
  try {
    if (fallbackEndpointId) {
      await api(`/api/sessions/${session.id}/fallback`, { method: 'POST',
        body: JSON.stringify({ failed_index: keep + 1, model_endpoint_id: fallbackEndpointId }) });
    } else {
      await api(`/api/sessions/${session.id}/rewind`, { method: 'POST', body: JSON.stringify({ keep }) });
    }
  } catch (problem) {
    if (!/^\d+: /.test(problem.message)) toast(problem.message, 'error');
    return;
  }
  const { messages, input, sendBtn, attachStrip } = composerRefs;
  const sessionsList = document.getElementById('sessions-list');
  try { await openSession(session.id, sessionsList, messages); }
  catch (error) {
    toast(`The chat could not reopen after the model changed: ${error.message}`, 'error');
    // Keep the original question below as an editable draft.
    edit = true;
  }
  if (session.id !== activeSessionId || !messages.isConnected) return;
  const references = userMessage.references || [];
  input.value = withoutReferenceLines(userMessage.content, references);
  references.forEach(ref => chatReferences?.add(ref));
  if (retryAttachments.length) {
    stagedAttachments = retryAttachments.map(item => ({ id: item.id, filename: item.filename,
      ...(retryImageFiles.has(item.id) ? { file: retryImageFiles.get(item.id) } : {}) }));
    renderAttachStrip(attachStrip);
  }
  input.dispatchEvent(new Event('input'));
  if (edit) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); return; }
  if (fallbackEndpointId) toast('Model switched. Retrying your message now.', 'success');
  await sendMessage(messages, input, sendBtn, attachStrip);
}

// "Run again with…" is one request: the new turn takes the place of the question and its reply (`replace_from`, routes/chat_routes.py).
// When it cannot start, nothing was cut, and the chat is read again with its old reply. What is being written in the box stays.
async function runAgainWith(session, keep, userMessage, modelKey) {
  if (session.id !== activeSessionId || !composerRefs || activeChatBot?.blocked()) return;
  const { messages, sendBtn } = composerRefs;
  const rows = [...messages.children];
  rows.slice(rows.findLastIndex(row => row.matches('.msg.user'))).forEach(row => row.remove());   // the newest question and its reply
  const entry = beginTurn(messages, sendBtn, { text: userMessage.content, references: userMessage.references || [], modelKey, replaceFrom: keep });
  await entry.startPromise;
  if (entry.status !== 'failed' || entry.turnId) return;
  toast(entry.error, 'error');
  if (session.id === activeSessionId && messages.isConnected) await openSessionById(session.id);
}

let activeSessionId = null;
let chatDraft = null;   // the main prompt's unsent words, kept with the chat they were typed in (chatDrafts.js)
let activeTimeline = null;
document.addEventListener('kairos:turn-outcome', event => { const d = event.detail || {}; if (d.sessionId === activeSessionId && desktopStateNow(activeSessionId).peek) activeJump?.setNotice({ review: d.review, done: d.done }); });
// A turn this view was watching ended while it was away (chat_gap_fill_history; chatStream.js fillEarlierTurn): the chat is read again
// so its saved reply shows, once per turn.
const earlierRead = new Set();
document.addEventListener('kairos:live-earlier-turn', event => {
  const d = event.detail || {}, key = `${d.sessionId}|${d.turnId}`;
  if (d.sessionId !== activeSessionId || earlierRead.has(key)) return;
  earlierRead.add(key); if (earlierRead.size > 50) earlierRead.delete(earlierRead.values().next().value);
  openSessionById(d.sessionId);
});
let activeJump = null;   // this view's Jump to latest (jumpLatest.js): replies that finish while you read above count on it
// The access of a chat that is not here yet is not known: its control keeps its place and says nothing.
function quietPermission(on) { for (const node of document.querySelectorAll('.chat-permission-control, .chat-permission-wrap, #chat-permission-notice')) node.style.visibility = on ? 'hidden' : ''; }
function syncPermissionMode(mode = 'base') {
  const select = document.getElementById('chat-permission-mode');
  if (!select) return;
  select.value = mode === 'auto' ? 'auto' : 'base';
  select.dataset.saved = select.value;
  select.closest('.chat-permission-control').dataset.mode = select.value;
  quietPermission(false); syncPermissionPill(select.value);
  const notice = document.getElementById('chat-permission-notice');
  if (notice) notice.hidden = select.value !== 'auto';
}
// The prompt's permission pill (desktop redesign): the same two modes, named
// for what they do. The select above stays the saved value and the route.
const PERMISSION_NAMES = { base: 'Supervised', auto: 'Full access' };
// A new chat's mode before the chat exists (David, 2026-12-18): Home starts on Full access each time it opens, for an
// account that may use it (admins; the server refuses it to anyone else). Nothing is saved until the chat is made:
// createSession then applies it through the same permission-mode route the pill uses.
let newChatMode = 'auto';
const newChatModeShown = () => newChatMode === 'auto' && accountIsAdmin ? 'auto' : 'base';
function syncNewChatMode() { if (!activeSessionId) syncPermissionMode(newChatModeShown()); }
let activeChatBot = null;      // who answers in the open chat (chatBot.js)
let activeArchiveBar = null;   // the bar over an archived chat's prompt
// Each opening of Home: Full access again, and a fresh heading and placeholder (homeWords.js).
function openHomeFresh() {
  newChatMode = 'auto';
  syncNewChatMode();
  rollHomeWords();
  paintHomeWords();
}
// The start screen shows this opening's heading and placeholder; a chat shows the usual prompt text.
const PLACEHOLDER = 'Ask, build, or describe a change…';
function paintHomeWords() {
  const main = document.getElementById('chat-main');
  const input = document.getElementById('chat-input');
  if (!main || !input) return;
  const words = currentHomeWords();
  input.placeholder = main.classList.contains('is-empty') ? words.placeholder : main.dataset.archived ? ARCHIVED_PLACEHOLDER : PLACEHOLDER;
  if (activeChatBot?.has) input.placeholder = activeChatBot.prompt(input.placeholder);
  if (main.dataset.archived || activeChatBot?.has) input.dataset.says = input.placeholder; else delete input.dataset.says;   // the phone layout keeps these too (mobileComposer.js)
  const heading = main.closest('.chat-layout')?.querySelector('.rd-chat-idle h2');
  if (heading) heading.textContent = words.heading;
}
function syncPermissionPill(mode) {
  const pill = document.getElementById('chat-permission-pill');
  if (!pill) return;
  pill.dataset.mode = mode;
  pill.querySelector('.chat-permission-pill-name').textContent = PERMISSION_NAMES[mode] || PERMISSION_NAMES.base;
  pill.setAttribute('aria-label', `Permissions: ${PERMISSION_NAMES[mode] || PERMISSION_NAMES.base}`);
  for (const item of document.querySelectorAll('#chat-permission-menu [data-mode]')) item.setAttribute('aria-checked', String(item.dataset.mode === mode));
}

// The header's controls worked in plain words (services/chat_text_controls.py, 2026-11-30): "switch to supervised",
// "use Opus", "yes" to the approval card on screen. The server makes the change through the header's own code and
// the chat shows one short line for it; the header here then follows. Words never raise the permission (security
// review H4): "set permission mode to auto" gets a line with Switch to Full access, which goes through the
// permission control itself, and then offers Undo the same way.
let headerModeSave = null;   // the permission control's save in flight (its change handler sets it)
const savedMode = () => document.getElementById('chat-permission-mode')?.dataset.saved || 'base';
async function setModeLikeHeader(sessionId, mode) {
  const select = document.getElementById('chat-permission-mode');
  if (!select || sessionId !== activeSessionId || select.disabled) return false;
  select.value = mode;
  select.dispatchEvent(new Event('change'));
  await headerModeSave;
  return sessionId === activeSessionId && savedMode() === mode;
}
function undoButton(sessionId, raised, previous) {
  const undo = el('button', { type: 'button', class: 'btn quiet msg-text-control-undo', text: 'Undo',
    'aria-label': `Undo: set permission back to ${PERMISSION_NAMES[previous] || PERMISSION_NAMES.base}` });
  undo.addEventListener('click', async () => {
    if (undo.disabled) return;
    // Checked before saying anything (review L7): only a mode that is still the raised one is undone.
    if (sessionId !== activeSessionId || savedMode() !== raised) { undo.disabled = true; undo.textContent = 'Nothing to undo'; return; }
    undo.disabled = true;
    if (await setModeLikeHeader(sessionId, previous)) undo.textContent = 'Undone';
    else { undo.disabled = false; toast('The permission did not change. Try the permission control.', 'error'); }
  });
  return undo;
}
const ICON_SHIELD = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>';
const ICON_MODEL = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>';
// A "Switch to Full access" offer is short-lived (re-review R-L1): it is drawn only when its line arrives live
// (`offer`), never from history, so a reload or a reopened chat never shows it again; it stays live for the
// server's `confirm_seconds` (ten minutes) and only while the mode is still the line's `previous`.
const CONFIRM_DEFAULT_SECONDS = 600;
function offerEnded(button, words = 'Offer ended. Use the permission control.') {
  if (!button.isConnected) return;
  button.replaceWith(el('span', { class: 'msg-text-control-ended', text: words }));
}
function textControlLine(card, control, sessionId, { live = true, offer = false } = {}) {
  card.classList.add('msg-text-control');
  card.removeAttribute('data-live-turn');
  card.removeAttribute('aria-busy');
  const text = el('span', { class: 'msg-text-control-text', text: control.line || '' });
  const line = el('div', { class: 'msg-text-control-line', role: 'status' }, [text]);
  line.insertAdjacentHTML('afterbegin', control.kind === 'model' ? ICON_MODEL : ICON_SHIELD);
  const previous = control.previous === 'auto' ? 'auto' : 'base';
  if (live && offer && control.kind === 'permission' && control.confirm === 'auto' && savedMode() === previous) {
    // The confirm step for raising (review H4): a button, never the words alone.
    const confirm = el('button', { type: 'button', class: 'btn quiet msg-text-control-confirm', text: 'Switch to Full access',
      'aria-label': 'Confirm: switch this chat to Full access' });
    const seconds = Number(control.confirm_seconds) > 0 ? Number(control.confirm_seconds) : CONFIRM_DEFAULT_SECONDS;
    const until = Date.now() + seconds * 1000;
    const expiry = setTimeout(() => offerEnded(confirm), seconds * 1000);
    confirm.addEventListener('click', async () => {
      if (confirm.disabled) return;
      if (Date.now() >= until) { clearTimeout(expiry); offerEnded(confirm); return; }
      if (sessionId !== activeSessionId || savedMode() !== previous) {
        clearTimeout(expiry); offerEnded(confirm, 'Already changed. Use the permission control.'); return;
      }
      confirm.disabled = true;
      if (!await setModeLikeHeader(sessionId, 'auto')) {
        confirm.disabled = false; toast('The permission did not change. Try the permission control.', 'error'); return;
      }
      clearTimeout(expiry);
      text.textContent = 'Permission set to Full access (Auto): tools in this chat now run without asking.';
      confirm.replaceWith(undoButton(sessionId, 'auto', previous));
    });
    line.append(confirm);
  } else if (control.kind === 'permission' && control.confirm === 'auto') {
    line.append(el('span', { class: 'msg-text-control-ended', text: 'Offer ended. Use the permission control.' }));
  } else if (live && control.kind === 'permission' && control.raised && control.changed && savedMode() === control.mode) {
    line.append(undoButton(sessionId, control.mode, previous));  // a line saved before the confirm step existed
  }
  card.replaceChildren(line);
  return card;
}
function followTextControl(control, sessionId) {
  if (sessionId !== activeSessionId || !control) return;
  if (control.kind === 'permission') syncPermissionMode(control.mode);
  else if (control.kind === 'model' && control.changed) {
    refreshModelPicker(control.model_endpoint_id, control.model_override ?? null, control.effort ?? null).catch(() => {});
  }
}
// "yes" or "no" to the approval card on screen: the send names that card (approval_id), and the server answers it
// only while it is the one waiting, with the same choice as Allow once or Reject (security review H2). Anything
// else answers nothing. Returns {done, line}: done when the card was answered.
async function answerApprovalInWords(sessionId, text, approvalId) {
  let result;
  try {
    result = await api('/api/chat/live', { method: 'POST', toast: false, body: JSON.stringify({
      session_id: sessionId, message: text, approval_id: approvalId, origin: 'typed' }) });
  } catch (error) {
    return { done: false, line: String(error.message || error).replace(/^\d+: /, '') };
  }
  // The turn ended before the words arrived and they were not a yes or no: the server took them as an ordinary
  // message (re-review R-L2), or applied them as a header command (permission or model, re-review 2 R2-L3). Either
  // way it started a turn, and the chat shows it from the live stream, the command with its own line.
  if (result?.turn_id) return { done: true, line: '' };
  const control = result?.text_control || {};
  return { done: control.outcome === 'allow' || control.outcome === 'deny', line: control.line || 'Nothing was run.' };
}
// The approval card belongs to its chat (review M3): it is hidden, never refused, when the person leaves the chat,
// and shows again when they come back (the chat's reply reattaches and paints it).
function hideChatApproval() {
  if (shownPermission) dismissPermissionPrompt(shownPermission);
  shownPermission = null; shownPermissionSession = null;
}
// A typed answer belongs to the card that was on screen when the person began writing it (re-review R-H1): a
// "continue" begun before a card appeared, or a "yes" written for card A after card B replaced it, must never
// answer the card that happens to be showing at Enter. When the composer goes from empty to non-empty, the draft
// records the card visible in this chat then (or none). Enter answers only if that same card still shows; any other
// draft is held in the box while a card waits, neither answered nor sent. A failed send keeps its binding.
// `draftCard`: undefined, no draft; null, begun with no card (or text that came in without being typed); an id.
// Text put in the box by code (a queue Edit, history recall, the mic: any `input` event that is synthetic or that no
// real `beforeinput` announced) was not typed under the card: the draft it leaves is unbound and can never answer a
// card (re-review 2 R2-M1), until the person empties the box or replaces all of it by typing. A keystroke or paste
// that replaces the whole draft (select all, then type) begins a fresh one, which may bind to the card on screen
// (R2-L2), so "type your answer again" holds.
// -- draft binding (scripts/test_composer_draft.cjs runs this block) --
const DRAFT_SETTLE_MS = 1000;   // a card must have been on screen this long to bind a draft begun under it
const HOLD_LINE = 'A request is waiting. Answer it with the buttons, or type your answer again.';
let draftCard, draftSeen = '', draftBefore = null, draftReplacesAll = false;
function cardForDraft() {
  const shown = visiblePermission();
  return shown && shown.sessionId === activeSessionId && Date.now() - shown.shownAt >= DRAFT_SETTLE_MS ? shown.id : null;
}
function noteDraft(value, typed = false) {
  const before = draftBefore ?? draftSeen;
  // Typed over: all of the old text was selected and none of it is left (a drop or an IME composition that
  // reports a stale full selection must not carry the old draft into a fresh, bound one).
  const fresh = !before.trim() || (typed && draftReplacesAll && !value.includes(before));
  draftBefore = null; draftReplacesAll = false;
  if (!value.trim()) draftCard = undefined;
  else if (!typed) draftCard = null;   // code changed the box: whatever it holds now was not typed under the card
  else if (fresh) draftCard = cardForDraft();
  else if (draftCard === undefined) draftCard = null;
  draftSeen = value;
}
function resetDraft(value = '') { draftCard = value.trim() ? null : undefined; draftSeen = value; draftBefore = null; draftReplacesAll = false; }
// The composer's `beforeinput`: the text just before a real keystroke, paste, drop or dictation, and whether it
// replaces all of it.
function draftBeforeInput(input, event) {
  draftBefore = input.value;
  draftReplacesAll = !!input.value.trim() && /^insert/.test(event.inputType || '')
    && input.selectionStart === 0 && input.selectionEnd === input.value.length;
}
// The composer's `input`: typed only when the browser made it (isTrusted) and a `beforeinput` announced it.
function draftInput(input, event) { noteDraft(input.value, !!event?.isTrusted && draftBefore !== null); }
// -- end draft binding --
// The project a new chat will start in when picked from the project under the bar (undefined: the list's filter decides).
let newChatProject;
const newChatProjectId = () => newChatProject !== undefined ? newChatProject : activeProjectFilter;
let activeProjectFilter = null; // David's ask 2026-09-12 — null = "All Chats"
let stagedAttachments = []; // [{id, filename}]
let activeWebCapture = null;
let activeCommandActions = null;
let chatReferences = null;
function clearStagedAttachments() {
  for (const item of stagedAttachments) if (item.preview) URL.revokeObjectURL(item.preview);
  stagedAttachments = [];
}
// Files picked and not sent stay with the chat they were picked in, as its unsent words do (chatDrafts.js), while this
// window is open. They were dropped without a word when another chat opened, and one still uploading then ended up,
// unseen, in the chat that had opened (before 2026-12-24). Key null: the new chat that has no session yet.
const filesKept = new Map();
function setFilesAside(chat) { if (stagedAttachments.length) filesKept.set(chat, stagedAttachments); stagedAttachments = []; }
function takeFiles(chat, attachStrip) {
  stagedAttachments = filesKept.get(chat) || []; filesKept.delete(chat);
  if (attachStrip) renderAttachStrip(attachStrip);
}
// The viewer's message box (mediaViewerDock.js): its words and picture go out as a message of this chat. Whatever
// the composer held (a draft, other files) is set aside for that send and put back after.
document.addEventListener('kairos:viewer-send', event => {
  const detail = event.detail || {};
  const refs = composerRefs;
  if (!refs?.input?.isConnected || !detail.sessionId || detail.sessionId !== activeSessionId) return;
  detail.sent = true;
  const draft = refs.input.value, held = stagedAttachments;
  stagedAttachments = (detail.staged || []).map(item => item.file ? { ...item, preview: URL.createObjectURL(item.file) } : item);
  refs.input.value = detail.text || '';
  sendMessage(refs.messages, refs.input, refs.sendBtn, refs.attachStrip).finally(() => {
    stagedAttachments = [...held, ...stagedAttachments];
    // The question that did not go after all (a bot that cannot answer, a file refused) waits under what was being typed.
    if (draft && refs.input.value !== draft) { refs.input.value = refs.input.value ? `${draft}\n${refs.input.value}` : draft; refs.input.dispatchEvent(new Event('input')); }
    renderAttachStrip(refs.attachStrip);
  });
});
// A button under what a connected app made (chatAppResult.js). "say" is the person's own message, sent as any other: it waits in
// the queue while a reply runs, and what the composer held is put back. "draft" puts the words that asked for it in the box.
const sayingFor = new Set();
document.addEventListener('kairos:app-result-act', event => {
  const { sessionId, act, text = '', references = [], from } = event.detail || {};
  const refs = composerRefs;
  if (!refs?.input?.isConnected || !sessionId || sessionId !== activeSessionId) return;
  if (act === 'stop') { chatStream.stopTurn(sessionId); return; }
  if (act === 'say') {
    const items = queuedBySession.get(sessionId) || [];
    queuedBySession.set(sessionId, items); items.push({ text, references });
    renderQueue();
    // One at a time: a second one while the first is on its way would take the box, and what is being typed in it, from the first.
    if (sayingFor.has(sessionId) || chatStream.getInFlight(sessionId)?.status === 'processing') return;
    sayingFor.add(sessionId);
    Promise.resolve(sendNextQueued(sessionId)).finally(() => sayingFor.delete(sessionId));
  } else if (act === 'draft') {
    let card = from?.closest('.msg');
    while (card && !card.classList.contains('user')) card = card.previousElementSibling;
    const asked = (card?.querySelector('.msg-body')?._rawText || '').trim();
    if (!refs.input.value.trim() && asked) { refs.input.value = asked; refs.input.dispatchEvent(new Event('input')); }
    refs.input.focus();
  }
});
// chatStream subscriptions made by whatever's currently mounted, unwound by
// render()'s returned unmount function (David's ask 2026-09-12 — see
// chatStream.js's docstring) — without this, leaving Chat mid-reattachment
// would keep a listener alive pointing at DOM this view already discarded.
let activeUnsubscribers = [];
// The newest messages of a chat are drawn at once; older replies are drawn as Markdown a moment later (chatLazyBodies.js).
const EAGER_MESSAGES = 30;
let stopLazyBodies = () => {};
let shownPermission = null;
let shownPermissionSession = null;

// Message queue (Hermes-style, 2026-09-25): Enter while a reply is still
// running queues the message instead of doing nothing. The next one sends
// when the reply finishes; a Stop or a failure pauses the queue rather than
// firing the next message into a turn that went wrong, and a queue found
// waiting when a chat is reopened waits paused too. Attachments send after
// the reply; selected references travel with a queued draft.
const queuedBySession = new Map();   // sessionId -> [{text, references}]
const pausedQueues = new Set();      // sessionIds whose queue waits for Resume
const sendNextAfterStop = new Set(); // sessionIds where Send next now stopped the reply: the next message goes once it ends
// The halftone background (chatBackdrop.js): the figure while the chat is
// empty, the sky once it has messages. `backdropInstant` holds off the
// dissolve while the view is still landing (e.g. opening a chat from Home).
let activeBackdrop = null;
let backdropInstant = false;
let activeBackgroundTasks = null;
let composerRefs = null;             // { messages, input, sendBtn, attachStrip, queueHost } of the mounted view

function renderQueue() {
  const host = composerRefs?.queueHost;
  if (!host) return;
  const items = queuedBySession.get(activeSessionId) || [];
  host.replaceChildren();
  host.hidden = items.length === 0;
  if (!items.length) return;
  const paused = pausedQueues.has(activeSessionId);
  // Chats spec 2026-12-16: Send next now is always there. While a reply runs it stops that reply, and the next
  // message goes as soon as it has ended; a paused queue sends at once.
  const resume = el('button', { type: 'button', class: 'chat-queue-resume', text: 'Send next now', onclick: () => {
    const sessionId = activeSessionId;
    pausedQueues.delete(sessionId);
    if (chatStream.getInFlight(sessionId)?.status === 'processing') { sendNextAfterStop.add(sessionId); chatStream.stopTurn(sessionId); }
    else sendNextQueued(sessionId);
  } });
  host.append(el('div', { class: 'chat-queue-head' }, [
    el('span', { class: 'chat-queue-label', text: paused ? `Queue paused · ${items.length} waiting` : `Queued · sends when the reply finishes` }),
    resume,
  ]));
  const iconButton = (cls, label, svg, onclick) => {
    const button = el('button', { type: 'button', class: `chat-queue-icon ${cls}`, 'aria-label': label, title: label, onclick });
    button.insertAdjacentHTML('beforeend', svg);
    return button;
  };
  items.forEach((item, index) => {
    host.append(el('div', { class: 'chat-queue-item' }, [
      el('span', { class: 'chat-queue-text',
        text: [item.text, ...item.references.map(ref => `@${ref.label}`)].filter(Boolean).join(' · '),
        title: [item.text, ...item.references.map(ref => `@${ref.label}`)].filter(Boolean).join(' · ') }),
      iconButton('chat-queue-edit', 'Edit', ICONS.edit, () => {
        items.splice(index, 1);
        const { input } = composerRefs;
        input.value = input.value ? `${item.text}\n${input.value}` : item.text;
        item.references.forEach(ref => chatReferences?.add(ref));
        input.dispatchEvent(new Event('input')); input.focus();
        renderQueue();
      }),
      iconButton('chat-queue-remove', 'Remove from queue', ICONS.close, () => { items.splice(index, 1); renderQueue(); }),
    ]));
  });
}

function sendNextQueued(sessionId) {
  const items = queuedBySession.get(sessionId);
  if (!composerRefs || sessionId !== activeSessionId || !items?.length || pausedQueues.has(sessionId)) return;
  if (chatStream.getInFlight(sessionId)?.status === 'processing') return;
  const { messages, input, sendBtn, attachStrip } = composerRefs;
  if (!messages.isConnected) return;
  if (!composerRefs.fitHost.hidden) { pausedQueues.add(sessionId); renderQueue(); return; }   // a card is asking about the text in the box
  // What the person is getting ready for the next message (words, references, files) is set aside, and stays theirs.
  const draft = input.value, held = stagedAttachments;
  const draftReferences = chatReferences?.getSelected() || [];
  const queued = items.shift();
  stagedAttachments = [];
  chatReferences?.clear();
  input.value = queued.text;
  queued.references.forEach(ref => chatReferences?.add(ref));
  renderQueue();
  const putBack = sent => {
    const box = activeSessionId === sessionId && composerRefs?.input?.isConnected ? composerRefs : null;
    if (!box) {   // another chat was opened meanwhile: it waits in the chat it was written in
      if (draft.trim()) writeChatDraft(sessionId, [readChatDraft(sessionId), draft].filter(part => part.trim()).join('\n'));
      if (held.length) filesKept.set(sessionId, [...held, ...(filesKept.get(sessionId) || [])]);
      return;
    }
    // Under a queued message that did not go after all; above what was written while one that went was on its way.
    const now = box.input.value;
    if (draft) { box.input.value = !now ? draft : sent ? `${draft}\n${now}` : `${now}\n${draft}`; box.input.dispatchEvent(new Event('input')); }
    draftReferences.forEach(ref => chatReferences?.add(ref));
    if (held.length) { stagedAttachments = [...held, ...stagedAttachments]; renderAttachStrip(box.attachStrip); }
  };
  return sendMessage(messages, input, sendBtn, attachStrip, { part: queued.part })
    .then(sent => { putBack(!!sent); return sent; }, error => { putBack(false); throw error; });
}

// Drives a reply card's DOM from chatStream's shared state instead of a
// local fetch loop (David's ask 2026-09-12) — used both right after
// sending a message and when reopening a chat that's still generating, so
// the two cases render identically and a listener never has to care which
// one it started as. Returns the unsubscribe function; callers push it
// onto activeUnsubscribers so render()'s unmount can clean it up.
function attachToInFlight(sessionId, messages, replyCard, replyBody, sendBtn) {
  const cursor = el("span", { class: "msg-cursor" });
  const initial = chatStream.getInFlight(sessionId);
  const activity = createChatActivity();
  replyCard.insertBefore(activity.node, replyBody);
  // The turn's steps in one collapsed strip, with the model's notes folded in and a card for each file it wrote (chatWorkStrip.js).
  const workStrip = liveWorkStrip({ onOpenFile: (path, view) => openWorkFile(sessionId, path, view) });
  replyCard.insertBefore(workStrip.node, replyBody); replyBody.after(workStrip.files);
  // The turn's one card in place of its file cards, while host feature chat_turn_card is on (chatTurnCard.js).
  const turnCard = mountTurnCard({ sessionId, host: workStrip.files, after: workStrip.files });
  // What connected apps make, under the words; nothing until the first one (chatAppResult.js).
  const appResults = mountAppResults({ sessionId, live: true, surface: { words: true } });
  replyBody.after(appResults.node);
  // Deliberately not touching sendBtn.disabled here: syncChatBusy() below
  // owns that control now and flips it into stop mode, so disabling it would
  // remove the only way to end the turn this function is rendering.
  if (sendBtn) syncChatBusy(true);

  let drewText = false;
  const paint = (entry) => {
    activity.update(entry);
    const shown = workStrip.update(entry);   // what the body shows: the answer, the notes being in the strip
    turnCard.update(entry);
    replyCard.classList.toggle('has-work-strip', shown.has);
    if (entry.status === 'done') replyCard.dataset.done = '1';
    // A tool asked for something it has not been granted. Show it here, in
    // the chat that asked, while the reply is still being produced.
    // Only on its own chat's screen (review M3); the card names the chat it belongs to.
    if (entry.permission && entry.permission.id !== shownPermission && sessionId === activeSessionId) {
      const request = entry.permission;
      if (shownPermission && shownPermissionSession === sessionId) dismissPermissionPrompt(shownPermission);      // the reply asks for something else now
      shownPermission = request.id; shownPermissionSession = sessionId;
      const title = document.querySelector(`.session-item[data-session-id="${CSS.escape(sessionId)}"]`)?.dataset.title || entry.sessionTitle || 'this chat';
      showPermissionPrompt(request, () => chatStream.clearPermission(sessionId, request.id), request.kind === 'question'
        ? { dock: composerRefs?.questionHost, returns: true }
        // Chats spec 2026-12-16: on a wide window the card sits in the transcript, under the reply that asked.
        : { returns: true, modeless: true, sessionId, context: `Chat: ${title}`, focus: composerRefs?.input,
            ...(matchMedia('(max-width: 768px)').matches ? {} : { mount: replyCard }),
            typed: words => answerApprovalInWords(sessionId, words, request.id) });
    } else if (!entry.permission && shownPermission && shownPermissionSession === sessionId) {
      dismissPermissionPrompt(shownPermission);
      shownPermission = null; shownPermissionSession = null;
    }
    const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
    const current = sessionId === activeSessionId && replyCard.isConnected;
    if (entry.appResults?.length) appResults.update(entry.appResults);
    if (current) syncChatBusy(entry.status === 'processing');
    replyCard.setAttribute('aria-busy', String(entry.status === 'processing'));
    // An approval answered in words while this reply runs: its line, for every open window (2026-11-30).
    if (entry.textControlNote && replyCard.dataset.controlNote !== entry.textControlNote) {
      replyCard.dataset.controlNote = entry.textControlNote;
      replyCard.querySelector('.msg-text-control-note')?.remove();
      const note = el('div', { class: 'msg-text-control-note', role: 'status', text: entry.textControlNote });
      note.insertAdjacentHTML('afterbegin', ICON_SHIELD);
      replyCard.insertBefore(note, replyBody);
    }
    if (entry.text && !entry.textControl) {
      renderMessageBody(replyBody, shown.answer, sessionId, true, { live: entry.status === 'processing' });
      if (entry.status === "processing") replyBody.appendChild(cursor);
      if (!drewText) usageDetails?.replying(sessionId);
      drewText = true;
    } else if (!entry.text && drewText && entry.status === 'processing') {
      // What was typed so far turned out to be narration (an `interim` packet, chatStream.js): it leaves the reply
      // for its quiet line in the work strip, and the reply waits for the answer.
      replyBody.replaceChildren(cursor);
      drewText = false;
    }
    if (entry.status === "done" && entry.textControl) {
      // A header change typed in words: no reply, one line, and the header follows.
      // The header follows first, so the line knows whether the raised mode is still the saved one (its Undo).
      followTextControl(entry.textControl, sessionId);
      textControlLine(replyCard, { ...entry.textControl, line: entry.text || entry.textControl.line }, sessionId, { live: current, offer: current });
      unsubscribe();
    } else if (entry.status === "done") {
      replyCard.removeAttribute('data-live-turn');
      cursor.remove();
      if (entry.handoffs) replyCard.remove();
      else if (!entry.text) replyBody.textContent = appResults.has() ? '' : 'No text response was returned.';
      const actionRow = replyCard.querySelector(".msg-actions");
      if (!actionRow.classList.contains("has-done")) {
        const doneIcon = el("span", { class: "msg-done" });
        doneIcon.insertAdjacentHTML("beforeend", ICON_DONE);
        actionRow.appendChild(doneIcon);
        actionRow.classList.add("has-done");
      }
      unsubscribe();
    } else if (entry.status === "stopped") {
      replyCard.removeAttribute('data-live-turn');
      // Deliberate stop, so it reads as an ended reply rather than a fault.
      // The backend already saved whatever had streamed, so the text on
      // screen is the text that was kept.
      cursor.remove();
      renderMessageBody(replyBody, shown.answer, sessionId);
      if (!entry.text) replyBody.textContent = 'Stopped before a response started.';
      replyCard.append(el('div', { class: 'msg-stopped', role: 'status', text: 'Stopped · partial reply saved' }));
      // None of the bot's models could be used: nothing was stopped, the message waits and its card says so (chatBot.js).
      if (!entry.text && current && activeChatBot?.holding()) { replyCard.remove(); activeChatBot.markWaiting(); }
      unsubscribe();
    } else if (entry.status === "failed") {
      replyCard.removeAttribute('data-live-turn');
      cursor.remove();
      renderMessageBody(replyBody, shown.answer, sessionId);
      replyCard.append(el('div', { class: 'msg-interrupted', role: 'status',
        text: `${entry.error || 'The selected model failed.'}${entry.text ? ' The partial reply was saved.' : ''}` }));
      replyCard.classList.add("msg-failed");
      if (entry.turnId) toast(`Message failed: ${entry.error || "connection dropped"}`, "error");   // one that never began: `arrived` says it
      unsubscribe();
    }
    // Guarded on still-being-the-active-session: this callback keeps firing
    // for as long as the turn runs even if the user has since switched to a
    // different chat (a live replyCard for a session that's no longer on
    // screen just goes quietly stale, which is correct — the floating
    // overlay is what surfaces its progress elsewhere, not this DOM).
    // Without the guard, a background turn finishing would scroll/refresh
    // whatever chat happens to be visible right now, not its own.
    if (current) {
      if (follow) messages.scrollTop = messages.scrollHeight;
      messages.dispatchEvent(new Event('scroll'));
      // Jump to latest: faint dots while it works, gold while the reply arrives; a reply that finishes while you read
      // above counts as new (a header line typed in words or a handoff is not a reply).
      const running = entry.status === 'processing';
      activeJump?.setStreaming(running && drewText);
      activeJump?.setWorking(running && !drewText);
      if (entry.status === 'done' && !entry.textControl && !entry.handoffs && replyCard.isConnected) activeJump?.addNew(replyCard);
      if (entry.status === "done" || entry.status === "failed" || entry.status === "stopped") {
        const sessionsList = document.getElementById("sessions-list");
        if (sessionsList) refreshSessions(sessionsList, messages);
        // The turn that just finished is what produced the new reading.
        refreshContextMeter(sessionId);
        if (sessionId === activeSessionId) usageDetails?.refresh();
        document.dispatchEvent(new Event(REPLY_EVENT));  // and moved the usage ring's quotas
        // A finished reply sends the next queued message; a stopped or
        // failed one pauses the queue until Resume.
        refreshRewindActions(sessionId, messages);
        refreshChatFiles(sessionId);
        if (entry.status === "done" || sendNextAfterStop.delete(sessionId)) setTimeout(() => sendNextQueued(sessionId), 0);
        else if (queuedBySession.get(sessionId)?.length) { pausedQueues.add(sessionId); renderQueue(); }
      }
    }
  };

  let paintTimer = null;
  const detach = chatStream.subscribe(sessionId, entry => {
    if (entry.status === 'processing') {
      // Coalesce token bursts; do not rebuild Markdown for every byte.
      if (paintTimer === null) paintTimer = setTimeout(() => { paintTimer = null; paint(entry); }, 40);
    } else { clearTimeout(paintTimer); paintTimer = null; paint(entry); }
  });
  const unsubscribe = () => { clearTimeout(paintTimer); detach(); };
  if (initial) paint(initial); // reattach case: render whatever's already there, don't wait for the next chunk
  return unsubscribe;
}

// The composer's own slide (syncChatLayout), the only animation this file starts on it. Cancelling it by reference, not
// with dock.getAnimations(), which makes the browser work out the whole page's styles first: 5 to 10 ms in the middle of
// a tab switch (2026-12-11, round 5).
let dockSlide = null;
// A long chat brought in by a window tab: until the movement is over only the messages on the screen are laid out
// (chat.css .is-arriving); then all the newest ones, with what is on the screen kept where it is. At its end the chat stays at its
// end. For a person who has scrolled up meanwhile the message at the top edge stays: heights change below them too, and keeping
// the distance to the end threw them far down the chat (2026-12-25).
function arriving(messages) {
  if (!document.documentElement.classList.contains('tab-fade') || messages.childElementCount < 12) return;
  messages.classList.add('is-arriving');
  document.addEventListener('kairos:tab-fade-end', () => {
    if (!messages.classList.contains('is-arriving')) return;
    const rest = messages.scrollHeight - messages.scrollTop, edge = messages.getBoundingClientRect().top;
    const read = rest - messages.clientHeight > 2 ? [...messages.children].find(node => node.getBoundingClientRect().bottom > edge + 1) : null;
    const stood = read?.getBoundingClientRect().top;
    messages.classList.remove('is-arriving');
    if (read) messages.scrollTop += read.getBoundingClientRect().top - stood;
    else messages.scrollTop = messages.scrollHeight - rest;
  }, { once: true });
}
// Keep one live composer: moving it never replaces its input or attachments.
function syncChatLayout(messages, title) {
  const main = messages.closest('#chat-main');
  if (!main) return;
  const dock = main.querySelector('.chat-composer-dock');
  const empty = !messages.childElementCount;
  if (main.classList.contains('is-empty') !== empty) {
    // Leaving the start screen: the cards and the greeting drop away (homeCards.js), before the layout changes.
    // `detail.animated` comes back true when the New chat cards drop away (homeCards.js leave()).
    const left = { animated: false };
    // A window tab change shows another page, nothing is sent: no cards dropping away.
    if (!empty && !tabShowing) main.dispatchEvent(new CustomEvent('kairos:chat-leave', { detail: left }));
    dockSlide?.cancel(); dockSlide = null;
    // Another tab's page: its prompt is in its place at once (app.js tabFade fades it there), and nothing is measured for it.
    const fresh = tabShowing || document.documentElement.classList.contains('wt-fade-wait');
    const before = fresh ? null : dock.getBoundingClientRect();
    main.classList.toggle('is-empty', empty);
    activeBackdrop?.show(empty ? 'figure' : 'sky', { animate: !backdropInstant });
    const after = fresh ? null : dock.getBoundingClientRect();
    if (!fresh && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // Leaving the New chat screen with its cards, the composer settles on the app's sheet spring (redesign-motion.css),
      // like everything that lands. Any other change (opening a chat) keeps the short ease: a longer slide would keep the
      // page's scroll area changing under the chat's pane layout.
      const spring = left.animated ? motionCurve('--rd-spring-sheet', '') : '';
      const length = !spring ? 0 : motionMs('--rd-dur-spring-sheet', 640);
      // 2026-11-23 motion exception: the short 380 ms slide keeps its length (the shared sheet token is 320, 60 ms away); and its own curve (.22,1,.36,1).
      dockSlide = dock.animate([
        { transform: `translateY(${before.top - after.top}px)` },
        { transform: 'translateY(0)' },
      ], { duration: length > 0 ? length : 380, easing: spring || 'cubic-bezier(.22,1,.36,1)' });
    }
    paintHomeWords();
  }
  if (title !== undefined) {
    const label = main.querySelector('.chat-title');
    label.textContent = title || 'New chat';
    label.title = title || 'New chat';
  }
}

function renderWelcome(messages) {
  messages.replaceChildren();
  delete messages.dataset.sessionId;
  syncChatLayout(messages, 'New chat');
  paintPromptProject(newChatProjectId());
  syncNewChatMode();
  paintHomeWords();
}

// The prompt card's project tab: the open chat's project, or for a new chat the one it will join.
async function paintPromptProject(projectId) {
  const name = document.querySelector('.chat-prompt-project-name');
  if (!name) return;
  if (!projectId) { name.textContent = 'No project'; return; }
  const projects = await apiRecent('/api/projects').catch(() => []);
  if (name.isConnected) name.textContent = projects.find(project => project.id === projectId)?.name || 'Project';
}

// The chat page on screen, for a window tab that goes from one chat to another, or to the New chat screen and back (app.js
// tabFade): the page stays and only its conversation changes, as when a chat is picked in its own list. Anything the
// address asks for beyond that (a design, a make, a draft from the phone) builds the page as before.
const HERE = new Set(['sessionId', 'projectId', 'home']);
const TAB_EAGER = 6;   // replies drawn whole at once; the rest a few milliseconds a frame (chatLazyBodies.js)
let activeBlur = null;
const blurred = new Map();   // how much of the top blur a chat opened with the last time
let chatVisit = 0;   // moves when another chat opens: what was still on its way goes to the one it was for
let tabShowing = false;   // a window tab change is putting its conversation in
let openView = null;   // { container, messages, parts(), leave(), show(options) }, from landing to unmount
export const canShowHere = (options = {}) => !!openView?.container.isConnected && !isPhoneShell() && !backdropInstant
  && !sessionStorage.getItem('jarvis:pendingChatHandoff') && Object.keys(options).every(key => HERE.has(key) || options[key] === undefined);
// `late`: the conversation has been waited for already and is not here, so the page opens and says it is on its way.
export const showHere = (options, { late = false } = {}) => { tabShowing = true; return openView.show({ ...options, late }).finally(() => { tabShowing = false; }); };
export const isShownHere = ({ sessionId } = {}) => (openView?.messages.dataset.sessionId || '') === (sessionId || '');
export const isOpening = () => !!document.querySelector('#chat-messages > .chat-opening');
// What a chat page says while its conversation is on its way, and when it does not come. Never the chat that was open
// before: its messages, its permissions and its bot would stand under another chat's tab.
const OPEN_QUIET_MS = 1000, OPEN_GIVE_UP_MS = 20000;
function showOpening(messages, sessionId, { failed = '', again = null } = {}) {
  stopLazyBodies(); stopLazyBodies = () => {};
  activeArchiveBar?.show(null);
  activeChatBot?.show(null);
  // Its model, its access and whether it runs are not known yet either: nothing is said of them.
  modelPickerGeneration += 1; modelNotYet(document.getElementById('model-picker-menu')); quietPermission(true);
  syncChatBusy(chatStream.getInFlight(sessionId)?.status === 'processing');
  messages.replaceChildren(el('div', { class: failed ? 'chat-opening is-failed' : 'chat-opening', role: failed ? 'alert' : 'status' }, failed
    ? [el('span', { text: failed }), el('button', { type: 'button', class: 'ds-btn', text: 'Try again', onclick: again })]
    : [el('i', { class: 'ds-ring', 'aria-hidden': 'true' }), el('span', { text: 'Opening this chat…' })]));
  messages.dataset.sessionId = sessionId;
  syncChatLayout(messages);
  chatCall?.letGo({ locked: true });   // the prompt is locked with its call bar in it: the floating call can still be muted and ended
  holdComposer(true);
}
// Nothing is written or sent before the chat is there: its prompt would show the permissions and model of the one before.
function holdComposer(on) { const dock = document.querySelector('#chat-main .chat-composer-dock'); if (dock) dock.inert = on; }

// What changes with the conversation: its messages, or the start screen's words and cards. From one to the other (`turning`) the
// prompt has another place too: it goes with them, and does not slide across the cards.
export const pageParts = turning => openView?.parts(turning) || [];
export const turns = ({ sessionId } = {}) => !!openView && !sessionId !== !openView.messages.childElementCount;

export async function render(container, tabId, options = {}) {
  closeDocumentsMenu?.(); closeConnectorsPopup();
  closeChatFiles();
  closeChatWorkspace();
  closeChatComputer();
  container.innerHTML = "";
  container.classList.add("chat-layout");
  activeBackdrop?.dispose();
  const backdrop = activeBackdrop = mountChatBackdrop(container, { homeScenes: true });
  backdropInstant = true;
  // A chat opened by id (e.g. from Home) almost always has messages: start on
  // the sky rather than drawing the figure first.
  backdrop.show(options.sessionId ? 'sky' : 'figure');
  setFilesAside(activeSessionId);
  chatVisit += 1;
  // Belt-and-suspenders reset (David's ask 2026-09-12): app.js's switchTab()
  // already calls the previous mount's returned unmount — see the bottom of
  // this function — which drains this same array before a fresh render()
  // ever runs, so this should always already be empty. Resetting explicitly
  // anyway means a future bug in that call order fails safe (no leaked
  // listeners) instead of silently accumulating one per tab visit.
  activeUnsubscribers = [];
  const turnSubscriptions = activeUnsubscribers;
  // Keep the remote-start listener alive when switching chats clears turn subscriptions.
  const mountSubscriptions = [];
  // Every fresh landing on the Chat tab starts at the welcome state, even
  // if a session was open the last time this tab was visited — matches a
  // typical chat app's "new chat by default" convention rather than
  // silently resuming wherever you left off.
  activeSessionId = null;
  setArtifactContext(null);
  newChatMode = 'auto';
  rollHomeWords();

  const sessionsPanel = el("div", { id: "chat-sessions" });

  // Projects (David's ask 2026-09-12) — a filter above the chat list,
  // matching Claude/ChatGPT's own "you're inside a project" framing:
  // picking one narrows the list to that project's chats and any new chat
  // created while it's active is assigned to it automatically (see
  // createSession() below). Gear only shows once a specific project is
  // selected — "All Chats" has no settings of its own to edit.
  activeProjectFilter = options.projectId || null;
  newChatProject = undefined;
  const projectPickerBtn = el("button", { type: "button", class: "model-picker-btn", id: "project-picker-btn" }, [
    el("span", { id: "project-picker-label", text: "All Chats" }),
  ]);
  const projectPickerMenu = el("div", { class: "overflow-menu rd-menu below hidden", id: "project-picker-menu" });
  projectPickerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu(projectPickerMenu);
    refreshProjectPicker(sessionsList, messages);
  });
  const projectSettingsBtn = el("button", {
    type: "button", class: "input-icon-btn", id: "project-settings-btn", title: "Project settings", style: "display:none;",
    onclick: async () => { if (activeProjectFilter) openProjectModal(await api(`/api/projects/${activeProjectFilter}`)); },
  });
  projectSettingsBtn.insertAdjacentHTML("beforeend", ICON_GEAR);
  const projectPickerWrap = el("div", { class: "project-picker-wrap" }, [projectPickerBtn, projectSettingsBtn, projectPickerMenu]);

  const newBtn = el("button", { type: "button", class: "btn chat-new-btn", text: "New chat", onclick: startNewChat });
  newBtn.insertAdjacentHTML('afterbegin', ICON_PLUS);
  const sessionsList = el("div", { id: "sessions-list" });
  // Recently deleted (chatTrash.js): a button under New chat, there only when something was deleted, that swaps the list for the deleted chats.
  const sessionsTrashHost = el("div", { id: "sessions-trash" });
  const sessionsTrash = chatTrashToggle({ host: sessionsTrashHost, covers: [projectPickerWrap, newBtn, sessionsList], className: 'chat-sessions-trash-toggle',
    onChanged: () => refreshSessions(sessionsList, messages),
    onToggle: open => { const heading = sessionsPanel.querySelector('.mobile-drawer-heading h2'); if (heading) heading.textContent = open ? 'Recently deleted' : 'Conversations'; } });
  sessionsPanel.append(projectPickerWrap, newBtn, el("div", { class: "chat-sessions-foot" }, [sessionsTrash.button]), sessionsList, sessionsTrashHost);
  mountSubscriptions.push(() => sessionsTrash.dispose());

  // History has its own preference, independent of the global icon rail.
  const sessionsBackdrop = el("div", { class: "chat-sessions-backdrop hidden" });
  const openSessionsBtn = el("button", { type: "button", id: "chat-history-toggle", class: "input-icon-btn chat-mobile-menu-btn", "aria-controls": "chat-sessions" });
  const conversationMark = el('span', { class: 'conversation-mark', 'aria-hidden': 'true' });
  conversationMark.innerHTML = KAIROS_MARK;
  openSessionsBtn.dataset.drawerSwipe = 'true';
  openSessionsBtn.append(conversationMark, el('span', { class: 'conversation-copy' }, [
    el('span', { class: 'chat-title', text: 'New chat' }),
    el('span', { class: 'conversation-caption', text: 'Kairos · Conversations' }),
  ]));
  // 2026-10-14: no separate New chat "+" here. The header's "..." menu starts
  // a new chat as its first item, and two controls for one action was one
  // too many (David). The buttons below are appended in their old order.
  const mobileHeader = el("div", { class: "chat-mobile-header" }, [openSessionsBtn]);
  const desktopChat = matchMedia('(min-width: 769px)');
  // Desktop history is the popout (chatHistoryPopout.js), so the in-chat
  // panel stays collapsed there; phones keep their drawer.
  let historyCollapsed = true, popoutOpen = false;
  function syncHistory() {
    container.classList.toggle('chat-history-collapsed', historyCollapsed);
    const visible = desktopChat.matches ? popoutOpen : sessionsPanel.classList.contains('open');
    document.documentElement.classList.toggle('chat-history-open', !desktopChat.matches && visible);
    sessionsPanel.inert = desktopChat.matches || !visible;
    sessionsPanel.setAttribute('aria-hidden', String(desktopChat.matches || !visible));
    openSessionsBtn.setAttribute('aria-expanded', String(visible));
    openSessionsBtn.setAttribute('aria-label', visible ? 'Hide chat history' : 'Show chat history');
    openSessionsBtn.title = visible ? 'Hide chat history' : 'Show chat history';
  }
  function closeSessionsDrawer(restoreFocus = false) {
    const wasOpen = sessionsPanel.classList.contains('open');
    sessionsPanel.classList.remove('open');
    sessionsBackdrop.classList.add('hidden');
    if (wasOpen && (restoreFocus || sessionsPanel.contains(document.activeElement))) (container.classList.contains('ms-conversation') ? container.querySelector('.chat-phone-tools > button') : openSessionsBtn)?.focus({ preventScroll: true });
    syncHistory();
  }
  function openSessionsDrawer() {
    if (desktopChat.matches) return;
    document.dispatchEvent(new CustomEvent('kairos:mobile-drawer-opening', { detail: { id: 'chat-sessions' } }));
    sessionsPanel.classList.add('open');
    sessionsBackdrop.classList.remove('hidden');
    syncHistory();
    newBtn.focus({ preventScroll: true });
  }
  const onHistoryPopout = event => { popoutOpen = !!event.detail?.open; syncHistory(); };
  document.addEventListener('kairos:chat-history', onHistoryPopout);
  openSessionsBtn.addEventListener('click', () => {
    if (desktopChat.matches) {
      openChatHistory({ switchTab: (tab, opts) => import('../app.js').then(app => app.switchTab(tab, opts)), opener: openSessionsBtn });
    } else {
      if (sessionsPanel.classList.contains('open')) closeSessionsDrawer(true);
      else openSessionsDrawer();
    }
    syncHistory();
    if (!desktopChat.matches && sessionsPanel.classList.contains('open')) newBtn.focus();
  });
  const historyCloseBtn = el('button', { type: 'button', class: 'input-icon-btn chat-history-close', 'aria-label': 'Close conversations', title: 'Close conversations', onclick: () => closeSessionsDrawer(true) });
  historyCloseBtn.innerHTML = ICONS.close;
  const historyHeading = el('div', { class: 'mobile-drawer-heading' }, [
    el('span', { class: 'mobile-drawer-eyebrow', text: 'Your workspace' }),
    el('h2', { text: 'Conversations' }),
  ]);
  historyHeading.append(historyCloseBtn);
  sessionsPanel.insertBefore(historyHeading, projectPickerWrap);
  // No swipe opens the old Conversations panel (2026-11-06, David): on a phone a
  // swipe right goes back, then opens the app's sidebar, whose Chats lists the
  // chats. Once open by its button, a swipe left still closes it.
  const releaseDrawer = registerMobileDrawer({ panel: sessionsPanel, backdrop: sessionsBackdrop,
    isOpen: () => sessionsPanel.classList.contains('open'),
    canOpen: () => false,
    open: openSessionsDrawer, close: () => closeSessionsDrawer(true),
  });
  sessionsBackdrop.addEventListener('click', () => closeSessionsDrawer(true));
  const onChatBreakpoint = () => {
    const hadFocus = sessionsPanel.contains(document.activeElement);
    closeSessionsDrawer();
    if (hadFocus && sessionsPanel.inert) openSessionsBtn.focus({ preventScroll: true });
  };
  const onDrawerOpening = event => { if (event.detail?.id !== 'chat-sessions') closeSessionsDrawer(); };
  document.addEventListener('kairos:mobile-drawer-opening', onDrawerOpening);
  desktopChat.addEventListener('change', onChatBreakpoint);
  syncHistory();

  const main = el("div", { id: "chat-main", class: 'is-empty' }, [mobileHeader]);
  const messages = el("div", { id: "chat-messages" });
  mountSubscriptions.push(chatStream.subscribeAll((sessionId, entry) => {
    if (!entry || entry.status !== 'processing' || entry.local || sessionId !== activeSessionId ||
        messages.dataset.sessionId !== sessionId || messages.querySelector('[data-live-turn]')) return;
    // A reader at the end stays there as the turn arrives (Jump to latest, 2026-12-17: it is not "new" to them).
    const atEnd = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
    // A message that waited for a busy bot is in the chat already (chatBot.js).
    const waited = messages.querySelector('.msg.user[data-cb-waiting]');
    if (waited) waited.removeAttribute('data-cb-waiting'); else if (!entry.questionShown) messages.appendChild(liveMessageCard(entry));
    const replyCard = messageCard('assistant', '', undefined, 'complete', [], { answered_by: activeChatBot?.next(entry) });
    replyCard.dataset.liveTurn = 'true';
    messages.appendChild(replyCard);
    if (atEnd) messages.scrollTop = messages.scrollHeight;
    activeUnsubscribers.push(attachToInFlight(sessionId, messages, replyCard, replyCard.querySelector('.msg-body'),
      document.getElementById('chat-send')));
  }));
  const handoffs = watchAgentHandoffs(messages, () => activeSessionId, () => syncChatLayout(messages));
  const attachStrip = el("div", { id: "attach-strip", class: "attach-strip" });

  // -- composer: top row (textarea + model picker) --------------------
  // The bar itself (its elements, ids and classes) is chatComposerBar.js, shared with Kip's conversation; everything it does is wired here.
  const promptBar = createComposerBar({ placeholder: "Ask, build, or describe a change…", label: "Message Kairos", menuId: 'overflow-menu' });
  const input = promptBar.input;
  // What was typed and not sent comes back with its chat (chatDrafts.js). Text put back was not typed under a card.
  chatDraft?.dispose();
  const ownDraft = chatDraft = chatDraftBox(input, options.sessionId ? undefined : null);
  ownDraft.show();
  resetDraft(input.value);  // a new composer starts with no draft bound to a card (re-review R-H1)
  // One model control (David, 2026-10-14: "a little off visually and UX"). It
  // used to be two buttons stacked in one pill, connection above and version
  // below, each opening its own menu, with nothing telling them apart. Now one
  // single-line button opens one menu: connections, then that connection's
  // versions, reasoning and the escape hatches. Same endpoints, same per-chat
  // persistence, same lock while a turn runs.
  const modelBtn = el("button", { type: "button", class: "model-picker-btn", id: "model-picker-btn", 'aria-controls': 'model-picker-menu', 'aria-expanded': 'false', 'aria-haspopup': 'dialog' }, [
    el("span", { class: "model-pill-mark", id: "model-picker-mark" }),
    el("span", { id: "model-picker-label", text: "Set up a model" }),
  ]);
  const modelMenu = el("div", { class: "model-picker-menu model-picker-unified rd-menu hidden", id: "model-picker-menu", role: 'dialog', 'aria-label': 'Model for this chat' });
  const modelWrap = el("div", { class: "model-picker-wrap" }, [modelBtn, modelMenu]);
  // The model button under the prompt bar (2.4.0 prompt bar, modelEffortPopup.js): the model and its effort in one button,
  // a popup with the effort slider that turns into the model card. refreshModelPicker fills it. On a phone the header's
  // pill and its sheet stay as they were. The card's last row, All models, opens the full menu above from this button.
  modelShown = '';
  modelButton = createModelButton({ id: 'chat-model-btn', label: 'Model for this chat',
    placement: () => document.getElementById('chat-main')?.classList.contains('is-empty') ? 'down' : 'up',
    clear: () => promptBar.bar,
    onEffort: effort => effortPick?.(effort),
    loadModels: () => activeChatBot?.models() || modelCardGroups?.() || [],
    loadAllModels: () => modelCardAll?.() || [],
    onPick: item => activeChatBot?.models() ? activeChatBot.pickModel(item) : modelCardPick?.(item),
    onSetup: () => setupChatModel() });
  modelButton.wrap.classList.add('chat-model-mep');
  const ownModelButton = modelButton;
  openAllModels = () => {
    if (modelMenu.classList.contains('hidden')) toggleMenu(modelMenu);
    modelMenu._opener = modelButton.button;
    focusFirstRow(modelMenu);
  };
  // On a desktop the old pill is hidden under the model button (2.4.0 prompt bar): closing the menu returns focus there.
  const keepOpenerVisible = () => {
    if (!modelMenu.classList.contains('hidden') && !modelBtn.getClientRects().length && modelButton?.button.getClientRects().length) modelMenu._opener = modelButton.button;
  };
  const openModelMenu = (focusFirst = false) => {
    if (mobileModelSheet.open()) return;
    if (modelMenu.classList.contains('hidden')) { toggleMenu(modelMenu, modelBtn); keepOpenerVisible(); }
    if (focusFirst) {
      const items = [...modelMenu.querySelectorAll('.model-picker-item')].filter(item => item.getClientRects().length);
      (items.find(item => item.classList.contains('active')) || items[0])?.focus();
    }
  };
  modelBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(modelMenu, modelBtn); keepOpenerVisible(); });
  modelBtn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && !modelBtn.disabled) { e.preventDefault(); openModelMenu(true); }
  });
  // Choosing a connection keeps the menu open so its versions can be picked
  // next; a click inside must not reach the document handler that closes menus.
  modelMenu.addEventListener('click', e => e.stopPropagation());
  // Arrows, Home, End, Escape and Tab: the popup family's keyboard (popupKit.js). The model menu's stops are its rows, the reasoning
  // buttons, the search box and the "More options" summary; typing a custom model ID keeps its arrow keys.
  menuKeys(modelMenu, { close: () => closeMenu(modelMenu), opener: () => modelMenu._opener?.isConnected ? modelMenu._opener : modelBtn, typing: '#chat-model-id, textarea',
    rows: menu => [...menu.querySelectorAll('.model-picker-item, .model-effort-btn, #chat-model-search, .rd-model-search, .model-custom-details > summary, #chat-model-id, .model-version-form [type="submit"]')].filter(node => !node.disabled && node.getClientRects().length) });

  const inputTop = promptBar.top;
  chatReferences = mountChatReferences(input, inputTop, () => activeSessionId, {
    empty: () => !input.value.trim() && !stagedAttachments.length,     // a file with no words is a message being written too
    // As Enter does: while a reply runs it is queued. Pressing the Send button from code would stop that reply, for it is Stop then.
    send: () => { options.onBeforeSend?.(); return sendMessage(messages, input, sendBtn, attachStrip); },
  });
  let slashAdmin = false;
  const slashSuggestions = mountSlashSuggestions(input, inputTop, { isAdmin: () => slashAdmin });

  // -- composer: bottom row (overflow "+" menu, workspace pill, send) --
  const overflowBtn = promptBar.plus;
  const overflowMenu = el("div", { class: "overflow-menu rd-menu hidden", id: "overflow-menu" });
  overflowBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(overflowMenu); });
  // Every composer menu: Arrow keys step through its rows, Escape closes it and gives focus back to the button that opened it.
  const keyed = (menu, fallback) => menuKeys(menu, { close: () => closeMenu(menu), opener: () => menu._opener?.isConnected ? menu._opener : fallback });
  const arrowOpens = (button, menu) => button.addEventListener('keydown', e => { if (e.key === 'ArrowDown' && !button.disabled && menu.classList.contains('hidden')) { e.preventDefault(); toggleMenu(menu); } });
  keyed(overflowMenu, overflowBtn); arrowOpens(overflowBtn, overflowMenu);

  const fileInput = el("input", { type: "file", multiple: true, style: "display:none;" });
  fileInput.addEventListener("change", () => handleFilePicked(fileInput, attachStrip));
  const cameraInput = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, id: 'chat-camera-input' });
  cameraInput.addEventListener('change', () => handleFilePicked(cameraInput, attachStrip));
  const cameraItem = menuItem(ICONS.camera, 'Take a photo', () => { closeMenu(overflowMenu); cameraInput.click(); });
  cameraItem.classList.add('chat-camera-action');

  const attachItem = menuItem(ICON_ATTACH, "Attach files", () => { closeMenu(overflowMenu); fileInput.click(); });
  const captureItem = menuItem(ICON_CAPTURE, "Capture screen", () => { closeMenu(overflowMenu); captureScreenshot(attachStrip); });
  captureItem.title = "Capture screen";
  captureItem.setAttribute("aria-label", "Capture from this device");
  const docItem = menuItem(ICON_DOC, "Documents", () => { closeMenu(overflowMenu); openDocumentsMenu(overflowBtn); });
  const workspaceItem = menuItem(ICON_WORKSPACE, "Workspace", () => { closeMenu(overflowMenu); openWorkspaceModal(); });
  const skillItem = menuItem(ICON_PROMPT, "Use a skill", () => { closeMenu(overflowMenu); chatReferences?.openPicker({ kind: 'skill' }); });
  const openConnectorSettings = () => import("./settings.js").then((m) => m.openSettingsWindow("connections"));
  const integrationsItem = menuItem(ICON_PLUG, "Connectors", () => { closeMenu(overflowMenu); closeDocumentsMenu?.(); openConnectorsPopup({ anchor: overflowBtn,
    sessionId: () => activeSessionId, onManage: openConnectorSettings }); });
  // Side browser (David's ask 2026-09-15) — an explicit user action, which
  // is the only way the pane ever opens. The other entry point is activating
  // a link in a reply (see app.js's onOpenRequest). Nothing opens it
  // automatically, and no agent tool reads from it.
  const browseItem = menuItem(ICON_GLOBE, "Browse the web", () => { closeMenu(overflowMenu); openBrowser(''); });
  const computerBtn = menuItem(ICONS.computer, 'Computer', () => { closeMenu(overflowMenu); showComputer(); });
  computerBtn.classList.add('chat-computer-toggle');
  computerBtn.title = 'Computer';
  computerBtn.setAttribute('aria-label', 'Computer');
  computerBtn.hidden = true;
  // Compact (David's ask 2026-09-21; in the + menu since 2026-10-08) —
  // appears once the context meter shows this chat getting full. Shrinks what gets sent to the model on
  // future turns; never deletes anything already saved (see
  // core/session_manager.py's compact_session/effective_messages).
  const compactBtn = menuItem(ICON_COMPACT, "Compact", () => { closeMenu(overflowMenu); runCompact(compactBtn); });
  compactBtn.id = "chat-compact";
  compactBtn.title = "Compact this chat";
  compactBtn.setAttribute("aria-label", "Compact this chat to free up context");
  compactBtn.hidden = true;
  // Design mode (the Design canvas, 2026-10-22): the design-canvas skill on
  // the chat's first message and design_create offered directly.
  const designItem = menuItem(ICONS.design || ICON_DOC, 'Design mode', async () => {
    closeMenu(overflowMenu);
    const target = activeSessionId || (await createSession({ preserveAttachments: true })).id;
    const now = await api(`/api/designs/mode/${target}`).catch(() => ({ design_mode: false }));
    const next = await api(`/api/designs/mode/${target}`, { method: 'POST', body: JSON.stringify({ on: !now.design_mode }) }).catch(() => null);
    if (next) { designItem.setAttribute('aria-pressed', String(next.design_mode)); toast(next.design_mode ? 'Design mode on: describe the screens you want.' : 'Design mode off', 'success'); }
  });
  designItem.setAttribute('aria-pressed', 'false');
  const extraTools = el('details', { class: 'composer-extra-tools' }, [
    el('summary', { text: 'More tools' }),
    captureItem, docItem, workspaceItem, browseItem, computerBtn, integrationsItem, designItem, compactBtn,
  ]);
  const overflowWrap = promptBar.plusWrap;
  overflowWrap.append(overflowMenu, fileInput, cameraInput);

  const workspacePill = el("div", { id: "workspace-pill-slot" });
  const filesBtn = el("button", { type: "button", class: "input-icon-btn chat-files-toggle",
    title: "Files in this chat", "aria-label": "Files in this chat",
    onclick: () => activeSessionId ? openChatFiles(activeSessionId) : toast("Open a chat to see its files", "error") });
  const documentsBtn = el("button", { type: "button", class: "btn quiet chat-documents-toggle", text: "Makes", "aria-label": "Makes", onclick: () => showArtifactPane(documentsBtn) });
  filesBtn.insertAdjacentHTML("beforeend", ICON_DOC);
  mobileHeader.append(filesBtn);
  mobileHeader.append(documentsBtn);
  const phoneToolsBtn = el('button', { type: 'button', class: 'input-icon-btn',
    'aria-label': 'Chat tools', 'aria-expanded': 'false' });
  phoneToolsBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
  const phoneToolsMenu = el('div', { class: 'overflow-menu rd-menu below hidden', role: 'menu', 'aria-label': 'Chat tools' });
  const phoneSummary = menuItem(ICONS.chats, 'Chat summary', () => {
    closeMenu(phoneToolsMenu); main.querySelector('.chat-summary-trigger')?.click();
  });
  const phoneModel = menuItem(ICONS.settings, 'Model and reasoning', () => {
    closeMenu(phoneToolsMenu); if (activeChatBot?.models()) activeChatBot.openModels(); else openModelMenu(true);   // a bot uses its own list only
  });
  // Only a chat with a reason for a workspace offers it (it works in a folder, or it made or changed files).
  const phoneWorkspace = menuItem(ICON_DOC, 'Workspace', () => { closeMenu(phoneToolsMenu); phoneToolsBtn.focus(); if (activeSessionId) openChatWorkspace(activeSessionId); });
  // Chats spec 2026-12-16, the Chat tools menu as drawn: New chat, Find in chat; Rename, Star, Move to Project; Chat
  // summary, Files in this chat, Generated documents; Open in new window; Delete. Model and reasoning and Workspace stay on
  // the phone, where the top bar and the prompt bar do not carry them. The rows act on the chat that is open.
  const toolsSession = () => activeSessionId ? api(`/api/sessions/${activeSessionId}`).catch(() => null) : Promise.resolve(null);
  const toolsRow = (icon, label, run, cls = '') => {
    const row = menuItem(icon, label, async () => { closeMenu(phoneToolsMenu); await run(); });
    if (cls) row.classList.add(cls);
    return row;
  };
  const STAR = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>';
  const toolsRename = toolsRow(ICONS.edit, 'Rename', async () => {
    const session = await toolsSession();
    if (!session || !container.isConnected) return;
    const target = el('button', { text: session.title });
    const panel = openPanelDialog({ title: 'Rename chat', owner: container, body: target });
    startRename(target, session, sessionsList, messages, async () => { panel.close(); await refreshSessions(sessionsList, messages); });
  }, 'chat-tools-rename');
  const toolsStar = toolsRow(STAR, 'Star', async () => {
    const session = await toolsSession();
    if (!session) return;
    await api(`/api/sessions/${session.id}/star`, { method: 'POST', body: JSON.stringify({ starred: !session.starred }) });
    await refreshSessions(sessionsList, messages);
  }, 'chat-tools-star');
  const toolsMove = toolsRow(ICONS.folder, 'Move to Project', async () => {
    const [session, projects] = await Promise.all([toolsSession(), api('/api/projects').catch(() => [])]);
    if (!session || !phoneToolsBtn.isConnected) return;
    showConversationMenu({ row: phoneToolsBtn, session, actions: [{ id: null, name: 'No Project' }, ...projects].map(project => ({
      label: project.name, icon: session.project_id === project.id ? '\u2713' : '\u25a1', run: async () => {
        await api(`/api/sessions/${session.id}/project`, { method: 'POST', body: JSON.stringify({ project_id: project.id }) });
        await refreshSessions(sessionsList, messages);
      } })) });
  }, 'chat-tools-move');
  const toolsDelete = toolsRow(ICONS.trash, 'Delete', async () => {
    const session = await toolsSession();
    if (session && await deleteSession(session) && container.isConnected) startNewChat();
  }, 'chat-tools-delete');
  toolsDelete.classList.add('danger');
  const toolsBot = toolsRow(BOT_ICON, 'Bot', () => activeChatBot?.openPick(), 'chat-tools-bot');
  // Archive, or Restore in an archived chat (chatArchive.js). The chat stays open either way.
  const toolsArchive = toolsRow(ARCHIVE_ICONS.archive, 'Archive', async () => {
    const session = await toolsSession();
    if (session) await (session.archived_at ? restoreChat : archiveChats)({ ...session, id: session.id || activeSessionId });
  }, 'chat-tools-archive');
  const toolsSep = () => el('div', { class: 'overflow-menu-divider', role: 'separator' });
  const toolsChatRows = [toolsRename, toolsStar, toolsMove, toolsDelete];
  phoneToolsMenu.append(
    menuItem(ICON_PLUS, 'New chat', () => { closeMenu(phoneToolsMenu); startNewChat(); }),
    toolsRow(ICONS.search, 'Find in chat', () => chatFind.open(), 'chat-tools-find'),
    toolsSep(), toolsRename, toolsStar, toolsMove, toolsBot,
    toolsSep(), phoneSummary,
    menuItem(ICON_DOC, 'Files in this chat', () => { closeMenu(phoneToolsMenu); filesBtn.click(); }),
    menuItem(ICON_DOC, 'Generated documents', () => { closeMenu(phoneToolsMenu); showArtifactPane(phoneToolsBtn); }),
    phoneModel, phoneWorkspace,
  );
  // The pane toolbar adds Open chat in new window after this (chatPaneToolbar.js); Delete goes last, under its own line.
  const toolsTail = [toolsSep(), toolsArchive, toolsDelete], windowSep = toolsSep();
  keyed(phoneToolsMenu, phoneToolsBtn); arrowOpens(phoneToolsBtn, phoneToolsMenu);
  phoneToolsBtn.addEventListener('click', event => {
    event.stopPropagation();
    phoneModel.disabled = modelBtn.disabled;
    phoneSummary.hidden = !main.querySelector('.chat-summary-trigger:not([hidden])');
    phoneModel.hidden = !matchMedia('(max-width: 768px)').matches;
    // Workspace is a row here wherever the header has no Workspace button (1100 px and narrower).
    phoneWorkspace.hidden = !matchMedia('(max-width: 1100px)').matches || !hasWorkspace(activeSessionId);
    // Open in new window sits under its own line, then Delete; the chat's own rows wait for a saved chat.
    const windowRow = phoneToolsMenu.querySelector('.chat-window-menu-item');
    if (windowRow) { windowRow.classList.add('rd-menu-row'); windowSep.hidden = windowRow.hidden; phoneToolsMenu.append(windowSep, windowRow, ...toolsTail); }
    else phoneToolsMenu.append(...toolsTail);
    for (const row of toolsChatRows) row.hidden = !activeSessionId;
    toolsBot.hidden = !activeSessionId || !chatBotIsOn() || !accountIsAdmin || !activeChatBot?.canChange;
    toolsArchive.hidden = !activeSessionId || !archiveIsOn();
    toolsArchive.querySelector('span').textContent = main.dataset.archived ? 'Restore' : 'Archive';
    toolsSession().then(session => { toolsStar.querySelector('span').textContent = session?.starred ? 'Unstar' : 'Star'; });
    toggleMenu(phoneToolsMenu);
    phoneToolsBtn.setAttribute('aria-expanded', String(!phoneToolsMenu.classList.contains('hidden')));
  });
  const toolsObserver = new MutationObserver(() => phoneToolsBtn.setAttribute('aria-expanded', String(!phoneToolsMenu.classList.contains('hidden'))));
  toolsObserver.observe(phoneToolsMenu, { attributes: true, attributeFilter: ['class'] });
  mobileHeader.append(el('div', { class: 'overflow-wrapper chat-phone-tools' }, [phoneToolsBtn, phoneToolsMenu]));
  let computerInfo = null;
  const dismissComputer = () => {
    const entry = chatStream.getInFlight(activeSessionId);
    if (entry) entry.computerDismissed = true;
  };
  const showComputer = () => {
    if (activeSessionId && computerInfo) openChatComputer(activeSessionId, computerInfo, { onDismiss: dismissComputer });
  };
  const computerWatch = el('button', { type: 'button', class: 'btn quiet computer-watch',
    text: 'Computer is open - watch', hidden: true, onclick: showComputer });
  const computerTurn = (sessionId, entry) => {
    if (sessionId !== activeSessionId || !entry?.toolEvents?.some(step => computerDetail(step))) return;
    const latest = computerDetail(entry.toolEvents.at(-1));
    const done = latest?.action === 'done' && entry.toolEvents.at(-1).kind === 'tool_finished';
    if (!computerInfo) computerInfo = { owner: `chat:${sessionId}`, url: latest?.url, image: latest?.image,
      closed_at: done ? Date.now() / 1000 : null };
    computerBtn.hidden = false;
    computerWatch.hidden = !matchMedia('(max-width: 768px)').matches;
    computerWatch.textContent = done || computerInfo.closed_at ? 'Computer closed - view' : 'Computer is open - watch';
    if (!entry.computerOpened && !entry.computerDismissed) {
      entry.computerOpened = true;
      if (!matchMedia('(max-width: 768px)').matches) showComputer();
    }
  };
  const detachComputer = chatStream.subscribeAll(computerTurn);
  const syncComputer = async () => {
    const sessionId = activeSessionId;
    if (!sessionId) return;
    const rows = await api('/api/computer').catch(() => []);
    const running = rows.find(row => row.owner === `chat:${sessionId}`);
    const info = running ? { ...running, closed_at: null } : await api(`/api/computer/${encodeURIComponent('chat:' + sessionId)}/last`).catch(() => null);
    if (sessionId !== activeSessionId) return;
    computerInfo = info;
    computerBtn.hidden = !computerInfo;
    if (info) updateChatComputer(sessionId, info);
    computerWatch.hidden = !info || !matchMedia('(max-width: 768px)').matches;
    computerWatch.textContent = info?.closed_at ? 'Computer closed - view' : 'Computer is open - watch';
    computerTurn(sessionId, chatStream.getInFlight(sessionId));
  };
  // Polled only while it can change: this chat is mid-turn, a computer is running or
  // its pane is open. Otherwise once on open/switch, then every 30 s, never while hidden.
  let computerSyncedFor = null, computerSyncedAt = 0;
  const computerTick = () => {
    const sessionId = activeSessionId;
    if (document.hidden || !sessionId) return;
    const busy = chatStream.getInFlight(sessionId)?.status === 'processing' || paneIsOpen(container, 'computer') ||
      (computerInfo && !computerInfo.closed_at);
    if (sessionId === computerSyncedFor && !busy && Date.now() - computerSyncedAt < 30000) return;
    computerSyncedFor = sessionId; computerSyncedAt = Date.now();
    syncComputer();
  };
  const computerTimer = setInterval(computerTick, 2000);
  const autoModeOption = el('option', { value: 'auto', text: 'Auto', disabled: true });
  const permissionMode = el('select', { id: 'chat-permission-mode', 'aria-label': 'Chat permission mode',
    title: 'Base uses current permissions. Auto approves chat tool requests; Codex and Antigravity Auto also remove their workspace sandbox. Admin only.' }, [
    el('option', { value: 'base', text: 'Base' }), autoModeOption,
  ]);
  const permissionControl = el('label', { class: 'chat-permission-control', 'data-mode': 'base' }, [
    el('span', { text: 'Mode' }), permissionMode,
  ]);
  // A menu row like its neighbours: the same shield the desktop pill uses.
  permissionControl.insertAdjacentHTML('afterbegin', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>');
  // Desktop: a pill in the prompt with its own menu, driving the select above.
  const permissionPill = el('button', { type: 'button', id: 'chat-permission-pill', class: 'chat-permission-pill', 'data-mode': 'base',
    'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'chat-permission-menu', 'aria-label': 'Permissions: Supervised' }, [
    el('span', { class: 'chat-permission-pill-name', text: PERMISSION_NAMES.base })]);
  permissionPill.insertAdjacentHTML('afterbegin', '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>');
  const permissionMenu = el('div', { id: 'chat-permission-menu', class: 'overflow-menu rd-menu chat-permission-menu hidden', role: 'menu', 'aria-label': 'Permissions' });
  const SHIELD = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>';
  for (const [mode, detail] of [['base', 'Uses your current permissions and asks when a tool needs one.'],
    ['auto', 'Approves chat tool requests. Codex and Antigravity also leave their workspace sandbox. Admin only.']]) {
    const row = menuRow({ role: 'menuitemradio', className: 'chat-permission-choice', icon: SHIELD, label: PERMISSION_NAMES[mode], hint: detail,
      checked: mode === 'base', disabled: mode === 'auto',
      onclick: () => {
        closeMenu(permissionMenu); permissionPill.focus();
        if (permissionMode.disabled) return;  // a save is still in flight
        // The pill is disabled while it saves, which drops focus; it comes back when the save ends.
        if (permissionMode.value !== mode) { refocusPill = true; permissionMode.value = mode; permissionMode.dispatchEvent(new Event('change')); }
      } });
    row.dataset.mode = mode;
    permissionMenu.append(row);
  }
  keyed(permissionMenu, permissionPill); arrowOpens(permissionPill, permissionMenu);
  permissionPill.addEventListener('click', event => { event.stopPropagation(); toggleMenu(permissionMenu); });
  permissionMenu.addEventListener('click', event => event.stopPropagation());
  const permissionWrap = el('div', { class: 'overflow-wrapper chat-permission-wrap' }, [permissionPill, permissionMenu]);
  let refocusPill = false;
  apiRecent('/api/auth/status').then(status => {
    autoModeOption.disabled = !status.is_admin;
    permissionMenu.querySelector('[data-mode="auto"]').disabled = !status.is_admin;
    slashAdmin = !!status.is_admin;
    accountIsAdmin = slashAdmin;
    syncNewChatMode();
    if (input.isConnected) slashSuggestions.update();
  }).catch(() => {});
  permissionMode.addEventListener('change', () => { headerModeSave = savePermissionMode(); });
  async function savePermissionMode() {
    const requested = permissionMode.value;
    const previous = permissionMode.dataset.saved || 'base';
    let target = activeSessionId;
    // No chat yet (Home): the mode waits for the chat, which createSession makes with it. No empty chat is made for it.
    if (!target) { newChatMode = requested; syncPermissionMode(newChatModeShown());
      if (refocusPill) permissionPill.focus(); refocusPill = false; return; }
    permissionMode.disabled = true; permissionPill.disabled = true;
    try {
      const result = await api(`/api/sessions/${target}/permission-mode`, { method: 'POST',
        body: JSON.stringify({ mode: requested }) });
      if (activeSessionId === target) syncPermissionMode(result.mode);
    } catch {
      if (!target || activeSessionId === target) syncPermissionMode(previous);
    } finally {
      permissionMode.disabled = false; permissionPill.disabled = false;
      if (refocusPill && (!document.activeElement || document.activeElement === document.body)) permissionPill.focus();
      refocusPill = false;
    }
  }
  // Context meter (David's ask 2026-09-15): how full THIS chat's context is. Since 2026-12-04 it has no pill of its own: the
  // reading is one line in the Model usage popover (chatUsageRing.js), and Chat details has the full breakdown.
  // Model usage under the prompt (U1): the two-ring meter for this chat's model; its popover opens Chat details.
  // From 70% a small Context chip beside it says the chat is getting full, and opens the Session rail at Context (R2).
  const usageRing = mountUsageRing({ onDetails: anchor => toggleUsageMeter(anchor), onContext: () => sessionRail.showContext() });

  const sendBtn = promptBar.send;

  const inputLeft = promptBar.left;
  // Dictation (David's ask 2026-09-15). Hidden outright when the browser
  // cannot record, rather than offered and then failing on click.
  const micBtn = promptBar.mic;
  micBtn.hidden = !isRecordingSupported();
  const disposeMic = wireMic(micBtn, input);
  const openMicBtn = el("button", { type: "button", class: "input-icon-btn chat-openmic-btn rd-press", id: "chat-openmic", title: "Open Mic", "aria-label": "Start an Open Mic conversation" });
  openMicBtn.insertAdjacentHTML("beforeend", ICON_OPENMIC);
  openMicBtn.hidden = !isRecordingSupported();
  // Open Mic is a switch, so its state is told to a screen reader too; chat.js flips the "active" class when it starts and ends.
  openMicBtn.setAttribute("aria-pressed", "false");
  // The name says what a press does next, as Forge's and Bots' Dictate do, and aria-pressed is the state. Where a press
  // starts a call in this chat (host feature chat_calls), it is Voice chat.
  const openMicWord = el('span', { text: 'Open Mic' });
  let startsCall = false;
  const nameOpenMic = () => {
    const live = openMicBtn.classList.contains("active");
    openMicBtn.setAttribute("aria-pressed", String(live));
    openMicBtn.setAttribute("aria-label", live ? "Stop the Open Mic conversation" : startsCall ? "Start a voice chat" : "Start an Open Mic conversation");
  };
  new MutationObserver(nameOpenMic).observe(openMicBtn, { attributes: true, attributeFilter: ["class"] });
  chatCallsOn().then(on => { if (!on) return; startsCall = true; openMicBtn.title = openMicWord.textContent = 'Voice chat'; nameOpenMic(); });
  openMicBtn.addEventListener("click", async () => {
    // Where this Kairos takes a call from a chat (host feature chat_calls), Voice chat starts the call in the open
    // chat and the prompt bar becomes the call bar (chatCall.js). Elsewhere it is Open Mic, as before.
    if (!isOpenMicActive() && chatCall && await chatCallsOn()) { options.onBeforeSend?.(); chatCall.start(); return; }
    if (!isOpenMicActive()) options.onBeforeSend?.();
    setOpenMic(!isOpenMicActive(), openMicBtn);
  });
  const modelPill = el("div", { class: "model-pill", role: "group", "aria-label": "Model for this chat" }, [modelWrap, modelButton.wrap]);
  modelPill.classList.add('chat-header-model');
  mobileHeader.insertBefore(modelPill, filesBtn);
  // The same controls keep their listeners, draft and permissions. Secondary
  // composer actions live in More so the phone input stays one usable row.
  const composerOptions = el('div', { class: 'composer-menu-options' }, [permissionControl, openMicBtn]);
  const phoneDictation = menuItem(ICON_MIC, 'Dictate a message', () => { closeMenu(overflowMenu); micBtn.click(); });
  phoneDictation.classList.add('rd-chat-dictation-action'); phoneDictation.hidden = micBtn.hidden;
  composerOptions.append(phoneDictation);
  openMicBtn.append(openMicWord);
  const composerDivider = el('div', { class: 'overflow-menu-divider rd-menu-sep' });
  // Desktop's + menu (desktop redesign): grouped. 2026-11-30: Dictate and Open Mic are no longer rows in it; on desktop they are
  // the two round buttons beside Send (David's ask), so the same controls are never offered twice in one prompt.
  const menuHeading = text => el('div', { class: 'overflow-menu-heading rd-menu-label', text });
  const addHeading = menuHeading('Add'), tabsHeading = menuHeading('From your tabs'), useHeading = menuHeading('Let Kairos use');
  const agentItem = menuItem(ICONS.agents || ICON_PROMPT, 'Mention an agent', () => { closeMenu(overflowMenu); chatReferences?.openPicker({ kind: 'agent' }); });
  const noteItem = menuItem(ICONS.notes || ICON_DOC, 'Vault note', () => { closeMenu(overflowMenu); chatReferences?.openPicker({ kind: 'note' }); });
  inputLeft.replaceChildren(overflowWrap, workspacePill);
  const inputRight = promptBar.right;

  const composer = promptBar.bar;
  const menuStateObserver = new MutationObserver(() => {
    for (const [button, menu] of [[modelBtn, modelMenu], [overflowBtn, overflowMenu], [permissionPill, permissionMenu]]) {
      button.setAttribute('aria-expanded', String(!menu.classList.contains('hidden')));
    }
  });
  for (const menu of [modelMenu, overflowMenu, permissionMenu]) menuStateObserver.observe(menu, { attributes: true, attributeFilter: ['class'] });
  const disposeVoiceRow = mountMobileVoiceRow(composer, micBtn, openMicBtn);
  const mobileModelSheet = mountMobileModelSheet({ trigger: modelBtn, menu: modelMenu, permission: composerOptions });
  const disposeMobileComposer = mountMobileComposer({ composer, input, attachmentHost: attachStrip,
    context: () => document.getElementById('project-picker-label')?.textContent || 'Current vault',
    busy: () => sendBtn.dataset.mode === 'stop', recording: () => micBtn.classList.contains('recording') || isOpenMicActive() });
  const bgHost = el('div', { class: 'bg-tasks', hidden: true });
  const backgroundTasks = activeBackgroundTasks = mountBackgroundTasks({ host: bgHost, messages, getSessionId: () => activeSessionId, onOpenComputer: () => { syncComputer().then(showComputer); } });
  // The chat's ONE right-side panel (chatSidePanel.js): the Session view and the workspace are both shown in it.
  const sidePanel = mountChatSidePanel({ host: container, main });
  // Chat details as the Fable 2.4.0 right-pane screens (host feature usage_screens): Context, Usage and Controls in this
  // same side panel. While off, or without the context inspector, the popover below stays as it was.
  usageDetails = null;
  usageFeatures().then(on => {
    if (!on.has('usage_screens') || !on.has('context_inspector') || !container.isConnected) return;
    usageDetails = mountChatDetails(sidePanel, { sessionId: () => activeSessionId, compact: () => { const target = document.getElementById('chat-compact'); if (target?.querySelector('span')) runCompact(target); }, details: button => openUsageMeter(button) });
  });
  const disposePaneToolbar = mountChatPaneToolbar({ header: mobileHeader, host: container, getSessionId: () => activeSessionId,
    backgroundTasks, getComputer: () => computerInfo, openComputer: showComputer, menu: phoneToolsMenu });
  // Nested chats (2026-12-02): this chat's parent and children in a rail beside it (chatSessionRail.js).
  const sessionRail = mountSessionRail({ header: mobileHeader, side: sidePanel, getSessionId: () => activeSessionId,
    open: id => openSession(id, sessionsList, messages), tasks: backgroundTasks,
    openConnectors: () => openConnectorsPopup({ anchor: overflowBtn, sessionId: () => activeSessionId, onManage: openConnectorSettings }),
    openSettings: openConnectorSettings, workspaceInfo: workspaceTotals, compact: button => runCompact(button),
    openWorkspace: view => { if (activeSessionId) openChatWorkspace(activeSessionId, { view }); } });
  const offFold = onFoldChange(() => { if (sessionsList.isConnected) refreshSessions(sessionsList, messages, true); });
  // -- A call in this chat (2.4.0 step D) -----------------------------------------------------------------------------
  const callTranscript = mountCallTranscript(sidePanel);
  const endedCard = message => callEndedCard(message, { onOpen: found => callTranscript.open(found) });
  openCallCard = endedCard;
  let callReplyCard = null, callReplyText = null, callSpoken = null;   // callSpoken: where the chat shows what the call says now
  let callReplyAt = 0;   // which turn's card it is (chatCallLines.js); the ones before it still wait for their saved line:
  const callUnsaved = new Map();
  const dropCallReply = () => { callReplyCard?.remove(); callReplyCard = callReplyText = null; };
  // A call follows the chat's own rule (Jump to latest, 2026-12-17): it keeps a reader at the end there, and leaves one
  // who scrolled up where they are, with the reply counted on the control.
  const atEnd = () => messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
  const keepEnd = change => { const follow = atEnd(); change(); if (follow) messages.scrollTop = messages.scrollHeight; };
  // Whether the end of what the call says now is in view here: then the caption would only say it a second time.
  const callReplyShown = () => {
    if (!callSpoken?.isConnected || !messages.contains(callSpoken)) return false;
    const box = messages.getBoundingClientRect(), end = callSpoken.getBoundingClientRect().bottom;
    return end > box.top + 24 && end <= box.bottom + 24;
  };
  // What is said, written into the chat as it is said: your words when the sentence ends, the reply while it is spoken.
  // Once each (chatCallLines.js, kept with the call): `spoken` is that rule's word on this line; without it (a call of
  // another window) only finished work, whose answer the chat shows itself, is left out.
  const callLineSaid = event => {
    if (event.detail.sessionId !== activeSessionId) return;
    const msg = event.detail.message || {}, reply = msg.role === 'assistant';
    const { draw, replaces, card: at } = event.detail.spoken || { draw: !msg.work_result, replaces: true };
    const before = at && !replaces ? callUnsaved.get(at) : null; callUnsaved.delete(at);
    if (reply && (replaces || !callReplyCard)) activeJump?.setStreaming(false);
    if (!draw) { if (replaces) dropCallReply(); before?.remove(); callSpoken = lastAnswer(); activeJump?.refresh(); return; }
    keepEnd(() => {
      const said = messageCard(msg.role, msg.content, msg.ts, 'complete', [], msg), card = reply && callReplyCard?.isConnected ? callReplyCard : null;
      said.dataset.callLine = String(msg.call_id || event.detail.callId || '');   // it leaves the chat when the call ends
      // It stands where its words were being drawn; a line that came late goes before the reply being said now.
      if (before?.isConnected) before.replaceWith(said);
      else if (card && replaces) { card.replaceWith(said); callReplyCard = callReplyText = null; }
      else if (card) card.before(entering(said));
      else messages.appendChild(entering(said));
      if (reply && (replaces || !card)) callSpoken = said;
      if (reply) activeJump?.addNew(said);
    });
    if (msg.role === 'user') messages.scrollTop = messages.scrollHeight;
    activeJump?.refresh();
  };
  // A step of the call may have put a card here (a changed setting with its Undo): it shows at once, above the answer.
  const callStepDone = event => { if (event.detail.sessionId === activeSessionId) handoffs.refresh(); };
  const lastAnswer = () => [...messages.querySelectorAll(':scope > .msg.assistant:not([data-call-line], [data-call-reply])')].at(-1) || null;
  const callReplySaid = event => {
    const { sessionId, text, draw = true, result = false, card: at = 0 } = event.detail;
    if (sessionId !== activeSessionId || !text) return;
    if (callReplyCard && callReplyAt !== at) { callUnsaved.set(callReplyAt, callReplyCard); callReplyCard = callReplyText = null; }
    callReplyAt = at;
    if (!draw) { if (result) { dropCallReply(); callSpoken = lastAnswer(); } return; }
    keepEnd(() => {
      if (!callReplyCard?.isConnected) {
        callReplyCard = entering(messageCard('assistant', '')); callReplyCard.dataset.callReply = 'true';
        callReplyText = document.createTextNode(''); callReplyCard.querySelector('.msg-body')?.replaceChildren(callReplyText);
        messages.appendChild(callReplyCard); activeJump?.setStreaming(true);
      }
      callSpoken = callReplyCard; callReplyText.data = text;
    });
    activeJump?.refresh();
  };
  // Scrolled during a call: the caption comes when the words being said leave the view, and goes when they are back.
  let callScroll = 0;
  messages.addEventListener('scroll', () => { if (!callScroll && callSpoken) callScroll = requestAnimationFrame(() => { callScroll = 0; chatCall?.replyMoved(); }); }, { passive: true });
  const callSummarySaved = async event => {
    if (event.detail.sessionId !== activeSessionId) return;
    dropCallReply(); for (const card of callUnsaved.values()) card.remove(); callUnsaved.clear();
    const id = event.detail.record?.id;
    try {
      const saved = await api(`/api/sessions/${activeSessionId}`, { toast: false });
      const message = saved.messages.find(item => item.call_summary_id === id);
      if (!message || event.detail.sessionId !== activeSessionId) return;
      const old = messages.querySelector(`[data-call-summary="${CSS.escape(String(id))}"]`)?.closest('.chat-call-ended-row');
      const card = endedCard(message);
      // The call is over (David, 2026-12-17): what was said leaves the chat and only the card stays; the talk is in
      // the transcript. Only the visible list changes: the lines stay in the chat's saved messages, which is what the
      // model reads on later turns. A reply that did work in the call is a normal reply and stays, with its files.
      for (const line of messages.querySelectorAll('.msg[data-call-line]')) if (line.dataset.callLine === String(id)) line.remove();
      // The Call ended card is not a reply: it never counts on Jump to latest, and a reader above stays where they are.
      if (old) old.replaceWith(card); else { const follow = atEnd(); messages.appendChild(entering(card)); if (follow) messages.scrollTop = messages.scrollHeight; }
      activeJump?.setStreaming(false); activeJump?.refresh();
    } catch { /* the card is there the next time the chat opens */ }
  };
  document.addEventListener('kairos:call-line', callLineSaid);
  document.addEventListener('kairos:call-step', callStepDone);
  // The chat on screen continued in a new one: go there, and say so with a way back.
  const chatHandedOff = event => {
    const { sessionId, newSessionId } = event.detail || {};
    if (!newSessionId || sessionId !== activeSessionId || messages.dataset.sessionId !== sessionId) return;
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId: newSessionId } }));
    handoffMoved(sessionId);
  };
  document.addEventListener('kairos:chat-handoff', chatHandedOff);
  document.addEventListener('kairos:chat-call-reply', callReplySaid);
  document.addEventListener('kairos:chat-call-summary', callSummarySaved);
  const backgroundFollowup = event => { if (event.detail.sessionId === activeSessionId) { const msg = event.detail.message; messages.appendChild(messageCard('assistant', msg.content, msg.ts, 'complete', [], msg)); } };
  document.addEventListener('kairos:bg-followup', backgroundFollowup);
  // Line notes from the Workspace (2.4.0, host feature workspace_line_notes; chatWorkingFiles.js): every waiting note goes
  // as one message of this chat, through the same send as typing (queued while a reply runs). What was being typed stays.
  const sendWorkspaceNotes = event => {
    const detail = event.detail || {};
    if (!composerRefs || detail.sessionId !== activeSessionId || !detail.text) return;
    const { messages: list, input, sendBtn, attachStrip } = composerRefs;
    const draft = input.value, draftReferences = chatReferences?.getSelected() || [];
    chatReferences?.clear();
    input.value = detail.text;
    detail.sent = sendMessage(list, input, sendBtn, attachStrip).then(sent => sent === true, () => false).then(sent => {
      if (!sent && input.value.trim() === detail.text.trim()) input.value = '';   // refused: the notes stay in the Workspace
      return sent;
    }).finally(() => {
      if (draft && !input.value) { input.value = draft; input.dispatchEvent(new Event('input')); }
      draftReferences.forEach(ref => chatReferences?.add(ref));
    });
  };
  document.addEventListener('kairos:send-workspace-notes', sendWorkspaceNotes);
  const questionHost = el('div', { class: 'chat-question-host', hidden: true, 'aria-live': 'polite' });
  const queueHost = el('div', { class: 'chat-queue', hidden: true, 'aria-live': 'polite' });
  const composerHint = el('div', { class: 'composer-hint' });
  const syncComposerHint = () => {
    composerHint.textContent = desktopChat.matches
      ? '/ for commands · @ to mention a skill, tool, file and more · Enter to send · Shift + Enter for a new line'
      : '/ for commands · @ to mention · Return for a new line · Tap Send to send';
  };
  syncComposerHint();
  desktopChat.addEventListener('change', syncComposerHint);
  const permissionNotice = el('div', { id: 'chat-permission-notice', class: 'chat-permission-notice', hidden: true,
    text: 'Auto approves most permission requests, including after reading outside content. Money and a few lasting steps still ask. Codex and Antigravity on Auto run their own commands without asking and without their workspace sandbox.' });
  composerOptions.append(permissionNotice);
  const inputHelp = el('details', { class: 'composer-input-help' }, [el('summary', { text: 'Input help' }), composerHint]);
  // Files and references show inside the bar, in one row across its top: the bar grows upward (David, 2026-12-16). The
  // phone composer still moves the files strip where it wants it (mobileComposer.js).
  const referenceChips = inputTop.querySelector(':scope > .chat-reference-chips');
  const stagedRow = el('div', { class: 'chat-input-staged' }, [attachStrip, referenceChips].filter(Boolean));
  composer.prepend(stagedRow);
  const fitHost = el('div', { class: 'chat-fit', hidden: true });
  const dock = el('div', { class: 'chat-composer-dock' }, [bgHost, questionHost, queueHost, fitHost, composer]);
  // An archived chat that is open says so over the prompt; Restore, or a message, brings it back (chatArchive.js).
  activeArchiveBar = archiveBar({ getSessionId: () => activeSessionId, onPlaceholder: archived => {
    if (archived) main.dataset.archived = 'true'; else delete main.dataset.archived;
    paintHomeWords();
  } });
  dock.insertBefore(activeArchiveBar.bar, composer);
  mountSubscriptions.push(activeArchiveBar.dispose);
  const onArchive = () => refreshSessions(sessionsList, messages).catch(() => {});
  document.addEventListener(ARCHIVE_EVENT, onArchive);
  mountSubscriptions.push(() => document.removeEventListener(ARCHIVE_EVENT, onArchive));
  // Who answers here: Kairos, or one of the person's bots (chatBot.js).
  const chatBot = activeChatBot = mountChatBot({ dock, composer, input, main, messages, wrap: modelPill, model: modelButton, sessionId: () => activeSessionId,
    ensureSession: async () => activeSessionId || (await createSession({ preserveAttachments: true })).id, usual: paintHomeWords,
    modelChanged: session => refreshModelPicker(session.model_endpoint_id, session.model_override ?? null, session.model_effort ?? null),
    sent: () => sendMessage(messages, input, sendBtn, attachStrip), onPhone: () => phoneComposer.matches, phoneModels: () => phoneModel.click() });
  const onBotQueued = event => {   // the bot is busy: no reply is coming yet, so its empty card goes and the message waits
    if (!event.detail?.queued || event.detail.sessionId !== activeSessionId) return;
    messages.querySelector('[data-live-turn]')?.remove();
    [...messages.querySelectorAll('.msg.user')].at(-1)?.setAttribute('data-cb-waiting', '');
    syncChatBusy(false);
  };
  const onBotModel = () => { if (chatBot.has) chatBot.refresh(); };
  const onMovedBack = event => { if (event.detail?.sessionId === activeSessionId) { paintPromptProject(event.detail.projectId); refreshSessions(sessionsList, messages).catch(() => {}); } };
  document.addEventListener(BOT_EVENT, onBotQueued);
  document.addEventListener(MODEL_EVENT, onBotModel);
  document.addEventListener('kairos:chat-moved', onMovedBack);
  mountSubscriptions.push(() => { chatBot.dispose(); document.removeEventListener(BOT_EVENT, onBotQueued); document.removeEventListener(MODEL_EVENT, onBotModel);
    document.removeEventListener('kairos:chat-moved', onMovedBack); if (activeChatBot === chatBot) activeChatBot = null; });
  // .has-attachments while files or references are staged: Send turns gold (redesign-chat.css; a class, not :has(), 2026-12-11).
  const stagedRows = [attachStrip, referenceChips].filter(Boolean);
  const syncStaged = () => dock.classList.toggle('has-attachments', stagedRows.some(row => row.firstChild));
  const stagedWatch = new MutationObserver(syncStaged);
  for (const row of stagedRows) stagedWatch.observe(row, { childList: true });
  syncStaged();
  const phoneComposer = matchMedia('(max-width: 768px)');
  // The project under the bar (David 2026-12-16: "you can't change the project from the project name under the prompt
  // bar"): a menu of No project and each project. An open chat moves there; a new chat starts there.
  const projectChip = el('button', { type: 'button', class: 'chat-prompt-chip chat-prompt-project', title: 'Project',
    'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'chat-project-menu' }, [el('span', { class: 'chat-prompt-project-name', text: 'No project' })]);
  projectChip.insertAdjacentHTML('afterbegin', ICON_FOLDER);
  const projectMenu = el('div', { id: 'chat-project-menu', class: 'overflow-menu rd-menu chat-project-menu hidden', role: 'menu', 'aria-label': 'Project' });
  const projectWrap = el('div', { class: 'overflow-wrapper chat-project-wrap' }, [projectChip, projectMenu]);
  const pickProject = async projectId => {
    closeMenu(projectMenu); projectChip.focus();
    const session = activeSessionId ? await api(`/api/sessions/${activeSessionId}`).catch(() => null) : null;
    if (session) {
      if ((session.project_id || null) === projectId) return;
      await api(`/api/sessions/${session.id}/project`, { method: 'POST', body: JSON.stringify({ project_id: projectId }) });
      paintPromptProject(projectId);
      const list = document.getElementById('sessions-list');
      if (list) await refreshSessions(list, document.getElementById('chat-messages'));
      return;
    }
    newChatProject = projectId;
    paintPromptProject(projectId);
  };
  projectChip.addEventListener('click', async event => {
    event.stopPropagation();
    if (!projectMenu.classList.contains('hidden')) { closeMenu(projectMenu); return; }
    const [projects, session] = await Promise.all([apiRecent('/api/projects').catch(() => []),
      activeSessionId ? api(`/api/sessions/${activeSessionId}`).catch(() => null) : null]);
    const current = session ? session.project_id || null : newChatProjectId();
    projectMenu.replaceChildren(...[{ id: null, name: 'No project' }, ...projects].map(project => {
      const row = menuRow({ role: 'menuitemradio', className: 'chat-project-choice', icon: ICON_FOLDER, label: project.name,
        checked: project.id === current, onclick: () => pickProject(project.id) });
      row.dataset.project = project.id || '';
      return row;
    }));
    // New project (David, 2026-12-18): the app's own project dialog; the project it makes becomes this chat's.
    const create = menuRow({ role: 'menuitem', className: 'chat-project-new', icon: ICON_PLUS_SMALL, label: 'New project',
      onclick: () => { closeMenu(projectMenu); openProjectModal(null, projectChip, { onSaved: saved => { clearSharedReads(); return pickProject(saved.id); } }); } });
    projectMenu.append(create);
    if (projectChip.isConnected) toggleMenu(projectMenu);
  });
  projectMenu.addEventListener('click', event => event.stopPropagation());
  keyed(projectMenu, projectChip); arrowOpens(projectChip, projectMenu);
  const placeChip = el('span', { class: 'chat-prompt-chip chat-prompt-place', title: 'Runs on this device' }, [el('span', { text: 'Local' })]);
  placeChip.insertAdjacentHTML('afterbegin', '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 7 5 5-5 5"/><path d="M13 17h6"/></svg>');
  const promptContext = el('div', { class: 'chat-prompt-context', 'aria-label': 'Where this chat runs' }, [projectWrap, placeChip]);
  const promptFoot = el('div', { class: 'chat-prompt-foot' });
  // The row under the bar (2.4.0 prompt bar, desktop): where the chat runs on the left (project, permission mode, folder,
  // place; David 2026-12-15: "Under-row, left"), usage and the model button on the right (redesignChat.js moves the model
  // pill in). No box around it.
  const underStart = el('div', { class: 'chat-under-start' });
  const underEnd = el('div', { class: 'chat-under-end' });
  const underRow = el('div', { class: 'chat-under', 'aria-label': 'Where this chat runs and its model' }, [underStart, underEnd]);
  // The + card (Chats spec 2026-12-16), desktop: a card as wide as the prompt bar, 6 px above it, at most 372 px tall.
  // One 36 px row per item: icon, name, a few faint words, and at the right a key, "On" in gold, or the current value.
  // Sections Add, From your tabs, Let Kairos use, This chat, Connectors. The first row is highlighted on open; typing
  // filters the rows. Web and Computer open their panes (David 2026-12-16), "On" while the pane is open. The phone
  // keeps its own + menu: the same elements, so each row's words are set for the layout it is in.
  const PLUS = new Map([
    [attachItem, ['Files and folders', '', '', 'Attach files']], [captureItem, ['Screenshot', 'Capture the screen', '', 'Capture screen']],
    [agentItem, ['Agent', 'Mention an agent', '@', 'Mention an agent']], [skillItem, ['Skill', 'Use a skill', '/', 'Use a skill']],
    [noteItem, ['Vault note', 'Attach a note', '', 'Vault note']], [docItem, ['Documents', 'Attach from Library', '', 'Documents']],
    [browseItem, ['Web', 'Browse the web', '', 'Browse the web']], [computerBtn, ['Computer', 'Click and type on this computer', '', 'Computer']],
    [workspaceItem, ['Workspace', '', '', 'Workspace']], [designItem, ['Design mode', 'Point at the page to change it', '', 'Design mode']],
    [compactBtn, ['Compact', '', '', 'Compact']],
  ]);
  const botItem = menuItem(BOT_ICON, 'Bot', () => { closeMenu(overflowMenu); chatBot.openPick(); });
  botItem.classList.add('chat-plus-bot');
  PLUS.set(botItem, ['Bot', 'Choose who answers here', '', 'Bot']);
  const syncBotItem = () => { botItem.hidden = !chatBotIsOn() || !accountIsAdmin || !chatBot.canChange; };
  syncBotItem(); overflowBtn.addEventListener('click', syncBotItem, true);
  const plusPermissions = menuItem(ICON_SHIELD, 'Permissions', () => { closeMenu(overflowMenu); (chatBot.has ? dock.querySelector('.cb-level') : permissionPill)?.click(); });
  plusPermissions.classList.add('chat-plus-permissions');
  PLUS.set(plusPermissions, ['Permissions', '', '', 'Permissions']);
  const thisChatHeading = menuHeading('This chat'), connectorsHeading = menuHeading('Connectors');
  const connectorRowsHost = el('div', { class: 'chat-plus-connectors', role: 'none' });
  // Manage connectors opens this chat's connectors list (its own Manage goes on to Settings > Connectors).
  const manageConnectors = menuItem(ICON_PLUG, 'Manage connectors', () => { closeMenu(overflowMenu); closeDocumentsMenu?.();
    openConnectorsPopup({ anchor: overflowBtn, sessionId: () => activeSessionId, onManage: openConnectorSettings }); });
  manageConnectors.classList.add('chat-plus-manage');
  const plusFilter = el('div', { class: 'rd-menu-empty chat-plus-none', text: 'Nothing matches.', hidden: true });
  const plusWords = (row, [name, words, key, phone], desktop) => {
    const label = row.querySelector(':scope > span:not(.chat-plus-words):not(.chat-plus-end)');
    if (label) label.textContent = desktop ? name : phone;
    row.querySelector(':scope > .chat-plus-words')?.remove(); row.querySelector(':scope > .chat-plus-end')?.remove();
    row.classList.toggle('chat-plus-row', desktop);
    if (!desktop) return;
    row.append(el('span', { class: 'chat-plus-words', text: words }), el('span', { class: `chat-plus-end${key ? ' is-key' : ''}`, text: key }));
  };
  const plusEnd = (row, text, on = false) => {
    const end = row.querySelector(':scope > .chat-plus-end');
    if (!end || end.classList.contains('is-key')) return;
    end.textContent = text; end.classList.toggle('is-on', on);
  };
  const paneOpen = kind => document.querySelector(`.chat-pane-icon[data-pane-button="${kind}"]`)?.getAttribute('aria-pressed') === 'true';
  async function paintPlusCard() {
    if (phoneComposer.matches) return;
    plusEnd(browseItem, paneOpen('browser') ? 'On' : '', paneOpen('browser'));
    plusEnd(computerBtn, paneOpen('computer') ? 'On' : '', paneOpen('computer'));
    plusEnd(designItem, designItem.getAttribute('aria-pressed') === 'true' ? 'On' : '', designItem.getAttribute('aria-pressed') === 'true');
    const project = projectChip.textContent.trim();
    plusEnd(workspaceItem, project && project !== 'No project' ? project : '');
    plusEnd(plusPermissions, (chatBot.has ? dock.querySelector('.cb-level') : permissionPill.querySelector('.chat-permission-pill-name'))?.textContent || '');
    plusEnd(botItem, chatBot.name);
    plusEnd(compactBtn, Number.isFinite(plusContextPercent) ? `Context ${Math.round(plusContextPercent)}%` : '');
    const sessionId = activeSessionId;
    const rows = await connectorSummary(sessionId).catch(() => []);
    if (sessionId !== activeSessionId) return;
    connectorRowsHost.replaceChildren(...rows.map(c => {
      const row = el('button', { type: 'button', class: 'overflow-menu-item rd-menu-row chat-plus-row chat-plus-connector', role: 'menuitem', 'data-key': c.key,
        onclick: () => { closeMenu(overflowMenu); openConnectorsPopup({ anchor: overflowBtn, sessionId: () => activeSessionId, onManage: openConnectorSettings, focusKey: c.key }); } });
      row.append(connectorMark(c.mark, 16), el('span', { text: c.title }), el('span', { class: 'chat-plus-words', text: c.hint }),
        el('span', { class: `chat-plus-end${c.on ? ' is-on' : ''}`, text: c.on ? 'On' : '' }));
      return row;
    }));
    filterPlus();
  }
  // Typing while the card is open goes into the prompt and narrows the rows; a section with no match goes with them.
  // Only what is typed after it opens counts, so a draft already in the prompt never hides anything.
  let plusTyped = '';
  function filterPlus() {
    const words = phoneComposer.matches || overflowMenu.classList.contains('hidden') ? '' : plusTyped.trim().toLowerCase();
    let shown = 0, heading = null, headingShown = false;
    for (const node of overflowMenu.querySelectorAll(':scope > *, :scope > .chat-plus-connectors > *')) {
      if (node.classList.contains('overflow-menu-heading')) { if (heading) heading.hidden = !headingShown; heading = node; headingShown = false; continue; }
      if (!node.classList.contains('chat-plus-row')) continue;
      const match = !words || node.textContent.toLowerCase().includes(words);
      node.classList.toggle('chat-plus-filtered', !match);
      if (match && !node.hidden) { shown++; headingShown = true; }
    }
    if (heading) heading.hidden = !headingShown;
    plusFilter.hidden = !words || shown > 0;
    const first = [...overflowMenu.querySelectorAll('.chat-plus-row')].find(r => !r.hidden && !r.classList.contains('chat-plus-filtered'));
    overflowMenu.querySelectorAll('.chat-plus-row.is-first').forEach(r => r.classList.remove('is-first'));
    first?.classList.add('is-first');
  }
  overflowMenu.addEventListener('keydown', event => {
    if (phoneComposer.matches || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Backspace' && plusTyped) { plusTyped = plusTyped.slice(0, -1); input.value = input.value.slice(0, -1); }
    else if (event.key.length === 1 && event.key !== ' ') { plusTyped += event.key; input.value += event.key; }
    else return;
    event.preventDefault(); input.dispatchEvent(new Event('input', { bubbles: true }));
    filterPlus();
    overflowMenu.querySelector('.chat-plus-row.is-first')?.focus({ preventScroll: true });
  });
  // As wide as the prompt bar and lined up with it, whatever box the + button sits in.
  const placePlusCard = () => {
    const bar = composer.getBoundingClientRect(), from = (overflowMenu.offsetParent || overflowWrap).getBoundingClientRect();
    overflowMenu.style.setProperty('--chat-plus-width', `${bar.width}px`);
    overflowMenu.style.setProperty('--chat-plus-left', `${bar.left - from.left}px`);
    // It opens just tall enough to show every row under Add (the rest scrolls), and stays inside the window: above the
    // bar while that fits, below it when that side has more room (Home's bar sits mid-window), never taller than its room.
    const edge = 8, gap = 6, view = document.documentElement.clientHeight || innerHeight;
    const above = Math.max(0, bar.top - gap - edge), below = Math.max(0, view - bar.bottom - gap - edge);
    const addEnd = tabsHeading.offsetParent === overflowMenu ? tabsHeading.offsetTop : 0;
    const wanted = addEnd > 0 ? addEnd : Math.min(372, overflowMenu.scrollHeight || 372);
    const down = above < wanted && below > above;
    overflowMenu.classList.toggle('chat-plus-below', down);
    overflowMenu.style.setProperty('--chat-plus-max', `${Math.floor(Math.min(wanted, down ? below : above))}px`);
    overflowMenu.style.setProperty('--chat-plus-top', down ? `${bar.bottom - from.top + gap}px` : 'auto');
    overflowMenu.style.setProperty('--chat-plus-bottom', down ? 'auto' : `${from.bottom - bar.top + gap}px`);
  };
  overflowBtn.addEventListener('click', () => { if (!overflowMenu.classList.contains('hidden') && !phoneComposer.matches) { plusTyped = ''; const painted = paintPlusCard(); placePlusCard(); Promise.resolve(painted).then(() => { if (!overflowMenu.classList.contains('hidden')) placePlusCard(); }, () => {}); } });
  // Removed in cleanup (2026-12-18): left on the window, it kept every chat view ever opened in memory with it.
  const replacePlusCard = () => { if (!overflowMenu.classList.contains('hidden') && overflowMenu.classList.contains('chat-plus-card')) placePlusCard(); };
  addEventListener('resize', replacePlusCard);
  const syncComposerMenu = () => {
    // Re-parent the same controls so state and handlers survive live resizing.
    // Desktop keeps David's flat + menu order from 1aaf1a8; only phones group tools.
    if (phoneComposer.matches) {
      permissionWrap.remove(); permissionControl.hidden = false;
      composerOptions.replaceChildren(permissionControl, openMicBtn, phoneDictation, permissionNotice);
      // Dictate sits where it always did on a phone; Open Mic is the row in More just above.
      if (micBtn.parentNode !== inputRight) inputRight.insertBefore(micBtn, sendBtn);
      // Phones keep the workspace in the composer and the meter in the header.
      promptContext.remove(); promptFoot.remove(); underRow.remove();
      inputLeft.append(workspacePill);
      mobileHeader.insertBefore(usageRing.button, mobileHeader.querySelector(':scope > .chat-phone-tools'));
      inputHelp.append(composerHint);
      extraTools.append(captureItem, docItem, workspaceItem, browseItem, computerBtn, integrationsItem, compactBtn, computerWatch, inputHelp);
      for (const [row, words] of PLUS) plusWords(row, words, false);
      plusPermissions.remove();
      overflowMenu.replaceChildren(attachItem, cameraItem, skillItem, botItem, composerDivider, composerOptions, extraTools);
      overflowMenu.classList.remove('chat-plus-card');
    } else {
      for (const [row, words] of PLUS) plusWords(row, words, true);
      overflowMenu.replaceChildren(addHeading, attachItem, captureItem, agentItem, skillItem,
        tabsHeading, noteItem, docItem, useHeading, browseItem, computerBtn,
        thisChatHeading, botItem, workspaceItem, designItem, plusPermissions, compactBtn,
        connectorsHeading, connectorRowsHost, manageConnectors, plusFilter);
      overflowMenu.classList.add('chat-plus-card');
      // The select stays the saved value; the pill is what shows.
      composerOptions.replaceChildren(permissionControl); permissionControl.hidden = true;
      // Desktop: Dictate, Open Mic, then Send, as round buttons in that order (2026-11-30). They are the same elements the phone
      // uses, so their handlers, state and permission prompts come along when the window is resized.
      inputRight.insertBefore(openMicBtn, sendBtn); inputRight.insertBefore(micBtn, openMicBtn);
      permissionWrap.append(composerOptions); permissionMenu.append(permissionNotice);
      // The bar holds only +, the prompt, Dictate, Voice chat and Send (2.4.0 prompt bar). Where the chat runs moves to the
      // row under it; the input hint is gone from the desktop.
      promptContext.remove(); promptFoot.remove();
      // No "Local" label here (David 2026-12-16): the row keeps the project, permission mode and folder.
      underStart.replaceChildren(projectWrap, permissionWrap, workspacePill, computerWatch);
      underEnd.prepend(usageRing.button);
      dock.append(underRow);
    }
    chatBot.place();
  };
  syncComposerMenu();
  phoneComposer.addEventListener('change', syncComposerMenu);
  composerRefs = { messages, input, sendBtn, attachStrip, queueHost, questionHost, fitHost };
  const ownCall = chatCall = mountChatCall({ bar: composer, plus: overflowBtn, dock, button: composer.querySelector('#chat-openmic'), hooks: {
    sessionId: () => activeSessionId,
    // Another tab pressed meanwhile: no call, so no microphone opens for a chat that is not on the screen.
    ensureSession: async () => { if (!activeSessionId && (await createSession({ preserveAttachments: true })).id !== activeSessionId) return null; return activeSessionId; },
    showsReply: callReplyShown, room: keepEnd,
  } });
  chatCallsOn();   // read once now, so pressing Voice chat starts inside the tap
  main.append(messages, dock);
  const timeline = mountChatTimeline(main, messages, () => activeSessionId);
  activeTimeline = timeline;
  // The composer's height is the space the transcript keeps below its last message. Like the header's below: written in
  // the next frame and only when it changed, never inside the observer's own delivery (it resizes the transcript, which
  // other observers watch; written inline it made chat-smoke's "ResizeObserver loop" when the Makes pane opened a PDF).
  // The height comes from the observer's own report (round 5): reading offsetHeight in the frame made the browser lay
  // the page out again in the middle of a chat opening.
  // The composer's height is written on the one part that reads it, the timeline rail (chat.css), not on #chat-main:
  // there every message took it on, and the first reading of each chat page made the browser work the whole chat out
  // again (380 elements, 10 ms) in the middle of a switch (2026-12-11). Jump to latest measures the prompt bar itself.
  let dockFrame = 0, dockShown = '', dockSize = 0;
  const dockObserver = new ResizeObserver(entries => {
    dockSize = Math.round(entries.at(-1).borderBoxSize?.[0]?.blockSize ?? dock.offsetHeight);
    if (dockFrame) return;
    dockFrame = requestAnimationFrame(() => {
      dockFrame = 0;
      const height = `${dockSize}px`;
      if (height === dockShown) return;
      dockShown = height;
      for (const node of main.querySelectorAll(':scope > .chat-timeline')) node.style.setProperty('--composer-height', height);
    });
  });
  dockObserver.observe(dock);
  // The header floats over the transcript (redesign-chat.css): its height is the space the transcript keeps above its first
  // message and below which its scroll bar starts. Written in the next frame and only when it changed, never inside the
  // observer's own delivery, so the layout it moves can never make a ResizeObserver loop.
  // The header's height is inherited by everything in the chat too. A new page starts with the last page's, which nearly
  // always still holds, so its first reading writes nothing (2026-12-11).
  let headFrame = 0, headShown = shownHeights.head, headSize = 0;
  if (headShown) main.style.setProperty('--chat-head-h', headShown);
  const headObserver = new ResizeObserver(entries => {
    headSize = Math.round(entries.at(-1).borderBoxSize?.[0]?.blockSize ?? mobileHeader.offsetHeight);
    if (headFrame) return;
    headFrame = requestAnimationFrame(() => {
      headFrame = 0;
      const height = `${headSize}px`;
      if (height === headShown) return;
      headShown = shownHeights.head = height;
      main.style.setProperty('--chat-head-h', height);
    });
  });
  headObserver.observe(mobileHeader);
  // Jump to latest (jumpLatest.js, 2026-12-17): 12 px above whatever the dock shows on top (the background-tasks pill, a
  // question card, the queue, else the prompt bar, which holds the call bar in a call), so it never covers any of them;
  // centred on the prompt bar; the last stop before the dock in the Tab order. A keyboard jump hands focus to the
  // prompt, except in a call, where it stays put.
  const dockTop = () => [bgHost, questionHost, queueHost, ownCall.captions].find(node => node.parentElement === dock && !node.hidden && node.offsetHeight > 0) || composer;
  const jump = activeJump = mountJumpLatest({ scroller: messages, host: main, before: dock, bar: dockTop, column: () => composer,
    keyScope: main, ownsPage: () => main.isConnected, focusTarget: () => (dock.classList.contains('is-in-call') ? null : input),
    topInset: () => parseFloat(main.style.getPropertyValue('--chat-head-h')) || 0 });
  // "While you read" (2.4.0 Chats item 6, peek A; chatPeek.js; host feature chat_peek, on by default): hovering or holding the jump
  // control while Kairos works shows the turn's three newest steps; a press still jumps.
  const peek = mountPeek({ jump, host: main, column: () => composer, sessionId: () => activeSessionId,
    enabled: () => desktopStateNow(activeSessionId).peek, ready: () => desktopStates(activeSessionId), seeFailure: step => openFailedStep(step.id) });
  // Messages run to the top and dissolve under the header (David, 2026-12-01): the shared top blur (topBlur.js, top-blur.css),
  // one blur layer behind the header and one mask on the transcript. A chat read from its top shows its first message whole.
  const topBlur = activeBlur = mountTopBlur({ scroller: messages, host: main, layerHost: mobileHeader });
  sendBtn.setAttribute("aria-label", "Send message");
  const syncBeam = () => { composer.dataset.active = String(!document.hidden); };
  document.addEventListener("visibilitychange", syncBeam);
  syncBeam();

  container.append(sessionsPanel, sessionsBackdrop, main);
  sidePanel.sync();   // the chat column is in the page now: a panel already showing (a new chat's Session view) takes its place to the right of it
  const disposeAnchor = keepReadingPosition(messages);
  // Opening a saved chat: the New chat cards wait until it has landed, so they never load for a screen that is not shown.
  const redesignChat = mountRedesignChat(container, { deferCards: !!options.sessionId });  // redesignChat.js; inert with the preview off
  // A second chat beside this one (static/js/sideChat.js).
  const disposeSideChat = mountSideChat(container, {
    mainSessionId: () => activeSessionId,
    openInMain: (id) => openSession(id, sessionsList, messages),
  });
  // Selecting a session or starting a new one closes the mobile drawer —
  // no-op above the breakpoint since the classes it touches are inert there.
  sessionsList.addEventListener("click", () => closeSessionsDrawer(true));

  function startNewChat() {
    freshChat();
    closeSessionsDrawer();
    refreshSessions(sessionsList, messages).catch(error => toast(error.message, 'error'));
    input.focus();
    noteRoute(document.documentElement.dataset.view === 'home' ? 'home' : 'chat', activeProjectFilter ? { projectId: activeProjectFilter } : {});
  }
  // Another chat comes into this page: what the person had going in the one before ends or closes, as when the page goes.
  // What belongs to the conversation itself is put away in openSession and freshChat.
  function leave() {
    // A window tab change ends them, as it did when it built the page again; a chat picked inside the page never has.
    if (tabShowing) micBtn.dispatchEvent(new CustomEvent('kairos:cancel-dictation'));
    if (tabShowing && openMic) {
      openMic.stop(); openMic = null;
      openMicBtn.classList.remove('active'); openMicBtn.removeAttribute('data-mic-state'); main.classList.remove('open-mic');
    }
    chatFind.close();
    dismissMenus();
    slashSuggestions.hide();
    historyIndex = -1; historyDraft = '';
    computerInfo = null; computerBtn.hidden = true; computerWatch.hidden = true;
    // Only what is marked in this page: a field elsewhere would lose its caret, and with it the letters typed there (AR483).
    const marked = getSelection();
    if (marked?.rangeCount && main.contains(marked.anchorNode)) marked.removeAllRanges();
    sendMoved(sendBtn);
  }
  // The page goes back to the New chat screen. `clean`: a new chat asked for from a new chat empties the box.
  function freshChat({ clean = true } = {}) {
    const hadChat = !!activeSessionId;
    keepPlace(messages);
    if (hadChat) { chatVisit += 1; setFilesAside(activeSessionId); leave(); }
    holdComposer(false);
    closeMediaViewer();
    activeWebCapture?.();
    closeChatFiles();
    closeChatWorkspace();
    closeChatComputer();
    computerInfo = null;
    computerBtn.hidden = true;
    computerWatch.hidden = true;
    activeUnsubscribers.forEach(unsub => unsub());
    activeUnsubscribers.length = 0;
    hideChatApproval();
    activeSessionId = null;
    if (hadChat) syncChatBusy(false);   // the chat left may answer on: nothing runs here, and that does not wait for the model list
    setArtifactContext(null);
    activeArchiveBar?.show(null);
    // The page stays, the chat is gone from it: its call goes on in the floating call, and its bot, its background tasks and its
    // context reading are not this prompt's.
    chatCall?.attach();
    activeChatBot?.show(null);
    activeBackgroundTasks?.setSession(null);
    refreshContextMeter(null);
    openHomeFresh();
    renderQueue();
    if (hadChat) takeFiles(null, attachStrip); else { if (clean) clearStagedAttachments(); renderAttachStrip(attachStrip); }
    chatReferences?.clear();
    // From another chat: its words stay with it, and a new chat begun earlier shows its own. Already new: a clean box.
    if (hadChat) chatDraft?.open(null);
    else if (clean) { input.value = ''; chatDraft?.sent(); }
    resetDraft(input.value);
    input.style.height = 'auto';
    jump.reset();
    timeline.reset();
    renderWelcome(messages);
  }
  const ownView = {
    container, messages, leave,
    parts: turning => [...(messages.childElementCount ? [messages] : main.querySelectorAll('.rd-chat-idle, .nc-host')), ...(turning ? main.querySelectorAll('.chat-composer-dock, .chat-timeline') : [])].filter(node => !node.hidden),
    async show({ sessionId = null, projectId = null, home = false, late = false } = {}) {
      if (projectId !== activeProjectFilter) { activeProjectFilter = projectId; newChatProject = undefined; refreshProjectPicker(sessionsList, messages).catch(() => {}); }
      if (sessionId) {
        await openSession(sessionId, sessionsList, messages, { eager: TAB_EAGER, late });
        if (activeSessionId === sessionId && !disposed) await mountArtifactPane(container);
        return;
      }
      closeBrowser();
      hideArtifact({ navigation: true });   // a document open beside a conversation does not follow the person to a new chat
      freshChat({ clean: false });
      if (!home) mountArtifactPane(container).catch(() => {});
      await refreshSessions(sessionsList, messages, true);
      if (!activeSessionId && !disposed) syncWorkspacePill(null);
    },
  };

  sendBtn.addEventListener("click", () => {
    if (sendBtn.dataset.mode === 'stop') { chatStream.stopTurn(activeSessionId); return; }
    if (input.value.trim() || stagedAttachments.length || chatReferences?.getSelected().length) options.onBeforeSend?.();
    sendMessage(messages, input, sendBtn, attachStrip);
  });
  // Composer history (Hermes-style, 2026-09-25, both chat styles): Up on an
  // empty box, or on the first line of a recalled message, steps back
  // through this chat's own messages; Down steps forward and finally
  // restores what was being typed. Typing anything ends the recall.
  let historyIndex = -1, historyDraft = "";
  // The box grows with CSS (field-sizing, static/css/style.css). Measuring it here set its
  // height and read it back on every key, which laid out the whole chat each time: 3.4 s
  // per key in a 134-message chat (2026-11-05, Chat Speed (2.3.0)). Only a browser without
  // field-sizing (the website demo in some browsers) still measures.
  const measureComposer = !globalThis.CSS?.supports?.('field-sizing', 'content');
  const fitComposer = () => {
    if (!measureComposer) return;
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 200) + "px";
  };
  const setComposer = (text) => {
    draftBefore = input.value;
    input.value = text;
    noteDraft(text);  // a recalled message was not typed under a card: it never binds to one (re-review 2 R2-M1)
    fitComposer();
    input.setSelectionRange(text.length, text.length);
  };
  input.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || isComposingKey(e)) return;
    if (shouldSendOnEnter(e)) {
      e.preventDefault();
      historyIndex = -1;
      sendMessage(messages, input, sendBtn, attachStrip);
      return;
    }
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const past = [...messages.querySelectorAll(".msg.user .msg-body")].map((body) => body._rawText || "").filter(Boolean).reverse();
    const onFirstLine = !input.value.slice(0, input.selectionStart).includes("\n");
    const onLastLine = !input.value.slice(input.selectionEnd).includes("\n");
    if (e.key === "ArrowUp" && (input.value === "" || (historyIndex !== -1 && onFirstLine)) && historyIndex + 1 < past.length) {
      e.preventDefault();
      if (historyIndex === -1) historyDraft = input.value;
      historyIndex += 1;
      setComposer(past[historyIndex]);
    } else if (e.key === "ArrowDown" && historyIndex !== -1 && onLastLine) {
      e.preventDefault();
      historyIndex -= 1;
      setComposer(historyIndex === -1 ? historyDraft : past[historyIndex]);
    }
  });
  // The text just before a real keystroke, paste or drop: it tells a draft that begins in an emptied box from one
  // that goes on, even when code emptied the box without saying so (re-review R-H1).
  input.addEventListener("beforeinput", event => draftBeforeInput(input, event));
  input.addEventListener("input", event => {
    historyIndex = -1;
    draftInput(input, event);
    fitComposer();
  });
  input.addEventListener("paste", async event => {
    const images = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith("image/"));
    if (!images.length) return;
    event.preventDefault();
    await stageFiles(images, attachStrip);
  });

  const dismissMenus = (event) => {
    // Selecting a mode, starting Open Mic, searching models or expanding a
    // disclosure must keep its menu open. Only outside clicks dismiss it.
    for (const menu of [overflowMenu, modelMenu, projectPickerMenu, phoneToolsMenu, permissionMenu]) {
      if (!event?.target || !menu.contains(event.target)) closeMenu(menu);
    }
  };
  const escapeMenus = (event) => {
    if (event.defaultPrevented || document.activeElement?.closest('dialog[open], [aria-modal="true"]')) return;
    if (event.key === "Escape") {
      // A menu closed with Escape hands focus back to the button that opened it, even when the rows lost focus while it was open.
      const open = [overflowMenu, modelMenu, projectPickerMenu, phoneToolsMenu, permissionMenu].find(menu => !menu.classList.contains('hidden'));
      dismissMenus(); closeSessionsDrawer(true);
      if (open?._opener) restoreFocus(open._opener, open);
    }
    if (event.key === 'Tab' && !desktopChat.matches && sessionsPanel.classList.contains('open')) {
      const controls = [...sessionsPanel.querySelectorAll('button, input, [tabindex="0"]')].filter(node => node.getClientRects().length && !node.disabled);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  };
  document.addEventListener("click", dismissMenus);
  document.addEventListener("keydown", escapeMenus);
  const chatFind = mountChatFind(main, messages);
  const commandActions = {
    isAdmin: () => slashAdmin,
    setup: setupChatModel,
    compact: () => runCompact(compactBtn),
    capture: () => captureScreenshot(attachStrip),
    computer: async () => {
      await syncComputer();
      if (!computerInfo) return 'This chat has no computer yet. Ask the agent to open a website, then type /computer.';
      showComputer();
    },
    find: chatFind.open,
    hideSuggestions: slashSuggestions.hide,
  };
  activeCommandActions = commandActions;

  let disposed = false;
  const onModelsChanged = () => {
    if (disposed) return;
    const selected = main.querySelector('.model-connection-item.active');
    const current = selected?.dataset.endpointId || null;
    // The chat's own model and effort stay: without them a changed effort was saved with the connection's usual model.
    const own = chosen?.endpointId && chosen.sessionId === activeSessionId ? chosen : { endpointId: current };
    refreshModelPicker(own.endpointId, own.modelOverride, own.modelEffort).catch(() => {});
  };
  document.addEventListener('kairos:models-changed', onModelsChanged);
  const currentSession = () => activeSessionId ? api(`/api/sessions/${activeSessionId}`) : Promise.resolve(null);
  const disposeMobileChat = mountMobileChat(container, {
    'Rename': async () => {
      const session = await currentSession();
      if (!session || !container.isConnected) return;
      const target = el('button', { text: session.title });
      const panel = openPanelDialog({ title: 'Rename chat', owner: container, body: target });
      startRename(target, session, sessionsList, messages, async () => { panel.close(); await refreshSessions(sessionsList, messages); });
    },
    'Delete': async () => { const session = await currentSession(); if (session && await deleteSession(session) && container.isConnected) startNewChat(); },
    'Copy': () => copyText(messages.innerText),
    'Settings': () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings' } })),
    'Find in chat': () => chatFind.open(),
    'Fork': async () => { const session = await currentSession(); if (session?.messages?.length) forkFrom(session, session.messages.length - 1); },
    'Conversations and projects': () => openSessionsBtn.click(),
  });
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    keepPlace(messages);   // measured before the side panel goes and the column widens
    if (openView === ownView) openView = null;
    ownDraft.dispose(); if (chatDraft === ownDraft) chatDraft = null;
    disposePaneToolbar(); usageRing.dispose();
    // Park the open document before the side panel goes: the panel holds the pane, and removing it first would detach (and reload) an HTML frame.
    hideArtifact({ navigation: true });
    sessionRail.dispose(); closeChatWorkspace(); sidePanel.dispose(); offFold();
    backgroundTasks.dispose(); if (activeBackgroundTasks === backgroundTasks) activeBackgroundTasks = null; document.removeEventListener('kairos:bg-followup', backgroundFollowup); document.removeEventListener('kairos:send-workspace-notes', sendWorkspaceNotes);
    disposeVoiceRow(); disposeMic(); disposeMobileChat(); disposeMobileComposer(); mobileModelSheet.dispose();
    document.removeEventListener('kairos:models-changed', onModelsChanged);
    handoffs.dispose();
    redesignChat.dispose();
    disposeSideChat();
    backdrop.dispose();
    if (activeBackdrop === backdrop) activeBackdrop = null;
    chatFind.dispose();
    slashSuggestions.dispose();
    if (activeCommandActions === commandActions) activeCommandActions = null;
    timeline.dispose();
    if (activeTimeline === timeline) activeTimeline = null;
    peek.dispose();
    jump.dispose();
    if (activeJump === jump) activeJump = null;
    chatReferences?.dispose();
    chatReferences = null;
    document.removeEventListener("click", dismissMenus);
    document.removeEventListener("keydown", escapeMenus);
    document.removeEventListener("visibilitychange", syncBeam);
    removeEventListener('resize', replacePlusCard);
    desktopChat.removeEventListener('change', onChatBreakpoint);
    desktopChat.removeEventListener('change', syncComposerHint);
    phoneComposer.removeEventListener('change', syncComposerMenu);
    document.removeEventListener('kairos:mobile-drawer-opening', onDrawerOpening);
    document.removeEventListener('kairos:chat-history', onHistoryPopout);
    releaseDrawer();
    document.documentElement.classList.remove('chat-history-open');
    toolsObserver.disconnect();
    menuStateObserver.disconnect();
    dockObserver.disconnect();
    cancelAnimationFrame(dockFrame);
    headObserver.disconnect();
    cancelAnimationFrame(headFrame);
    dockSlide?.cancel(); dockSlide = null;
    closeSessionMenu();
    ownModelButton.close();      // open, it listens on the document and would hold this view until the next press
    closeDocumentsMenu?.(); closeConnectorsPopup();
    closeMediaViewer();
    activeWebCapture?.();
    closeChatFiles();
    closeChatWorkspace();
    closeChatComputer();
    clearInterval(computerTimer);
    detachComputer();
    closeBrowser();
    // A live microphone must never outlive the view that owns it.
    if (openMic) { openMic.stop(); openMic = null; }
    // A call in a chat does outlive it (the spec: the call goes on while you are elsewhere): only its bar leaves.
    // This view's own bar and card only: a chat view drawn before this one was put away keeps its own.
    ownCall.dispose(); if (chatCall === ownCall) chatCall = null; if (openCallCard === endedCard) openCallCard = null; callTranscript.remove();
    document.removeEventListener('kairos:call-line', callLineSaid);
    document.removeEventListener('kairos:call-step', callStepDone);
    document.removeEventListener('kairos:chat-handoff', chatHandedOff);
    document.removeEventListener('kairos:chat-call-reply', callReplySaid);
    document.removeEventListener('kairos:chat-call-summary', callSummarySaved);
    disposeAnchor(); topBlur.dispose(); if (activeBlur === topBlur) activeBlur = null;
    mountSubscriptions.forEach((unsub) => unsub());
    turnSubscriptions.forEach((unsub) => unsub());
    if (activeUnsubscribers === turnSubscriptions) activeUnsubscribers = [];
    hideChatApproval();  // the chat's approval card leaves with the chat (review M3); it is not refused
  };
  options.registerCleanup?.(cleanup);

  // A view opened on a conversation goes straight to it: the New chat screen's welcome and default model menu (built for no
  // chat, and built again for this one a moment later) are skipped, and only drawn if the conversation does not open.
  holdNewChatScreen = !!options.sessionId;
  // The conversation is asked for now, beside the list, not after it: openSession's own read shares this answer (api.js).
  if (options.sessionId) api(`/api/sessions/${options.sessionId}`, { toast: false }).catch(() => {});
  try {
    await refreshSessions(sessionsList, messages);
    if (disposed || !container.isConnected) return cleanup;
    await refreshProjectPicker(sessionsList, messages);
    if (disposed || !container.isConnected) return cleanup;
    if (options.sessionId) await openSession(options.sessionId, sessionsList, messages);
    else takeFiles(null, attachStrip);
  } finally { holdNewChatScreen = false; }
  if (disposed || !container.isConnected) return cleanup;
  if (options.sessionId && !activeSessionId) {
    renderWelcome(messages);
    await refreshModelPicker(null);
    if (disposed || !container.isConnected) return cleanup;
    if (!activeSessionId) syncWorkspacePill(null);
  }
  // Home is a fresh New chat: a document pane left open in a conversation does not follow the person onto it.
  if (!options.home) await mountArtifactPane(container);
  if (disposed || !container.isConnected) return cleanup;
  // A design opened beside its chat (Design canvas: Design view, design chats).
  if (options.openDesign && options.sessionId) openDesignTab(options.sessionId, options.openDesign).catch(() => {});
  // A make opened beside its chat from Library > Makes ("Open its chat", a remix's new chat; Makes unit D).
  if (/^[a-f0-9]{12}$/.test(options.openMake || '') && options.sessionId) openArtifact(options.sessionId, `/makes/${options.openMake}`, 'Make', null).catch(() => {});
  // Landed: from here on, gaining or losing messages dissolves the background.
  backdropInstant = false;
  openView = ownView;
  main.dispatchEvent(new Event('kairos:chat-landed'));  // redesignChatParts.js mounts deferred New chat cards
  backdrop.ready.then(() => options.transitionReady?.());

  if (options.mobileDraft !== undefined) {
    input.value = options.mobileDraft || input.value;
    input.dispatchEvent(new Event('input'));
    try {
      if (options.mobileModelEndpointId) {
        const session = await createSession({ preserveAttachments: true });
        if (disposed || !container.isConnected || activeSessionId !== session.id) return cleanup;
        await api(`/api/sessions/${session.id}/model`, { method: 'POST', body: JSON.stringify({ model_endpoint_id: options.mobileModelEndpointId }) });
        await refreshModelPicker(options.mobileModelEndpointId);
      }
      if (options.mobileSend) {
        await sendMessage(messages, input, sendBtn, attachStrip);
        if (!input.value) clearMobileDraft(options.mobileDraft);
      } else input.focus();
    } catch (error) {
      if (disposed || !container.isConnected) return cleanup;
      input.value = options.mobileDraft; input.dispatchEvent(new Event('input')); input.focus();
      toast(error.message || 'Could not start chat', 'error');
    }
  }

  // Builder brief handoff from Tool Store or Tasks: the
  // one deliberate exception to "Chat always lands on the welcome screen"
  // above. builderBrief.js creates a real session and stashes it here rather
  // than landing the user back at a blank welcome screen right after they
  // filled out the form. Consumed once (removeItem) so a later, ordinary
  // visit to this tab still resets to welcome as normal.
  const pendingRaw = sessionStorage.getItem("jarvis:pendingChatHandoff");
  if (pendingRaw && !options.mobileLaunch) {
    sessionStorage.removeItem("jarvis:pendingChatHandoff");
    try {
      const pending = JSON.parse(pendingRaw);
      await openSession(pending.sessionId, sessionsList, messages);
      input.value = pending.message;
      input.dispatchEvent(new Event("input"));
      await sendMessage(messages, input, sendBtn, attachStrip);
    } catch (e) {
      console.error("chat: pending handoff failed", e);
    }
  }

  // Library > Vault "Ask Kairos" (2026-10-22): a new chat with the note
  // attached as a reference chip and the composer focused. Nothing is sent;
  // the server fences and taint-marks the note when David sends.
  if (Array.isArray(options.references) && options.references.length && chatReferences && !options.mobileLaunch) {
    for (const reference of options.references.slice(0, 5)) chatReferences.add(reference);
    input.focus();
  }

  // Unmount (David's ask 2026-09-12): app.js's switchTab() calls this
  // before tearing down the DOM for whichever tab comes next, same
  // convention home.js already uses for its WebGL scene. Without it, a
  // reattached chatStream listener from this mount would keep firing
  // against DOM this view no longer owns.
  return cleanup;
}

function menuItem(iconSvg, label, onclick) {
  const btn = el("button", { type: "button", class: "overflow-menu-item rd-menu-row", onclick });
  btn.insertAdjacentHTML("afterbegin", iconSvg);
  btn.appendChild(el("span", { text: label }));
  return btn;
}

function toggleMenu(menu, headerAnchor = null) {
  const wasHidden = menu.classList.contains("hidden");
  document.querySelectorAll(".overflow-menu, .model-picker-menu").forEach((m) => m.classList.add("hidden"));
  if (!wasHidden) return;
  // Remember what opened it: Escape and choosing a row send focus back there (popupKit.js).
  menu._opener = openerNow();
  // Centered composers need menus to choose the side with room, especially
  // on a short phone viewport. Clamp horizontally without clipping controls.
  menu.style.transform = '';
  menu.classList.remove('hidden');
  if (headerAnchor) {
    // The version button is visually hidden on phones. Anchor both menus to
    // the visible model pill, using viewport coordinates for fixed menus.
    fitMenu(menu, headerAnchor.closest('.chat-header-model') || headerAnchor, { prefer: 'below', fixed: true, gap: 8 });
    focusFirstRow(menu);
    return;
  }
  // Composer menus open clear of the whole prompt card, never over the text being typed.
  // 2.2.1: on phones the + menu also clears the whole composer (its last row was hidden under it) and may be taller.
  const phoneMenu = !matchMedia('(min-width: 769px)').matches && menu.id === 'overflow-menu';
  // On Home the row under the bar opens its menus downward, 8 px under the chip, as the model card does (prompt bar spec),
  // flipping up only when there is no room.
  const underHome = !!menu.closest('.chat-under') && !!menu.closest('#chat-main')?.classList.contains('is-empty');
  if (underHome) { fitMenu(menu, menu.parentElement, { prefer: 'below', gap: 8, cap: 320, keepSide: true }); focusFirstRow(menu); return; }
  fitMenu(menu, menu.parentElement, { prefer: menu.classList.contains('below') ? 'below' : 'above', gap: 8, cap: phoneMenu ? 460 : menu.closest('.chat-phone-tools') ? 520 : 320, keepSide: true, clear: (phoneMenu || matchMedia('(min-width: 769px)').matches)
    // A menu in the row under the bar (2.4.0 prompt bar: the permission pill) clears the bar above it too.
    ? (menu.closest('.chat-input-bar') || (menu.closest('.chat-under') && menu.closest('.chat-composer-dock')?.querySelector('.chat-input-bar'))) : null });
  focusFirstRow(menu);
}
// A menu opened from the keyboard or the mouse puts focus on its first row (the checked one for a model), so the arrow keys work at once.
function focusFirstRow(menu) {
  const put = () => {
    if (menu.classList.contains('hidden')) return;
    const rows = menuRows(menu);
    (rows.find(row => row.matches('[aria-checked="true"], .active')) || rows[0])?.focus({ preventScroll: true });
  };
  requestAnimationFrame(put);
  // The model card rebuilds and moves its rows as its catalogs arrive, and a moved row loses focus: look again while it settles.
  for (const wait of [150, 400, 900]) setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) put(); }, wait);
}
// Closing a menu while focus is inside it hands focus back to the button that opened it (a row was chosen).
function closeMenu(menu) {
  const inside = menu.contains(document.activeElement);
  menu.classList.add("hidden");
  if (inside && menu._opener?.isConnected) {
    menu._opener.focus({ preventScroll: true });
    // A menu that finishes fading out must not drop focus on its way: look again once it has gone.
    setTimeout(() => restoreFocus(menu._opener), motionMs('--rd-dur-menu', 160) + 40);
  }
}

// -- attach files ---------------------------------------------------------
async function handleFilePicked(fileInput, attachStrip) {
  const files = [...fileInput.files];
  fileInput.value = "";
  await stageFiles(files, attachStrip);
}

// `from`: the chat the files were picked in. It may not be the open one by the time they are here: then they wait there.
const openChatNow = () => ({ chat: activeSessionId, visit: chatVisit });
async function stageFiles(files, attachStrip, from = openChatNow()) {
  let added = 0;
  for (const file of files) {
    const form = new FormData();
    form.append("file", file);
    try {
      const staged = await api("/api/chat/attachments", { method: "POST", headers: {}, body: form });
      if (file.type.startsWith("image/")) {
        staged.preview = URL.createObjectURL(file);
        staged.file = file;
      }
      if (from.visit === chatVisit || from.chat === activeSessionId) stagedAttachments.push(staged);
      else filesKept.set(from.chat, [...(filesKept.get(from.chat) || []), staged]);
      added += 1;
    } catch (e) {
      // Was a raw window.alert() — unstyleable OS chrome that blocked the
      // whole UI in an otherwise glass-skinned app (audit 2026-09-03).
      toast(`Couldn't attach ${file.name}: ${e.message}`, "error");
    }
  }
  renderAttachStrip(attachStrip.isConnected ? attachStrip : document.getElementById('attach-strip') || attachStrip);
  return added;
}

async function captureScreenshot(attachStrip) {
  if (!window.jarvis?.screenGrab) {
    activeWebCapture?.();
    activeWebCapture = openWebCapture({
      onAttach: file => stageFiles([file], attachStrip),
      onClose: () => { activeWebCapture = null; },
    });
    return;
  }
  try {
    const from = openChatNow();
    const dataUrl = await window.jarvis.screenGrab.capture();
    if (!dataUrl) return;
    await stageFiles([screenshotFile(dataUrl)], attachStrip, from);
  } catch (error) {
    toast(`Couldn't capture screen: ${error.message}`, "error");
  }
}

function screenshotFile(dataUrl) {
  if (!/^data:image\/(png|jpeg);base64,/.test(dataUrl)) throw new Error("Invalid screenshot data.");
  const [header, encoded] = dataUrl.split(",", 2);
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const png = header.includes("image/png");
  return new File([bytes], `Screenshot-${Date.now()}.${png ? "png" : "jpg"}`,
    { type: png ? "image/png" : "image/jpeg" });
}

function imageDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function renderAttachStrip(attachStrip) {
  attachStrip.innerHTML = "";
  for (const a of stagedAttachments) {
    // A card (David, 2026-12-16): a tile (the picture, or the file's type), the name, and its size under it. The size is drawn
    // from data-detail so the chip's one <span> stays the file name.
    const chip = el("div", { class: "attach-chip", "data-detail": formatBytes(a.size) }, [el("span", { text: a.filename, title: a.filename })]);
    if (!a.preview) {
      const word = (/\.([a-z0-9]{1,4})$/i.exec(a.filename || '')?.[1] || 'file').toUpperCase();
      const tile = el("i", { class: "attach-tile", "data-word": word, "aria-hidden": "true" });
      tile.insertAdjacentHTML("beforeend", ICON_FILE_TILE);
      chip.prepend(tile);
    }
    if (a.preview) {
      const preview = el("button", { type: "button", class: "attach-chip-preview-button attach-tile",
        title: "Preview image", "aria-label": `Preview ${a.filename}` });
      preview.append(el("img", { src: a.preview, alt: "", class: "attach-chip-preview" }));
      preview.addEventListener("click", () => openMediaViewer([{ kind: "image", name: a.filename, src: a.preview }], 0, { opener: preview }));
      chip.prepend(preview);
    }
    const removeBtn = el("button", { type: "button", title: "Remove" });
    removeBtn.insertAdjacentHTML("beforeend", ICON_X);
    removeBtn.addEventListener("click", () => {
      stagedAttachments = stagedAttachments.filter((s) => s.id !== a.id);
      if (a.preview) URL.revokeObjectURL(a.preview);
      renderAttachStrip(attachStrip);
    });
    chip.appendChild(removeBtn);
    attachStrip.appendChild(chip);
  }
}

// -- documents (backed by the Library tab, Phase 7) ------------------------
// A popup of the family (popupKit.js): a header (title and close), a search box, then one row per document. `anchor` is the button
// the popup belongs to (the + button), where focus goes back when it closes.
let closeDocumentsMenu = null;
async function openDocumentsMenu(anchor) {
  closeDocumentsMenu?.(); closeConnectorsPopup();
  const docs = await api("/api/documents");
  const host = anchor.closest(".overflow-wrapper");
  if (!host?.isConnected) return;
  const menu = el("div", { class: "overflow-menu documents-popover rd-menu", role: "dialog", "aria-label": "Library documents" });
  const rows = el("div", { class: "documents-menu-rows" });
  const search = el("input", { type: "search", class: "documents-menu-search rd-menu-search", placeholder: "Find a document…", "aria-label": "Find a document" });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    document.removeEventListener("click", outside);
    document.removeEventListener("keydown", onKey);
    if (closeDocumentsMenu === close) closeDocumentsMenu = null;
    // It fades out on the menu token before it leaves the page, like the menus that only hide.
    menu.classList.add("hidden");
    setTimeout(() => menu.remove(), motionMs('--rd-dur-menu', 160));
  };
  const outside = (event) => { if (!menu.contains(event.target)) close(); };
  const onKey = (event) => { if (event.key === "Escape") { event.preventDefault(); close(); anchor.focus(); } };
  const renderRows = () => {
    rows.replaceChildren();
    const wanted = search.value.trim().toLowerCase();
    const matches = docs.filter(d => d.title.toLowerCase().includes(wanted));
    if (!matches.length) {
      rows.append(el("div", { class: "documents-menu-empty rd-menu-empty", text: wanted ? "No documents match this search." : "No documents yet. Create one in Library." }));
      return;
    }
    for (const d of matches) {
      const row = menuRow({ icon: ICON_DOC, label: d.title, hint: "Insert into message", end: "chevron", className: "documents-menu-row", onclick: async () => {
        const full = await api(`/api/documents/${d.id}`);
        const input = document.getElementById("chat-input");
        if (!input) { close(); return; }
        input.value = (input.value ? input.value + "\n\n" : "") + `[Document: ${full.title}]\n${full.content}`;
        input.dispatchEvent(new Event("input"));
        input.focus();
        close();
      } });
      row.title = d.title;
      rows.append(row);
    }
  };
  search.addEventListener("input", renderRows);
  const closeButton = iconButton({ label: "Close documents", icon: "close", onclick: () => { close(); anchor.focus(); } });
  menu.append(
    el("div", { class: "rd-menu-head" }, [
      el("div", { class: "rd-menu-head-text" }, [el("strong", { text: "Library documents" }), el("small", { text: "Add saved text to this message" })]),
      closeButton,
    ]),
    search,
    rows,
  );
  menu.addEventListener("click", event => event.stopPropagation());
  menuKeys(menu, { close, opener: anchor });
  host.append(menu);
  const rect = host.getBoundingClientRect();
  const above = rect.top - 12;
  const below = innerHeight - rect.bottom - 12;
  const opensBelow = above < 320 && below > above;
  menu.style.top = opensBelow ? "calc(100% + 8px)" : "auto";
  menu.style.bottom = opensBelow ? "auto" : "calc(100% + 8px)";
  menu.style.maxHeight = `${Math.max(140, Math.min(380, opensBelow ? below : above))}px`;
  menu.style.maxWidth = "calc(100vw - 24px)";
  menu.dataset.opens = opensBelow ? "below" : "above";
  const bounds = menu.getBoundingClientRect();
  menu.style.transform = `translateX(${bounds.left < 12 ? 12 - bounds.left : Math.min(0, innerWidth - 12 - bounds.right)}px)`;
  closeDocumentsMenu = close;
  renderRows();
  search.focus({ preventScroll: true });
  setTimeout(() => {
    if (closing || !menu.isConnected) return;
    document.addEventListener("click", outside);
    document.addEventListener("keydown", onKey);
  }, 0);
}

// -- workspace (real folder confinement — core/workspace.py) --------------
// A dialog of the app's one family (api.js openPanelDialog): title and close, focus kept inside, Escape and a tap outside close it,
// and focus goes back to the button that opened it. Gold is the one primary action.
let workspaceCurPath = "";

async function navigateWorkspace(path, body, pathInput, useBtn) {
  const data = await api(`/api/workspace/browse?path=${encodeURIComponent(path || "")}`);
  workspaceCurPath = data.path;
  pathInput.value = data.path;
  body.innerHTML = "";
  if (data.parent) {
    body.appendChild(el("div", { class: "workspace-row", text: "↑ ..", onclick: () => navigateWorkspace(data.parent, body, pathInput, useBtn) }));
  }
  if (data.dirs.length === 0 && !data.parent) {
    body.appendChild(el("div", { class: "workspace-empty", text: "No subfolders" }));
  }
  for (const d of data.dirs) {
    const row = el("div", { class: "workspace-row", onclick: () => navigateWorkspace(d.path, body, pathInput, useBtn) });
    row.insertAdjacentHTML("afterbegin", ICON_WORKSPACE);
    row.appendChild(el("span", { text: d.name }));
    body.appendChild(row);
  }
  useBtn.disabled = data.selectable === false;
  useBtn.title = data.selectable === false ? "This folder cannot be used as a workspace" : "";
}

async function openWorkspaceModal(opener = document.activeElement) {
  const pathInput = el("input", { class: "workspace-path-input", placeholder: "Type or paste a folder path, then press Enter", "aria-label": "Folder path" });
  const body = el("div", { class: "workspace-body" });
  const useBtn = el("button", { type: "button", class: "btn rd-pill rd-pill-primary", text: "Use this folder" });
  const cancelBtn = el("button", { type: "button", class: "btn", text: "Cancel" });
  const dialog = openPanelDialog({ title: "Select workspace", opener, className: "workspace-panel", initialFocus: pathInput,
    body: el("div", { class: "workspace-modal" }, [
      el("div", { class: "muted", text: "File tools are confined to this folder for this chat. Shell commands start here but are not sandboxed and can reach outside it." }),
      pathInput, body]),
    footer: el("div", {}, [cancelBtn, useBtn]) });
  cancelBtn.addEventListener("click", () => dialog.close());
  pathInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); navigateWorkspace(pathInput.value.trim(), body, pathInput, useBtn); }
  });
  useBtn.addEventListener("click", async () => {
    if (!activeSessionId) return;
    const res = await api(`/api/sessions/${activeSessionId}/workspace`, { method: "POST", body: JSON.stringify({ path: workspaceCurPath }) });
    dialog.close();
    syncWorkspacePill(res.workspace_dir); refreshWorkspace(activeSessionId);
  });
  const session = activeSessionId ? await api(`/api/sessions/${activeSessionId}`) : null;
  if (!dialog.panel.isConnected) return;
  await navigateWorkspace((session && session.workspace_dir) || "", body, pathInput, useBtn);
}

// -- connectors: + > Connectors is chatConnectorsPopup.js (which of the connected ones, and which of their accounts, this
// chat can use; Settings > Connectors owns adding them and each tool's Allowed / Ask / Off). --------------------------

function syncWorkspacePill(path) {
  const slot = document.getElementById("workspace-pill-slot");
  if (!slot) return;
  slot.innerHTML = "";
  if (!path) return;
  const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const pill = el("div", { class: "workspace-pill", title: `Workspace: ${path}` }, [el("span", { text: name })]);
  const clearBtn = el("button", { type: "button", title: "Clear workspace" });
  clearBtn.insertAdjacentHTML("beforeend", ICON_X);
  clearBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!activeSessionId) return;
    await api(`/api/sessions/${activeSessionId}/workspace`, { method: "POST", body: JSON.stringify({ path: null }) });
    syncWorkspacePill(null); refreshWorkspace(activeSessionId);
  });
  pill.appendChild(clearBtn);
  slot.appendChild(pill);
}

// -- dictation ---------------------------------------------------------------
// Click to start, click again to stop and transcribe. Toggle rather than
// press-and-hold: hold is fiddly with a mouse, impossible to discover, and
// awkward on a phone where the same button has to work by touch.
// Live (David, 2026-12-17; dictationLive.js): while you talk the words appear in the box where the caret was, and
// the full pass replaces them when you stop. Escape stops and puts the box back as it was; sending stops it and
// sends what the box holds, and nothing is written into the box after that.
function wireMic(micBtn, input) {
  let recorder = null, draft = null, live = null, turn = 0;
  const reset = () => {
    recorder = null; draft = null;
    micBtn.classList.remove('recording', 'busy');
    micBtn.style.removeProperty('--mic-level');
    micBtn.title = 'Dictate';
    micBtn.setAttribute('aria-label', 'Dictate a message');
    micBtn.setAttribute('aria-pressed', 'false');
    micBtn.disabled = false;
  };
  const dictating = () => !!recorder || micBtn.classList.contains('busy');
  // Stops listening and drops any full pass still on its way; the box keeps what it holds.
  const stop = () => { turn++; live?.close(); live = null; recorder?.cancel(); reset(); };
  const cancel = () => stop();
  micBtn.addEventListener('kairos:cancel-dictation', cancel);
  // Escape: stop, and the box as it was before dictating.
  const onKey = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !dictating()) return;
    event.preventDefault(); event.stopPropagation();
    const was = draft; stop(); was?.restore(); input.focus();
  };
  input.addEventListener('keydown', onKey);
  micBtn.addEventListener('keydown', onKey);
  // Sending while dictating (sendMessage): stop, and send the box as it is.
  input._stopDictation = () => { if (dictating()) stop(); };
  let disposed = false;
  micBtn.addEventListener('click', async () => {
    if (recorder) {
      // Stop and transcribe.
      const active = recorder, words = draft, mine = turn;
      recorder = null;
      live?.close(); live = null;
      micBtn.classList.remove('recording');
      micBtn.classList.add('busy');
      micBtn.setAttribute('aria-pressed', 'false');
      micBtn.disabled = true;
      micBtn.title = 'Transcribing…';
      try {
        const blob = await active.stop();
        if (mine !== turn || disposed) return;
        if (!blob) { reset(); return; }
        const text = await transcribeBlob(blob);
        if (disposed || mine !== turn) return;
        if (!text) {
          words?.restore();
          toast('No speech was picked up.', 'error');
        } else if (words?.final(text)) {
          input.focus();
        }
      } catch (error) {
        if (mine !== turn) return;
        toast(error.message || 'Transcription failed.', 'error');
      }
      reset();
      return;
    }

    // Starting: check the model is actually there before opening the mic, so
    // the failure arrives before recording rather than after.
    const asked = turn;
    const status = await getSpeechStatus();
    if (disposed || asked !== turn) return;   // cancelled, or another chat opened, while it was asked
    if (!status || !status.engine_available) {
      toast('Speech recognition is not available in this build.', 'error');
      return;
    }
    if (!status.active_model) {
      toast('No speech model downloaded yet. Add one in Settings > Models and voice > Speech and voice.', 'error');
      return;
    }
    const mine = ++turn;
    const words = dictationDraft(input);
    // Live words are new in 2.4.0: behind host feature chat_calls, as the rest of the call work.
    const listening = liveDictation({ onWords: text => { if (mine === turn) words.interim(text); },
      recognize: async () => ((await chatCallsOn()) ? liveRecognition() : null) });
    const active = createRecorder({ onLevel: level => micBtn.style.setProperty('--mic-level', level.toFixed(2)), onPcm: pcm => listening.push(pcm) });
    try {
      await active.start();
    } catch (error) {
      listening.close();
      // Denied permission and no device look the same to the caller, so the
      // message covers both rather than guessing.
      toast(error && error.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Allow it and try again.'
        : 'No microphone is available.', 'error');
      return;
    }
    if (disposed || mine !== turn) { listening.close(); active.cancel(); return; }
    recorder = active; draft = words; live = listening;
    micBtn.classList.add('recording');
    micBtn.title = 'Stop and transcribe';
    micBtn.setAttribute('aria-label', 'Stop recording and transcribe');
    micBtn.setAttribute('aria-pressed', 'true');
  });
  return () => {
    disposed = true; cancel();
    micBtn.removeEventListener('kairos:cancel-dictation', cancel);
    input.removeEventListener('keydown', onKey); micBtn.removeEventListener('keydown', onKey);
    if (input._stopDictation) delete input._stopDictation;
  };
}

// -- Open Mic ----------------------------------------------------------------
// A session you can talk to continuously: it listens, replies aloud, and can
// be cut off mid-sentence. Turns are ordinary messages while it runs, so
// leaving the mode leaves a real conversation behind; the spoken stretch is
// then folded into a summary server-side so a long exchange does not occupy
// the whole context window.
let openMic = null;
let chatCall = null;       // this chat view's call bar (chatCall.js), while the view is mounted
let openCallCard = null;   // draws a finished call's card, bound to this view's transcript side card

export function isOpenMicActive() { return !!openMic; }

function sendVoiceTurn(text, { onChunk, onDone }) {
  // Reuses the normal turn path rather than a parallel one, so a spoken turn
  // streams, persists and renders exactly like a typed one.
  return new Promise((resolve, reject) => {
    const messages = document.getElementById('chat-messages');
    if (!messages || !activeSessionId) { reject(new Error('No chat is open.')); return; }
    messages.appendChild(entering(messageCard('user', text)));
    const replyCard = entering(messageCard('assistant', ''));
    const replyBody = replyCard.querySelector('.msg-body');
    messages.appendChild(replyCard);
    syncChatLayout(messages);
    messages.scrollTop = messages.scrollHeight;

    const sessionItem = document.querySelector(`.session-item[data-session-id="${activeSessionId}"]`);
    try {
      // Spoken words (Open Mic): they can lower the mode or change the model, never raise it or approve (review M2).
      chatStream.startTurn(activeSessionId, sessionItem?.dataset.title || 'Chat', text, [], [], { origin: 'voice' });
    } catch (error) { reject(error); return; }
    activeUnsubscribers.push(attachToInFlight(activeSessionId, messages, replyCard, replyBody, document.getElementById('chat-send')));

    let spoken = 0;
    const detach = chatStream.subscribe(activeSessionId, entry => {
      if (entry.text.length > spoken) {
        onChunk?.(entry.text.slice(spoken));
        spoken = entry.text.length;
      }
      if (entry.status === 'processing') return;
      detach();
      // A stopped turn is a barge-in: the loop is already capturing the
      // interruption, so it must not be told to start speaking again.
      if (entry.status === 'stopped') { resolve('stopped'); return; }
      onDone?.();
      if (entry.status === 'failed') reject(new Error(entry.error || 'That turn failed.'));
      else resolve('done');
    });
  });
}

async function setOpenMic(active, button) {
  if (active) {
    // A bot set to Realtime holds Open Mic as a realtime call on this chat (speech-to-speech, your own key).
    const realtimeMic = activeSessionId ? await createRealtimeOpenMic(activeSessionId, {
      onState: state => { button.dataset.micState = state; button.title = `Open Mic: ${state}`; },
      onError: message => toast(message, 'error') }) : null;
    if (realtimeMic) {
      openMic = realtimeMic;
      button.classList.add('active');
      document.getElementById('chat-main')?.classList.add('open-mic');
      if (await openMic.start()) return;
    } else {
    const status = await getSpeechStatus();
    if (!status?.engine_available || !status?.active_model) {
      toast(status?.engine_available
        ? 'No speech model downloaded yet. Add one in Settings > Models and voice > Speech and voice.'
        : 'Speech recognition is not available in this build.', 'error');
      return;
    }
    // Starting Open Mic on a brand-new chat creates the session first, which
    // is how "begin a chat as an Open Mic session" works: press it on an
    // empty chat and it opens one and starts listening, rather than needing a
    // separate control that would duplicate this one.
    if (!activeSessionId) {
      try {
        if ((await createSession()).id !== activeSessionId) return;   // another tab was pressed meanwhile: nobody listens there
      } catch (error) {
        toast(`Couldn't start chat: ${error.message}`, 'error');
        return;
      }
    }
    try {
      await api(`/api/sessions/${activeSessionId}/open-mic`, { method: 'POST', body: JSON.stringify({ active: true }) });
    } catch (error) { toast(error.message || 'Open Mic could not be started.', 'error'); return; }

    openMic = createOpenMic({
      sessionId: activeSessionId,
      sendMessage: (text, handlers) => sendVoiceTurn(text, handlers),
      stopTurn: (id) => chatStream.stopTurn(id),
      // What the user actually heard of a reply they talked over: the model's next reply continues from there.
      noteHeard: (id, heard) => api(`/api/sessions/${id}/open-mic/heard`, { method: 'POST', toast: false, body: JSON.stringify({ heard }) }).catch(() => {}),
      onState: state => {
        button.dataset.micState = state;
        button.title = `Open Mic: ${state}`;
      },
      onError: message => toast(message, 'error'),
    });
    button.classList.add('active');
    document.getElementById('chat-main')?.classList.add('open-mic');
    // A denied or missing microphone makes start() report false: fall through to the normal end path.
    if (await openMic.start()) return;
    }
  }

  const controller = openMic;
  openMic = null;
  controller?.stop();
  button.classList.remove('active');
  button.removeAttribute('data-mic-state');
  button.title = 'Open Mic';
  document.getElementById('chat-main')?.classList.remove('open-mic');
  if (controller?.realtime) { toast('The call summary will be saved in this chat.', 'success'); return; }
  const sessionId = activeSessionId;
  if (!sessionId) return;
  toast('Ending Open Mic and summarising…', 'success');
  try {
    const result = await api(`/api/sessions/${sessionId}/open-mic`, { method: 'POST', body: JSON.stringify({ active: false }) });
    if (result.summarised && activeSessionId === sessionId) {
      // The transcript was rewritten server-side, so the on-screen copy is
      // now stale and has to be reloaded rather than patched.
      const sessionsList = document.getElementById('sessions-list');
      const messages = document.getElementById('chat-messages');
      if (sessionsList && messages) await openSession(sessionId, sessionsList, messages);
    }
  } catch (error) {
    toast(error.message || 'The summary could not be created.', 'error');
  }
}

// -- model picker -----------------------------------------------------------
// David's ask 2026-08-31 (follow-up): no default model — the picker used to
// always list a free "Kairos (Claude)" option (id ""). Now every option,
// Claude included, is a real endpoint the user added in Settings > Add
// Models; an empty list means truly nothing's configured yet.
const NO_MODEL_LABEL = "Set up a model";
// The list only failed to load: nothing says that no model is connected.
const UNREAD_LABEL = "Models could not be read";

// With no model connected, Home and Chat ask once per run in a popup (David, 2026-12-10: it was a card
// pinned to the top of the page). "Not now" leaves it to the model menu's own "Set up a model". Asked is kept for this
// window's session (a reload does not ask again).
const MODEL_SETUP_ASKED = "kairos:model-setup-asked";
function promptModelSetup() {
  let asked = false;
  try { asked = sessionStorage.getItem(MODEL_SETUP_ASKED) === "1"; } catch { /* storage off: ask */ }
  const main = document.getElementById("chat-main");
  const onboarding = document.getElementById("onboarding-overlay");
  // Wait for a visible chat with nothing else open: the first-run guide, Settings or another dialog.
  if (asked || !main?.getClientRects().length || (onboarding && !onboarding.classList.contains("hidden"))
    || document.documentElement.classList.contains("panel-dialog-open") || document.querySelector(".modal-backdrop:not(.hidden) .settings-window")) return;
  try { sessionStorage.setItem(MODEL_SETUP_ASKED, "1"); } catch { /* asks again next time */ }
  const later = el("button", { type: "button", class: "btn", text: "Not now" });
  const setup = el("button", { type: "button", class: "btn primary", text: "Set up a model" });
  // The guide opens in the same group, so it takes this popup's place.
  const dialog = openPanelDialog({ title: "Set up a model", group: "model-setup", className: "confirm-panel model-setup-prompt",
    body: el("p", { class: "muted", text: "Connect a model so Kairos can answer you. We'll walk you through it." }),
    footer: el("div", {}, [later, setup]), initialFocus: setup });
  later.addEventListener("click", () => dialog.close(), { signal: dialog.signal });
  setup.addEventListener("click", setupChatModel, { signal: dialog.signal });
}

function setupChatModel() {
  openModelSetup({ onConnected: async result => {
    const target = activeSessionId;
    if (target) {
      await api(`/api/sessions/${target}/model`, { method: "POST", body: JSON.stringify({ model_endpoint_id: result.connection.id }) });
    }
    await refreshModelPicker(result.connection.id);
  } });
}

// -- context meter ----------------------------------------------------------
// David's ask 2026-09-15: show how much of the model's context this chat is
// currently occupying — explicitly NOT the Home tab's cumulative token spend.
// The value is whatever the last completed turn actually reported, so it
// falls on its own after a compaction and is per-chat by construction (each
// session stores its own; see core/session_manager.py's set_context_state).
//
// Everything here fails quiet: no reading, no line. A number is only ever shown when the server sent a real
// measurement, and a percentage only when a capacity is genuinely known (contextReading in chatUsageRing.js).
// Same "getting full" threshold the reading turns amber at: the Compact button offers the fix for the state the
// meter is already warning about, rather than a separately-tuned number.
const COMPACT_SHOW_THRESHOLD = 70;

let contextShownFor = null;
// The open chat's context in use, for the + card's Compact row.
let plusContextPercent = null;
function paintContext(sessionId, reading) {
  contextShownFor = reading ? sessionId : null;
  plusContextPercent = reading?.percent ?? null;
  document.dispatchEvent(new CustomEvent(CONTEXT_EVENT, { detail: { reading } }));
}

async function refreshContextMeter(sessionId) {
  const compactBtn = document.getElementById('chat-compact');
  if (!document.getElementById('chat-messages')) return;
  if (closeUsageMeter && document.getElementById('usage-meter')?.dataset.sessionId !== sessionId) closeUsageMeter();
  // Another chat's reading is never left standing while this one's is read.
  if (contextShownFor !== sessionId) paintContext(null, null);
  if (!sessionId) { if (compactBtn) compactBtn.hidden = true; return; }
  let state = null;
  try { state = await api(`/api/sessions/${sessionId}/context`); } catch { /* a missing reading is not an error worth surfacing */ }
  // The chat may have been switched while that request was in flight: a stale reading must never be shown for a
  // different session.
  if (sessionId !== activeSessionId || !document.getElementById('chat-messages')) return;
  const measured = !!state && state.available && Number.isFinite(state.used_tokens);
  const percent = measured && Number.isFinite(state.percent) ? state.percent : null;
  if (compactBtn) compactBtn.hidden = !(percent !== null && percent >= COMPACT_SHOW_THRESHOLD);
  let hasRuns = false;
  if (!measured) {
    // No context reading, but the chat may still have recorded runs (a provider that reports no prompt size, a
    // reading cleared by a model switch): the popover then says "n/a" and Chat details shows the stored figures.
    let usage = null;
    try { usage = await api(`/api/sessions/${sessionId}/usage`); } catch { /* no usage is not an error worth surfacing */ }
    if (sessionId !== activeSessionId || !document.getElementById('chat-messages')) return;
    hasRuns = !!usage?.runs;
  }
  paintContext(sessionId, contextReading(state, hasRuns));
}

// The usage meter (Session Usage and Model Tracking, unit 1): the Model usage popover's Chat details, with this chat's recorded
// figures and a Compact button. Read fresh on every open; a stale reading is never painted onto another chat.
let closeUsageMeter = null;
let usageDetails = null;   // usageScreens.js mountChatDetails, set while host feature usage_screens is on
function toggleUsageMeter(pill) {
  if (usageDetails) usageDetails.open();
  else return openUsageMeter(pill);
}

// The recorded figures: Chat details itself while usage_screens is off, else what its "Model and compaction details" and
// "View session usage" open, beside the button pressed.
async function openUsageMeter(pill) {
  if (closeUsageMeter) { closeUsageMeter(); return; }
  const sessionId = activeSessionId;
  if (!sessionId) return;
  const menu = el('div', { class: 'overflow-menu usage-meter-popover rd-menu', id: 'usage-meter', role: 'dialog', 'aria-label': 'Chat details',
    'data-session-id': sessionId });
  const close = () => {
    menu.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey);
    pill.setAttribute('aria-expanded', 'false');
    if (closeUsageMeter === close) closeUsageMeter = null;
  };
  const outside = (event) => { if (!menu.contains(event.target) && !pill.contains(event.target)) close(); };
  const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); close(); pill.focus(); } };
  closeUsageMeter = close;
  pill.setAttribute('aria-expanded', 'true');
  menu.append(el('p', { class: 'usage-meter-empty', text: "Reading this chat's usage…" }));
  document.body.append(menu);
  if (pill.closest('.side-panel')) { menu.tabIndex = -1; menu.focus({ preventScroll: true }); }   // one Escape closes this, not the panel behind it too
  // A phone gets a full sheet (Hermes mobile's Session Details); a wider window a popover by the pill.
  const place = () => matchMedia('(max-width: 768px)').matches ? menu.classList.add('is-sheet')
    : fitMenu(menu, pill, { prefer: 'above', fixed: true, cap: 560 });
  place();
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', onKey);
  let usage = null;
  // Always a fresh read: opening the meter again within a second must not reuse the last answer.
  try { usage = await api(`/api/sessions/${sessionId}/usage`, { cache: 'no-store' }); } catch { /* shown as unreadable below */ }
  if (closeUsageMeter !== close || sessionId !== activeSessionId) { if (closeUsageMeter === close) close(); return; }
  const compact = el('button', { type: 'button', class: 'btn btn-secondary usage-meter-compact', onclick: () => {
    close();
    const target = document.getElementById('chat-compact');
    runCompact(target || compact);
  } }, [el('span', { text: 'Compact this chat' })]);
  compact.title = 'Summarise older turns so later messages send less. Nothing is deleted.';
  const closeButton = iconButton({ label: 'Close chat details', icon: 'close', className: 'usage-meter-close', onclick: () => { close(); pill.focus(); } });
  menu.replaceChildren(el('header', { class: 'usage-meter-header rd-menu-head' }, [el('h2', { text: 'Chat details' }), closeButton]),
    renderUsage(usage, { compact }));
  place();
}

// Summarizes older turns so future messages send less context, WITHOUT
// deleting anything: the full transcript (compacted turns included) stays
// in the session's stored history and keeps rendering below exactly as
// before — see core/session_manager.py's compact_session/effective_messages
// for where the "nothing is lost" guarantee actually lives.
async function runCompact(button) {
  const sessionId = activeSessionId;
  if (!sessionId) return 'Open or create a chat first, then try /compact again.';
  if (button.disabled) return 'This chat is already being compacted. Wait for it to finish.';
  button.disabled = true;
  const previousTitle = button.title;
  const label = button.querySelector('span');
  const previousLabel = label.textContent;
  button.title = 'Compacting…';
  label.textContent = 'Compacting…';
  try {
    const done = await api('/api/chat/compact', { method: 'POST', body: JSON.stringify({ session_id: sessionId }) });
    toast(`Chat compacted. The full conversation is still above.${compactWaits(done)}`, 'success');
    if (activeSessionId === sessionId) {
      const sessionsList = document.getElementById('sessions-list');
      const messages = document.getElementById('chat-messages');
      if (sessionsList && messages) await openSession(sessionId, sessionsList, messages);
    }
  } catch (error) {
    toast(error.message || 'Could not compact this chat.', 'error');
    return error.message || 'Could not compact this chat.';
  } finally {
    button.disabled = false;
    button.title = previousTitle;
    label.textContent = previousLabel;
  }
}

function syncChatBusy(busy) {
  // Model controls still lock during a turn: switching provider mid-reply
  // would reconnect the brain underneath a running stream.
  for (const id of ['model-picker-btn']) {
    const control = document.getElementById(id);
    if (control) control.disabled = busy;
  }
  // Send doubles as stop rather than greying out. Before this there was no
  // way at all to end a running reply (see chatStream.js's note that the
  // request was never actually cancelled), so a long or wrong answer had to
  // be waited out.
  const send = document.getElementById('chat-send');
  if (send) {
    send.disabled = false;
    paintSend(send, busy);  // chatComposerBar.js: the icon is swapped only when the mode really changes
  }
  modelButton?.update({ disabled: busy });
  if (busy) document.querySelectorAll('.model-picker-menu').forEach(m => m.classList.add('hidden'));
}

// Ask for this connection's catalog on each picker refresh. The server has a
// short credential-scoped TTL, so a newly released model appears without a
// browser reload while repeated chat switches do not hammer the provider.
const catalogMemo = new Map();
async function loadModelCatalog(endpoint) {
  const hit = catalogMemo.get(endpoint.id);
  if (hit && Date.now() - hit.at < 30000) return hit.value;
  const value = await api(`/api/models/${endpoint.id}/catalog`).catch(() => null);
  if (value) catalogMemo.set(endpoint.id, { at: Date.now(), value });
  return value || [];
}

// The sign-in a connection uses, unless its name already says it ("Claude Code (Work)").
const signInLabel = ep => ep.sign_in && !String(ep.name || '').includes(ep.sign_in) ? ep.sign_in : '';

let modelPickerGeneration = 0;
// The chat's effort knob and what a pick does for the model shown (refreshModelPicker sets it).
// modelCardGroups, modelCardAll and modelCardPick: the model card's rows (newest, every model) and what a pick does; openAllModels: the full menu.
let modelButton = null, effortPick = null, modelCardGroups = null, modelCardAll = null, modelCardPick = null, openAllModels = null;
// The header's height as last written on a chat page (renderChat's observer).
const shownHeights = { head: '' };
// The connections as they last came, and the chat and model the button shows. While the list is on its way (it is shared, and a page does
// not wait for it) the button says this chat's own model when it is known from before, and nothing when it is not: never the model of the
// chat before, and never that there is none.
const MODEL_LIST = "/api/models/choices";
let knownConnections = null, modelShown = '', chosen = null;   // chosen: the chat's own connection, model and effort
if (typeof document !== 'undefined') document.addEventListener('kairos:models-changed', () => { knownConnections = null; });
function modelNotYet(menu) {
  if (!menu) return;
  modelShown = menu.builtKey = '';   // the button is no chat's now: whoever comes next, the chat before included, paints it anew
  document.getElementById("model-picker-mark")?.replaceChildren();
  const label = document.getElementById("model-picker-label");
  label.replaceChildren(); label.closest('button').title = '';
  activeChatBot?.setMark('');
  modelButton?.update({ mark: '', name: '', levels: [], current: null, defaultEffort: '', setup: false, choose: false, disabled: true });
}
async function refreshModelPicker(currentEndpointId, modelOverride = null, modelEffort = null) {
  const generation = ++modelPickerGeneration;
  const label = document.getElementById("model-picker-label");
  const menu = document.getElementById("model-picker-menu");
  if (!label || !menu) return;
  const sessionId = activeSessionId;
  chosen = { sessionId, endpointId: currentEndpointId, modelOverride, modelEffort };
  document.dispatchEvent(new CustomEvent(MODEL_EVENT, { detail: { endpointId: currentEndpointId || null } }));  // the usage ring follows the model
  const wanted = JSON.stringify([sessionId, currentEndpointId || null, modelOverride]);
  if (!atHand(MODEL_LIST) && modelShown !== wanted) {
    modelNotYet(menu);
    const mine = knownConnections?.find(item => item.id === currentEndpointId), name = mine && (modelOverride === null || modelOverride === mine.model) && (mine.model || mine.name);
    if (name) modelButton?.update({ mark: mine.mark || '', name });
  }
  const listed = await apiRecent(MODEL_LIST).catch(() => null);
  const unread = !Array.isArray(listed), endpoints = unread ? [] : listed;
  if (!unread) knownConnections = listed;
  if (generation !== modelPickerGeneration || sessionId !== activeSessionId || !menu.isConnected) return;
  // Focus is restored after a rebuild, so choosing a connection with the
  // keyboard lands on its versions rather than dropping focus to the page.
  const hadFocus = menu.contains(document.activeElement);
  // The same chat, model and connections as the menu was last built for in full: it stands as it is (2026-12-11). A chat
  // opening asked for it two or three times, and each rebuild made the browser work out the whole menu again.
  const builtKey = JSON.stringify([sessionId, currentEndpointId || null, modelOverride, modelEffort, listed]);
  if (menu.builtKey === builtKey && menu.firstChild) {
    syncChatBusy(chatStream.getInFlight(activeSessionId)?.status === 'processing');
    return;
  }
  menu.builtKey = '';
  menu.dispatchEvent(new Event('kairos:model-menu-rebuilt'));
  menu.replaceChildren();
  if (!unread && !endpoints.length) promptModelSetup();

  // -- connections
  menu.appendChild(el("div", { class: "model-picker-heading", text: endpoints.length ? "Connection" : unread ? "The models could not be read. Try again." : "No models yet. Set up a model." }));
  const connectionList = el("div", { class: "model-connection-list" });
  menu.appendChild(connectionList);
  for (const ep of endpoints) {
    const optName = ep.kind === "claude_cli" || ep.kind === "codex_cli" || ep.kind === "antigravity_cli" ? `${ep.name} (${ep.model || "CLI default"})` : `${ep.name} (${ep.model})`;
    const isCurrent = ep.id === (currentEndpointId || "");
    const item = el("button", {
      type: 'button',
      'data-endpoint-id': ep.id,
      'data-endpoint-name': ep.name,
      'data-provider': ep.provider || ({ claude_cli: 'Claude', codex_cli: 'Codex', antigravity_cli: 'Antigravity', api: 'API connections' }[ep.kind] || ep.kind),
      class: "model-picker-item model-connection-item" + (isCurrent ? " active" : ""),
      onclick: async () => {
        if (chatStream.getInFlight(activeSessionId)?.status === 'processing') return;
        // Landing on Chats without opening a chat leaves activeSessionId null,
        // and this used to `return` — so the dropdown listed every model and
        // silently ignored every click (David, 2026-09-04). Create the session
        // the same way sendMessage() lazily does, then apply the choice.
        const target = activeSessionId || (await createSession({ preserveAttachments: true })).id;   // its own, also when another tab was pressed meanwhile
        try {
          await api(`/api/sessions/${target}/model`, { method: "POST", body: JSON.stringify({ model_endpoint_id: ep.id }) });
          // The menu stays open on the chosen connection's versions.
          if (activeSessionId === target) await refreshModelPicker(ep.id);
        } catch (_) { /* api() displays the mutation error */ }
      },
    }, [el("span", { class: "model-connection-text" }, [
      // Which Claude or ChatGPT sign-in, when the profile has more than one (Settings > Models and connections).
      el("span", { class: "model-connection-name", text: [ep.name, signInLabel(ep)].filter(Boolean).join(" · ") }),
      el("span", { class: "model-connection-sub", text: ep.model || "Default model" }),
    ])]);
    if (ep.sign_in) { item.dataset.signIn = ep.sign_in; item.title = [ep.name, signInLabel(ep)].filter(Boolean).join(" · "); }
    if (isCurrent) item.setAttribute('aria-current', 'true');
    item.querySelector('.model-connection-text').append(el('span', { class: 'model-connection-note', hidden: true }));
    const itemMark = modelMark(ep.mark, optName);
    if (itemMark) item.prepend(itemMark);
    connectionList.appendChild(item);
  }
  menu.classList.toggle('has-marks', !!connectionList.querySelector('.model-mark'));  // rows without a logo line up (style.css)

  // A small speed and reliability note per connection (unit 7), filled in after the menu is built so the
  // picker never waits on it.
  recentModelStats().then(stats => {
    if (generation !== modelPickerGeneration) return;
    for (const item of connectionList.querySelectorAll('.model-connection-item')) {
      const stat = stats[item.dataset.endpointId];
      const note = item.querySelector('.model-connection-note');
      if (!note || !stat?.runs) continue;
      note.textContent = adviceNote(stat);
      note.hidden = false;
    }
  });

  const ep = endpoints.find(e => e.id === currentEndpointId);
  const markSlot = document.getElementById("model-picker-mark");
  if (markSlot) {
    markSlot.replaceChildren();
    const activeMark = ep && modelMark(ep.mark, ep.name);
    if (activeMark) markSlot.append(activeMark);
  }
  // Name and version as separate spans: one line on desktop, stacked on a
  // phone where one truncated line would hide the version (2026-10-14).
  // The " · " stays in the text for screen readers.
  const setLabel = (name, version = '') => {
    label.replaceChildren(el('span', { class: 'model-label-name', text: name }));
    if (version) label.append(el('span', { class: 'model-label-sep', text: ' · ' }), el('span', { class: 'model-label-version', text: version }));
    label.closest('button').title = label.textContent;
  };
  setLabel(ep ? ep.name : unread ? UNREAD_LABEL : endpoints.length ? 'Choose model' : NO_MODEL_LABEL);
  const readAgain = () => refreshModelPicker(currentEndpointId, modelOverride, modelEffort);
  const setupItem = () => el("button", { type: "button", class: "model-picker-item model-add-item", text: unread ? "Try again" : "Set up a model",
    onclick: () => { if (unread) { readAgain(); return; } closeMenu(menu); setupChatModel(); } });

  const selectable = ep && ['claude_cli', 'codex_cli', 'antigravity_cli', 'api'].includes(ep.kind);
  effortPick = null;
  // The model card (2.4.0 prompt bar): every connection with the newest model of each family; the one in use is checked.
  // A connection with no model list shows its one model. The last row opens the full menu (David 2026-12-15: "All models").
  const busyNow = () => chatStream.getInFlight(activeSessionId)?.status === 'processing';
  let cardModelId = '';
  // `every`: the card's All models face (David, 2026-12-18), older models too, in the catalog's order.
  const cardGroups = async (every = false) => {
    const lists = await Promise.all(endpoints.map(async other =>
      ['claude_cli', 'codex_cli', 'antigravity_cli', 'api'].includes(other.kind) ? loadModelCatalog(other) : []));
    return endpoints.map((other, at) => {
      const here = other.id === ep?.id;
      const catalog = lists[at] || [];
      const items = catalog.length
        ? (every ? catalog : newestPerFamily(catalog, here ? cardModelId : '')).map(m => ({ key: `${other.id}:${m.id}`, endpointId: other.id, model: m.id,
          name: m.display_name || m.id, mark: other.mark, current: here && !!cardModelId && (m.id === cardModelId || m.alias === cardModelId) }))
        : [{ key: other.id, endpointId: other.id, name: other.model || other.name, mark: other.mark, current: here }];
      // A model in use that the list does not carry (a custom ID) still shows, checked, at the top of its connection.
      if (here && catalog.length && !items.some(item => item.current)) {
        items.unshift({ key: `${other.id}:${cardModelId || 'default'}`, endpointId: other.id, model: cardModelId || undefined,
          name: cardModelId || other.model || other.name, mark: other.mark, current: true });
      }
      return { label: [other.name, signInLabel(other)].filter(Boolean).join(' · '), items };
    });
  };
  const unreadRows = () => Object.assign([{ label: 'Models', note: 'The models could not be read.' }, { action: true, label: 'Try again', onClick: readAgain }], { only: true });
  modelCardGroups = () => (unread ? unreadRows() : cardGroups(false));
  // The full list ends with More options: the full menu's custom model ID, sign-ins and set-up stay one click away.
  modelCardAll = async () => unread ? unreadRows() : [...await cardGroups(true), { action: true, label: 'More options', className: 'mep-full-menu', onClick: () => openAllModels?.() }];
  modelCardPick = async item => {
    if (busyNow()) return;
    const target = activeSessionId || (await createSession({ preserveAttachments: true })).id;
    const body = { model_endpoint_id: item.endpointId, effort: null };
    if (item.model !== undefined) body.model_override = item.model;
    try {
      const result = await api(`/api/sessions/${target}/model`, { method: 'POST', body: JSON.stringify(body) });
      if (activeSessionId === target) await refreshModelPicker(item.endpointId, result.model_override ?? null, result.effort ?? null);
    } catch (_) { /* api() shows the reason */ }
  };
  activeChatBot?.setMark(ep?.mark || '');
  // A model of the chat's own is named once its connection's catalog is read (below), not the connection's usual one until then.
  const ownModel = selectable && modelOverride !== null && modelOverride !== ep.model;
  if (modelShown !== wanted) modelShown = '';
  modelButton?.update({ mark: ep?.mark || '', name: ownModel ? (modelShown ? undefined : '') : ep ? (ep.model || ep.name) : unread ? UNREAD_LABEL : endpoints.length ? 'Choose model' : NO_MODEL_LABEL,
    levels: [], current: null, defaultEffort: '', setup: !unread && !endpoints.length, choose: unread || (!ep && !!endpoints.length), disabled: busyNow() });
  modelButton?.refreshModels();
  if (!selectable) {
    if (ep) {
      menu.append(el('div', { class: 'model-version-section' }, [el('div', { class: 'model-catalog-list' }, [
        el('button', { type: 'button', class: 'model-picker-item model-catalog-item active', 'aria-current': 'true', onclick: () => closeMenu(menu) }, [
          el('span', { class: 'model-catalog-name', text: ep.model || ep.name }),
          el('span', { class: 'model-catalog-desc', text: ep.name }),
        ]),
      ])]));
    }
    menu.appendChild(setupItem());
    if (hadFocus) (menu.querySelector('.model-picker-item.active') || menu.querySelector('.model-picker-item'))?.focus();
    menu.dispatchEvent(new Event('kairos:model-menu-updated'));
    syncChatBusy(chatStream.getInFlight(activeSessionId)?.status === 'processing');
    modelShown = wanted;
    // Built in full: the same chat, model and connections reuse it (this path used to leave the key unset, so every
    // open of such a chat built the menu again).
    if (generation === modelPickerGeneration) menu.builtKey = builtKey;
    return;
  }

  // -- this connection's versions. The model this chat will actually use:
  // the session's own override when set, otherwise the endpoint's setting.
  const effectiveModel = (modelOverride === null ? ep.model : modelOverride) || '';
  const catalog = await loadModelCatalog(ep);
  if (generation !== modelPickerGeneration || sessionId !== activeSessionId || !menu.isConnected) return;
  const known = catalog.find(m => m.id === effectiveModel || m.alias === effectiveModel) || null;
  cardModelId = known ? known.id : effectiveModel;
  modelButton?.refreshModels();  // a card read before the model in use was known would check nothing
  const versionText = ((known ? known.display_name : effectiveModel) || 'CLI default') + (modelEffort ? ` · ${modelEffort}` : '');
  setLabel(ep.name, versionText);

  const save = async (value, effort = null, quiet = false) => {
    if (activeSessionId !== sessionId || chatStream.getInFlight(sessionId)?.status === 'processing') return;
    try {
      const result = await api(`/api/sessions/${sessionId}/model`, {
        method: 'POST',
        body: JSON.stringify({ model_endpoint_id: ep.id, model_override: value, effort }),
      });
      if (activeSessionId === sessionId) {
        closeMenu(menu);
        await refreshModelPicker(ep.id, result.model_override, result.effort ?? null);
        if (!quiet) toast('Model updated for this chat', 'success');
      }
    } catch (_) { /* keep the menu open on error — api() shows the reason */ }
  };

  const section = el('div', { class: 'model-version-section' });
  section.appendChild(el('div', { class: 'model-picker-heading', text: `${ep.name} model` }));
  const listWrap = el('div', { class: 'model-catalog-list' });
  const renderList = (query) => {
    listWrap.replaceChildren();
    const q = query.trim().toLowerCase();
    const matches = catalog.filter(m => !q
      || m.display_name.toLowerCase().includes(q)
      || m.id.toLowerCase().includes(q)
      || (m.description || '').toLowerCase().includes(q));
    if (!matches.length) {
      listWrap.appendChild(el('p', { class: 'muted', text: catalog.length ? 'No models match that search.' : 'No model list available for this connection — enter an exact ID under More options.' }));
      return;
    }
    for (const m of matches) {
      const current = known && m.id === known.id;
      const row = el('button', {
        type: 'button',
        class: 'model-picker-item model-catalog-item' + (current ? ' active' : ''),
        'data-model-default': String(!!ep.model && (m.id === ep.model || m.alias === ep.model)),
        'data-model-search': `${m.id} ${m.display_name || ''} ${m.description || ''}`,
        // Switching model drops the effort: levels are per-model (verified
        // against Codex's own catalog — GPT-5.5 advertises no "ultra"
        // while Astra does), so carrying one across would send a value the
        // new model may not support.
        onclick: () => save(m.id, null),
      }, [
        el('span', { class: 'model-catalog-name', text: m.display_name }),
        el('span', { class: 'model-catalog-desc', text: m.description || m.id }),
      ]);
      if (current) row.setAttribute('aria-current', 'true');
      listWrap.appendChild(row);
    }
  };
  renderList('');
  section.appendChild(listWrap);

  // -- reasoning level. Only rendered for a model whose supported levels
  // are actually known; a custom/unlisted ID gets no effort row rather
  // than a guessed one, since the server would reject an unadvertised
  // value anyway (core/model_catalog.py's validate_effort).
  // On desktop the model button's popup is the effort control (2.4.0 prompt bar); the phone's model sheet keeps its row here.
  modelButton?.update({ mark: ep.mark || '', name: known ? known.display_name : (effectiveModel || ep.name), levels: known ? known.supported_efforts : [],
    current: modelEffort ?? null, defaultEffort: known?.default_effort || '', setup: false, choose: false, disabled: busyNow() });
  modelShown = wanted;
  effortPick = effort => save(modelOverride, effort, true);
  if (known && known.supported_efforts.length && matchMedia('(max-width: 768px)').matches) {
    const effortRow = el('div', { class: 'model-effort-row', role: 'group', 'aria-label': 'Reasoning' },
      [el('span', { class: 'model-effort-label', text: 'Reasoning' })]);
    effortRow.dataset.defaultEffort = known.default_effort || '';
    const levels = [{ effort: null, description: known.default_effort
      ? `Provider default (${known.default_effort})` : 'Provider default' }, ...known.supported_efforts];
    for (const level of levels) {
      const on = (modelEffort ?? null) === level.effort;
      effortRow.appendChild(el('button', {
        type: 'button', class: 'model-effort-btn' + (on ? ' active' : ''), 'aria-pressed': String(on),
        text: level.effort || 'Default', title: level.description || '',
        onclick: () => save(modelOverride, level.effort),
      }));
    }
    section.appendChild(effortRow);
  }

  // -- the escape hatches, unchanged but folded away: discovery can be
  // unavailable or incomplete, so the exact-ID path stays.
  const input = el('input', { id: 'chat-model-id', type: 'text', maxlength: '160', value: modelOverride ?? ep.model ?? '', placeholder: 'Exact model ID', autocomplete: 'off', spellcheck: 'false' });
  const form = el('form', { class: 'model-version-form', onsubmit: e => { e.preventDefault(); save(input.value.trim()); } }, [
    el('label', { for: 'chat-model-id', text: 'Custom model ID' }), input,
    el('p', { class: 'muted', text: 'For a model this connection can reach that is not listed above. Applies to this chat only.' }),
    el('button', { type: 'submit', class: 'btn', text: 'Apply model' }),
  ]);
  section.append(el('details', { class: 'model-custom-details' }, [el('summary', { text: 'More options' }),
    form,
    ...(ep.kind === 'api' ? [] : [el('button', { type: 'button', class: 'model-picker-item', text: 'Use CLI default', onclick: () => save('') })]),
    el('button', { type: 'button', class: 'model-picker-item', text: 'Use endpoint setting', onclick: () => save(null) })]));
  menu.append(section, setupItem());
  if (!matchMedia('(max-width: 768px)').matches) {
    // Other connections' catalogs are fetched when the menu is first opened, not on every picker refresh.
    const addCatalogs = async () => {
      const catalogs = await Promise.all(endpoints.filter(other => other.id !== ep.id).map(async other => [other.id, await loadModelCatalog(other)]));
      if (generation !== modelPickerGeneration || sessionId !== activeSessionId || !menu.isConnected) return;
      appendEndpointCatalogs(menu, catalogs, async (endpointId, model) => {
        if (activeSessionId !== sessionId || chatStream.getInFlight(sessionId)?.status === 'processing') return;
        try {
          const result = await api(`/api/sessions/${sessionId}/model`, { method: 'POST', body: JSON.stringify({ model_endpoint_id: endpointId, model_override: model, effort: null }) });
          if (activeSessionId === sessionId) { closeMenu(menu); await refreshModelPicker(endpointId, result.model_override, result.effort ?? null); }
        } catch (_) { /* api displays mutation errors */ }
      });
      menu.dispatchEvent(new Event('kairos:model-menu-updated'));
    };
    if (!menu.classList.contains('hidden')) await addCatalogs();
    else if (endpoints.length > 1) {
      const watcher = new MutationObserver(() => {
        if (menu.classList.contains('hidden')) return;
        watcher.disconnect();
        addCatalogs();
      });
      watcher.observe(menu, { attributes: true, attributeFilter: ['class'] });
      // A newer refresh replaces this menu's contents, so its pending catalogs no longer apply.
      menu.addEventListener('kairos:model-menu-rebuilt', () => watcher.disconnect(), { once: true });
    }
  }
  menu.dispatchEvent(new Event('kairos:model-menu-updated'));
  if (hadFocus) (section.querySelector('.model-catalog-item.active') || section.querySelector('#chat-model-search, .model-catalog-item'))?.focus();
  syncChatBusy(chatStream.getInFlight(activeSessionId)?.status === 'processing');
  if (generation === modelPickerGeneration) menu.builtKey = builtKey;
}

// -- projects (David's ask 2026-09-12, "similar to how Claude and ChatGPT
// have projects") — a filter above the chat list rather than a per-session
// setting like the model picker above: picking one narrows sessionsList to
// that project and any chat created while it's active joins automatically
// (see createSession()). Independent of model choice entirely — a project's
// chats can each be pinned to whatever model they want, same as any other
// chat; the project only ever affects what gets appended to the landing-
// zone prompt (core/projects.py's project_addendum()).
async function refreshProjectPicker(sessionsList, messages) {
  const label = document.getElementById("project-picker-label");
  const menu = document.getElementById("project-picker-menu");
  const gearBtn = document.getElementById("project-settings-btn");
  if (!label || !menu) return;
  const allProjects = await apiRecent("/api/projects").catch(() => []);
  if (!sessionsList.isConnected) return;
  menu.innerHTML = "";

  menu.appendChild(el("div", {
    class: "overflow-menu-item" + (activeProjectFilter === null ? " active" : ""),
    text: "All Chats",
    onclick: () => {
      closeMenu(menu);
      activeProjectFilter = null; newChatProject = undefined;
      if (!activeSessionId) noteRoute('chat', {}, { replace: true });
      label.textContent = "All Chats";
      if (gearBtn) gearBtn.style.display = "none";
      refreshSessions(sessionsList, messages);
    },
  }));
  for (const project of allProjects) {
    const item = el("div", { class: "overflow-menu-item" + (activeProjectFilter === project.id ? " active" : "") });
    item.insertAdjacentHTML("afterbegin", ICON_FOLDER);
    item.appendChild(el("span", { text: project.name }));
    item.addEventListener("click", () => {
      closeMenu(menu);
      activeProjectFilter = project.id; newChatProject = undefined;
      if (!activeSessionId) noteRoute('chat', { projectId: project.id }, { replace: true });
      label.textContent = project.name;
      if (gearBtn) gearBtn.style.display = "";
      refreshSessions(sessionsList, messages);
    });
    menu.appendChild(item);
  }
  menu.appendChild(el("div", { class: "overflow-menu-divider rd-menu-sep" }));
  menu.appendChild(menuItem(ICON_PLUS, "New Project", () => { closeMenu(menu); openProjectModal(null); }));

  sessionsList.chatFilters = [
    { id: null, label: 'All', select: () => menu.children[0].click() },
    ...allProjects.map((project, index) => ({ id: project.id, label: project.name, select: () => menu.children[index + 1].click() })),
  ];
  sessionsList.dispatchEvent(new Event('kairos:conversations'));
  const active = allProjects.find((p) => p.id === activeProjectFilter);
  label.textContent = active ? active.name : "All Chats";
  if (gearBtn) gearBtn.style.display = active ? "" : "none";
}

// -- project settings dialog (create/edit/delete + Library document picker), the app's shared panel dialog like the two above ------------
// The history popout's Projects (chatHistoryPopout.js): "Files and
// instructions" and "+ New project" open this same panel. null creates one.
export async function openProjectSettings(id) {
  openProjectModal(id ? await api(`/api/projects/${id}`) : null);
}

// Whether this account is an admin (from the chat view's status read): the project dialog's folder field.
let accountIsAdmin = false;

// project === null means "create" — everything else here handles both
// modes with the same panel rather than a separate creation form.
// `onSaved(project)`: told once the project is saved (the Project menu under the prompt bar picks a new one).
async function openProjectModal(project, opener = document.activeElement, { onSaved } = {}) {
  const wasNew = !project;
  const nameInput = el("input", { class: "workspace-path-input", placeholder: "Project name", "aria-label": "Project name" });
  const instructionsInput = el("textarea", { class: "workspace-path-input", rows: "3", placeholder: "Custom instructions every chat in this project should follow (optional)", "aria-label": "Project instructions" });
  const docsBody = el("div", { class: "workspace-body" });
  const deleteBtn = el("button", { type: "button", class: "btn danger", text: "Delete Project" });
  const saveBtn = el("button", { type: "button", class: "btn rd-pill rd-pill-primary", text: "Save" });
  // The project's folder (PJ1, 2026-12-05; admins only, routes/project_routes.py): new chats in the project start
  // pinned to it. The field shows the folder as the server keeps it; Clear sends null.
  const folderInput = el("input", { class: "workspace-path-input project-folder-input", placeholder: "C:\Users\you\Projects\my-app", "aria-label": "Project folder", spellcheck: "false" });
  const folderClear = el("button", { type: "button", class: "btn project-folder-clear", text: "Clear", "aria-label": "Clear the project folder" });
  const folderError = el("p", { class: "project-folder-error", role: "alert", hidden: true });
  const folderRow = el("div", { class: "project-folder", hidden: true }, [
    el("label", { class: "muted", text: "Folder: new chats in this project start in it (optional)" }),
    el("div", { class: "project-folder-row" }, [folderInput, folderClear]), folderError]);
  let savedFolder = null;
  const folderFailure = error => {
    const code = Number(String(error?.message || "").split(":")[0]);
    if (code === 400) return "Kairos can't use that folder. Check that it exists on this computer and is a folder you can open.";
    if (code === 403) return "Only an admin of this Kairos can set a project folder.";
    if (code === 404) return "This project no longer exists.";
    return "The folder could not be saved. Try again.";
  };
  folderClear.onclick = () => { folderInput.value = ""; folderError.hidden = true; folderInput.focus(); };
  const dialog = openPanelDialog({ title: "Project", opener, className: "workspace-panel", initialFocus: nameInput,
    body: el("div", { class: "workspace-modal" }, [nameInput, instructionsInput, folderRow,
      el("div", { class: "muted", text: "Knowledge — Library documents every chat in this project can read on demand:" }), docsBody]),
    footer: el("div", {}, [deleteBtn, saveBtn]) });
  nameInput.value = project ? project.name : "";
  instructionsInput.value = project ? project.instructions : "";
  deleteBtn.style.display = project ? "" : "none";

  // Only an admin sees the folder: an existing project reads it (403 for anyone else), a new one asks the account.
  // Save and Delete work from the moment the dialog shows: a Save pressed while the Library documents and the folder
  // are still loading waits for them, so a quick click is never lost.
  const checks = {};
  let docsRead = true;   // a Library that did not answer: Save then leaves the linked documents as they are
  const loaded = Promise.all([api("/api/documents").catch(() => { docsRead = false; return []; }),
    project ? api(`/api/projects/${project.id}/folder`).catch(() => null) : Promise.resolve(accountIsAdmin ? { workspace_dir: null } : null)])
    .then(([allDocs, folder]) => {
      if (!dialog.panel.isConnected) return;
      if (folder) { savedFolder = folder.workspace_dir || null; folderInput.value = savedFolder || ""; folderRow.hidden = false; }
      if (!docsRead) docsBody.appendChild(el("div", { class: "workspace-empty", role: "status", text: "The Library could not load." }));
      else if (allDocs.length === 0) {
        docsBody.appendChild(el("div", { class: "workspace-empty", text: "No documents yet — add some in the Library tab." }));
      }
      for (const doc of allDocs) {
        const cb = el("input", { type: "checkbox" });
        cb.checked = !!(project && project.document_ids.includes(doc.id));
        checks[doc.id] = cb;
        docsBody.appendChild(el("label", { class: "workspace-row", style: "cursor:pointer;" }, [cb, el("span", { text: doc.title })]));
      }
    });

  let saving = false;
  saveBtn.onclick = async () => {
    const name = nameInput.value.trim();
    if (!name) { toast("Project name is required", "error"); return; }
    if (saving) return;
    saving = true;
    try { await save(name); } finally { saving = false; }
  };
  const save = async name => {
    await loaded;
    if (!dialog.panel.isConnected) return;
    const instructions = instructionsInput.value.trim();
    const saved = project
      ? await api(`/api/projects/${project.id}`, { method: "PATCH", body: JSON.stringify({ name, instructions }) })
      : await api("/api/projects", { method: "POST", body: JSON.stringify({ name, instructions }) });
    // The folder: saved only when it changed; a refused folder keeps the dialog open with a plain reason.
    const wantFolder = folderInput.value.trim() || null;
    if (!folderRow.hidden && wantFolder !== savedFolder) {
      try {
        const answer = await api(`/api/projects/${project?.id || saved.id}/folder`, { method: "PUT", body: JSON.stringify({ path: wantFolder }), toast: false });
        savedFolder = answer.workspace_dir || null; folderInput.value = savedFolder || "";
        folderError.hidden = true;
      } catch (error) {
        folderError.textContent = folderFailure(error); folderError.hidden = false; folderInput.focus();
        if (!project) project = saved;   // the project exists now: a second Save edits it
        return;
      }
    }

    // Reconcile document membership against whatever was checked — cheap
    // enough to just diff against the saved state rather than track dirty
    // checkboxes individually.
    const hadIds = project ? project.document_ids : [];
    const wantedIds = docsRead ? Object.entries(checks).filter(([, cb]) => cb.checked).map(([id]) => id) : hadIds;
    await Promise.all([
      ...wantedIds.filter((id) => !hadIds.includes(id)).map((id) => api(`/api/projects/${saved.id}/documents/${id}`, { method: "POST" })),
      ...hadIds.filter((id) => !wantedIds.includes(id)).map((id) => api(`/api/projects/${saved.id}/documents/${id}`, { method: "DELETE" })),
    ]);

    dialog.close();
    if (onSaved) { await onSaved(saved); return; }
    const sessionsList = document.getElementById("sessions-list");
    const messages = document.getElementById("chat-messages");
    if (sessionsList && messages) {
      if (wasNew) { activeProjectFilter = saved.id; } // land inside the project you just created, matching Claude/ChatGPT
      await refreshProjectPicker(sessionsList, messages);
      await refreshSessions(sessionsList, messages);
    }
  };

  deleteBtn.onclick = async () => {
    if (!project) return;
    const ok = await confirmDialog({
      title: "Delete this project?",
      message: `"${project.name}" will be deleted. Chats currently in it are not deleted — they just become unassigned.`,
      confirmLabel: "Delete project",
    });
    if (!ok) return;
    await api(`/api/projects/${project.id}`, { method: "DELETE" });
    dialog.close();
    activeProjectFilter = null;
    const sessionsList = document.getElementById("sessions-list");
    const messages = document.getElementById("chat-messages");
    if (sessionsList && messages) {
      await refreshProjectPicker(sessionsList, messages);
      await refreshSessions(sessionsList, messages);
    }
  };
}

// True while a view opened on a conversation is still going to it: refreshSessions then leaves the New chat screen alone.
let holdNewChatScreen = false;
// `allowRecent`: reuse a list fetched in the last 5 s (opening a chat right after the view mounted).
async function refreshSessions(sessionsList, messages, allowRecent = false) {
  const recent = allowRecent && sessionsList.chatSessions && Date.now() - (sessionsList.chatSessionsAt || 0) < 5000;
  const allSessions = recent ? sessionsList.chatSessions : await api("/api/sessions");
  if (!recent) sessionsList.chatSessionsAt = Date.now();
  setArtifactContext(activeSessionId, allSessions);
  if (!sessionsList.isConnected) return;
  closeConversationMenu();
  // Projects (David's ask 2026-09-12) — narrows the list to whatever
  // project is currently selected in the picker above; null (the default,
  // "All Chats") shows everything, unchanged from before this feature.
  const sessions = activeProjectFilter === null ? allSessions : allSessions.filter((s) => s.project_id === activeProjectFilter);
  sessionsList.chatSessions = allSessions;
  sessionsList.chatProject = activeProjectFilter;
  // The same chats, filter and folds as the list already shows: only the open chat's row changes (2026-12-11). A chat
  // opening refreshed the list two or three times, and each rebuild (and the Conversations look's redraw of every row
  // that followed it) made the browser work out up to 480 elements again in the middle of the switch.
  const entries = familyOrder(sessions);
  const listKey = JSON.stringify([activeProjectFilter, sessions, entries.map(entry => [entry.session.id, entry.level, !!entry.hidden, entry.childCount || 0, !!entry.hasNextSibling])]);
  if (listKey === sessionsList.chatListKey && !sessionsList.querySelector?.('.session-rename-input')) {
    for (const row of sessionsList.querySelectorAll?.('.session-item') || []) {
      const open = row.dataset.sessionId === activeSessionId;
      if (row.classList.contains('active') !== open) row.classList.toggle('active', open);
    }
    const open = sessions.find(session => session.id === activeSessionId);
    if (open && messages.isConnected) syncChatLayout(messages, open.title);
  } else {
  sessionsList.chatListKey = '';
  sessionsList.innerHTML = "";
  // Deliberately no early return on an empty list: the "no active session"
  // block at the bottom is what populates the model picker, and returning here
  // meant a brand-new install opened the models dropdown to nothing at all
  // (David, 2026-09-04). The loop below is simply a no-op when there are none.
  if (sessions.length === 0) {
    sessionsList.appendChild(el("div", { class: "empty-state", text: activeProjectFilter === null ? "No chats yet" : "No chats in this project yet" }));
  }
  // A chat a chat started sits under it, foldable (chatFamilyTree.js).
  for (const entry of entries) {
    const session = entry.session;
    const item = el("button", {
      type: "button",
      class: "session-item" + (session.id === activeSessionId ? " active" : ""),
      "data-session-id": session.id,
      "data-title": session.title,
      // Drag onto the right half of the chat to open it side by side.
      draggable: session.forge ? "false" : "true",
      ondragstart: (e) => { e.dataTransfer.setData(SESSION_MIME, session.id); e.dataTransfer.effectAllowed = "copy"; },
      onclick: () => openSession(session.id, sessionsList, messages),
      oncontextmenu: (e) => {
        e.preventDefault();
        showSessionMenu(e.clientX, e.clientY, session, item, sessionsList, messages);
      },
      onkeydown: (e) => {
        if (e.target !== item || !matchMedia('(min-width: 769px)').matches) return;
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault(); e.stopPropagation();
          showSessionMenu(undefined, undefined, session, item, sessionsList, messages);
        }
      },
    });
    if (session.starred) item.appendChild(el("span", { class: "star-mark", text: "★ " }));
    item.appendChild(document.createTextNode(session.title));
    if (session.forge) item.appendChild(el('small', { class: 'forge-chat-tag', text: 'Forge' }));
    item.title = session.title;
    if (entry.childCount) item.prepend(foldButton(entry, { inline: true }));
    sessionsList.appendChild(placeRow(item, entry));
    if (session.id === activeSessionId && messages.isConnected) syncChatLayout(messages, session.title);
  }
  sessionsList.chatListKey = listKey;
  }
  sessionsList.dispatchEvent(new Event('kairos:conversations'));
  // Every write after a wait re-checks that no chat has opened meanwhile and this view is still the page's
  // (2026-12-03): a chat opened during the model list's load used to lose its workspace pill to this late clear.
  if (!activeSessionId && messages.isConnected && !holdNewChatScreen) {
    renderWelcome(messages);
    await refreshModelPicker(null);
    if (!activeSessionId && messages.isConnected) syncWorkspacePill(null);
  }
}

// Right-click star/delete (David's ask, 2026-08-31) — a small floating menu
// appended to <body> rather than the session item itself, so it isn't
// clipped by the scrollable sidebar panel.
let openMenu = null;

function closeSessionMenu() {
  closeConversationMenu();
  if (openMenu) { openMenu.remove(); openMenu = null; }
  document.removeEventListener("click", closeSessionMenu);
}

function showSessionMenu(x, y, session, item, sessionsList, messages) {
  closeSessionMenu();
  const menu = el("div", { class: "glass context-menu", style: `left:${x}px;top:${y}px;` });

  const renameItem = el("div", {
    class: "context-menu-item",
    text: "Rename",
    onclick: () => {
      closeSessionMenu();
      startRename(item, session, sessionsList, messages);
    },
  });
  const starItem = el("div", {
    class: "context-menu-item",
    text: session.starred ? "☆ Unstar" : "★ Star",
    onclick: async () => {
      await api(`/api/sessions/${session.id}/star`, { method: "POST", body: JSON.stringify({ starred: !session.starred }) });
      closeSessionMenu();
      await refreshSessions(sessionsList, messages);
    },
  });
  const moveItem = el("div", {
    class: "context-menu-item",
    text: "Move to Project",
    onclick: async (e) => {
      e.stopPropagation();
      const allProjects = await api("/api/projects").catch(() => []);
      menu.innerHTML = "";
      menu.appendChild(el("div", {
        class: "context-menu-item",
        text: "No Project",
        onclick: async () => {
          closeSessionMenu();
          await api(`/api/sessions/${session.id}/project`, { method: "POST", body: JSON.stringify({ project_id: null }) });
          await refreshSessions(sessionsList, messages);
        },
      }));
      if (allProjects.length === 0) {
        menu.appendChild(el("div", { class: "context-menu-item", text: "(no projects yet)" }));
      }
      for (const project of allProjects) {
        menu.appendChild(el("div", {
          class: "context-menu-item" + (session.project_id === project.id ? " active" : ""),
          text: project.name,
          onclick: async () => {
            closeSessionMenu();
            await api(`/api/sessions/${session.id}/project`, { method: "POST", body: JSON.stringify({ project_id: project.id }) });
            await refreshSessions(sessionsList, messages);
          },
        }));
      }
    },
  });
  const deleteItem = el("div", {
    class: "context-menu-item danger",
    text: "Delete",
    onclick: async () => {
      closeSessionMenu();
      if (await deleteSession(session)) await refreshSessions(sessionsList, messages);
    },
  });

  const sideItem = !session.forge && canSplit() && session.id !== activeSessionId ? el("div", {
    class: "context-menu-item",
    text: "Open side by side",
    onclick: () => { closeSessionMenu(); openSideChat(session.id); },
  }) : null;
  if (matchMedia('(min-width: 769px)').matches) {
    const invoke = node => () => node.click();
    showConversationMenu({ row: item, session, x, y, open: () => openSession(session.id, sessionsList, messages), actions: [
      { label: 'Rename', icon: '\u270e', run: invoke(renameItem) },
      { label: session.starred ? 'Unstar' : 'Star', icon: '\u2606', run: invoke(starItem) },
      { label: 'Move to Project', icon: '\u25a1', run: async () => {
        const projects = await api('/api/projects').catch(() => []);
        if (!item.isConnected || !matchMedia('(min-width: 769px)').matches) return;
        showConversationMenu({ row: item, session, actions: [{ id: null, name: 'No Project' }, ...projects].map(project => ({
          label: project.name, icon: session.project_id === project.id ? '\u2713' : '\u25a1', run: async () => {
            await api(`/api/sessions/${session.id}/project`, { method: 'POST', body: JSON.stringify({ project_id: project.id }) });
            await refreshSessions(sessionsList, messages);
          },
        })) });
      } },
      ...(sideItem ? [{ label: 'Open side by side', icon: '\u25eb', run: invoke(sideItem) }] : []),
      ...(!session.forge && archiveIsOn() ? [{ label: 'Archive', svg: ARCHIVE_ICONS.archive, run: () => archiveChats([session]) }] : []),
      { label: 'Delete', icon: '\u00d7', danger: true, run: invoke(deleteItem) },
    ] });
    return;
  }
  menu.append(renameItem, starItem, moveItem, ...(sideItem ? [sideItem] : []), deleteItem);
  document.body.appendChild(menu);
  openMenu = menu;
  // Deferred so the click that opened the menu doesn't immediately close it.
  setTimeout(() => document.addEventListener("click", closeSessionMenu), 0);
}

// Shared by history rows and the phone actions capsule. Keep confirmation,
// stream ownership, side-chat cleanup and mutation feedback in one path.
export async function deleteSession(session) {
  // A chat that started other chats asks what happens to them first (chatFamilyDelete.js); null is Cancel.
  const family = await deleteFamilyChoice(session);
  if (family === null) return false;
  const ok = family ? true : await confirmDialog({
    title: "Delete this chat?",
    message: `"${session.title}" moves to Recently deleted. You can restore it there for 30 days, then it is gone for good.`,
    confirmLabel: "Delete chat",
  });
  if (!ok) return false;
  const trashed = await api(`/api/sessions/${session.id}${family ? `?children=${family}` : ''}`, { method: "DELETE" });
  if (sideChatSessionId() === session.id) closeSideChat();
  if (activeSessionId === session.id) {
    activeSessionId = null; activeTimeline?.reset();
    const messages = document.getElementById('chat-messages');
    if (messages) messages.innerHTML = '';
    // Its address no longer opens anything; only when this chat is the page on screen (a delete from the history
    // popout on Calendar leaves Calendar's address alone).
    if (messages?.isConnected && document.documentElement.dataset.view === 'chat') noteRoute('chat', {}, { replace: true });
  }
  const line = deletedLine(session.title, trashed);
  toast(line, "success");
  chatTrashChanged();   // Recently deleted, in every chat list that shows it, now has something in it
  return line;
}

export function startRename(item, session, sessionsList, messages, refresh = () => refreshSessions(sessionsList, messages)) {
  const input = el("input", { class: "session-rename-input", value: session.title, "aria-label": "Conversation title" });
  item.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    const newTitle = input.value.trim();
    if (newTitle && newTitle !== session.title) {
      await api(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ title: newTitle }) });
    }
    await refresh();
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    if (e.key === "Escape") { e.preventDefault(); done = true; refresh(); }
  });
  input.addEventListener("blur", commit);
  // Renaming shouldn't also open the chat underneath the input.
  input.addEventListener("click", (e) => e.stopPropagation());
}

// Where the person is when something begins that takes a moment. `still(chat)`: the same window tab, and that chat (null: the New chat
// screen) in this very page. The page alone does not say it: a tab of another chat puts that one in it.
function placeNow(messages) {
  const tab = activeTab(), here = () => !!messages?.isConnected && activeTab()?.id === tab?.id;
  return { tab, here, still: chat => here() && activeSessionId === chat };
}
// Makes the chat, and opens it where it was asked for. Another tab, chat or page chosen meanwhile stays: then the tab it was asked for in
// holds the new chat, and `activeSessionId` is not the one returned.
async function createSession({ preserveAttachments = false } = {}) {
  const page = document.getElementById("chat-messages"), at = placeNow(page), from = activeSessionId, startMode = newChatModeShown();
  const draftFiles = preserveAttachments ? stagedAttachments : [];
  const draftReferences = preserveAttachments && isPhoneShell() ? chatReferences?.getSelected() || [] : [];
  // A chat created while a project is selected joins it automatically
  // (David's ask 2026-09-12, matching Claude/ChatGPT's "new chat inside
  // this project" behavior), at creation, so it starts in the project's
  // folder when it has one (PJ1, 2026-12-05).
  const startIn = newChatProjectId();
  const session = await api("/api/sessions", { method: "POST", body: JSON.stringify(startIn ? { project_id: startIn } : {}) });
  newChatProject = undefined;
  // Home's mode (Full access unless changed there): the chat starts with it, through the pill's own route.
  if (startMode === 'auto') {
    await api(`/api/sessions/${session.id}/permission-mode`, { method: 'POST', body: JSON.stringify({ mode: 'auto' }) })
      .then(result => { session.permission_mode = result.mode; }).catch(() => {});
  }
  const inItsTab = () => { if (at.tab) readdressTab(at.tab.id, at.tab.route, formatRoute('chat', { sessionId: session.id }), { title: session.title }); return session; };
  if (page && !at.still(from)) return inItsTab();
  const carry = !activeSessionId;   // words typed before the chat existed go along with it
  activeSessionId = session.id;
  chatDraft?.open(session.id, { carry }); session.carried = carry;
  setArtifactContext(session.id);
  renderQueue();
  const sessionsList = document.getElementById("sessions-list");
  const messages = document.getElementById("chat-messages");
  // The chat exists either way; it is shown only if the Chat view is still on screen after the wait.
  if (!sessionsList || !messages) return session;
  await refreshSessions(sessionsList, messages);
  if (!at.still(session.id)) return inItsTab();
  if (preserveAttachments) stagedAttachments = [];
  await openSession(session.id, sessionsList, messages);
  if (!at.still(session.id)) return inItsTab();
  if (preserveAttachments && activeSessionId === session.id && messages.isConnected) {
    stagedAttachments = draftFiles;
    renderAttachStrip(document.getElementById('attach-strip'));
    draftReferences.forEach(reference => chatReferences?.add(reference));
  }
  return session;
}

// The call goes on while the person is elsewhere: the chat comes back where they were reading.
const keepPlace = messages => leaveReadingPlace(messages.dataset.sessionId, messages, liveChatCall()?.sessionId === messages.dataset.sessionId);

// A chat's saved messages, or an error when Kairos does not answer in time.
async function readSession(sessionId) {
  let giveUp = 0;
  try {
    return await Promise.race([api(`/api/sessions/${sessionId}`, { toast: false }),
      new Promise((_, reject) => { giveUp = setTimeout(() => reject(Object.assign(new Error('Kairos did not answer.'), { unanswered: true })), OPEN_GIVE_UP_MS); })]);
  } finally { clearTimeout(giveUp); }
}
const chatIsGone = error => /^40[0134]:|^410:/.test(error?.message || '');

// Another window tab was pressed (app.js tabFade): a chat still being read for the page that is left stops there. Its answer, however
// late, draws nothing, writes no address and goes nowhere.
let tabChanges = 0;
document.addEventListener('kairos:tab-change', () => { tabChanges += 1; });
async function openSession(sessionId, sessionsList, messages, { eager = EAGER_MESSAGES, late = false, keep = false } = {}) {
  // The chat on the screen, read again: it stays as it is, its live reply and its call with it, until the answer is there. No answer:
  // it goes on as it was, and that is said.
  let reading = null;
  const begun = tabChanges, stale = () => !messages.isConnected || activeSessionId !== sessionId || begun !== tabChanges;
  if (activeSessionId === sessionId && messages.dataset.sessionId === sessionId && messages.childElementCount && !isOpening()) {
    reading = readSession(sessionId);
    const error = await reading.then(() => null, failure => failure);
    if (stale()) return;
    if (error && !chatIsGone(error)) { toast('This chat could not be refreshed.', 'error'); return; }
  }
  // Kairos reads it again of itself (`arrived`): what the person picked for the next message meanwhile, and where they read, stay.
  keep &&= !!reading;
  const chosen = keep && chatReferences?.getSelected() || [];
  if (keep) { setFilesAside(sessionId); leaveReadingPlace(sessionId, messages, true); }
  const another = activeSessionId !== sessionId;   // not a chat just made from this very prompt, or this one read again
  if (another) { chatVisit += 1; setFilesAside(activeSessionId); openView?.leave(); }
  if (messages.dataset.sessionId !== sessionId) keepPlace(messages);
  activeTimeline?.reset();
  activeJump?.reset();
  closeMediaViewer();
  activeWebCapture?.();
  closeChatFiles();
  closeChatWorkspace();
  closeChatComputer();
  chatReferences?.clear(); chosen.forEach(ref => chatReferences?.add(ref));
  // Disposed on session switch, not carried across: the pane belongs to the
  // conversation it was opened from, and in the desktop app leaving it
  // running would keep a native view (and its scripts and audio) alive over
  // a chat that never asked for it.
  closeBrowser();
  activeUnsubscribers.forEach(unsub => unsub());
  activeUnsubscribers.length = 0;
  hideChatApproval();
  composerRefs?.fitHost?._cancelFit?.();   // the "too big" card belongs to the chat it was asked in
  activeSessionId = sessionId;
  chatCall?.letGo();   // the call of the chat before: the floating call has it now, not only once this chat has answered
  chatDraft?.open(sessionId);
  setArtifactContext(sessionId);
  mainOpened(sessionId);
  // A queue whose reply finished while this chat was not on screen waits
  // for Resume rather than sending on its own.
  if (queuedBySession.get(sessionId)?.length && chatStream.getInFlight(sessionId)?.status !== 'processing') pausedQueues.add(sessionId);
  renderQueue();
  const attachStrip = document.getElementById("attach-strip");
  if (another || keep) takeFiles(sessionId, attachStrip);
  else { clearStagedAttachments(); if (attachStrip) attachStrip.innerHTML = ""; }
  [...sessionsList.children].forEach((c) => c.classList.remove("active"));
  let session;
  const opening = () => { if (!reading && !stale()) showOpening(messages, sessionId); };
  // Built for a window tab: the page before stayed while this chat was awaited (app.js tabFade). Not here yet, it says so at once.
  late ||= document.documentElement.classList.contains('wt-fade-wait') && !warmValue(`/api/sessions/${sessionId}`);
  if (late) opening();
  const soon = late ? 0 : setTimeout(opening, OPEN_QUIET_MS);
  try { session = await (reading || readSession(sessionId)); }
  catch (error) {
    // A chat that is gone, or is another account's (an old address, Back to a deleted chat): Chats, with a note.
    if (stale()) return;
    // Anything else (no connection, a server in trouble, no answer) is said where the chat would be, and can be tried again.
    if (!chatIsGone(error)) {
      clearTimeout(soon);
      showOpening(messages, sessionId, { failed: error.unanswered ? 'This chat did not open: Kairos is not answering.' : 'This chat could not be opened.',
        again: () => { clearSharedReads(); openSession(sessionId, sessionsList, messages, { eager, late: true }); } });
      return;
    }
    holdComposer(false);
    activeSessionId = null; setArtifactContext(null);
    toast('That chat is gone or is not in this account.');
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', navHistory: 'replace' } }));
    return;
  } finally { clearTimeout(soon); }
  if (stale()) return;
  holdComposer(false);
  // Its own place for a Forge or bot chat; the address is replaced, not added to, so Back does not bounce here.
  if (session.forge) {
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'forgeSession', sessionId, navHistory: 'replace' } }));
    return;
  }
  // A bot's conversation (Kip's too) never opens here, whatever link reached it (David, 2026-11-03).
  if (session.bots_target) {
    activeSessionId = null; setArtifactContext(null);
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { ...session.bots_target, navHistory: 'replace' } }));
    return;
  }
  // The address is this chat's (router.js): a chat opened from the list, a new chat or a fork pushes it.
  noteRoute('chat', { sessionId }, { title: session.title || '' });
  syncPermissionMode(session.permission_mode);
  activeArchiveBar?.show({ ...session, id: sessionId });
  activeChatBot?.show({ ...session, id: sessionId });
  stopLazyBodies(); stopLazyBodies = () => {};
  messages.innerHTML = "";
  messages.dataset.sessionId = sessionId;
  chatCall?.attach();   // a call that is on in this chat takes the prompt bar again
  // A header change typed in words is one line; only the newest such line can still undo (2026-11-30).
  const answererLines = session.messages.filter(msg => msg.kind === 'answerer' && msg.answerer);
  const lastControl = session.messages.map(msg => msg.kind).lastIndexOf('text_control');
  // A finished call shows as its one card: its spoken lines are saved (the model reads them) but not listed.
  const endedCalls = new Set(openCallCard ? session.messages.filter(msg => msg.call_summary_id).map(msg => String(msg.call_summary_id)) : []);
  session.messages.forEach((msg, index) => {
    if (msg.call_line && (msg.work_result || endedCalls.has(String(msg.call_id)))) return;   // finished work shows as its own answer
    if (msg.kind === 'text_control' && msg.role === 'assistant') {
      const card = el('div', { class: 'msg assistant' });
      card.dataset.ts = String(msg.ts || Date.now() / 1000);
      messages.appendChild(textControlLine(card, { ...(msg.text_control || {}), line: msg.content }, sessionId, { live: index === lastControl }));
      return;
    }
    if (msg.kind === 'answerer' && msg.answerer && activeChatBot) { messages.appendChild(activeChatBot.line(msg, msg === answererLines.at(-1))); return; }
    if (msg.kind === 'stopped' && msg.display_only) { messages.appendChild(stoppedLine(msg)); return; }
    if (msg.call_summary_id && openCallCard) { messages.appendChild(openCallCard(msg)); return; }
    // A long chat that continued in a new one (2.4.0 field reports): the old chat's closing card, the new chat's summary card.
    if (msg.handed_off_to && msg.role === 'assistant') { messages.appendChild(handoffNote(msg)); return; }
    if (msg.handoff_summary && msg.role === 'assistant') {
      const row = el('div', { class: 'msg assistant chat-handoff-summary-row' }, [handoffSummary(msg)]);
      row.dataset.ts = String(msg.ts || Date.now() / 1000);
      messages.appendChild(row);
      return;
    }
    const drawn = eager === TAB_EAGER && cardAhead(session, index) || savedCard(sessionId, msg, index < session.messages.length - eager);
    if (msg.call_line && msg.call_id) drawn.dataset.callLine = String(msg.call_id);   // a call still on: its lines show
    if (index === activeChatBot?.waitingIndex()) drawn.dataset.cbWaiting = '';
    messages.appendChild(drawn);
  });
  cardsAhead = null;
  const kept = hasReadingPlace(sessionId);
  if (!kept) arriving(messages);   // a kept place is found by the messages' real heights
  stopLazyBodies = drawDeferredBodies(messages);
  activeUnsubscribers.push(stopLazyBodies);
  addRewindActions(messages, session);
  activeTimeline?.update(session);
  // Reattach to a turn still generating (David's ask 2026-09-12) — its
  // reply isn't in session.messages yet (the backend only persists it once
  // the full turn completes), so it renders as one extra live card on top
  // of the real history rather than something openSession would otherwise
  // know about.
  if (chatStream.getInFlight(sessionId)?.status === 'processing') {
    const current = chatStream.getInFlight(sessionId);
    if (current.prompt && !current.questionShown && !session.messages.some(message => message.role === 'user' &&
        message.content === current.prompt && message.ts >= current.startedAt - 1)) {
      messages.appendChild(liveMessageCard(current));
    }
    const replyCard = messageCard("assistant", "", undefined, 'complete', [], { answered_by: activeChatBot?.next(current) });
    replyCard.dataset.liveTurn = 'true';
    const replyBody = replyCard.querySelector(".msg-body");
    messages.appendChild(replyCard);
    activeUnsubscribers.push(attachToInFlight(sessionId, messages, replyCard, replyBody, null));
  }
  syncChatLayout(messages, session.title);
  const main = messages.closest('#chat-main');
  if (main) main.dataset.projectId = session.project_id || '';
  paintPromptProject(session.project_id || null);
  if (blurred.has(sessionId) && document.documentElement.classList.contains('wt-fade-wait')) activeBlur?.expect(blurred.get(sessionId));
  onceBuilt(messages, () => {
    if (activeSessionId !== sessionId || !messages.isConnected) return;
    if (!backToReadingPlace(sessionId, messages)) messages.scrollTop = messages.scrollHeight;
    if (!kept) activeUnsubscribers.push(followPictures(messages));
    activeBlur?.sync();   // the words that now run under the tabs dissolve there from their first frame
    if (activeBlur) blurred.set(sessionId, activeBlur.amount());
  }, { now: kept });   // a kept place is found from the messages round it, and once more in the next frame
  syncChatBusy(chatStream.getInFlight(sessionId)?.status === 'processing');   // Send or Stop is this chat's own at once, not with the model list
  // The model list is not this chat's answer: nothing here, nor a message that goes out next, waits for it.
  refreshModelPicker(session.model_endpoint_id, session.model_override ?? null, session.model_effort ?? null).catch(error => console.error('Model button', error));
  syncWorkspacePill(session.workspace_dir);
  // Read from the session record, so the meter is correct straight after a
  // page reload or a switch between chats — not only after a fresh turn.
  refreshContextMeter(sessionId);
  usageDetails?.refresh();
  await refreshSessions(sessionsList, messages, true);
  if (activeSessionId === sessionId && messages.isConnected) activeBackgroundTasks?.setSession(sessionId);
}

// Overlay's click-to-jump entry point (David's ask 2026-09-12) — app.js's
// switchTab("chat") has already run and rebuilt this view's DOM by the
// time floatingProgress.js calls this, so the ids below are guaranteed
// fresh, same assumption createSession() above already makes.
export function openSessionById(sessionId, options) {
  const sessionsList = document.getElementById("sessions-list");
  const messages = document.getElementById("chat-messages");
  if (sessionsList && messages) return openSession(sessionId, sessionsList, messages, options);
}

export async function acceptQuickEntryDraft(draft) {
  const refs = composerRefs;
  if (!refs?.input?.isConnected) throw new Error("Chat is still loading. Try again.");
  if (!draft.modelEndpointId) {
    const any = await api("/api/models/choices", { toast: false }).catch(() => null);
    if (any && !any.length) setupChatModel();       // nothing is connected: the guide opens in the main window
    throw new Error(any && !any.length ? "Connect a model first. The guide is open in Kairos." : "Choose a model before sending.");
  }
  if ((draft.text || "").trim().startsWith("/")) {
    throw new Error("Send slash commands from the main chat composer.");
  }
  try {
    // Quick Entry starts a fresh chat. createSession opens it and clears the
    // composer, so populate the draft only after the new chat is ready.
    const made = await createSession();
    if (made.id !== activeSessionId) throw new Error("Another chat was opened meanwhile. Send it again.");
    await api(`/api/sessions/${made.id}/model`, {
      method: "POST", body: JSON.stringify({ model_endpoint_id: draft.modelEndpointId }),
    });
    await refreshModelPicker(draft.modelEndpointId);
    refs.input.value = draft.text || "";
    refs.input.dispatchEvent(new Event("input"));
    if (draft.image && !await stageFiles([screenshotFile(draft.image)], refs.attachStrip)) {
      throw new Error("The screenshot couldn't be attached.");
    }
    await sendMessage(refs.messages, refs.input, refs.sendBtn, refs.attachStrip);
    if (refs.input.value.trim() || stagedAttachments.length) {
      throw new Error("The message stayed in the composer. Check its attachment and model, then send it there.");
    }
  } catch (error) {
    refs.input.focus();
    throw error;
  }
}

// What is still to be sent of what a box holds, once `sent` has gone: what was written after it, or all of it when the words are others.
function stillUnsent(held, sent) {
  const now = held.trim();
  return now.startsWith(sent) ? now.slice(sent.length).trimStart() : now;
}
// What went out is nowhere left to be sent again: not in the box, nor kept with the chat, or the New chat screen, it was written in.
function forgetUnsent(chats, words, fileIds) {
  const rest = files => files.filter(item => { const gone = fileIds.includes(item.id); if (gone && item.preview) URL.revokeObjectURL(item.preview); return !gone; });
  for (const chat of chats) {
    const mine = activeSessionId === chat, box = mine && composerRefs?.input?.isConnected ? composerRefs : null;
    if (box && words && box.input.value.trim().startsWith(words)) { box.input.value = stillUnsent(box.input.value, words); box.input.style.height = 'auto'; resetDraft(); chatDraft?.sent(); box.input.dispatchEvent(new Event('input')); }
    if (!box && words && readChatDraft(chat).trim().startsWith(words)) writeChatDraft(chat, stillUnsent(readChatDraft(chat), words));
    if (mine) stagedAttachments = rest(stagedAttachments);   // also on a page that has left the chat: they are set aside when the next chat is drawn
    if (box) renderAttachStrip(box.attachStrip);
    const files = rest(filesKept.get(chat) || []);
    if (files.length) filesKept.set(chat, files); else filesKept.delete(chat);
  }
}
// A message that did not go, back to the chat it was for, before what may have been written there meanwhile: in its box when that chat is
// open, else as its draft.
const notSent = reason => `Your message was not sent. ${reason.replace(/([^.!?])$/, '$1.')} It waits in its chat as a draft.`;
function giveBack(chat, { draft, files: sent }, said) {
  const files = sent.map(item => item.file ? { ...item, preview: URL.createObjectURL(item.file) } : item);   // the one it had was let go when it was sent
  const box = activeSessionId === chat && composerRefs?.input?.isConnected ? composerRefs : null;
  const words = [draft, box ? box.input.value : readChatDraft(chat)].filter(part => part.trim()).join('\n\n');
  if (box) { box.input.value = words; box.input.dispatchEvent(new Event('input')); stagedAttachments = [...files, ...stagedAttachments]; renderAttachStrip(box.attachStrip); }
  else { writeChatDraft(chat, words); if (files.length) filesKept.set(chat, [...files, ...(filesKept.get(chat) || [])]); }
  toast(said, 'error');
}
// On its way is not arrived: a turn that was started may still be refused. Never sent a second time from here.
async function arrived(chat, entry, { draft, files }) {
  await entry.startPromise;
  if (entry.taken) return true;
  if (entry.refused) { giveBack(chat, { draft, files }, notSent(entry.error || 'Kairos refused it.')); return false; }
  // No answer, or not Kairos's own: it may have been taken all the same, also a moment later. Kairos is asked by the request's number, not by
  // the words or the time (the same words may have been sent before, and two clocks differ). Never "not sent" without its own word.
  for (const after of [0, 1500, 2500]) {
    await new Promise(done => setTimeout(done, after));
    const said = await Promise.race([api(`/api/chat/live/taken?${new URLSearchParams({ session_id: chat, request_id: entry.requestId })}`, { toast: false }).catch(() => null), new Promise(done => setTimeout(done, 4000))]);
    if (!said?.taken) continue;
    if (chat === activeSessionId && composerRefs?.messages?.isConnected) { await chatStream.sync().catch(() => {}); await openSessionById(chat, { keep: true }); }   // its question and its running reply, in place of the failed card
    return true;
  }
  giveBack(chat, { draft, files }, 'Kairos did not answer, so it is not known whether your message arrived. It waits in its chat as a draft: look there before you send it again.');
  return false;
}
// Another tab, chat or page was chosen between Send and the message going out: it goes to its own chat all the same, and nothing of it
// touches the page the person is on. What cannot go waits in that chat as a draft, and that is said.
async function sendBehind(chat, at, { fromHome, draft, text, references, files, answerBy, modelKey, asked = false, checked = false }) {
  const attachmentIds = files.map(item => item.id);
  let why = '', entry = null;
  try {
    if (!asked && await askFit(chat, draft, references, files.filter(item => item.file).length)) why = 'It is too long for the space left.';
    if (!why && files.length && !checked) await api("/api/chat/validate-attachments", { method: "POST", body: JSON.stringify({ session_id: chat, attachment_ids: attachmentIds,
      ...chatStream.answerFields({ answerBy, modelKey }) }) });
  } catch (error) { why = error.message.replace(/^\d+: /, ""); }
  if (!why) {
    try {
      const title = document.querySelector(`.session-item[data-session-id="${chat}"]`)?.dataset.title || "Chat";
      entry = chatStream.startTurn(chat, title, text, attachmentIds, references, { answerBy, modelKey });
    } catch (error) { why = error.message; }
  }
  forgetUnsent(fromHome ? [null, chat] : [chat], draft, attachmentIds);
  if (why) giveBack(chat, { draft, files }, notSent(why));
  // Back on the tab it was sent from, on a New chat screen drawn anew meanwhile: the chat opens there.
  const now = activeTab();
  if (at.tab && now?.id === at.tab.id && now.route === at.tab.route && !activeSessionId && composerRefs?.messages?.isConnected && at.tab.route === '/')
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId: chat, navHistory: 'replace' } }));
  return entry ? arrived(chat, entry, { draft, files }) : false;
}

// True once the message has gone, or waits in the queue behind the running reply. Anything else: it was refused (a notice or
// a card says why) and is still in the box.
async function sendMessage(messages, input, sendBtn, attachStrip, { part = false, modelKey = null } = {}) {
  if (sendBtn.disabled) return;
  composerRefs?.fitHost?._cancelFit?.();   // Send again while the "too big" card shows: it is asked about anew
  // Dictating: stop listening first; the box is sent as it is and nothing more is written into it.
  input._stopDictation?.();
  const draft = input.value.trim();
  const references = chatReferences?.getSelected() || [];
  const text = withReferenceLines(draft, references);
  if (chatStream.getInFlight(activeSessionId)?.status === 'processing') {
    // This chat's approval card is on screen: "yes" or "no" answers that card, naming it; anything else runs
    // nothing and stays in the box (2026-11-30, security review H2). Enter here never presses a card button.
    // Only a draft begun while this same card showed may answer it (re-review R-H1); any other draft waits in the
    // box, neither answered nor queued, and the person decides: the buttons, or typing the answer again.
    const waiting = chatStream.getInFlight(activeSessionId).permission;
    const shown = visiblePermission();
    const cardNow = waiting && waiting.kind !== 'question' && shown && shown.sessionId === activeSessionId && shown.id === waiting.id ? shown.id : null;
    if (cardNow && (text || stagedAttachments.length) && draftCard !== cardNow) { toast(HOLD_LINE, 'error'); return; }
    if (cardNow && draft && !references.length && !stagedAttachments.length && !draft.startsWith('/')) {
      const result = await answerApprovalInWords(activeSessionId, draft, cardNow);
      if (result.done) { if (input.value.trim() === draft) { input.value = ''; input.style.height = 'auto'; input.dispatchEvent(new Event('input')); } }
      else toast(result.line, 'error');
      return !!result.done;
    }
    // A reply is still running: queue it (see queuedBySession).
    if (!text) return;
    if (draft.startsWith('/')) { toast('Slash commands run once the reply finishes', 'error'); return; }
    if (stagedAttachments.length) { toast('Attachments send once the reply finishes', 'error'); return; }
    if (!queuedBySession.has(activeSessionId)) queuedBySession.set(activeSessionId, []);
    queuedBySession.get(activeSessionId).push({ text: draft, references });
    input.value = '';
    resetDraft(); chatDraft?.sent();
    chatReferences?.clear();
    input.style.height = 'auto';
    renderQueue();
    return true;
  }
  if (!text && stagedAttachments.length === 0) return;
  // The bot that answers here cannot now (off, archived, no model, or a message already waits): nothing is sent, and the
  // bar over the prompt says why with what to press (chatBot.js).
  if (!draft.startsWith('/') && activeChatBot?.blocked()) return;

  if (draft.startsWith("/") && !references.length) {
    if (stagedAttachments.length) {
      toast("Send the slash command separately from attachments", "error");
      return;
    }
    input.value = "";
    resetDraft(); chatDraft?.sent();
    input.style.height = "auto";
    chatReferences?.hide();
    activeCommandActions?.hideSuggestions();
    input.focus();
    messages.appendChild(entering(messageCard("user", text)));
    syncChatLayout(messages);
    const sessionsList = document.getElementById("sessions-list"), at = placeNow(messages), asked = activeSessionId;
    const { output } = await runSlashCommand(text, {
      ...activeCommandActions,
      sessionId: () => activeSessionId,
      createSession,
      refreshSessions: () => refreshSessions(sessionsList, messages),
      deleteChat: async id => deleteSession(await api(`/api/sessions/${encodeURIComponent(id)}`)),
      onCurrentSessionDeleted: () => { activeSessionId = null; activeTimeline?.reset(); messages.innerHTML = ""; chatTrashChanged(); },
      onWorkspaceCleared: () => syncWorkspacePill(null),
    });
    // Another tab was pressed meanwhile: the command and its answer are kept with the chat they were asked in.
    const page = at.here(), landed = page ? activeSessionId : asked;
    if (page) messages.appendChild(entering(messageCard("assistant", output)));
    if (page) syncChatLayout(messages);
    if (page) messages.scrollTop = messages.scrollHeight;
    // Persist so the command + its reply survive leaving and reopening this
    // chat — real bug found live: they were only ever appended to the DOM,
    // never saved, so they vanished on reopen. activeSessionId may have
    // changed by now (e.g. /new), which is correct: log into whichever
    // session the command actually landed in.
    if (landed) {
      await api(`/api/sessions/${landed}/messages`, { method: "POST", body: JSON.stringify({ role: "user", content: text }) });
      await api(`/api/sessions/${landed}/messages`, { method: "POST", body: JSON.stringify({ role: "assistant", content: output }) });
      if (page) await refreshSessions(sessionsList, messages);
    }
    return true;
  }

  // Lazy session creation opens a fresh session and clears staged UI files.
  // Capture IDs first so the first message keeps its attachments.
  const attachmentIds = stagedAttachments.map((a) => a.id);
  const at = placeNow(messages), files = stagedAttachments, answerBy = activeChatBot?.answerBy();
  let chat = activeSessionId;
  let fromHome = false;   // the words still stand in the New chat draft: only then is that one touched
  const behind = known => sendBehind(chat, at, { fromHome, draft, text, references, files, answerBy, modelKey, asked: part, ...known });
  if (!chat) {
    sendBtn.disabled = true;
    try { const made = await createSession({ preserveAttachments: true }); chat = made.id; fromHome = !made.carried; }
    catch (error) { sendBtn.disabled = false; toast(`Couldn't start chat: ${error.message}`, 'error'); return; }
    sendBtn.disabled = false;
    if (!at.still(chat)) return behind();
  }
  // A message too big for what is left of the chat is asked about first (chatFitCard.js; host feature fit_offer). A part of one
  // that was split is not asked about again.
  if (!part && composerRefs?.fitHost) {
    const host = composerRefs.fitHost;
    sendBtn.disabled = true;
    const big = await askFit(chat, draft, references, stagedAttachments.filter(item => item.file).length);
    sendBtn.disabled = false;
    if (!at.still(chat) && !big) return behind({ asked: true });
    if (!at.still(chat)) return behind();
    if (big) {
      const chosen = await fitCard(host, big, Object.fromEntries(references.map(ref => [ref.id, ref.label])));
      if (!chosen || !at.still(chat)) return;
      if (chosen.how === 'references') {
        const still = chatReferences?.getSelected() || [];
        chatReferences?.clear();
        still.filter(ref => !ref.id || chosen.keep.includes(ref.id)).forEach(ref => chatReferences?.add(ref));
        return sendMessage(messages, input, sendBtn, attachStrip, { part: true, modelKey });
      }
      if (chosen.how === 'parts') {
        const total = big.parts.length, waiting = queuedBySession.get(chat) || [];
        // The later parts wait in the queue in order, ahead of anything queued before them; each goes when the last reply is done.
        queuedBySession.set(chat, [...big.parts.slice(1).map((words, i) => ({ text: partText(words, i + 2, total), references: [], part: true })), ...waiting]);
        renderQueue();
        input.value = partText(big.parts[0], 1, total);
      }
      return sendMessage(messages, input, sendBtn, attachStrip, { part: true, modelKey });
    }
  }
  if (stagedAttachments.length) {
    try {
      await api("/api/chat/validate-attachments", {
        method: "POST", body: JSON.stringify({ session_id: chat, attachment_ids: attachmentIds,
          ...chatStream.answerFields({ answerBy, modelKey }) }),
      });
    } catch (error) {
      toast(error.message.replace(/^\d+: /, ""), "error");
      return;
    }
    if (!at.still(chat)) return behind({ asked: true, checked: true });
  }
  let imageSources;
  const sentAttachments = stagedAttachments.map(({ id, filename, url }) => ({ id, filename, url }));
  const sentImageIds = stagedAttachments.filter(item => item.file).map(item => item.id);
  try {
    imageSources = await Promise.all(stagedAttachments.filter(item => item.file).map(item => imageDataUrl(item.file)));
  } catch (error) {
    toast(`Couldn't preview the attached image: ${error.message}`, "error");
    return;
  }
  if (!at.still(chat)) return behind({ asked: true, checked: true });
  clearStagedAttachments();
  renderAttachStrip(attachStrip);

  input.value = stillUnsent(input.value, draft);
  resetDraft(); chatDraft?.sent();
  chatReferences?.clear();
  input.style.height = "auto";
  if (input.value) input.dispatchEvent(new Event('input'));   // written on while this was being sent: it waits, in the box and as the draft
  const entry = beginTurn(messages, sendBtn, { text, attachmentIds, references, imageSources, sentAttachments, sentImageIds, modelKey });
  arrived(chat, entry, { draft, files });
  input.focus();
  return true;
}

// The question and its reply's empty card in the chat, and the turn itself. Returns the turn's shared state (chatStream.js).
function beginTurn(messages, sendBtn, { text, attachmentIds = [], references = [], imageSources = [], sentAttachments = [], sentImageIds = [], modelKey = null, replaceFrom = null }) {
  messages.appendChild(entering(messageCard("user", text || (imageSources.length ? "" : "(attachment)"),
    undefined, "complete", imageSources, { references, attachments: sentAttachments, image_attachment_ids: sentImageIds })));
  const replyCard = entering(messageCard("assistant", "", undefined, 'complete', [], { answered_by: activeChatBot?.next() }));
  const answerBy = activeChatBot?.take();   // "kairos": this one message, given to Kairos
  replyCard.dataset.liveTurn = 'true';
  const replyBody = replyCard.querySelector(".msg-body");
  messages.appendChild(replyCard);
  syncChatLayout(messages);
  messages.scrollTop = messages.scrollHeight;

  // The actual request now lives in chatStream.js, one level above this
  // view (David's ask 2026-09-12 — see its module docstring): it survives
  // switching tabs away from Chat entirely, and the floating overlay
  // (floatingProgress.js) picks it up independently of whatever's on
  // screen here. attachToInFlight just wires this specific card's DOM up
  // to that shared state — same rendering whether a turn was just started
  // or is being reattached to on reopen.
  const sessionItem = document.querySelector(`.session-item[data-session-id="${activeSessionId}"]`);
  const sessionTitle = sessionItem?.dataset.title || "Chat";
  const entry = chatStream.startTurn(activeSessionId, sessionTitle, text, attachmentIds, references, { answerBy, modelKey, replaceFrom });
  activeUnsubscribers.push(attachToInFlight(activeSessionId, messages, replyCard, replyBody, sendBtn));
  return entry;
}
