// The sixth set's pages as drawn (2.4.0, host feature bots_redesign; Designs/Bots spec "Sixth set"): each is a page with a
// back arrow and its name at the top left, and its buttons or section switch at the top right (in the top bar on desktop,
// in the page on remote; a second line when the header runs out of room). This file holds that head and the Archived page.
import { api, el, toast, confirmDialog } from './api.js';
import { icon } from './botsIcons.js';
import { botKip } from './botsKip.js';
import { agentAvatar } from './agentAvatar.js';
import { listButton, hostTools } from './botsFrame.js';
import { restoreBot, deleteBotWithConfirm } from './botsArchived.js';
import { archivedLine } from './botsRoomWorkModel.js';
import { fieldFeatureOn } from './fieldFeatures.js';
import { loadBotsCss } from './botsUi.js';

const h = el;
const announce = (detail = {}) => document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail }));
const messageOf = error => error?.message || String(error || 'That did not work.');

// The head of a sixth-set page. Returns { node, tools, dispose }; put buttons in `tools`.
export function pageHead(title, { back = () => history.back() } = {}) {
  const tools = h('span', { class: 'bv-rest-tools' });
  const slot = h('span', { class: 'bv-make-slot' });
  const node = h('div', { class: 'bv-rest-top' }, [listButton(),
    h('button', { type: 'button', class: 'bv-icon bv-page-back rd-press', 'aria-label': 'Back', onclick: back }, [icon('chevron-left', { size: 16 })]),
    h('h1', { class: 'bv-rest-title', text: title }), slot]);
  const dispose = hostTools(tools, slot);
  return { node, tools, dispose };
}

export const faceOf = (agent, size = 28) => (agent?.avatar_image ? agentAvatar(agent, size) : botKip(agent || {}, { size, state: 'idle' }));
const day = seconds => new Date(seconds * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });

// -- Archived ---------------------------------------------------------------------------------------------------------
export function mountArchived(root) {
  const head = pageHead('Archived');
  const restoreAll = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'restore-all', text: 'Restore all' });
  const deleteAll = h('button', { type: 'button', class: 'bv-btn is-danger rd-press', 'data-action': 'delete-all', text: 'Delete all' });
  head.tools.append(restoreAll, deleteAll);
  const list = h('div', { class: 'bv-rest-col bv-archived' });
  root.classList.add('bv-rest');
  root.replaceChildren(head.node, list);
  let hidden = [], counts = new Map(), disposed = false;
  const patch = (id, body) => api(`/api/agents/${id}`, { method: 'PATCH', body: JSON.stringify(body), toast: false });

  async function load() {
    try {
      hidden = (await api('/api/agents', { toast: false })).filter(a => a.hidden);
      // host feature bots_archived_counts: what each archived bot still has (a Kairos without it answers 404: no counts).
      counts = new Map(((await api('/api/agents/archived-counts', { toast: false }).catch(() => null))?.bots || []).map(item => [item.bot_id, item]));
    }
    catch (error) { if (!disposed) list.replaceChildren(h('p', { class: 'bv-quiet', role: 'alert', text: messageOf(error) })); return; }
    if (!disposed) draw();
  }
  function draw() {
    restoreAll.disabled = deleteAll.disabled = !hidden.length;
    if (!hidden.length) {
      list.replaceChildren(h('section', { class: 'bv-ib-clear' }, [h('span', { class: 'bv-ib-clear-mark', 'aria-hidden': 'true' }, [icon('archive', { size: 20 })]), h('h3', { text: 'Nothing is archived' })]));
      return;
    }
    list.replaceChildren(...hidden.map(agent => {
      const held = archivedLine([agent.hidden_at ? `Archived ${day(agent.hidden_at)}` : 'Archived', agent.role].filter(Boolean).join(' · '), counts.get(agent.id));
      return h('div', { class: 'bv-arch', 'data-agent': agent.id }, [
        h('span', { class: 'bv-arch-face' }, [faceOf(agent, 28)]),
        h('span', { class: 'bv-row-text' }, [agent.section ? h('span', { class: 'bv-faint', text: agent.section }) : null, h('span', { class: 'bv-row-title', text: agent.name }), h('span', { class: 'bv-row-detail', text: held })]),
        h('span', { class: 'bv-actions' }, [
          h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'restore', text: 'Restore', onclick: async () => { if (await restoreBot(agent)) load(); } }),
          h('button', { type: 'button', class: 'bv-btn is-danger rd-press', 'data-action': 'delete', onclick: async () => { if (await deleteBotWithConfirm(agent)) load(); } }, [icon('trash-2', { size: 13 }), 'Delete'])])]);
    }));
  }
  restoreAll.addEventListener('click', async () => {
    const failed = [];
    for (const agent of [...hidden]) { try { await patch(agent.id, { hidden: false }); } catch (error) { failed.push(`${agent.name}: ${messageOf(error)}`); } }
    toast(failed.length ? failed.join(' ') : 'Everything is restored', failed.length ? 'error' : 'success');
    announce(); load();
  });
  deleteAll.addEventListener('click', async () => {
    const yes = await confirmDialog({ title: `Delete all ${hidden.length} archived bots?`, message: 'They, their routines and their notes are removed for good. Their conversations stay in Chats.', confirmLabel: 'Delete all' });
    if (!yes) return;
    const failed = [];
    for (const agent of [...hidden]) { try { await api(`/api/agents/${agent.id}`, { method: 'DELETE', toast: false }); } catch (error) { failed.push(`${agent.name}: ${messageOf(error)}`); } }
    toast(failed.length ? failed.join(' ') : 'The archive is empty', failed.length ? 'error' : 'success');
    announce(); load();
  });
  const onChanged = () => load();
  document.addEventListener('jarvis:agents-changed', onChanged);
  load();
  return { dispose() { disposed = true; head.dispose(); document.removeEventListener('jarvis:agents-changed', onChanged); } };
}

