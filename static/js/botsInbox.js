// The Bots Inbox (Agents 3.0 Phase 1, unit U5): everything waiting on the person.
// A list, and a reading view for one item with the actions the server says are valid.
// Mounted by botsAttentionHost.js.
//
// 2026-11-24 redesign: every row carries the sending bot's own face and name, a quiet kind mark, the
// subject, a one-line preview, a relative time and an unread or needs-you dot. The list is filtered by
// status (Needs you / All / Done), by bot (a row of faces) and by kind, and is grouped by day (Today,
// Yesterday, Earlier): the bot filter already answers "by bot", and a day group answers "what is new".
// The reading view is the same face and name, a readable body, clear question fields and real buttons.
//
// Read and Done are personal filing: they never answer or approve anything. A
// reply, an approval or a permission answer goes to the real question, review or
// permission service; when that is stale or fails, the item stays open and the
// reason shows here.
import { icon } from './botsIcons.js';
import { Segmented } from './botsUi.js';
import { wholeStep } from './botsWholeStep.js';
import { agentAvatar } from './agentAvatar.js';
import { defaultMascot, mascotUrl } from './mascot.js';
import { mountHold } from './botsModelChoice.js';
import { getDraft, setDraftField, clearDraft, pruneDrafts } from './questionDraft.js';
import {
  BASE, INBOX_SCOPES, ACTION_LABELS, bucketCounts, rowsFor, groupRows, dayGroup, formatAge, kindLabel, kindIcon, hasAction, buildAnswers, h, errorText,
} from './botsAttentionHost.js';

// A bot's face, drawn from its saved look through the one mascot drawing (agentAvatar.js), in a box of its own size.
// A bot the client could not list still gets a face from its id (the same seeded look the rail would draw).
function faceBox(bots, sender, size) {
  const known = bots.get(sender?.id);
  const box = h('span', { class: 'bots-attn-face', 'aria-hidden': 'true', 'data-bot': sender?.id || '' });
  box.style.width = `${size}px`; box.style.height = `${size}px`;
  try {
    if (known) box.append(agentAvatar(known, size));
    else {
      // A bot the client could not list: its seeded look, drawn directly, so no lookless record is written into the shared
      // mascot registry (agentAvatar remembers every bot it draws, and the rail reads that).
      const spec = defaultMascot(sender?.id);
      const holder = h('span', { class: 'agent-avatar agent-dot-avatar agent-mascot', 'aria-hidden': 'true' }, [h('img', { src: mascotUrl(spec, 'idle'), alt: '' })]);
      holder.style.width = `${size}px`; holder.style.height = `${size}px`; holder.dataset.avatarSpec = JSON.stringify(spec); holder.dataset.pose = 'idle';
      box.append(holder);
    }
  }
  catch { box.append(h('span', { class: 'bots-attn-face-letter', text: String(sender?.name || 'B').slice(0, 1).toUpperCase() })); }
  return box;
}
const kindChip = kind => h('span', { class: 'bots-attn-kind', 'data-kind': kind }, [icon(kindIcon(kind), { size: 12 }), h('span', { text: kindLabel(kind) })]);

