import { h, Button, IconButton, openMenu, withBotColor, pickBox } from './botsUi.js';
import { icon } from './botsIcons.js';
import { withReach } from './botsEditImpact.js';
import { agentAvatar } from './agentAvatar.js';
import { openBotSettings } from './botsPanelHost.js';
import { botState, readLayout, layoutTeams, layoutDrawn, zoomAt, fitToView, fitBeside, gesture, dropTarget, clampPosition, CANVAS_KEY } from './botsTeamMapModel.js';
import { boxState } from './botsMessageModel.js';
import { teamNavigate, teamRequest, teamChanged, teamError, openTeamDialog, openTeamInstructions, openTeamMemory, openTeamSettings } from './botsTeamHost.js';

export function mount(host, ctx = {}) {
  // 2.4.0 as drawn (bots_redesign; Designs/Bots spec "Sixth set", Team map): bot rows in each team tile, handoff lines between tiles.
  const drawn = document.documentElement?.classList?.contains('bots-v24');
  let disposed = false, data = { departments: [], edges: [] }, tiles = [], active = null, ghost = null, suppressClick = false;
  let view;
  try { view = readLayout(JSON.parse(localStorage.getItem(CANVAS_KEY) || '{}')); } catch { view = readLayout(); }
  const savedView = !!(view.x || view.y || Object.keys(view.teams).length);
  // While the Message bots card is open (botsMessageCard.js): a click on a bot chooses it, and after a send each bot has its mark.
  // The map stands beside the card; the zoom and place it had come back when the card closes.
  let pick = { on: false, chosen: [], marks: null }, room = 0, held = null;
  const phone = matchMedia('(max-width: 720px)');
  const request = ctx.api || teamRequest;
  const world = h('div', { class: 'bots-team-world' });
  const surface = h('div', { class: 'bots-team-canvas', tabindex: '0', role: 'region', 'aria-label': 'Team map. Arrow keys pan. Plus and minus zoom. Zero fits.' }, [world]);
  const live = h('div', { class: 'bots-team-live', role: 'status', 'aria-live': 'polite' });
  const percent = Button({ label: 'Fit', onClick: fit });
  const lines = drawn ? document.createElementNS('http://www.w3.org/2000/svg', 'svg') : null;
  if (lines) { lines.setAttribute('class', 'bv-map-lines'); lines.setAttribute('aria-hidden', 'true'); }
  const controls = drawn ? h('div', { class: 'bots-team-zoom bv-map-zoom' }, [IconButton({ label: 'Zoom out', iconName: 'minus', onClick: () => zoom(.8) }), percent,
    IconButton({ label: 'Zoom in', iconName: 'plus', onClick: () => zoom(1.25) }), IconButton({ label: 'Fit to view', iconName: 'panel-left', onClick: fit })]) : h('div', { class: 'bots-team-zoom' }, [IconButton({ label: 'Zoom out', iconName: 'zoom-out', onClick: () => zoom(.8) }), percent,
    IconButton({ label: 'Zoom in', iconName: 'zoom-in', onClick: () => zoom(1.25) }), IconButton({ label: 'Fit to view', iconName: 'maximize', onClick: fit })]);
  host.append(surface, controls, live);
  function save() { try { localStorage.setItem(CANVAS_KEY, JSON.stringify({ ...view, ...(held || {}) })); } catch { /* Layout is optional. */ } }
  function paint() {
    world.style.transform = phone.matches ? '' : `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    surface.style.backgroundSize = `${20 * view.scale}px ${20 * view.scale}px`;
    surface.style.backgroundPosition = `${view.x}px ${view.y}px`;
    percent.textContent = `${Math.round(view.scale * 100)}%`; controls.hidden = phone.matches;
    for (const tile of tiles) {
      const node = world.querySelector(`[data-team-key="${CSS.escape(tile.id)}"]`);
      if (!node) continue;
      node.style.left = `${tile.x}px`; node.style.top = `${tile.y}px`; node.style.width = `${tile.width}px`;
      node.style.setProperty('--team-columns', tile.columns);
    }
    if (lines) drawLines();
  }
  // A handoff between bots of two teams: one quiet curve from the right side of one tile to the left side of the other.
  function drawLines() {
    const teamOf = id => tiles.find(t => t.members.some(b => b.id === id));
    const pairs = new Map();
    for (const edge of data.edges || []) {
      const a = teamOf(edge.source_bot_id || edge.requester?.bot_id), b = teamOf(edge.target_bot_id || edge.assignee_bot_id);
      if (a && b && a !== b) pairs.set([a.id, b.id].sort().join('|'), [a, b].sort((x, y) => x.x - y.x));
    }
    const paths = [...pairs.values()].map(([a, b]) => {
      const an = world.querySelector(`[data-team-key="${CSS.escape(a.id)}"]`), bn = world.querySelector(`[data-team-key="${CSS.escape(b.id)}"]`);
      if (!an || !bn) return '';
      const x1 = a.x + an.offsetWidth, y1 = a.y + an.offsetHeight * 0.4, x2 = b.x, y2 = b.y + Math.min(64, bn.offsetHeight / 2);
      const mid = (x1 + x2) / 2;
      return `<path d="M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}"/>`;
    });
    lines.innerHTML = paths.join('');
  }
  function fit() { Object.assign(view, room ? fitBeside(tiles, { width: surface.clientWidth - room, height: surface.clientHeight }) : fitToView(tiles, { width: surface.clientWidth, height: surface.clientHeight })); paint(); save(); }
  function beside(width) {
    if (width && !phone.matches) { held ||= { x: view.x, y: view.y, scale: view.scale }; room = width; fit(); }
    else { room = 0; if (held) { Object.assign(view, held); held = null; paint(); save(); } }
  }
  function picks(next) { pick = next; drawPicks(); }
  // Boxes on every bot and team while choosing; after a send, a check, a clock or a warning on each bot it was for.
  function drawPicks() {
    for (const old of world.querySelectorAll('.bv-pick, .bv-map-mark')) (old.closest('.bv-map-all') || old).remove();
    const boxes = pick.on && !pick.marks;
    for (const row of world.querySelectorAll('.bv-map-bot')) {
      const id = row.dataset.botId, on = pick.on && pick.chosen.includes(id), mark = pick.marks?.get(id);
      row.classList.toggle('is-picked', pick.marks ? pick.marks.has(id) : on);
      if (pick.on) { row.setAttribute('role', 'checkbox'); row.setAttribute('aria-checked', String(on)); } else { row.removeAttribute('role'); row.removeAttribute('aria-checked'); }
      if (boxes) row.prepend(pickBox(String(on)));
      if (mark) row.querySelector('.bv-dot').before(h('span', { class: `bv-map-mark is-${mark}`, title: { check: 'Got it', clock: 'Answers after this job', 'circle-alert': 'Not sent' }[mark] }, [icon(mark, { size: 16 })]));
    }
    if (boxes) for (const team of tiles) {
      const head = team.members.length ? world.querySelector(`[data-team-key="${CSS.escape(team.id)}"] > .bv-map-head`) : null;
      if (!head) continue;
      const state = boxState(team.members, pick.chosen);
      head.prepend(h('button', { type: 'button', class: 'bv-map-all', role: 'checkbox', 'aria-checked': state, 'aria-label': `Everyone in ${team.name}`,
        onclick: () => { if (!suppressClick) { ctx.onTag?.(team.members.map(b => b.id), state !== 'true'); world.querySelector(`[data-team-key="${CSS.escape(team.id)}"] .bv-map-all`)?.focus(); } } }, [pickBox(state)]));
    }
  }
  function zoom(factor) { view = zoomAt(view, { x: (surface.clientWidth - room) / 2, y: surface.clientHeight / 2 }, view.scale * factor); paint(); save(); }
  function menu(team, anchor) {
    if (drawn) {
      openMenu(anchor, [
        ...(ctx.onMessage && team.members.length ? [{ label: 'Message this team', iconName: 'message-square', onSelect: () => ctx.onMessage(team) }] : []),
        { label: 'Rename', iconName: 'pencil', onSelect: () => openTeamDialog({ departmentId: team.id, mode: 'rename' }) },
        { label: 'Team instructions', iconName: 'file-text', onSelect: () => openTeamInstructions({ departmentId: team.id }) },
        { label: 'Team memory', iconName: 'pin', onSelect: () => openTeamMemory({ departmentId: team.id }) },
        { label: 'Team settings', iconName: 'sliders-horizontal', onSelect: () => (ctx.onSettings ? ctx.onSettings(team) : openTeamSettings({ departmentId: team.id })) },
        { label: 'Team report', iconName: 'chart-column', onSelect: () => import('./botsActivityReport.js').then(m => m.openTeamReport({ teamId: team.id })) },
        { label: 'Suggest models', iconName: 'sparkles', onSelect: () => import('./botsActivityReport.js').then(m => m.openSuggestModels({ teamId: team.id })) },
        { label: team.paused ? 'Resume team' : 'Pause team', iconName: team.paused ? 'play' : 'pause', onSelect: () => import('./botsActivityReport.js').then(m => m.setTeamPaused(team.id, !team.paused)).then(() => ctx.onChanged?.()) },
        { label: 'Delete', iconName: 'trash-2', danger: true, onSelect: () => openTeamDialog({ departmentId: team.id, mode: 'delete' }) },
      ], { align: 'start', className: 'bl-menu bv-menu' });
      return;
    }
    openMenu(anchor, [
      { label: 'Manage bots', iconName: 'users', onSelect: () => openTeamDialog({ departmentId: team.id }) },
      { label: 'Team instructions', iconName: 'book-open', onSelect: () => openTeamInstructions({ departmentId: team.id }) },
      { label: 'Team memory', iconName: 'brain', onSelect: () => openTeamMemory({ departmentId: team.id }) },
      { label: 'Team settings', iconName: 'settings', onSelect: () => openTeamSettings({ departmentId: team.id }) },
        { label: 'Team report', iconName: 'gauge', onSelect: () => import('./botsActivityReport.js').then(m => m.openTeamReport({ teamId: team.id })) },
        { label: 'Suggest models', iconName: 'sparkles', onSelect: () => import('./botsActivityReport.js').then(m => m.openSuggestModels({ teamId: team.id })) },
        { label: team.paused ? 'Resume team' : 'Pause team', iconName: team.paused ? 'play' : 'pause', onSelect: () => import('./botsActivityReport.js').then(m => m.setTeamPaused(team.id, !team.paused)) },
      { label: 'Rename', iconName: 'pencil', onSelect: () => openTeamDialog({ departmentId: team.id, mode: 'rename' }) },
      { label: 'Delete', iconName: 'trash-2', danger: true, onSelect: () => openTeamDialog({ departmentId: team.id, mode: 'delete' }) },
    ], { align: 'end' });
  }
  // A drawn bot row: face, name, "Chief · job" or the job, the state dot; the chief's row outlined in gold. A click opens its chat.
  function botRow(bot, team) {
    const state = botState(bot);
    const dot = { needs_you: 'is-review', working: 'is-working', idle: 'is-ready', off: '' }[state.state] || '';
    const row = h('button', { type: 'button', class: `bv-map-bot rd-press${bot.chief ? ' is-chief' : ''}`, 'data-bot-id': bot.id, 'data-team-id': team.id, 'data-state': state.state, 'aria-label': `${bot.name}, ${state.label}` }, [
      agentAvatar(bot, 26), h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: bot.name || 'Bot' }), h('span', { class: 'bv-row-detail', text: [bot.chief ? 'Chief' : '', bot.title || bot.role || ''].filter(Boolean).join(' · ') })]),
      h('span', { class: `bv-dot ${dot}`, 'aria-hidden': 'true', title: state.label })]);
    row.addEventListener('click', () => { if (suppressClick) return; if (pick.on) ctx.onTag?.([bot.id]); else teamNavigate('botsShell', { agentId: bot.id }); });
    return withBotColor(row, bot.color);
  }
  function botCard(bot, team) {
    if (drawn) return botRow(bot, team);
    const state = botState(bot);
    const card = h('article', { class: 'bots-team-bot', 'data-bot-id': bot.id, 'data-team-id': team.id, 'data-state': state.state, tabindex: '0', 'aria-label': `${bot.name}, ${state.label}` });
    const tag = Button({ label: bot.name || 'Bot', onClick: () => { if (!suppressClick) ctx.onTag?.(bot.id); } });
    tag.classList.add('bots-team-bot-name');
    const main = h('div', { class: 'bots-team-bot-main' }, [agentAvatar(bot, 38), h('div', { class: 'bots-team-bot-copy' }, [
      h('div', { class: 'bots-team-name-line' }, [tag, bot.chief ? icon('crown', { size: 16, label: 'Chief of Staff' }) : null]),
      h('p', { text: bot.title || bot.role || 'No job yet' }),
    ])]);
    card.append(main, h('div', { class: 'bots-team-bot-foot' }, [
      IconButton({ label: `Chat with ${bot.name || 'bot'}`, iconName: 'message-square', onClick: () => { if (!suppressClick) teamNavigate('botsShell', { agentId: bot.id }); } }),
      IconButton({ label: `Report for ${bot.name || 'bot'}`, iconName: 'gauge', onClick: () => { if (!suppressClick) import('./botsActivityReport.js').then(m => m.openBotReport({ botId: bot.id })); } }),
      h('span', { class: 'bots-team-status' }, [h('span', { class: 'bots-status-dot', 'data-state': state.state }), h('span', { text: state.label })]),
      Button({ label: bot.model_label || bot.model_override || 'Model', onClick: () => { if (!suppressClick) openBotSettings(bot.id, { section: 'model' }); } }),
    ]));
    card.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === card) { e.preventDefault(); ctx.onTag?.(bot.id); } });
    if (data.edges.some(edge => [edge.source_bot_id, edge.target_bot_id, edge.assignee_bot_id, edge.requester?.bot_id].includes(bot.id))) card.classList.add('partner');
    return withBotColor(card, bot.color);
  }
  function refresh(next = data) {
    if (disposed) return;
    data = next; tiles = (drawn ? layoutDrawn : layoutTeams)(data.departments, view.teams, surface.clientWidth || 1100);
    if (drawn) {
      const at = pick.on && world.contains(document.activeElement) ? document.activeElement.closest('[data-bot-id]')?.dataset.botId : '';
      world.replaceChildren(lines, ...tiles.map(team => {
        const more = IconButton({ label: `Options for ${team.name}`, iconName: 'ellipsis', onClick: e => menu(team, e.currentTarget) });
        const count = team.paused ? h('span', { class: 'bv-pill', text: 'Paused' }) : h('span', { class: 'bv-faint', text: `${team.members.length} ${team.members.length === 1 ? 'bot' : 'bots'}` });
        const header = h('header', { class: 'bv-map-head', 'data-team-drag': team.id }, [h('h2', { text: team.name }), count, team.ungrouped ? null : more]);
        return h('section', { class: `bots-team-tile bv-map-tile${team.paused ? ' is-paused' : ''}`, 'data-team-key': team.id, 'aria-label': team.name }, [header,
          h('div', { class: 'bv-map-bots' }, team.members.length ? team.members.map(b => botRow(b, team)) : [h('p', { class: 'bv-faint', text: 'No bots in this team.' })])]);
      }));
      if (pick.on) drawPicks();
      if (at) world.querySelector(`.bv-map-bot[data-bot-id="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
      paint();
      return;
    }
    world.replaceChildren(...tiles.map(team => {
      const more = IconButton({ label: `Options for ${team.name}`, iconName: 'ellipsis', onClick: e => menu(team, e.currentTarget) });
      const header = h('header', { class: 'bots-team-tile-head', 'data-team-drag': team.id }, [icon('move', { size: 16 }), h('h2', { text: team.name }),
        h('span', { class: 'bots-row-hint', text: String(team.members.length) }),
        // Pause team, the kill switch, always in sight on the team's tile.
        team.ungrouped ? null : Button({ label: team.paused ? 'Resume team' : 'Pause team', iconName: team.paused ? 'play' : 'pause',
          onClick: () => import('./botsActivityReport.js').then(m => m.setTeamPaused(team.id, !team.paused)).then(() => ctx.onChanged?.()) }),
        team.ungrouped ? null : more]);
      return h('section', { class: 'bots-team-tile', 'data-team-key': team.id, 'aria-label': team.name }, [header,
        h('div', { class: 'bots-team-grid' }, team.members.length ? team.members.map(b => botCard(b, team)) : [h('p', { text: 'No bots in this team.' })])]);
    }));
    paint();
  }
  surface.addEventListener('wheel', e => {
    if (phone.matches) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { const b = surface.getBoundingClientRect(); view = zoomAt(view, { x: e.clientX - b.left, y: e.clientY - b.top }, view.scale * Math.exp(-e.deltaY * .002)); }
    else { view.x = clampPosition(view.x - e.deltaX); view.y = clampPosition(view.y - e.deltaY); }
    paint(); save();
  }, { passive: false });
  surface.addEventListener('keydown', e => {
    if (phone.matches || e.target.closest('button, input, textarea, select') || e.altKey || e.ctrlKey || e.metaKey) return;
    const pan = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (pan) { e.preventDefault(); view.x = clampPosition(view.x + pan[0]); view.y = clampPosition(view.y + pan[1]); paint(); save(); }
    else if (['+', '=', '-', '0'].includes(e.key)) { e.preventDefault(); e.key === '0' ? fit() : zoom(e.key === '-' ? .8 : 1.25); }
  });
  const worldPoint = e => { const b = surface.getBoundingClientRect(); return { x: (e.clientX - b.left - view.x) / view.scale, y: (e.clientY - b.top - view.y) / view.scale }; };
  surface.addEventListener('pointerdown', e => {
    if (phone.matches || e.button !== 0 || e.target.closest('input, textarea, select, .bots-team-tile-head button')) return;
    const bot = e.target.closest('[data-bot-id]'), team = e.target.closest('[data-team-drag]');
    active = { start: { x: e.clientX, y: e.clientY }, kind: bot ? 'bot' : team ? 'team' : 'pan', botId: bot?.dataset.botId, teamId: bot?.dataset.teamId || team?.dataset.teamDrag,
      view: { ...view }, pos: { ...tiles.find(t => t.id === (bot?.dataset.teamId || team?.dataset.teamDrag)) }, node: bot || team, pointer: e.pointerId, moving: false };
  });
  surface.addEventListener('pointermove', e => {
    if (!active) return;
    const kind = gesture(active.start, { x: e.clientX, y: e.clientY }, active.kind);
    if (kind === 'click') return;
    if (!active.moving) {
      active.moving = true; surface.setPointerCapture?.(active.pointer); active.node?.classList.add('moving');
      if (kind === 'bot') { ghost = h('div', { class: 'bots-team-ghost', text: 'Move bot to a team' }); surface.append(ghost); }
    }
    const dx = e.clientX - active.start.x, dy = e.clientY - active.start.y;
    if (kind === 'pan') { view.x = clampPosition(active.view.x + dx); view.y = clampPosition(active.view.y + dy); }
    if (kind === 'team') { const tile = tiles.find(t => t.id === active.teamId); tile.x = clampPosition(active.pos.x + dx / view.scale); tile.y = clampPosition(active.pos.y + dy / view.scale); }
    if (kind === 'bot') {
      const target = dropTarget(worldPoint(e), tiles, active.teamId);
      for (const node of world.children) node.classList.toggle('drop', node.dataset.teamKey === target?.id);
      const b = surface.getBoundingClientRect(); ghost.style.left = `${e.clientX - b.left + 12}px`; ghost.style.top = `${e.clientY - b.top + 12}px`;
      ghost.textContent = target ? `Move to ${target.name}` : 'Choose another team';
    }
    paint();
  });
  const finish = async (e, cancelled = false) => {
    const drag = active; if (!drag) return;
    active = null; drag.node?.classList.remove('moving'); ghost?.remove(); ghost = null;
    for (const node of world.children) node.classList.remove('drop');
    if (!drag.moving) return;
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
    if (cancelled) { view = drag.view; refresh(); return; }
    if (drag.kind === 'team') { const tile = tiles.find(t => t.id === drag.teamId); view.teams[drag.teamId] = { x: tile.x, y: tile.y }; }
    if (drag.kind === 'bot') {
      const target = dropTarget(worldPoint(e), tiles, drag.teamId);
      if (target) {
        const ok = await (ctx.confirm || (async message => (await import('./api.js')).confirmDialog({ title: message, message: 'Its shared team context will change.', confirmLabel: 'Move bot', danger: false })))(`Move this bot to ${target.name}?`);
        if (ok && !disposed) try { const id = drag.botId, change = { section: target.ungrouped ? '' : target.name }; await withReach(id, change, () => request(`/api/agents/${encodeURIComponent(id)}`, { method: 'PATCH', body: change })); teamChanged(); ctx.onChanged?.(); }
        catch (error) { live.textContent = teamError(error); (ctx.toast || (await import('./api.js')).toast)(`The bot was not moved. ${teamError(error)}`, 'error'); }   // `live` is only for a screen reader
      }
    }
    save();
  };
  surface.addEventListener('pointerup', e => finish(e)); surface.addEventListener('pointercancel', e => finish(e, true));
  surface.addEventListener('click', e => { if (suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  const resize = () => { if (!active) { refresh(); paint(); } };
  phone.addEventListener('change', resize);
  // Drawn in the next frame: inside the observer's own delivery it can resize what is watched (a "ResizeObserver loop" error).
  let resizeFrame = 0;
  const observer = new ResizeObserver(() => { cancelAnimationFrame(resizeFrame); resizeFrame = requestAnimationFrame(() => { if (!disposed) resize(); }); }); observer.observe(surface);
  return { refresh, fit, beside, picks, get view() { return view; }, initialFit() { if (savedView) return; if (drawn) { Object.assign(view, { x: 0, y: 0, scale: 1 }); paint(); } else fit(); },
    sent(ids) { for (const id of ids) { const card = world.querySelector(`[data-bot-id="${CSS.escape(id)}"]`); card?.classList.add('sent'); setTimeout(() => card?.classList.remove('sent'), 1400); } },
    select(ids) { for (const node of world.querySelectorAll('[data-bot-id]')) node.classList.toggle('selected', ids.includes(node.dataset.botId)); },
    destroy() { disposed = true; observer.disconnect(); cancelAnimationFrame(resizeFrame); phone.removeEventListener('change', resize); active = null; surface.remove(); controls.remove(); live.remove(); } };
}