// -- Templates: Explore / Import / Share (the calls are botsTemplates.js's) ------------------------------------------------
// A package's preview is the popup's own (botsPackagePreview.js), so its sheets are loaded here too.
const PREVIEW_CSS = ['/static/css/bots-lifecycle.css', '/static/css/bots-report.css'];
export function mountTemplates(root, { tab: firstTab = 'explore', preview: previewName = null } = {}) {
  const head = pageHead('Templates');
  let tab = ['explore', 'import', 'share'].includes(firstTab) ? firstTab : 'explore';
  const seg = h('div', { class: 'bv-seg', role: 'tablist', 'aria-label': 'Templates' });
  head.tools.append(seg);
  const col = h('div', { class: 'bv-rest-col bv-tmpl' });
  root.classList.add('bv-rest');
  root.replaceChildren(head.node, col);
  let view = new AbortController(), disposed = false;
  seg.addEventListener('keydown', event => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]; if (!step) return;
    event.preventDefault(); const ids = ['explore', 'import', 'share'];
    tab = ids[(ids.indexOf(tab) + step + ids.length) % ids.length]; paint();
  });

  async function paint() {
    const held = seg.contains(document.activeElement);   // the switch is drawn again, so the keyboard's place goes to the chosen section
    seg.replaceChildren(...[['explore', 'Explore'], ['import', 'Import'], ['share', 'Share']].map(([id, label]) =>
      h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-view': id, 'aria-selected': String(tab === id), tabindex: tab === id ? '0' : '-1', text: label, onclick: () => { tab = id; paint(); } })));
    if (held) seg.querySelector('[aria-selected="true"]').focus();
    view.abort(); view = new AbortController(); const signal = view.signal;
    const T = await import('./botsTemplates.js');
    const { renderPreview } = await import('./botsPackagePreview.js');
    const { fileProblem, failure, plural, downloadStep, readyWords } = await import('./botsPackageModel.js');
    await Promise.all(PREVIEW_CSS.map(loadBotsCss));
    if (signal.aborted || disposed) return;
    col.replaceChildren(h('p', { class: 'bv-quiet', role: 'status', text: 'Loading…' }));
    const status = h('p', { class: 'bv-quiet', role: 'status' });
    const showImport = result => {
      if (signal.aborted) return;
      const preview = renderPreview(result.preview);
      const add = h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'add-package' }, [icon('plus', { size: 14 }), 'Add']);
      add.addEventListener('click', async () => {
        add.disabled = true;
        try {
          const done = await T.request('/packages/import', { token: result.token, selection: preview.selection() }, signal);
          status.textContent = `Added ${plural(done.created.length, 'bot')}. ${(done.warnings || []).join(' ')}`; add.remove(); announce();
        } catch (error) { status.textContent = failure(error); add.disabled = false; }
      });
      col.replaceChildren(h('section', { class: 'bv-tile bv-tmpl-preview' }, [preview.node]), h('div', { class: 'bv-actions' }, [add]), status);
    };
    try {
      if (tab === 'explore') {
        const data = await api('/api/bot-lifecycle/templates', { signal, toast: false }); if (signal.aborted) return;
        const teams = data.teams || [];
        const ready = Array.isArray(data.ready) ? data.ready : data.ready?.bots || [];
        const count = (team) => { const p = team.package || {}; const bots = (p.bots || p.agents || []).length; const rooms = (p.rooms || []).length; const routines = (p.bots || p.agents || []).reduce((n, b) => n + (b.routines || []).length, 0);
          return [plural(bots || 1, 'bot'), rooms ? plural(rooms, 'room') : routines ? plural(routines, 'routine') : ''].filter(Boolean).join(' · '); };
        const tile = (name, detail, faces, onAdd) => h('div', { class: 'bv-tmpl-tile', 'data-template': name }, [h('span', { class: 'bv-auto-faces', 'aria-hidden': 'true' }, faces),
          h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: name }), h('span', { class: 'bv-row-detail', text: detail })]),
          h('button', { type: 'button', class: 'bv-btn rd-press', 'aria-label': `Add ${name}`, onclick: onAdd }, [icon('plus', { size: 13 }), 'Add'])]);
        let auto = null;
        const tiles = teams.map(team => {
          const bots = (team.package?.bots || team.package?.agents || []).slice(0, 3);
          const node = tile(team.name, count(team), bots.map(b => faceOf({ id: b.id || b.name, name: b.name, avatar: b.avatar, color: b.color || b.profile?.color }, 22)), async () => {
            try { showImport(await T.uploadFile('/packages/inspect', new File([JSON.stringify(team.package)], 'team.json', { type: 'application/json' }), signal)); } catch (error) { status.textContent = failure(error); }
          });
          if (previewName && team.name === previewName) auto = node.querySelector('button');
          return node;
        });
        tiles.push(...ready.map(persona => tile(persona.name, `1 bot${(persona.routines || []).length ? ` · ${plural(persona.routines.length, 'routine')}` : ''}`, [faceOf({ id: persona.id, name: persona.name, avatar: persona.look }, 22)],
          async () => { const mod = await import('./botsCreate.js'); mod.openNewBot({ ready: persona }); })));
        const folder = h('button', { type: 'button', class: 'bv-btn rd-press bv-make-add', 'data-action': 'from-folder', onclick: async () => {
          const mod = await import('./botsBackup.js'); const host = h('div', { class: 'bv-tile bv-tmpl-folder' }); col.replaceChildren(host, status);
          const mounted = mod.mountScout(host, { signal, showImport }); signal.addEventListener('abort', () => mounted.destroy(), { once: true }); } }, [icon('folder', { size: 13 }), 'From folder']);
        col.replaceChildren(...(tiles.length ? [h('div', { class: 'bv-tmpl-grid' }, tiles)] : [h('p', { class: 'bv-quiet', text: 'No templates yet. Import a package to begin.' })]), folder, status);
        if (auto) { previewName = null; auto.click(); }
      } else if (tab === 'import') {
        const input = h('input', { type: 'file', accept: '.json,.md', 'aria-label': 'Package file', hidden: true });
        const handle = async file => { const problem = fileProblem(file); if (problem) { status.textContent = problem; return; }
          status.textContent = 'Checking package…';
          try { showImport(await T.uploadFile('/packages/inspect', file, signal)); } catch (error) { if (!signal.aborted) status.textContent = failure(error); } };
        input.addEventListener('change', () => handle(input.files[0]));
        const zone = h('div', { class: 'bv-drop' }, [icon('upload', { size: 20 }), h('p', { text: 'Choose or drop a JSON or Markdown package' }), h('p', { class: 'bv-faint', text: 'Up to 4 MB' }),
          h('button', { type: 'button', class: 'bv-btn rd-press', text: 'Choose file', onclick: () => input.click() }), input]);
        zone.addEventListener('dragover', event => { event.preventDefault(); zone.classList.add('is-over'); });
        zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
        zone.addEventListener('drop', event => { event.preventDefault(); zone.classList.remove('is-over'); handle(event.dataTransfer.files[0]); });
        col.replaceChildren(zone, status);
      } else {
        const agents = (await api('/api/agents', { signal, toast: false })).filter(a => !a.hidden); if (signal.aborted) return;
        const chosen = new Set();
        const options = { routines: true, sections: ['departments', 'rooms'] };
        const picked = h('span', { class: 'bv-faint' });
        const previewHost = h('div');
        const save = h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'download' }, [icon('upload', { size: 13 }), 'Download package']);
        let shown = null, made = 0, busy = false;   // the preview on show, and which choice of bots it is of
        const invalidate = () => { shown = null; made++; status.textContent = ''; previewHost.replaceChildren(); picked.textContent = chosen.size ? `${chosen.size} picked` : ''; save.disabled = !chosen.size; };
        const rows = agents.map(agent => { const box = h('input', { type: 'checkbox', class: 'bv-check', 'aria-label': `Share ${agent.name}` });
          box.addEventListener('change', () => { if (box.checked) chosen.add(agent.id); else chosen.delete(agent.id); invalidate(); });
          return h('label', { class: 'bv-ac-row', 'data-agent': agent.id }, [box, faceOf(agent, 22), h('span', { class: 'bv-row-title', text: agent.name }), h('span', { class: 'bv-faint bv-push', text: agent.role || '' })]); });
        const sw = (label, on, flip) => { const b = h('button', { type: 'button', role: 'switch', class: 'bv-switch rd-press', 'aria-label': label, 'aria-checked': String(on) }, [h('i')]);
          b.addEventListener('click', () => { const next = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(next)); flip(next); invalidate(); }); return h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title bv-push', text: label }), b]); };
        const section = name => on => { options.sections = on ? [...new Set([...options.sections, name])] : options.sections.filter(s => s !== name); };
        const preview = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'preview' }, [icon('eye', { size: 13 }), 'Preview export']);
        const show = async () => {
          const choice = made, data = await T.request('/packages/export-preview', { bot_ids: [...chosen], options }, signal);
          if (signal.aborted || choice !== made) return false;   // another bot was picked meanwhile: this is not what would travel
          shown = data; save.disabled = downloadStep(shown) === 'blocked'; status.textContent = '';
          previewHost.replaceChildren(h('section', { class: 'bv-tile bv-tmpl-preview' }, [renderPreview(data, { selectable: false }).node]));
          (previewHost.querySelector('.bots-lifecycle-warning') || previewHost).scrollIntoView({ block: 'nearest' });   // it opens under the buttons, often past the window's edge
          return true;
        };
        const press = work => async () => { if (busy) return; busy = true; try { await work(); } catch (error) { if (!signal.aborted) status.textContent = failure(error); } finally { busy = false; } };
        preview.addEventListener('click', press(show));
        save.addEventListener('click', press(async () => {
          if (downloadStep(shown) === 'save') { await T.download('/packages/export', { bot_ids: [...chosen], options }, signal, 'bots.kairos.json'); if (!signal.aborted) status.textContent = readyWords(); return; }
          if (await show()) status.textContent = downloadStep(shown) === 'save' ? 'This is what travels. Press Download package again to save it.' : 'Not saved. Take out what the preview names first.';
        }));
        col.replaceChildren(
          h('section', { class: 'bv-tile' }, [h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title bv-push', text: 'Share bot personas' }), picked]), ...rows]),
          h('section', { class: 'bv-tile' }, [sw('Include their teams', true, section('departments')), sw('Include their rooms', true, section('rooms')), sw('Include paused routines', true, on => { options.routines = on; })]),
          h('div', { class: 'bv-tmpl-foot' }, [h('span', { class: 'bv-faint bv-push', text: 'Keys, models, access and chats stay here.' }), preview, save]),
          status, previewHost);
        if (!agents.length) col.append(h('p', { class: 'bv-quiet', text: 'Create a bot before sharing a package.' }));
        invalidate();
      }
    } catch (error) { if (!signal.aborted) col.replaceChildren(h('p', { class: 'bv-quiet', role: 'alert', text: failure(error) }),
      h('button', { type: 'button', class: 'bv-btn rd-press bv-make-add', text: 'Retry', onclick: () => paint() })); }
  }
  paint();
  return { dispose() { disposed = true; view.abort(); head.dispose(); } };
}

