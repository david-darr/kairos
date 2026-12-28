import { h, loadBotsCss } from './botsUi.js';
import { safeHttps, swipeMove, entranceDelay } from './botsFrontDeskModel.js';
import { cleanName, NAME_MAX } from './kipLooksModel.js';

const enc = encodeURIComponent;
const sharedApi = async (...args) => (await import('./api.js')).api(...args);
const text = (tag, value, className = '') => h(tag, { text: String(value ?? ''), class: className });
const KINDS = new Set(['brief', 'prep', 'reminder', 'task_link', 'suggestion', 'route', 'forge', 'make', 'chips', 'checkin', 'welcome', 'reach', 'watching', 'onboarding', 'proactive']);
const STATUS = { working: 'Working', needs_input: 'Needs input', ready_for_review: 'Ready for review', failed: 'Failed', resolved: 'Resolved' };

// Returns a DOM row or null. The transcript owns row.dispose() and row.release().
// api uses the shared api(path, options) contract, including JSON-encoded bodies.
export function renderFrontDeskCard(message, ctx = {}) {
  if (message?.type !== 'fd_card' || !KINDS.has(message.fd_kind)) return null;
  loadBotsCss('/static/css/bots-frontdesk.css');
  const kind = message.fd_kind, data = message.fd_data || {}, api = ctx.api || sharedApi;
  const navigate = ctx.navigate || (target => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: target })));
  const call = (path, body) => api(path, { cache: 'no-store', toast: false, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
  const row = h('article', { class: `fd-card fd-card-${kind}`, 'data-fd-kind': kind, 'data-fd-key': message.fd_key || message.id || '' });
  const error = h('p', { class: 'fd-card-error', role: 'alert', hidden: true });
  const cleanups = []; let disposed = false, busy = false;
  function button(label, action, primary = false) {
    return h('button', { type: 'button', class: `bots-btn${primary ? ' primary' : ''}`, text: label, onclick: () => perform(action) });
  }
  async function perform(action) {
    if (busy || disposed) return;
    busy = true; error.hidden = true;
    const buttons = [...row.querySelectorAll('button')], before = buttons.map(b => b.disabled);
    buttons.forEach(b => { b.disabled = true; }); row.setAttribute('aria-busy', 'true');
    try { await action(); }
    catch (problem) { if (!disposed) { error.textContent = problem?.message || 'Could not finish. Try again.'; error.hidden = false; } }
    finally { busy = false; if (!disposed) { buttons.forEach((b, i) => { b.disabled = row.dataset.answered === 'true' || before[i]; }); row.removeAttribute('aria-busy'); } }
  }
  function link(label, url) {
    const href = safeHttps(url);
    return href ? h('a', { class: 'bots-btn', text: label, href, target: '_blank', rel: 'noopener noreferrer' }) : null;
  }
  function openThread(arg) {
    const sid = typeof arg === 'string' ? arg : arg?.thread_id || arg?.session_id;
    if (!sid) return;
    return navigate({ tab: 'botsShell', agentId: arg?.bot_id || ctx.agent?.id || ctx.agentId, sessionId: sid });
  }
  async function openTask(id) {
    if (ctx.openTask) return ctx.openTask(id);
    // U2 owns the task sheet. Until merged, the actual task conversation still opens.
    const task = await call(`/api/front-desk/tasks/${enc(id)}`);
    const record = task.task || task;
    return openThread(record.thread_id);
  }
  function title(value) { row.append(text('h3', value)); }
  function actions(children) { const node = h('div', { class: 'fd-card-actions' }, children); row.append(node); return node; }
  const changed = () => { ctx.onWorkChanged?.(); document.dispatchEvent(new CustomEvent('kairos:frontdesk-work')); };

  if (kind === 'brief') {
    // Kip's companion page (ctx.companion, 2026-12-04): the brief is something Kip says, not a stack of status cards. One bubble: the
    // greeting, then only what there is to say (sections with nothing in them are left out), each thing with its reason and its actions.
    // Routine runs are not chat: they are one quiet line that leads to Details > Recent activity (ctx.openActivity).
    const talk = !!ctx.companion;
    if (talk) row.classList.add('fd-talk');
    else row.append(text('p', data.date_label, 'fd-caption'), text('h2', data.greeting || 'Your brief'));
    if (talk) row.append(text('p', [data.greeting, data.morning_line].filter(Boolean).join(' ') || 'Here is where things stand.', 'fd-talk-lead'));
    else if (data.morning_line) row.append(text('p', data.morning_line));
    const empty = { needs: 'Nothing needs you right now.', day: 'No more meetings today.', mail: 'No important emails.', routines: 'No routine updates.', ideas: 'No new ideas.' };
    const order = ['needs', 'day', 'mail', 'routines', 'ideas'];
    const sections = [...(Array.isArray(data.sections) ? data.sections : [])].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    let shown = 0, routineRuns = 0;
    const nothing = () => { if (talk && !row.querySelector('.fd-brief-row') && !row.querySelector('.fd-talk-none')) row.insertBefore(text('p', 'Nothing needs you right now.', 'fd-caption fd-talk-none'), row.querySelector('.fd-talk-quiet') || error); };
    for (const section of sections) {
      const rows = Array.isArray(section.rows) ? section.rows.slice(0, 6) : [];
      if (talk && section.id === 'routines') { routineRuns = rows.length + Math.max(0, Math.floor(Number(section.more) || 0)); continue; }
      if (talk && !rows.length) continue;
      const group = h('section', { class: 'fd-brief-section', 'data-section': section.id }, [text('h3', section.label || section.id)]);
      if (!rows.length) group.append(text('p', empty[section.id] || 'Nothing new.', 'fd-caption'));
      for (const item of rows) {
        const line = h('div', { class: 'fd-brief-row' }, [text('p', item.text), ...(item.note ? [text('p', item.note, 'fd-caption')] : [])]);
        const controls = h('div', { class: 'fd-card-actions' });
        for (const action of (Array.isArray(item.actions) ? item.actions : []).slice(0, 6)) {
          let control;
          const label = action.label || { dismiss: 'Dismiss', draft: 'Draft a reply', start: 'Start', open_thread: 'Open conversation', open_url: 'Open' }[action.kind];
          if (action.kind === 'open_url') control = link(label, action.arg);
          else if (action.kind === 'open_thread') control = button(label, () => openThread(action.arg));
          else if (action.kind === 'dismiss' || action.kind === 'draft') control = button(label, async () => {
            const result = await call(`/api/front-desk/brief/rows/${enc(item.id)}/${action.kind}`, {});
            if (disposed) return;
            if (action.kind === 'dismiss') {
              line.remove();
              if (talk) { if (!group.querySelector('.fd-brief-row')) group.remove(); nothing(); }
              else if (!group.querySelector('.fd-brief-row')) group.append(text('p', empty[section.id] || 'Nothing new.', 'fd-caption'));
            }
            else { controls.replaceChildren(text('span', 'Started', 'fd-answer')); if (result?.thread_id || result?.open_thread_id) openThread(result.thread_id || result.open_thread_id); }
            changed();
          }, talk && action.kind === 'draft');
          else if (action.kind === 'start' && action.arg) control = button(label, async () => { await call(`/api/front-desk/suggestions/${enc(action.arg)}/start`, {}); if (!disposed) controls.replaceChildren(text('span', 'Started', 'fd-answer')); changed(); }, true);
          if (control) controls.append(control);
        }
        if (controls.childElementCount || !talk) line.append(controls);
        group.append(line);
      }
      if (Number(section.more) > 0) group.append(text('p', `${Math.floor(section.more)} more`, 'fd-caption'));
      row.append(group); shown++;
    }
    if (talk) {
      if (routineRuns) {
        const quiet = h('p', { class: 'fd-caption fd-talk-quiet' }, [document.createTextNode(`${routineRuns} routine ${routineRuns === 1 ? 'run' : 'runs'} finished. `),
          ctx.openActivity ? h('button', { type: 'button', class: 'fd-talk-link', text: 'See recent activity', onclick: () => ctx.openActivity() }) : null]);
        row.append(quiet);
      }
      if (!shown) nothing();
    } else if (!sections.length) row.append(text('p', 'Nothing new needs you right now.', 'fd-caption'));
  } else if (kind === 'prep' || kind === 'reminder') {
    title(kind === 'prep' ? `Prep: ${data.title || 'Meeting'}` : data.title || 'Meeting soon');
    row.append(text('p', [data.when_label, data.location].filter(Boolean).join(' · '), 'fd-caption'));
    for (const line of (Array.isArray(data.lines) ? data.lines : []).slice(0, 60)) row.append(text('p', line));
    actions([link('Join', data.join_url)]);
  } else if (kind === 'suggestion') {
    row.dataset.status = message.fd_status || 'open';
    row.append(text('p', `${ctx.agent?.name || 'Kip'} could help`, 'fd-caption'), text('h3', data.title), text('p', data.detail));
    if (data.source_label) row.append(text('p', data.source_label, 'fd-caption'));
    const controls = actions([]);
    const answer = async action => {
      if (row.dataset.status !== 'open') return;
      await call(`/api/front-desk/suggestions/${enc(data.suggestion_id)}/${action}`, {});
      if (disposed) return;
      row.dataset.status = action === 'start' ? 'started' : 'hidden';
      controls.replaceChildren(text('span', action === 'start' ? 'Started' : 'Hidden', 'fd-answer'));
      row.style.removeProperty('--fd-drag'); row.style.removeProperty('--fd-tilt');
      changed();
    };
    if (row.dataset.status === 'open') {
      controls.append(button('Hide', () => answer('hide')), button('Start', () => answer('start'), true));
      cleanups.push(attachSuggestionSwipe(row, action => perform(() => answer(action))));
    } else controls.append(text('span', row.dataset.status === 'started' ? 'Started' : 'Hidden', 'fd-answer'));
  } else if (kind === 'task_link' || kind === 'make') {
    const status = text('span', 'Just started', 'fd-caption');
    const open = button(kind === 'make' ? `Making ${data.kind || 'something for you'}` : 'Open task', () => openTask(data.task_id));
    row.append(open, status);
    // Status is a read model, never a saved card field. The parent can supply one shared snapshot.
    let timer, revision = 0;
    const refresh = async work => {
      const request = ++revision; clearTimeout(timer);
      try {
        work ||= await call('/api/front-desk/work');
        if (disposed || request !== revision) return;
        for (const [state, tasks] of Object.entries(work.groups || {})) {
          const task = tasks.find(t => t.id === data.task_id);
          if (task) { open.textContent = task.title || open.textContent; status.textContent = STATUS[state] || state; row.dataset.status = state; break; }
        }
        if (row.dataset.status === 'working') timer = setTimeout(() => refresh(), 3000);
      } catch { if (!disposed) status.textContent = 'Open task for an update'; }
    };
    row.refresh = refresh; refresh(ctx.work); cleanups.push(() => clearTimeout(timer));
  } else if (kind === 'route') {
    row.append(button(`Passed to ${data.bot_name || 'bot'}`, () => navigate({ tab: 'botsShell', agentId: data.bot_id, cardId: data.card_id })));
  } else if (kind === 'forge') {
    title(data.project_name || 'Forge'); row.append(text('p', data.task));
    let created;
    actions([button('Start', async () => {
      // Retain a successful creation if navigation fails, so retry cannot create a second session.
      created ||= await call('/api/forge/sessions', { project_id: data.project_id, task: data.task });
      const sid = created?.id || created?.session?.id;
      if (!sid) throw new Error('Could not open the new session.');
      if (!disposed) await navigate({ tab: 'forge', sessionId: sid });
    }, true)]);
  } else if (kind === 'chips') {
    let sent = false;
    const current = ctx.isLatestTurn === true && !ctx.pending && !ctx.firstDay;
    for (const option of (Array.isArray(data.options) ? data.options : []).slice(0, 4)) {
      const words = String(option).slice(0, 400);
      const chip = button(words, async () => {
        if (sent || !current) return;
        if (ctx.send) await ctx.send(words);
        else {
          if (!ctx.sessionId) throw new Error('Open this conversation to reply.');
          const state = await call(`/api/bot-chat/${enc(ctx.sessionId)}/state`);
          await call(`/api/bot-chat/${enc(ctx.sessionId)}/send`, { text: words, pressed: true, send_id: crypto.randomUUID(), expected_leaf_id: state.active_leaf_id ?? null });
        }
        sent = true; row.dataset.answered = 'true'; chip.setAttribute('aria-pressed', 'true');
      });
      chip.disabled = !current; row.append(chip);
    }
  } else if (kind === 'checkin') {
    const at = typeof data.at === 'number' ? new Date(data.at < 1e12 ? data.at * 1000 : data.at) : new Date(data.at);
    row.append(text('p', [data.summary || 'Checked for you', Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · '), 'fd-caption'));
  } else if (kind === 'watching') {
    // Posted once when the day watch starts (2026-11-05): what it does, with Pause right here.
    title(data.title || 'I am keeping an eye on your day');
    for (const line of (Array.isArray(data.lines) ? data.lines : []).slice(0, 4)) row.append(text('p', String(line).slice(0, 300)));
    const state = text('p', '', 'fd-caption');
    const flip = button('Pause', async () => {
      const watch = await call('/api/front-desk/watch');
      if (!watch?.routine_id) throw new Error('The watch is not set up yet.');
      await api(`/api/bot-routines/${enc(watch.routine_id)}`, { method: 'PATCH', toast: false,
        body: JSON.stringify({ enabled: !watch.enabled, expected_revision: watch.revision }) });
      if (disposed) return;
      flip.textContent = watch.enabled ? 'Resume' : 'Pause';
      state.textContent = watch.enabled ? 'Paused. I will not check until you resume.' : 'Watching again.';
      document.dispatchEvent(new CustomEvent('kairos:frontdesk-watch'));
    });
    call('/api/front-desk/watch').then(watch => { if (!disposed && watch && !watch.enabled && watch.routine_id) flip.textContent = 'Resume'; }).catch(() => {});
    const settingsButton = button('Watch settings', () => (ctx.onWatchSettings ? ctx.onWatchSettings() : import('./botsPanelHost.js').then(m => m.openBotSettings(ctx.agent?.id || ctx.agentId, { section: 'routines' }))));
    actions([flip, settingsButton]);
    row.append(state);
  } else if (kind === 'welcome') {
    title(data.title || `Hi, I am ${ctx.agent?.name || 'Kip'}.`);
    row.append(text('p', data.text || data.greeting || 'Tell me what you need a hand with.'));
    const lines = data.lines || ['I can help with your day.', 'I can take on a task.', 'I can pass work to another bot.'];
    for (const line of (Array.isArray(lines) ? lines : []).slice(0, 3)) row.append(text('p', line));
    // Things to try (2026-11-02): one tap sends the words to Kip, for someone who does not know what to ask yet.
    const examples = (Array.isArray(data.examples) ? data.examples : []).slice(0, 4).map(value => String(value).slice(0, 200));
    if (examples.length) actions(examples.map(words => button(words, async () => {
      if (ctx.send) await ctx.send(words);
      else {
        if (!ctx.sessionId) throw new Error('Open this conversation to reply.');
        const state = await call(`/api/bot-chat/${enc(ctx.sessionId)}/state`);
        await call(`/api/bot-chat/${enc(ctx.sessionId)}/send`, { text: words, pressed: true, send_id: crypto.randomUUID(), expected_leaf_id: state.active_leaf_id ?? null });
      }
    })));
  } else if (kind === 'onboarding') {
    // Kip's scripted first run (K6): a greeting, the name, the look, a closing line. No model call: each button asks the server to move the
    // setup on (POST /api/front-desk/onboarding), and the server answers the card itself, so it shows its answer after a reload too.
    const step = data.step, answered = ['done', 'dismissed'].includes(message.fd_status);
    row.dataset.step = step; row.dataset.status = message.fd_status || 'open';
    title(data.title || 'Setting up'); row.append(text('p', data.text));
    const act = body => call('/api/front-desk/onboarding', body).then(result => { document.dispatchEvent(new CustomEvent('kairos:kip-changed')); return result; }).catch(problem => { throw new Error(String(problem?.message || '').replace(/^\d+:\s*/, '') || 'Could not finish. Try again.'); });
    const settle = line => { row.dataset.answered = 'true'; controls?.replaceChildren(text('span', line, 'fd-answer')); changed(); };
    let controls = null;
    if (answered) { row.dataset.answered = 'true'; if (data.answer) row.append(text('p', data.answer, 'fd-answer')); }
    else if (step === 'greeting') controls = actions([button("Let's go", async () => { await act({ action: 'begin' }); if (!disposed) settle("Let's go"); }, true),
      button('Skip setup', async () => { await act({ action: 'skip_all' }); if (!disposed) settle('Skipped'); })]);
    else if (step === 'name') {
      const field = h('input', { type: 'text', class: 'fd-input', maxlength: String(NAME_MAX), autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name', placeholder: data.current_name || 'Kip' });
      const give = async () => {
        const cleaned = cleanName(field.value);
        if (cleaned.error) throw new Error(cleaned.error);
        await act({ action: 'name', name: cleaned.name }); if (!disposed) settle(`Named: ${cleaned.name}`);
      };
      field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); perform(give); } });
      row.append(field);
      controls = actions([button('Save name', give, true),
        button(`Keep ${data.current_name || 'Kip'}`, async () => { await act({ action: 'keep' }); if (!disposed) settle(`Kept: ${data.current_name || 'Kip'}`); }),
        button('Skip', async () => { await act({ action: 'skip' }); if (!disposed) settle('Skipped'); })]);
    } else if (step === 'look') controls = actions([
      // Choose opens the picker in Kip's panel; the card is answered by what is saved there, not by this button.
      button('Choose a look', async () => { document.dispatchEvent(new CustomEvent('kairos:kip-open-look')); }, true),
      button('Keep this look', async () => { await act({ action: 'keep' }); if (!disposed) settle('Kept this look'); }),
      button('Skip', async () => { await act({ action: 'skip' }); if (!disposed) settle('Skipped'); })]);
    else if (step === 'access') controls = actions([
      // The access sheet (K7) asks, per provider, for only the boxes ticked; nothing is granted by this card. The card is answered once
      // the sheet closes with an account connected; closing it with none leaves the card open, and Skip is always here.
      button('Choose what I can see', () => import('./kipAccess.js').then(({ openKipAccess }) => new Promise(resolve => {
        openKipAccess({ name: ctx.agent?.name || data.current_name || 'Kip', opener: document.activeElement,
          request: (path, options = {}) => api(path, { cache: 'no-store', toast: false, ...options }), navigate: (tab, options = {}) => navigate({ tab, ...options }),
          onClose: connected => { resolve(); if (connected && !disposed) act({ action: 'done' }).then(() => { if (!disposed) settle('Connected'); }).catch(problem => { if (!disposed) { error.textContent = problem.message; error.hidden = false; } }); } });
      })), true),
      button('Skip', async () => { await act({ action: 'skip' }); if (!disposed) settle('Skipped'); })]);
  } else if (kind === 'proactive') {
    // Kip's morning note and nudges (K9): at most three suggestions, each with what Kip could do, why it raised it and where it came from.
    // The buttons ask the server (it resolves the opaque note and item ids itself); the answer is the whole card again, which replaces this one.
    // Every word of an item is plain text. A started, snoozed or dismissed item shows one quiet line instead of buttons.
    const key = message.fd_key || message.id || '';
    const QUIET = { started: 'Started. I will take it from here.', snoozed: 'Not now. I will leave it for today.', dismissed: 'Got it. I will not suggest this again.' };
    const SOURCES = { mail: 'Mail', calendar: 'Calendar', file: 'Files', files: 'Files', contact: 'Contacts', contacts: 'Contacts' };
    const KICKERS = { morning: 'Your morning note', nudge: 'A heads-up', held: 'While you were away' };
    row.dataset.noteKind = data.note_kind || 'morning';
    const head = text('p', KICKERS[data.note_kind] || 'A note from me', 'fd-caption'), heading = text('h3', data.title || 'Ways I could help'), list = h('div', { class: 'fd-proactive-items' });
    row.append(head, heading, list);
    const paint = card => {
      const items = (Array.isArray(card?.items) ? card.items : []).slice(0, 3);
      list.replaceChildren(...items.map(item => {
        const node = h('section', { class: 'fd-proactive-item', 'data-status': item.status || 'open', 'data-item': String(item.id || '') });
        const source = item.source && (item.source.title || item.source.kind) ? `${SOURCES[item.source.kind] || String(item.source.kind || 'Source')}: ${item.source.title || ''}`.trim() : '';
        node.append(text('p', item.what, 'fd-item-what'), text('p', `Why I raised it: ${item.why || ''}`, 'fd-caption fd-item-why'), ...(source ? [text('p', source, 'fd-caption fd-item-source')] : []));
        const offered = (Array.isArray(item.actions) ? item.actions : []).filter(a => ['do-it', 'not-now', 'dont-suggest'].includes(a?.id)).slice(0, 3);
        if (!offered.length || QUIET[item.status]) node.append(text('p', QUIET[item.status] || '', 'fd-answer fd-item-quiet'));
        else node.append(h('div', { class: 'fd-card-actions' }, offered.map(a => button(String(a.label || a.id).slice(0, 40), async () => {
          const result = await call(`/api/front-desk/daily/notes/${enc(key)}/items/${enc(item.id)}/${enc(a.id)}`, {});
          if (disposed) return;
          if (result?.card) paint(result.card);
          changed();
        }, a.id === 'do-it'))));
        return node;
      }));
    };
    paint(data);
  } else if (kind === 'reach') {
    title('What I can reach');
    const connected = data.connected || data;
    for (const [key, label] of [['mail', 'Mail'], ['calendar', 'Calendar'], ['forge_projects', 'Forge projects']]) {
      const value = connected[key], ready = Array.isArray(value) ? value.length > 0 : !!value;
      row.append(text('p', `${label}: ${ready ? 'Connected' : 'Not connected'}`, 'fd-caption'));
    }
    actions([button('Connections', () => navigate({ tab: 'settings', section: 'connections' }))]);
  }
  row.append(error);
  const delay = entranceDelay(ctx.index || 0, ctx.count || 1, { history: ctx.history !== false, firstDay: !!ctx.firstDay });
  if (delay !== null) { row.classList.add('fd-build'); row.style.setProperty('--fd-delay', `${delay}ms`); }
  // Cards offered during a live answer wait behind a quiet line until the transcript releases them.
  if (ctx.streaming && ctx.history === false && ['make', 'task_link', 'forge', 'suggestion'].includes(kind)) {
    row.hidden = true;
    row.placeholder = text('p', 'Getting this ready', 'fd-caption');
  }
  row.release = () => { row.hidden = false; row.placeholder?.remove(); };
  row.dispose = () => { disposed = true; for (const off of cleanups) off(); row.placeholder?.remove(); };
  return row;
}

export function attachSuggestionSwipe(row, answer) {
  let start = null, axis = '';
  const clear = () => { start = null; axis = ''; row.style.removeProperty('--fd-drag'); row.style.removeProperty('--fd-tilt'); delete row.dataset.swipe; };
  const down = event => {
    if (event.pointerType === 'mouse' || event.isPrimary === false || row.dataset.status !== 'open' || event.target.closest('button, a, input, textarea')) return;
    start = { x: event.clientX, y: event.clientY, id: event.pointerId }; axis = '';
  };
  const move = event => {
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    const state = swipeMove({ dx, dy, width: row.getBoundingClientRect().width, locked: axis }); axis = state.axis;
    if (axis !== 'horizontal') return;
    event.preventDefault();
    if (!row.hasPointerCapture?.(event.pointerId)) { try { row.setPointerCapture?.(event.pointerId); } catch {} }
    row.style.setProperty('--fd-drag', `${dx}px`); row.style.setProperty('--fd-tilt', `${Math.max(-4, Math.min(4, dx / 80))}deg`);
    row.dataset.swipe = dx > 0 ? 'start' : 'hide';
  };
  const up = event => {
    if (!start || start.id !== event.pointerId) return;
    const state = swipeMove({ dx: event.clientX - start.x, dy: event.clientY - start.y, width: row.getBoundingClientRect().width, locked: axis });
    clear(); if (state.action) answer(state.action);
  };
  row.addEventListener('pointerdown', down); row.addEventListener('pointermove', move); row.addEventListener('pointerup', up); row.addEventListener('pointercancel', clear);
  return () => { clear(); row.removeEventListener('pointerdown', down); row.removeEventListener('pointermove', move); row.removeEventListener('pointerup', up); row.removeEventListener('pointercancel', clear); };
}