export async function mount(root, ctx) {
  const view = { rows: [], counts: { 'needs-you': 0, news: 0, done: 0 }, scope: 'needs-you', query: '', botId: ctx.args?.agentId || '', kind: '',
    openId: '', busy: false, error: '', loaded: false, failed: false, focusId: '', arrive: false, unreadReports: 0 };
  const missed = new Set();   // senders /api/agents did not list (asked about once, not every poll)
  const bots = new Map();   // id -> the bot, for its face (the same /api/agents the rail reads)
  let disposed = false;
  let listNode = null;      // the list on screen, so a poll updates it in place instead of rebuilding under the pointer
  const rowNodes = new Map();
  const list = h('div', { class: 'bots-attn-scroll' });
  root.replaceChildren(list);

  async function load() {
    try {
      const data = await ctx.get(`${BASE}/inbox`);
      if (disposed) return;
      // The bot list is read once, and again only when a sender is not in it (a bot made since), never on every poll.
      const unknown = (data.rows || []).some(row => row.sender?.id && !bots.has(row.sender.id) && !missed.has(row.sender.id));
      if (!bots.size || unknown) {
        const agents = await ctx.get('/api/agents').catch(() => null);
        if (disposed) return;
        if (Array.isArray(agents)) { bots.clear(); for (const bot of agents) if (bot?.id) bots.set(bot.id, bot); }
        for (const row of data.rows || []) if (row.sender?.id && !bots.has(row.sender.id)) missed.add(row.sender.id);
      }
      view.unreadReports = Number.isFinite(data.unread_reports) ? data.unread_reports
        : (data.rows || []).filter(row => row.kind === 'report' && row.status === 'open' && !row.read && !row.done).length;
      const before = current()?.revision;
      view.rows = data.rows || [];
      // Drafts belong to questions still waiting; answered or expired elsewhere, they go.
      pruneDrafts(view.rows.filter(r => r.status === 'open').map(r => r.id));
      view.counts = bucketCounts(view.rows); view.loaded = true; view.failed = false;
      ctx.setCounts({ inbox: data.count || 0 });
      // A poll that finds the open item unchanged must not rebuild it under a half-typed reply.
      if (view.openId && before && current()?.revision === before) return;
    } catch (error) {
      if (disposed) return;
      view.failed = true; view.error = errorText(error);
    }
    draw();
  }

  const current = () => view.rows.find(row => row.id === view.openId) || null;

  function draw() {
    if (disposed) return;
    const reading = view.openId ? current() : null;
    // The item left the inbox (answered elsewhere, expired): say so on the list.
    if (view.openId && !reading) { view.openId = ''; view.error = 'That item is no longer in your inbox.'; }
    if (reading) { listNode = null; rowNodes.clear(); list.replaceChildren(readingView(reading)); return; }
    if (listNode) listNode.update();
    else { listNode = listView(); list.replaceChildren(listNode); }
    // Back from a reading view: focus returns to the row that was open (or the first row if it left the list).
    if (view.focusId) {
      (rowNodes.get(view.focusId) || rowNodes.values().next().value || listNode?.fallbackFocus?.())?.focus?.();
      view.focusId = '';
    }
  }

  // -- list --------------------------------------------------------------------
  function listView() {
    const scopeOptions = () => INBOX_SCOPES.map(scope => ({ value: scope.value,
      label: scope.value === 'needs-you' ? (view.counts['needs-you'] ? `${scope.label} ${view.counts['needs-you']}` : scope.label)
        // New reports are not waiting on you, so they sit under All; its count says how many are unread.
        : scope.value === 'all' && view.unreadReports ? `${scope.label} ${view.unreadReports}` : scope.label }));
    const tabs = Segmented({ label: 'Inbox sections', value: view.scope, options: scopeOptions(), onChange: value => { view.scope = value; fill(); } });
    tabs.classList.add('bots-attn-tabs');
    const faces = h('div', { class: 'bots-attn-bots', role: 'group', 'aria-label': 'Filter by bot' });
    const kinds = h('select', { class: 'bots-attn-kinds', 'aria-label': 'Filter by kind' });
    const search = h('input', { type: 'search', class: 'bots-attn-search', placeholder: 'Search the inbox', 'aria-label': 'Search the inbox', value: view.query });
    const results = h('div', { class: 'bots-attn-rows' });
    const errorNote = h('p', { class: 'bots-attn-note error', role: 'alert' });
    const tools = h('div', { class: 'bots-attn-tools' }, [tabs, faces, h('div', { class: 'bots-attn-find' }, [search, kinds])]);
    const node = h('div', { class: 'bots-attn-list' }, [errorNote, tools, results]);

    // The bots with something in the inbox, as a row of faces; shown only when there is a choice to make (or one is chosen).
    let facesKey = '';
    const paintFaces = () => { for (const button of faces.children) button.setAttribute('aria-pressed', (button.getAttribute('data-bot') || '') === view.botId ? 'true' : 'false'); };
    const syncFaces = () => {
      const seen = new Map();
      for (const row of view.rows) if (row.sender?.id && !seen.has(row.sender.id)) seen.set(row.sender.id, row.sender);
      if (view.botId && !seen.has(view.botId)) seen.set(view.botId, { id: view.botId, name: bots.get(view.botId)?.name || 'This bot' });
      const senders = [...seen.values()];
      faces.hidden = senders.length < 2 && !view.botId;
      // Only a change in who has mail rebuilds the row; choosing a bot just flips the pressed marks, so focus stays on the button.
      const key = senders.map(sender => sender.id).join(',');
      if (key === facesKey) { paintFaces(); return; }
      facesKey = key;
      const all = h('button', { type: 'button', class: 'bots-attn-bot all', 'aria-pressed': 'false', 'aria-label': 'Every bot', title: 'Every bot', 'data-bot': '' }, [h('span', { text: 'Every bot' })]);
      all.addEventListener('click', () => { view.botId = ''; paintFaces(); fill(); });
      faces.replaceChildren(all, ...senders.map(sender => {
        const button = h('button', { type: 'button', class: 'bots-attn-bot', 'aria-pressed': view.botId === sender.id ? 'true' : 'false',
          'aria-label': sender.name || 'A bot', title: sender.name || 'A bot', 'data-bot': sender.id }, [faceBox(bots, sender, 28)]);
        // Choosing the chosen bot again clears the filter.
        button.addEventListener('click', () => { view.botId = view.botId === sender.id ? '' : sender.id; paintFaces(); fill(); });
        return button;
      }));
      paintFaces();
    };

    let kindsKey = '';
    const syncKinds = () => {
      const present = [...new Set(view.rows.map(row => row.kind))];
      if (view.kind && !present.includes(view.kind)) view.kind = '';
      const key = present.join(',');
      if (key !== kindsKey) {
        kindsKey = key;
        kinds.replaceChildren(h('option', { value: '', text: 'All kinds' }), ...present.map(kind => h('option', { value: kind, text: kindLabel(kind) })));
      }
      kinds.value = view.kind;
      kinds.hidden = present.length < 2;
    };

    let lastSig = '';
    function fill() {
      const rows = rowsFor(view.rows, { bucket: view.scope, query: view.query, botId: view.botId, kind: view.kind });
      const sig = JSON.stringify([view.failed, view.loaded, view.scope, view.query, view.botId, view.kind,
        rows.map(row => [row.id, row.read, row.status, row.bucket, row.subject, row.snippet, row.runs, formatAge(row.at), dayGroup(row.at)])]);
      if (sig === lastSig) return;
      lastSig = sig;
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const keep = active && results.contains?.(active) ? active.dataset?.id : '';
      rowNodes.clear();
      if (view.failed) results.replaceChildren(h('p', { class: 'bots-attn-note error', role: 'alert', text: 'The inbox could not load.' }));
      else if (!rows.length) results.replaceChildren(emptyState());
      else results.replaceChildren(...groupRows(rows).map(group => h('section', { class: 'bots-attn-day', 'aria-label': group.label }, [
        h('h3', { class: 'bots-caps bots-attn-day-label', text: group.label }),
        h('div', { class: 'bots-attn-day-rows', role: 'list' }, group.rows.map(rowButton))])));
      if (keep) rowNodes.get(keep)?.focus?.();
    }

    search.addEventListener('input', () => { view.query = search.value; fill(); });
    kinds.addEventListener('change', () => { view.kind = kinds.value; fill(); });
    node.update = () => {
      errorNote.textContent = view.error || '';
      errorNote.hidden = !view.error;
      // The Needs you tab carries its count; the other two are plain.
      [...tabs.children].forEach((button, index) => { button.textContent = scopeOptions()[index].label; });
      if (search.value !== view.query) search.value = view.query;
      syncFaces(); syncKinds(); fill();
    };
    // Where focus goes when the control that had it is gone (Clear filters, or the last row answered): the chosen tab.
    node.fallbackFocus = () => [...tabs.children].find(button => button.getAttribute('aria-checked') === 'true');
    node.update();
    return node;
  }

  // A clear empty state: what is empty, and what to do about it.
  function emptyState() {
    const filtered = view.query || view.botId || view.kind;
    const [glyph, title, hint] = !view.loaded ? ['clock', 'Loading…', '']
      : filtered ? ['search', 'Nothing matches', 'Try another bot, kind or search.']
      : view.scope === 'needs-you' ? ['check', 'You are all caught up', 'Nothing is waiting on you.']
      : view.scope === 'done' ? ['archive', 'Nothing done yet', 'Nothing is done yet.']
      : ['message-square', 'Your inbox is empty', 'When a bot needs you or has news, it shows up here.'];
    const clear = filtered && view.loaded ? h('button', { type: 'button', class: 'bots-btn', 'data-action': 'clear-filters', text: 'Clear filters' }) : null;
    clear?.addEventListener('click', () => { view.query = ''; view.botId = ''; view.kind = ''; listNode?.update(); listNode?.fallbackFocus?.()?.focus?.(); });
    return h('div', { class: 'bots-attn-empty', role: 'status' }, [h('span', { class: 'bots-attn-empty-icon', 'aria-hidden': 'true' }, [icon(glyph, { size: 22 })]),
      h('p', { class: 'bots-attn-empty-title', text: title }), hint ? h('p', { class: 'bots-attn-note', text: hint }) : null, clear]);
  }

  function rowButton(row) {
    const needs = row.bucket === 'needs-you' && row.status === 'open';
    const name = row.sender?.name || 'A bot';
    const button = h('button', { type: 'button', class: `bots-attn-row${row.read ? '' : ' unread'}${needs ? ' needs' : ''}`, role: 'listitem', 'data-id': row.id, 'data-kind': row.kind, 'data-bot': row.sender?.id || '' }, [
      h('span', { class: 'bots-attn-dot', 'aria-hidden': 'true' }),
      faceBox(bots, row.sender, 40),
      h('span', { class: 'bots-attn-row-main' }, [
        h('span', { class: 'bots-attn-row-top' }, [
          h('span', { class: 'bots-attn-sender', text: name }),
          kindChip(row.kind),
          h('span', { class: 'bots-attn-age', text: `${formatAge(row.at)}${row.runs ? ` · ${row.runs} runs` : ''}` }),
        ]),
        h('span', { class: 'bots-attn-subject', text: row.subject }),
        row.snippet ? h('span', { class: 'bots-attn-snippet', text: row.snippet }) : null,
      ]),
    ]);
    button.setAttribute('aria-label', `${row.read ? '' : 'Unread. '}${needs ? 'Needs you. ' : ''}${name}, ${kindLabel(row.kind)}: ${row.subject}`);
    button.addEventListener('click', () => openItem(row));
    rowNodes.set(row.id, button);
    return button;
  }

  async function openItem(row) {
    view.openId = row.id; view.error = ''; view.arrive = true;
    draw();
    // A report has nothing to answer: opening it reads it and files it done, so it leaves Home, the sidebar pill
    // and the bot's counts (the server closes its source item too). Everything else is only marked read.
    if (row.kind === 'report' && row.status === 'open') {
      // It carries the revision the person is reading: a report that changed since (its routine ran again) is
      // refused with 409, so it is reloaded and shown first, then filed on the second try.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await ctx.post(`${BASE}/inbox/${encodeURIComponent(row.id)}/done`, { expected_revision: row.revision });
          Object.assign(row, { read: true, done: true, status: 'resolved', bucket: 'done', actions: [] });
          view.unreadReports = Math.max(0, view.unreadReports - 1);
          document.dispatchEvent?.(new CustomEvent('jarvis:agents-changed'));   // Home and the sidebar read it again now
          break;
        } catch (error) {
          if (attempt === 0 && /^409/.test(String(error?.message))) {
            await load();
            const fresh = view.rows.find(r => r.id === row.id);
            if (fresh && fresh.status === 'open') { row = fresh; draw(); continue; }
          }
          view.error = errorText(error); draw(); break;
        }
      }
    } else if (!row.read) {
      row.read = true;
      try { await ctx.post(`${BASE}/inbox/${encodeURIComponent(row.id)}/read`); } catch { row.read = false; }
    }
  }

  // Review, a notification or a bot page card names the row to read (args.sourceId): open it on the tab it lives in.
  async function openNamed(id) {
    const row = view.rows.find(r => r.id === id);
    if (!row) { view.error = 'That item is no longer in your inbox.'; draw(); return; }
    // The tab it lives in: Needs you, Done, or All for the news (reports).
    view.scope = row.bucket === 'needs-you' || row.bucket === 'done' ? row.bucket : 'all';
    await openItem(row);
  }

  // -- reading -----------------------------------------------------------------
  function readingView(row) {
    const reply = h('textarea', { class: 'bots-attn-reply', rows: '3', 'aria-label': 'Your reply', placeholder: row.kind === 'review' ? 'What should change?' : 'Write a reply' });
    const saved = getDraft(row.id);
    if (saved.reply) reply.value = saved.reply;
    reply.addEventListener('input', () => setDraftField(row.id, 'reply', reply.value));
    const status = h('p', { class: `bots-attn-note${view.error ? ' error' : ''}`, role: view.error ? 'alert' : 'status', text: view.error });
    const buttons = [];
    const act = async (action, extra = {}) => {
      if (view.busy) return;
      view.busy = true; view.error = '';
      buttons.forEach(button => { button.disabled = true; });
      try {
        await ctx.post(`${BASE}/inbox/${encodeURIComponent(row.id)}/respond`, { action, expected_revision: row.revision, ...extra });
        view.busy = false;
        clearDraft(row.id);
        await load();
        // Answered: the item moves to Done; go back to the list it left.
        view.focusId = row.id; view.openId = ''; view.error = ''; draw();
      } catch (error) {
        view.busy = false; view.error = errorText(error);
        status.textContent = view.error; status.className = 'bots-attn-note error'; status.setAttribute('role', 'alert');
        buttons.forEach(button => { button.disabled = false; });
        // The source may have changed under us: reread, and keep the item open if it still is.
        await load();
      }
    };
    const button = (label, onClick, variant = '') => {
      const node = h('button', { type: 'button', class: `bots-btn ${variant}`.trim(), text: label });
      node.addEventListener('click', onClick); buttons.push(node); return node;
    };

    const questions = hasAction(row, 'respond') ? questionForm(row, act, status, buttons) : null;
    const actions = [];
    if (hasAction(row, 'approve')) actions.push(button(ACTION_LABELS.approve, () => act('approve'), 'primary'));
    if (hasAction(row, 'allow')) actions.push(button('Allow once', () => act('allow'), 'primary'));
    // A skill the bot wants to share: the whole text first, then the answers (botsSkillCard.js words, the server's rules).
    if (row.kind === 'skill') {
      if (hasAction(row, 'share')) actions.push(button('Share', () => act('share'), 'primary'));
      if (hasAction(row, 'deny')) actions.push(button('Don’t share', () => act('deny')));
      if (hasAction(row, 'undo')) actions.push(button('Undo', () => act('undo')));
      if (hasAction(row, 'dismiss')) actions.push(button('Dismiss', () => act('dismiss')));
      if (hasAction(row, 'read')) actions.push(button('Read', async () => {
        try {
          const answer = await ctx.post(`${BASE}/inbox/${encodeURIComponent(row.id)}/respond`, { action: 'read', expected_revision: row.revision });
          view.skillText = { id: row.id, text: answer.card?.skill_md || '' }; await load(); draw();
        } catch (error) { view.error = errorText(error); await load(); draw(); }
      }));
    } else if (hasAction(row, 'deny')) actions.push(button(ACTION_LABELS.deny, () => act('deny'), 'danger'));
    if (hasAction(row, 'skip')) actions.push(button(ACTION_LABELS.skip, () => act('skip')));
    if (hasAction(row, 'close')) actions.push(button('Close question', () => act('close')));

    // A report is read, not answered: no reply box (Open in chat is still there).
    const replyBlock = hasAction(row, 'reply') && row.kind !== 'report' ? h('div', { class: 'bots-attn-replybox' }, [reply,
      button(row.kind === 'review' ? 'Request changes' : 'Send reply', () => {
        if (!reply.value.trim()) { view.error = 'Write a reply first.'; status.textContent = view.error; status.className = 'bots-attn-note error'; status.setAttribute('role', 'alert'); return; }
        act('reply', { text: reply.value });
      }, hasAction(row, 'approve') || hasAction(row, 'allow') ? '' : 'primary')]) : null;   // one gold button: the reply is primary only when nothing else (Approve) is

    const back = h('button', { type: 'button', class: 'bots-back', 'data-action': 'back' }, [icon('arrow-left', { size: 14 }), 'Inbox']);
    back.addEventListener('click', () => { view.focusId = row.id; view.openId = ''; view.error = ''; draw(); });
    // An open question or approval is settled by its own buttons; Mark done would only hide it while the bot still waits.
    const asks = row.status === 'open' && (row.kind === 'question' || row.kind === 'approval' || row.kind === 'skill' || row.kind === 'model-hold');
    // A report is filed when it opens, and its source is closed: there is nothing to move back.
    const filing = h('button', { type: 'button', class: 'bots-btn', text: row.done ? 'Move back to inbox' : 'Mark done', hidden: (asks && !row.done) || row.kind === 'report' });
    filing.addEventListener('click', async () => {
      try { await ctx.post(`${BASE}/inbox/${encodeURIComponent(row.id)}/${row.done ? 'reopen' : 'done'}`); view.focusId = row.id; view.openId = ''; await load(); }
      catch (error) { view.error = errorText(error); draw(); }
    });
    if (!filing.hidden) buttons.push(filing);
    const openChat = row.target ? h('button', { type: 'button', class: 'bots-btn', 'data-action': 'open-chat' }, [icon('message-square', { size: 16 }), 'Open in chat']) : null;
    openChat?.addEventListener('click', () => ctx.openTarget(row.target));
    const links = (row.links || []).map(link => {
      const node = h('button', { type: 'button', class: 'bots-btn', text: link.label });
      node.addEventListener('click', () => ctx.openTarget(link.target));
      return node;
    });

    // A job waiting for one of its bot's models: the same card as in its chat (botsModelChoice.js).
    const waitingJob = row.model_hold ? h('div', { class: 'bmc-hold-slot' }) : null;
    if (waitingJob) mountHold(waitingJob, { onChanged: () => load() }).update(row.model_hold);

    // Fades in once, when the item is opened; a poll or a refused answer that redraws it does not replay that.
    const arrive = view.arrive; view.arrive = false;
    const node = h('article', { class: `bots-attn-read${arrive ? ' arrive' : ''}`, 'data-id': row.id, 'data-bot': row.sender?.id || '', tabindex: '-1' }, [
      back,
      h('header', { class: 'bots-attn-read-head' }, [
        faceBox(bots, row.sender, 48),
        h('div', { class: 'bots-attn-read-who' }, [
          h('span', { class: 'bots-attn-read-name', text: row.sender?.name || 'A bot' }),
          h('span', { class: 'bots-attn-read-meta' }, [kindChip(row.kind),
            h('span', { class: 'bots-attn-age', text: row.kind === 'report' ? `${formatAge(row.at)}${row.runs ? ` · ${row.runs} runs` : ''}`
              : row.status === 'open' ? formatAge(row.at) : `${formatAge(row.at)}, answered` })]),
        ]),
      ]),
      h('h3', { class: 'bots-attn-read-title', text: row.subject }),
      row.body ? h('div', { class: 'bots-attn-body-card' }, [h('p', { class: 'bots-attn-body-text', text: view.skillText?.id === row.id ? view.skillText.text : row.body })]) : null,
      wholeStep(row.whole),
      row.answer ? h('p', { class: 'bots-attn-answer', text: `Your answer: ${row.answer}` }) : null,
      questions, waitingJob,
      actions.length ? h('div', { class: 'bots-attn-actions' }, actions) : null,
      replyBlock,
      status,
      links.length ? h('div', { class: 'bots-attn-actions', 'data-links': '' }, links) : null,
      h('div', { class: 'bots-attn-actions secondary' }, [openChat, filing]),
    ]);
    node.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); back.click(); }
    });
    queueMicrotask(() => node.focus());
    return node;
  }

  // A live question: each one is a set of options (or a typed answer).
  function questionForm(row, act, status, buttons) {
    const values = {};
    const saved = getDraft(row.id);
    const form = h('div', { class: 'bots-attn-questions' });
    for (const [index, question] of (row.questions || []).entries()) {
      const name = `q${index}`;
      const group = h('fieldset', { class: 'bots-attn-question' }, [h('legend', { text: question.header ? `${question.header}: ${question.question}` : question.question })]);
      const typed = h('input', { type: 'text', class: 'bots-attn-search', placeholder: question.options?.length ? 'Or write your own' : 'Your answer', 'aria-label': `Answer for ${question.question}`, maxlength: '4000' });
      const chosen = new Set();
      if (saved[`t${index}`]) {
        typed.value = saved[`t${index}`];
        values[question.question] = question.multiSelect ? [typed.value.trim()] : typed.value;
      }
      for (const option of question.options || []) {
        const input = h('input', { type: question.multiSelect ? 'checkbox' : 'radio', name, value: option.label });
        input.addEventListener('change', () => {
          if (question.multiSelect) { input.checked ? chosen.add(option.label) : chosen.delete(option.label); }
          else { chosen.clear(); chosen.add(option.label); typed.value = ''; setDraftField(row.id, `t${index}`, ''); }
          values[question.question] = question.multiSelect ? [...chosen, ...(typed.value.trim() ? [typed.value.trim()] : [])] : [...chosen][0];
        });
        group.append(h('label', { class: 'bots-attn-option' }, [input, h('span', {}, [h('span', { text: option.label }), option.description ? h('small', { text: option.description }) : null])]));
      }
      typed.addEventListener('input', () => {
        setDraftField(row.id, `t${index}`, typed.value);
        if (!question.multiSelect) { group.querySelectorAll('input[type=radio]').forEach(r => { r.checked = false; }); chosen.clear(); values[question.question] = typed.value; }
        else values[question.question] = [...chosen, ...(typed.value.trim() ? [typed.value.trim()] : [])];
      });
      group.append(typed);
      form.append(group);
    }
    const send = h('button', { type: 'button', class: 'bots-btn primary', text: 'Send answers' });
    send.dataset.action = 'send-answers';
    send.addEventListener('click', () => {
      const built = buildAnswers(row.questions, values);
      if (built.error) { view.error = built.error; status.textContent = built.error; status.className = 'bots-attn-note error'; status.setAttribute('role', 'alert'); return; }
      act('respond', { answers: built.answers });
    });
    buttons.push(send);
    form.append(send);
    return form;
  }

  await load();
  if (ctx.args?.sourceId && !disposed) await openNamed(ctx.args.sourceId);
  const timer = setInterval(() => { if (!view.busy && !document.hidden && !root.querySelector('textarea:focus, input:focus')) load(); }, 15000);
  return { dispose() { disposed = true; clearInterval(timer); }, refresh: load };
}