// -- Inbox page: Inbox / Notifications / Activity / Inspector in the top bar; each view is the attention view it was in
// the drawer (botsInbox.js, botsNotifications.js, botsActivity.js, botsInspector.js), mounted in the page's column.
// The Inbox page's four views. Notifications, Activity and Inspector are drawn in botsAttentionDrawn.js (same data as the drawer's).
const drawnView = name => () => import('./botsAttentionDrawn.js').then(m => ({ mount: m[name] }));
const ATTENTION_VIEWS = [['inbox', 'Inbox', null], ['notifications', 'Notifications', drawnView('mountNotifications')],
  ['activity', 'Activity', drawnView('mountActivity')], ['inspector', 'Inspector', drawnView('mountInspector')]];

export function mountAttentionPage(root, { panel = 'inbox', args = {} } = {}) {
  const head = pageHead('Inbox');
  const seg = h('div', { class: 'bv-seg', role: 'tablist', 'aria-label': 'Inbox views' });
  head.tools.append(seg);
  const col = h('div', { class: 'bv-rest-col bv-attn' });
  root.classList.add('bv-rest');
  root.replaceChildren(head.node, col);
  let name = ATTENTION_VIEWS.some(v => v[0] === panel) ? panel : 'inbox';
  let view = null, token = 0, disposed = false, skillCard = null;
  // One bot's skill in the card at the page's right edge (host feature skill_sharing_by_level; botsSkillCard.js).
  const openSkill = async (bot, options, key = '') => {
    const { openSkillCard } = await import('./botsSkillCard.js');
    if (disposed) return null;
    skillCard = openSkillCard(root, { bot, key, ...options });
    return skillCard;
  };
  async function show(next, nextArgs = {}) {
    name = next;
    skillCard?.close(false); skillCard = null;
    seg.replaceChildren(...ATTENTION_VIEWS.map(([id, label]) => h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-view': id, 'aria-selected': String(id === name), text: label, onclick: () => { if (id !== name) show(id); } })));
    const at = ++token;
    try { view?.dispose?.(); } catch { /* replaced below */ }
    view = null;
    col.dataset.view = name;
    col.replaceChildren(h('p', { class: 'bv-quiet', role: 'status', text: 'Loading…' }));
    if (name === 'inbox') { await showInbox(at, nextArgs); return; }
    const [host, module] = await Promise.all([import('./botsAttentionHost.js'), ATTENTION_VIEWS.find(v => v[0] === name)[2]()]);
    if (disposed || at !== token) return;
    const body = h('div', { class: 'bv-attn-body' });
    col.replaceChildren(body);
    view = await module.mount(body, {
      args: nextArgs, get: host.get, post: host.post, errorText: host.errorText, navigate: host.openTarget, setCounts: () => {}, close: () => {},
      open: (other, more) => show(other, more || {}), openTarget: target => host.openTarget(target), openSkill,
    });
    if (disposed || at !== token) { view?.dispose?.(); view = null; }
  }
  // The Inbox as drawn: search, Every bot and All kinds on one line, then Needs you, Reports and Done for every bot
  // (botsPageInbox.js in its all-bots mode).
  async function showInbox(at, nextArgs) {
    const [{ mountInbox }, { openMenu }, raw] = await Promise.all([import('./botsPageInbox.js'), import('./botsUi.js'), api('/api/agents', { toast: false }).catch(() => [])]);
    if (disposed || at !== token) return;
    const bots = (Array.isArray(raw) ? raw : []).filter(b => !b.hidden);
    const byId = new Map(bots.map(b => [b.id, b]));
    const filter = { query: '', botId: nextArgs.agentId || '', kind: '' };
    const skills = await fieldFeatureOn('skill_sharing_by_level');
    if (disposed || at !== token) return;
    const KINDS = [['', 'All kinds'], ['question', 'Questions'], ['approval', 'Approvals'], ['review', 'Decisions'], ['report', 'Reports'], ['memory', 'Memory'], ...(skills ? [['skill', 'Skills']] : [])];
    const search = h('input', { type: 'search', class: 'bv-input bv-attn-search', placeholder: 'Search the inbox', 'aria-label': 'Search the inbox' });
    const who = h('button', { type: 'button', class: 'bv-chip rd-press', 'aria-haspopup': 'menu' });
    const kind = h('button', { type: 'button', class: 'bv-chip rd-press', 'aria-haspopup': 'menu' });
    const paint = () => {
      const bot = byId.get(filter.botId);
      who.replaceChildren(h('span', { class: 'bv-auto-faces', 'aria-hidden': 'true' }, (bot ? [bot] : bots.slice(0, 3)).map(b => faceOf(b, 16))), bot ? bot.name : 'Every bot');
      kind.textContent = KINDS.find(k => k[0] === filter.kind)[1];
    };
    who.addEventListener('click', () => openMenu(who, [{ id: '', name: 'Every bot' }, ...bots].map(b => ({ label: b.name, checked: filter.botId === b.id ? true : undefined, onSelect: () => { filter.botId = b.id; paint(); view?.redraw(); } })), { className: 'bl-menu bv-menu' }));
    kind.addEventListener('click', () => openMenu(kind, KINDS.map(([id, label]) => ({ label, checked: filter.kind === id ? true : undefined, onSelect: () => { filter.kind = id; paint(); view?.redraw(); } })), { className: 'bl-menu bv-menu' }));
    search.addEventListener('input', () => { filter.query = search.value.trim().toLowerCase(); view?.redraw(); });
    paint();
    const body = h('div', { class: 'bv-attn-body' });
    col.replaceChildren(h('div', { class: 'bv-attn-bar' }, [h('label', { class: 'bv-attn-find' }, [icon('search', { size: 15 }), search]), who, kind]), body);
    view = mountInbox(body, {
      agent: () => ({ id: '', name: 'your bots' }), threadIds: () => new Set(), wanted: nextArgs.skillId || '', asked: nextArgs.itemId || '',
      ...(skills ? { onCount: n => { const tab = seg.querySelector('[data-view="inbox"]'); tab?.replaceChildren('Inbox', ...(n ? [h('span', { class: 'bv-seg-n', text: ` ${n}` })] : [])); } } : {}),
      openSkill: async (row, { ask, ...options }) => {
        const card = await openSkill(byId.get(row.skill.bot_id) || row.sender, { ...options, ask: { deny: async () => { await ask.deny(); setTimeout(() => card?.close()); }, share: async () => { await ask.share(); setTimeout(() => card?.close()); } } }, row.id);
      },
      all: {
        keep: row => (!filter.botId || row.sender?.id === filter.botId || row.sender?.bot_id === filter.botId) && (!filter.kind || row.kind === filter.kind)
          && (!filter.query || `${row.subject || ''} ${row.snippet || ''} ${row.sender?.name || ''}`.toLowerCase().includes(filter.query)),
        face: row => faceOf(byId.get(row.sender?.bot_id) || byId.get(row.sender?.id) || { id: row.sender?.bot_id || row.sender?.id, name: row.sender?.name }, 24),
        who: row => byId.get(row.sender?.id)?.name || row.sender?.name || '',
      },
    });
  }

  show(name, args);
  return { dispose() { disposed = true; token += 1; skillCard?.close(false); try { view?.dispose?.(); } catch { /* going */ } head.dispose(); }, show };
}

// -- New room (seventh set): a page like making a bot. The picked bots' faces at the top, Name, Context, Choose bots;
// Cancel and gold Create room at the top right. POST /api/bot-rooms is today's call (botsNewRoom.js).
export function mountNewRoom(root) {
  const head = pageHead('New room');
  const cancel = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'cancel', text: 'Cancel', onclick: () => history.back() });
  const create = h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'create' }, [icon('check', { size: 14 }), 'Create room']);
  head.tools.append(cancel, create);
  const col = h('div', { class: 'bv-rest-col bv-newroom' });
  root.classList.add('bv-rest');
  root.replaceChildren(head.node, col);
  const picked = new Set();
  let bots = [], disposed = false, busy = false;
  const faces = h('div', { class: 'bv-newroom-faces', 'aria-hidden': 'true' });
  const name = h('input', { class: 'bv-input', maxlength: '100', 'aria-label': 'Room name', autocomplete: 'off' });
  const context = h('textarea', { class: 'bv-input bv-newroom-context', maxlength: '60', rows: '3', 'aria-label': 'Room context' });
  const count = h('span', { class: 'bv-faint' });
  const lines = h('div', { class: 'bv-newroom-bots', role: 'group', 'aria-label': 'Choose bots' });
  const problem = h('p', { class: 'bv-field-error', role: 'alert', hidden: '' });
  const paint = () => {
    const chosen = bots.filter(b => picked.has(b.id));
    faces.replaceChildren(...chosen.slice(0, 6).map(b => faceOf(b, 40)));
    count.textContent = chosen.length ? `${chosen.length} picked` : '';
    create.disabled = busy || !name.value.trim() || picked.size < 1 || picked.size > 20;
  };
  name.addEventListener('input', paint);
  async function submit() {
    if (create.disabled) return;
    busy = true; paint(); problem.hidden = true;
    try {
      const room = await api('/api/bot-rooms', { method: 'POST', toast: false, body: JSON.stringify({ name: name.value.trim(), context: context.value.trim(), bot_ids: [...picked] }) });
      if (disposed) return;
      document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsRoom', roomId: room.id } }));
    } catch (error) { if (!disposed) { problem.hidden = false; problem.textContent = messageOf(error); } }
    finally { busy = false; if (!disposed) paint(); }
  }
  create.addEventListener('click', submit);
  (async () => {
    try { const raw = await api('/api/agents', { toast: false }); bots = (Array.isArray(raw) ? raw : raw.agents || []).filter(b => !b.hidden); }
    catch (error) { col.replaceChildren(h('p', { class: 'bv-quiet', role: 'alert', text: messageOf(error) })); return; }
    if (disposed) return;
    if (!bots.length) {
      create.disabled = true;
      col.replaceChildren(h('div', { class: 'bv-ib-clear' }, [botKip({}, { size: 56, state: 'idle' }), h('p', { text: 'Create a bot first' }),
        h('button', { type: 'button', class: 'bv-btn is-gold rd-press', text: 'Make a bot', onclick: () => import('./botsCreate.js').then(m => m.openNewBot()) })]));
      return;
    }
    lines.replaceChildren(...bots.map(bot => {
      const box = h('input', { type: 'checkbox', class: 'bv-check', 'data-bot-id': bot.id, 'aria-label': bot.name });
      box.addEventListener('change', () => { if (box.checked) picked.add(bot.id); else picked.delete(bot.id); paint(); });
      return h('label', { class: 'bv-ac-row' }, [box, faceOf(bot, 22), h('span', { class: 'bv-row-title', text: bot.name }), h('span', { class: 'bv-faint bv-push-left', text: bot.role || '' })]);
    }));
    col.replaceChildren(faces,
      h('label', { class: 'bv-field' }, [h('span', { class: 'bv-field-label', text: 'Name' }), name]),
      h('label', { class: 'bv-field' }, [h('span', { class: 'bv-field-label' }, ['Context ', h('span', { class: 'bv-faint', text: 'What this room is working on' })]), context]),
      h('section', { class: 'bv-tile' }, [h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title bv-push', text: 'Choose bots' }), count]), lines]), problem);
    paint(); name.focus();
  })();
  return { dispose() { disposed = true; head.dispose(); } };
}
