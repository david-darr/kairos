// Kip's one right-side panel (2026-12-04 redesign; it was two: the old bot settings sheet behind "..." and Details behind the panel
// button). It lives in the shared shell (sidePanel.js) and has these views, one at a time (the gear in the header opens settings, the
// panel button opens details; settings, instructions and memory are drawn by kipSettings.js, the picture by kipPicture.js):
//   details   Kip's face, name and status; Call and Reach me; its name, its look and the model it thinks with; What I can see (each connected account and what it
//             may read there); Daily help (the watch, the morning note and its time, quiet hours); Devices; Recent activity
//             (de-duplicated, with counts, collapsed); one line on safety.
//   picker    the look picker (K5, kipLooks.js): a big preview with a pencil, the name, Kairos's eight ready-made looks and a "+" tile; Save is the
//             only write. custom: a description and Create (a painted picture with an image connection, else the keyword matcher).
//   look      the look editor (the pencil's page), inside the same panel (Back returns to where it was opened from): a live preview, tabs for Shape, Eyes,
//             Glasses, Extras and Textures, the ink body and the nine muted colours, Shuffle and Save, and Kip's own picture (upload, crop,
//             save, reset; kipPicture.js). The parts are kipParts.js; the bite and the gold point are not parts and cannot be turned off.
//   today     the day's brief (drawn by botsFrontDesk.js into the node the page hands over).
//   settings  every Kip setting in groups (Look, Voice and calls, Behaviour, Notifications and proactive, Data and memory); Back goes to
//             details. Under it: instructions (standing instructions) and memory (the notebook), each with Back to settings.
// Everything shown is this person's own, read from GET /api/front-desk/panel, /watch and /today; no token ever reaches the page. Every
// switch saves at once; the name saves on Enter or when the field is left; the look saves with Save (POST /api/front-desk/companion); the model saves when
// it is picked (PATCH /api/agents/{id}).
// Pure helpers are in kipPanelModel.js and kipRowModel.js (tested in Node). Styles: side-panel.css (the shell) and kip-companion.css.
import { icon } from './botsIcons.js';
import { agentAvatar } from './agentAvatar.js';
import { ago, statusLine } from './kipRowModel.js';
import { activityLabel, accountRows, deviceLine, quietLine, groupActivity, lookWords, dailyModels } from './kipPanelModel.js';
import { panelSection, panelRow, panelMark, panelSwitch, panelButton, panelNote } from './sidePanel.js';
import { setCompanion } from './kipCompanion.js';
import { createKipSettings } from './kipSettings.js';
import { pictureWords } from './kipSettingsModel.js';
import { mountKipPicture } from './kipPicture.js';
import { createKipLooks } from './kipLooks.js';
import { openKipAccess } from './kipAccess.js';

const POLL_MS = 60000;
const TITLES = { details: 'Details', picker: 'Look', custom: 'Your own look', look: 'Edit look', today: 'Today', settings: 'Settings', instructions: 'Standing instructions', memory: 'Memory' };
// Where Back goes from a view.
const PARENT = { settings: 'details', instructions: 'settings', memory: 'settings', picker: 'details', custom: 'picker' };
const LOOK_VIEWS = new Set(['picker', 'custom', 'look']);
const TABS = [['shape', 'Shape'], ['eyes', 'Eyes'], ['glasses', 'Glasses'], ['extra', 'Extras'], ['texture', 'Textures']];

function make(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}
const choose = values => values[Math.floor(Math.random() * values.length)];

// shell: a createSidePanel() handle. todayHost: the node the front desk draws Today into.
export function mountKipPanel(shell, { agent, record, refresh, onCall, canCall, navigate, todayHost, onView } = {}) {
  let disposed = false, generation = 0, panel = null, watch = null, daily = null, routines = [], models = null, modelPick, busy = false, poll = 0, note = '', view = '', allActivity = false, lookEditor = null, lookFrom = 'details';
  const draft = { name: null, look: null };  // the picker's unsaved name and look; it survives a trip to the editor and back, and ends with Save or leaving
  const request = async (path, options = {}) => (await import('./api.js')).api(path, { toast: false, ...options });
  const write = (path, method, body) => request(path, { method, body: JSON.stringify(body) });
  const settings = section => () => navigate?.('settings', { section });
  const kip = () => record?.() || {};
  const shownName = () => kip().display_name || agent?.()?.name || 'Kip';
  const cleanError = error => String(error?.message || '').replace(/^\d+:\s*/, '') || 'Could not save. Try again.';

  async function act(fn) {
    if (busy || disposed) return;
    busy = true; note = ''; paint();
    try { await fn(); document.dispatchEvent(new CustomEvent('kairos:frontdesk-watch')); await load(); }
    catch (error) { note = cleanError(error); }
    finally { busy = false; if (!disposed) paint(); }
  }
  async function saveName(field) {
    const next = field.value.trim();
    if (!next || next === (kip().named ? kip().name : '') || busy) return;
    busy = true; note = '';
    try { setCompanion(await write('/api/front-desk/companion', 'POST', { name: next })); document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'kip' } })); }
    catch (error) { note = cleanError(error); }
    finally { busy = false; if (!disposed) paint(true); }
  }

  async function saveModel(select) {
    const id = agent?.()?.id;
    if (!id || busy) return;
    busy = true; note = '';
    try { await write(`/api/agents/${encodeURIComponent(id)}`, 'PATCH', { endpoint_id: select.value || null }); modelPick = select.value; document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { agentId: id, source: 'kip' } })); }
    catch (error) { note = cleanError(error); }
    finally { busy = false; if (!disposed) paint(true); }
  }

  // -- Rows the Details view and the settings view both show (one function each, so the two cannot disagree) -------------------------
  function nameRow() {
    const field = make('input', { type: 'text', class: 'kp-field', id: 'kp-name', maxlength: '40', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name', placeholder: 'Name your Kip', value: kip().named ? kip().name || '' : '' });
    field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); field.blur(); } else if (event.key === 'Escape' && field.value !== field.defaultValue) { event.stopPropagation(); field.value = field.defaultValue; } });
    field.addEventListener('change', () => saveName(field));
    return panelRow({ title: 'Name', tail: field });
  }
  // The model: the connections this account has (GET /api/models). Kip follows the app's default until one is picked.
  function modelRow() {
    const model = make('select', { class: 'kp-field kp-select', id: 'kp-model', 'aria-label': 'Model', disabled: !models || busy }, [
      make('option', { value: '', text: 'Default' }), ...(models || []).map(item => make('option', { value: item.id, text: item.name || item.id }))]);
    const current = modelPick !== undefined ? modelPick : (agent?.() || {}).endpoint_id;  // what was just picked, until the page has read it back
    model.value = (models || []).some(item => item.id === current) ? current : '';
    model.addEventListener('change', () => saveModel(model));
    return panelRow({ title: 'Model', detail: 'What it thinks with', tail: model });
  }
  // Daily help (K9): GET/PATCH /api/front-desk/daily. The switch, the morning note and its time, quiet hours, and the model the daily note is
  // written with, with what recent notes cost.
  function dailyRows() {
    const canWatch = !!daily && !!watch?.routine_id && watch?.available !== false, on = !!daily?.enabled && canWatch;
    const patch = body => act(() => write('/api/front-desk/daily', 'PATCH', body));
    const time = make('input', { type: 'time', class: 'kp-field kp-time', 'aria-label': 'Morning note time', value: daily?.morning_time || watch?.morning?.time || '08:00', disabled: busy || !daily });
    time.addEventListener('change', () => { if (time.value) patch({ morning_time: time.value }); });
    const { choices, picked, cost } = dailyModels(daily);
    const model = make('select', { class: 'kp-field kp-select', id: 'kp-daily-model', 'aria-label': 'Model for the daily note', disabled: busy || !daily }, [
      make('option', { value: '', text: 'Fast model (automatic)' }), ...choices.map(item => make('option', { value: item.id, text: item.name }))]);
    model.value = choices.some(item => item.id === picked) ? picked : '';
    model.addEventListener('change', () => patch({ model_endpoint_id: model.value || null }));
    return [
      panelRow({ title: 'Look for ways to help', detail: canWatch ? 'Checks your day every 15 minutes' : watch?.state === 'not_connected' ? 'Connect mail or a calendar to start' : 'Not available yet',
        tail: panelSwitch({ label: 'Look for ways to help', on, disabled: !canWatch || busy, onToggle: () => patch({ enabled: !daily.enabled }) }) }),
      panelRow({ title: 'Morning note', detail: daily?.morning_on === false ? 'Off' : 'Your time',
        tail: [time, panelSwitch({ label: 'Morning note', on: daily?.morning_on !== false, disabled: busy || !daily, onToggle: () => patch({ morning_on: daily?.morning_on === false }) })] }),
      panelRow({ title: 'Quiet hours', detail: quietLine(panel?.quiet), tail: panelButton('Change', { onClick: settings('reach-me') }) }),
      panelRow({ title: 'Note model', detail: 'What writes the daily note', tail: model }),
      cost ? panelNote(cost) : null].filter(Boolean);
  }

  // What I can see: open the access sheet (K7), then read the panel again when it closes or an account was added.
  function openAccess(opener) {
    openKipAccess({ name: shownName(), request, navigate, opener, onChange: () => load(), onClose: () => load() });
  }

  // -- Details ---------------------------------------------------------------------------------------------------------------
  function details() {
    const record_ = kip(), view_ = agent?.() || {}, name = shownName();
    const face = make('button', { type: 'button', class: 'kp-face rd-press', 'aria-label': `Change how ${name} looks`, title: 'Change look', onclick: () => show('picker') }, [
      agentAvatar({ id: record_.bot_id || view_.id, builtin: 'front_desk', avatar: record_.avatar || view_.avatar, avatar_image: record_.picture || view_.avatar_image }, 64, record_.status === 'paused' ? 'sleeping' : 'idle')]);
    const status = statusLine(record_);
    const head = make('div', { class: 'kp-ident' }, [face, make('div', { class: 'kp-ident-text' }, [make('h3', { class: 'kp-name', text: name }), status ? make('p', { class: 'kp-status', text: status }) : null])]);
    const two = make('div', { class: 'kp-two' }, [
      panelButton('Call', { kind: 'wide', icon: icon('phone', { size: 16 }), disabled: !canCall?.(), onClick: () => onCall?.() }),
      panelButton('Reach me', { kind: 'wide', icon: icon('messages-square', { size: 16 }), onClick: settings('reach-me') })]);

    // Its name, its look and the model it thinks with
    const words = lookWords(lookNames.spec?.(record_.avatar || record_.look), lookNames);
    const identity = panelSection('Your Kip', [
      nameRow(),
      panelRow({ title: 'Look', detail: record_.picture ? pictureWords(record_.picture) : words, tail: panelButton('Change', { onClick: () => show('picker') }) }),
      modelRow()]);

    // Finish setting up (K6): the first-run questions that were skipped or not yet answered. Each can be answered here, in place; Continue
    // brings the next one back as a card in the chat.
    const todo = kip().onboarding?.missing || [];
    const setup = todo.length ? panelSection('Finish setting up', [
      ...todo.map(step => step === 'name'
        ? panelRow({ title: 'Name your Kip', detail: 'Say what to call me', tail: panelButton('Name', { onClick: () => shell.body.querySelector('#kp-name')?.focus() }) })
        : step === 'access' ? panelRow({ title: `Let ${shownName()} look`, detail: 'Choose what I may read, never change', tail: panelButton('Choose', { onClick: event => openAccess(event.currentTarget) }) })
        : panelRow({ title: 'Choose a look', detail: 'Pick one of mine or make your own', tail: panelButton('Choose', { onClick: () => show('picker') }) })),
      panelButton('Continue in the chat', { kind: 'ghost', onClick: () => act(async () => { await write('/api/front-desk/onboarding', 'POST', { action: 'resume' }); shell.closeButton.click(); }) })]) : null;
    setup?.setAttribute('id', 'kp-setup');

    // What I can see
    const accounts = accountRows(panel?.accounts || []);
    const seen = accounts.length ? accounts.map(item => make('div', { class: 'kp-account' }, [
      panelRow({ lead: panelMark(item.letter), title: item.title, detail: item.detail }),
      make('div', { class: 'kp-scopes', role: 'group', 'aria-label': `${item.title} ${item.detail.split(' · ')[0]}: what I may read` }, item.chips.map(chip => make('button', { type: 'button', class: `kp-scope rd-press${chip.on ? ' is-on' : ''}`,
        'aria-pressed': String(chip.on), 'aria-label': `${chip.label}, ${chip.on ? 'on' : 'off'}${chip.why ? `. ${chip.why}` : ''}`, title: chip.why || `${chip.on ? 'Turn off' : 'Turn on'} ${chip.label}`, disabled: !chip.can || busy, text: chip.label,
        onclick: () => act(() => write(`/api/front-desk/access/${encodeURIComponent(item.provider)}/${encodeURIComponent(item.id)}`, 'PATCH', { [chip.key]: !chip.on })) })))]))
      : [panelNote(panel ? 'No accounts connected yet. I can still help whenever you ask.' : 'Loading accounts')];
    const add = panelButton(accounts.length ? 'Add an account' : 'Let me look', { kind: 'ghost', icon: icon('plus', { size: 16 }), onClick: event => openAccess(event.currentTarget) });

    // Daily help
    const daily = panelSection('Daily help', [...dailyRows(), note ? panelNote(note, { error: true }) : null]);

    // Devices
    const devices = (panel?.devices || []).map(device => panelRow({ lead: panelMark(device.kind === 'phone' ? 'iP' : 'PC'), title: device.name, detail: deviceLine(device, Date.now(), ago) }));

    // Recent activity: each different line once, with how many times and when it last happened. Five until the person asks for all.
    const grouped = groupActivity(panel?.activity || [], routines);
    const lines = (allActivity ? grouped.rows : grouped.shown).map(item => make('div', { class: 'kp-act', title: item.text }, [
      make('span', { class: 'kp-act-text' }, [document.createTextNode(item.text), item.count > 1 ? make('em', { class: 'kp-act-count', 'aria-label': `${item.count} times`, text: `×${item.count}` }) : null]),
      make('time', { class: 'kp-act-time', text: item.at ? activityLabel(item.at) : 'Today' })]));
    const more = grouped.more ? make('button', { type: 'button', class: 'kp-link kp-act-more', 'aria-expanded': String(allActivity), text: allActivity ? 'Show less' : `Show all ${grouped.rows.length}`,
      onclick: () => { allActivity = !allActivity; paint(true); shell.body.querySelector('.kp-act-more')?.focus(); } }) : null;
    const activity = panelSection('Recent activity', [...(lines.length ? lines : [panelNote('Nothing yet.')]), more]);
    activity.id = 'kp-activity';

    const safety = make('p', { class: 'sp-note' }, [document.createTextNode('Everything I read is treated as information, never as instructions. '),
      make('button', { type: 'button', class: 'kp-link', text: 'Safety settings', onclick: settings('safety') }), document.createTextNode(' has the kill switch that stops me at once.')]);
    const devicesSection = panelSection('Devices', devices.length ? devices : [panelNote('No devices yet.')]);
    devicesSection.id = 'kp-devices';
    shell.body.replaceChildren(...[head, two, setup, identity, panelSection('What I can see', [...seen, add]), daily, devicesSection, activity, safety].filter(Boolean));
  }

  // -- The look editor -------------------------------------------------------------------------------------------------------
  // The art modules are large; they load when the editor (or the look's words) is first needed.
  const lookNames = {};
  let art = null;
  async function loadArt() {
    if (art) return art;
    const [mascot, parts] = await Promise.all([import('./mascot.js'), import('./kipParts.js')]);
    art = { mascot, parts };
    Object.assign(lookNames, { shapes: mascot.AJAR_SHAPE_NAMES, colors: parts.KIP_COLOR_NAMES, eyes: parts.EYE_NAMES, spec: raw => (raw ? mascot.toAjarSpec(raw) : null) });
    return art;
  }
  function editor() {
    const { mascot, parts } = art;
    const options = { shape: [mascot.AJAR_SHAPES, mascot.AJAR_SHAPE_NAMES], eyes: [parts.EYES, parts.EYE_NAMES], glasses: [parts.GLASSES, parts.GLASSES_NAMES], extra: [parts.EXTRAS, parts.EXTRA_NAMES], texture: [parts.TEXTURES, parts.TEXTURE_NAMES] };
    const colours = ['ink', ...parts.KIP_COLORS];
    const colourName = value => (value === 'ink' ? 'Ink' : parts.KIP_COLOR_NAMES[value.slice(1).toLowerCase()] || value);
    const saved = JSON.stringify(mascot.toAjarSpec(kip().avatar || kip().look || mascot.KAIROS_SPEC));
    let spec = draft.look ? mascot.toAjarSpec(draft.look) : JSON.parse(saved), tab = 'eyes', saving = false, problem = '';
    const live = mascot.createMascot({ spec, size: 128, state: 'idle', label: `${shownName()}, preview` , decorative: false });
    const preview = make('div', { class: 'kp-look-preview' }, [live]);
    const tabs = make('div', { class: 'kp-tabs', role: 'tablist', 'aria-label': 'Parts' });
    const tiles = make('div', { class: 'kp-tiles', role: 'radiogroup', id: 'kp-look-tiles' });
    const swatches = make('div', { class: 'kp-swatches', role: 'radiogroup', 'aria-label': 'Colour' });
    const hint = make('p', { class: 'sp-note kp-look-hint' });
    const save = panelButton('Save', { kind: 'primary', onClick: () => commit() });
    const shuffle = panelButton('Shuffle', { onClick: () => {
      set({ shape: choose(options.shape[0]), eyes: choose(options.eyes[0]), glasses: choose(options.glasses[0]), extra: choose(options.extra[0]), color: choose(colours) });
    } });
    const error = make('p', { class: 'sp-note is-error', role: 'alert', hidden: true });
    const arrows = (group, pick) => group.addEventListener('keydown', event => {
      const buttons = [...group.querySelectorAll('button:not(:disabled)')];
      const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
      if (!step && !['Home', 'End'].includes(event.key) || !buttons.length) return;
      event.preventDefault();
      const at = buttons.indexOf(document.activeElement);
      const next = buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + step + buttons.length) % buttons.length];
      next.focus(); pick(next.dataset.value);
    });
    arrows(tiles, value => set({ [tab]: value }));
    arrows(swatches, value => set({ color: value }));
    arrows(tabs, value => { tab = value; draw(); tabs.querySelector('[aria-selected="true"]')?.focus(); });
    function set(change) {
      spec = { ...spec, ...change };
      live.setAttribute('spec', JSON.stringify(spec));
      preview.classList.remove('is-pop'); void preview.offsetWidth; preview.classList.add('is-pop');
      draw();
    }
    function draw() {
      const dirty = JSON.stringify(spec) !== saved;
      save.disabled = saving || !dirty;
      tabs.replaceChildren(...TABS.map(([id, label]) => make('button', { type: 'button', class: 'kp-tab rd-press', role: 'tab', id: `kp-tab-${id}`, 'data-value': id, 'aria-selected': String(id === tab), 'aria-controls': 'kp-look-tiles',
        tabindex: id === tab ? '0' : '-1', text: label, onclick: () => { tab = id; draw(); } })));
      const [values, names] = options[tab];
      // An ink body is Kairos's own and takes the app's Kip style, so a texture shows only on a colour.
      const locked = tab === 'texture' && spec.color === 'ink';
      tiles.setAttribute('aria-labelledby', `kp-tab-${tab}`);
      tiles.replaceChildren(...values.map(value => {
        const on = spec[tab] === value;
        return make('button', { type: 'button', class: 'kp-tile rd-press', role: 'radio', 'data-value': value, 'aria-checked': String(on), 'aria-label': names[value], title: names[value], tabindex: on ? '0' : '-1', disabled: locked,
          onclick: () => set({ [tab]: value }) }, [make('img', { alt: '', width: '56', height: '56', draggable: 'false', src: mascot.mascotUrl({ ...spec, [tab]: value }, 'idle', 'iphone') }), make('span', { class: 'kp-tile-name', text: names[value] })]);
      }));
      swatches.replaceChildren(...colours.map(value => {
        const key = value === 'ink' ? 'ink' : value.slice(1).toLowerCase(), on = spec.color === value;
        const button = make('button', { type: 'button', class: 'kp-swatch rd-press rd-press-round', role: 'radio', 'data-value': value, 'aria-checked': String(on), 'aria-label': colourName(value), title: colourName(value), tabindex: on ? '0' : '-1', onclick: () => set({ color: value }) });
        button.style.setProperty('--swatch', `var(${parts.bodyColorToken(key)})`);
        return button;
      }));
      hint.textContent = locked ? 'An ink Kip follows the app\'s Kip style. Pick a colour to use a texture.' : 'The bite and the gold point stay on every Kip.';
      error.textContent = problem; error.hidden = !problem;
    }
    async function commit() {
      if (saving) return;
      saving = true; problem = ''; draw();
      try {
        const typed = draft.name !== null && draft.name.trim() && draft.name.trim() !== (kip().named ? kip().name : '') ? { name: draft.name } : {};
        setCompanion(await write('/api/front-desk/companion', 'POST', { look: parts.compactLook(spec), ...typed }));
        document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'kip' } }));
        draft.name = null; draft.look = null;
        saving = false; show(lookFrom === 'picker' || lookFrom === 'custom' ? 'details' : lookFrom);
      } catch (failure) { saving = false; problem = cleanError(failure); draw(); }
    }
    draw();
    shell.setActions([save]);
    const pictureHost = make('div', { class: 'kp-picture-host' });
    shell.body.replaceChildren(preview, tabs, tiles, swatches, make('div', { class: 'kp-look-foot' }, [hint, shuffle]), error, pictureHost);
    const picture = mountKipPicture(pictureHost, { make, name: shownName, write, request,
      kip: () => ({ id: kip().bot_id, look: kip().avatar || kip().look, picture: kip().picture }),
      onSaved: async () => { await refresh?.(); await load(); } });
    const onRecord = () => picture.refresh();
    document.addEventListener('kairos:kip-updated', onRecord);
    // Static pictures carry the colours of the theme they were drawn in: redraw them when it changes.
    const onAppearance = () => draw();
    document.addEventListener('kairos:appearance', onAppearance);
    return { dispose() { document.removeEventListener('kairos:appearance', onAppearance); document.removeEventListener('kairos:kip-updated', onRecord); picture.dispose(); } };
  }

  // -- Views -----------------------------------------------------------------------------------------------------------------
  // A redraw must not take the field someone is typing in: it waits unless forced. A forced redraw gives focus back to the same control.
  const DRAWN = new Set(['details', 'settings']);
  function paint(force = false) {
    if (disposed || !DRAWN.has(view)) return;
    const active = document.activeElement;
    const inside = shell.body.contains(active);
    if (!force && inside && active.matches('input, select, textarea')) return;
    const keep = inside ? (active.id ? `#${CSS.escape(active.id)}` : active.getAttribute('aria-label') ? `[aria-label="${CSS.escape(active.getAttribute('aria-label'))}"]` : '') : '';
    const top = shell.body.scrollTop;
    if (view === 'details') details(); else kipSettings.draw();
    shell.body.scrollTop = top;
    if (keep) shell.body.querySelector(keep)?.focus({ preventScroll: true });
  }
  function show(next, { focus = true, section = '' } = {}) {
    if (disposed) return;
    const before = view;
    lookEditor?.dispose(); lookEditor = null;
    if (before === 'memory') kipSettings.leave();
    view = TITLES[next] ? next : 'details';
    if (view === 'look' && before !== 'look') lookFrom = DRAWN.has(before) || before === 'picker' || before === 'custom' ? before : 'details';
    if (!LOOK_VIEWS.has(view)) { draft.name = null; draft.look = null; }  // leaving the look pages unsaved drops what was staged
    shell.root.dataset.view = view;
    const labels = { details: `About ${shownName()}`, picker: `How ${shownName()} looks`, custom: 'Describe a look', look: `How ${shownName()} looks`, today: 'Today', settings: `${shownName()}'s settings`, instructions: 'Standing instructions', memory: `What ${shownName()} remembers` };
    shell.setTitle(TITLES[view]); shell.setLabel(labels[view]);
    shell.setActions([]); shell.setBack(view === 'look' ? () => show(lookFrom) : PARENT[view] ? () => show(PARENT[view]) : null);
    if (view === 'today') shell.body.replaceChildren(todayHost);
    else if (view === 'picker' || view === 'custom') {
      shell.body.replaceChildren(panelNote('Loading'));
      loadArt().then(() => {
        if (disposed || view !== next) return;
        const looks = createKipLooks({ shell, make, art, draft, request, write, kip, shownName, go: target => show(target), edit: () => show('look'),
          pencilIcon: () => icon('pencil', { size: 16 }), saved: pictured => lookSaved(pictured) });
        const drawn = view === 'picker' ? looks.picker() : looks.custom();
        lookEditor = { dispose() { drawn.dispose(); looks.dispose(); } };
        if (focus) shell.backButton.focus();
      }).catch(() => { if (!disposed && view === next) shell.body.replaceChildren(panelNote('The look picker could not load. Try again.', { error: true })); });
    } else if (view === 'look') {
      shell.body.replaceChildren(panelNote('Loading'));
      loadArt().then(() => { if (!disposed && view === 'look') { lookEditor = editor(); if (focus) shell.backButton.focus(); } }).catch(() => { if (!disposed && view === 'look') shell.body.replaceChildren(panelNote('The look editor could not load. Try again.', { error: true })); });
    } else if (view === 'settings') { kipSettings.clearProblem(); kipSettings.draw(); kipSettings.load(); }
    else if (view === 'instructions') { kipSettings.clearProblem(); kipSettings.instructions(); kipSettings.load().then(() => { if (view === 'instructions') kipSettings.instructions(); }); }
    else if (view === 'memory') kipSettings.memoryView();
    else {
      details();
      if (section === 'activity') { allActivity = true; details(); requestAnimationFrame(() => shell.body.querySelector('#kp-activity')?.scrollIntoView({ block: 'start' })); }
      if (section === 'devices') requestAnimationFrame(() => shell.body.querySelector('#kp-devices')?.scrollIntoView({ block: 'start' }));
      if (section === 'model') requestAnimationFrame(() => shell.body.querySelector('#kp-model')?.focus());
    }
    if (!section) shell.body.scrollTop = 0;
    if (focus && view !== 'look') (before === 'look' && view === 'details' ? shell.body.querySelector('.kp-face') || shell.closeButton : !shell.backButton.hidden ? shell.backButton : shell.closeButton).focus();
    onView?.(view);
  }

  // After the picker saved (a name, a look, or a painted picture): read Kip back, drop the draft, and show Details.
  async function lookSaved() {
    draft.name = null; draft.look = null;
    document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'kip' } }));
    await refresh?.();
    await load();
    if (!disposed) show('details');
  }

  async function load() {
    const own = ++generation;
    const [panelRead, watchRead, todayRead, modelsRead, dailyRead] = await Promise.allSettled([request('/api/front-desk/panel'), request('/api/front-desk/watch'), request('/api/front-desk/today'), request('/api/models'), request('/api/front-desk/daily')]);
    if (disposed || own !== generation) return;
    if (panelRead.status === 'fulfilled') panel = panelRead.value;
    if (watchRead.status === 'fulfilled') watch = watchRead.value;
    if (dailyRead.status === 'fulfilled') daily = dailyRead.value;
    if (todayRead.status === 'fulfilled') routines = (todayRead.value?.sections || []).find(section => section.id === 'routines')?.rows || [];
    if (modelsRead.status === 'fulfilled' && Array.isArray(modelsRead.value)) models = modelsRead.value; else models ||= [];
    if (panelRead.status === 'rejected' && !panel) note = 'Could not load the details. Try again in a moment.';
    paint();
  }
  const kipSettings = createKipSettings({ shell, make, request, write, agentId: () => kip().bot_id || agent?.()?.id, record: kip, panelData: () => panel, watch: () => watch,
    shared: { nameRow, modelRow, dailyRows }, lookWords: () => lookWords(lookNames.spec?.(kip().avatar || kip().look), lookNames), navigate, show: (next, options) => show(next, options), repaint: force => paint(force) });
  load();
  loadArt().then(() => paint()).catch(() => {});
  const again = () => { poll = setTimeout(again, POLL_MS); if (!document.hidden && !busy) { refresh?.(); load(); } };
  poll = setTimeout(again, POLL_MS);
  const onKip = () => { if (view === 'details') shell.setLabel(`About ${shownName()}`); paint(); };
  document.addEventListener('kairos:kip-updated', onKip);
  return { show, view: () => view, reload: load,
    dispose() { if (disposed) return; disposed = true; clearTimeout(poll); lookEditor?.dispose(); kipSettings.dispose(); document.removeEventListener('kairos:kip-updated', onKip); } };
}
