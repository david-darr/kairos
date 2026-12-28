// Bots settings as a page (2.4.0, bots_redesign; Designs/Bots spec "Seventh set", the canvas's set boards): Bots, Voice,
// Computers, Usage and Backup in the top bar. Every value reads and saves through the routes the Settings pages use
// (botsSettingsBots.js, botsCallBar.js mountLiveSettings, botsSettingsComputers.js, botsSettingsUsage.js, botsBackup.js).
// Interface (Simple / Advanced) is not drawn: the drawn app has one interface.
import { capRow, readBotCap } from './botsChatCap.js';
import { api } from './api.js';
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { pageHead, faceOf } from './botsRestPages.js';
import { applyBotsPrefs, getPref, setPref, sidebarDensity, setSidebarDensity } from './botsPrefs.js';
import { periodRange } from './botsUsageModel.js';

const VIEWS = [['bots', 'Bots'], ['voice', 'Voice'], ['computers', 'Computers'], ['usage', 'Usage'], ['backup', 'Backup']];
const VOICES = ['marin', 'cedar', 'coral', 'sage', 'ash'];

// title: a heading, or [heading, count] (the count drawn dim after it).
const group = (title, rows, extra = {}) => [title ? h('h2', { class: 'bv-set-group' }, Array.isArray(title) ? [title[0], h('span', { class: 'bv-set-count', text: String(title[1]) })] : [title]) : null, h('section', { class: 'bv-tile bv-set-tile', ...extra }, rows)].filter(Boolean);
const line = (title, control, detail = '') => h('div', { class: 'bv-ac-row bv-set-row' }, [h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: title }), detail ? h('span', { class: 'bv-row-detail', text: detail }) : null]), control]);
const button = (label, onclick, cls = '', iconName = '') => h('button', { type: 'button', class: `bv-btn rd-press ${cls}`, onclick }, [iconName ? icon(iconName, { size: 13 }) : null, label]);
function seg(label, options, value, onChange) {
  const node = h('div', { class: 'bv-seg', role: 'radiogroup', 'aria-label': label });
  const paint = current => node.replaceChildren(...options.map(([v, text]) => h('button', { type: 'button', role: 'radio', class: 'rd-press', 'data-value': v, 'aria-checked': String(v === current), text,
    onclick: () => { paint(v); onChange(v); } })));
  paint(value);
  return node;
}
function toggle(label, on, onChange) {
  const sw = h('button', { type: 'button', role: 'switch', class: 'bv-switch rd-press', 'aria-label': label, 'aria-checked': String(!!on) }, [h('i')]);
  sw.addEventListener('click', () => { const next = sw.getAttribute('aria-checked') !== 'true'; sw.setAttribute('aria-checked', String(next)); onChange(next); });
  return sw;
}
const unread = text => h('p', { class: 'bv-quiet', role: 'alert', text });
// A number in a pill: the drawn control for a count (Thread concurrency, Running computers, Idle minutes).
// Money as drawn: two decimals ($12.40).
const money = n => `$${(Number(n) || 0).toFixed(2)}`;
// A number pill with its unit inside it ("30 days", "500 MB").
const unitPill = (input, unit, before = false) => h('label', { class: `bv-pill-unit${before ? ' is-before' : ''}` }, before ? [h('span', { text: unit }), input] : [input, h('span', { text: unit })]);
const numberPill = (label, value, min, max, step = 1) => h('input', { type: 'number', class: 'bv-pill-input', 'aria-label': label, min: String(min), max: String(max), step: String(step), value: String(value ?? '') });

export function mountBotsSettings(root, { view: first = 'bots' } = {}) {
  const head = pageHead('Bots settings');
  const tabs = h('div', { class: 'bv-seg', role: 'tablist', 'aria-label': 'Bots settings' });
  head.tools.append(tabs);
  const col = h('div', { class: 'bv-rest-col bv-set' });
  root.classList.add('bv-rest');
  root.replaceChildren(head.node, col);
  let view = VIEWS.some(v => v[0] === first) ? first : 'bots', control = new AbortController(), inner = null, disposed = false;
  const note = h('p', { class: 'bv-faint bv-set-note', role: 'status' });
  const saved = text => { note.textContent = text; };

  async function show(next) {
    view = next;
    tabs.replaceChildren(...VIEWS.map(([id, label]) => h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-view': id, 'aria-selected': String(id === view), text: label, onclick: () => { if (id !== view) show(id); } })));
    control.abort(); control = new AbortController();
    try { inner?.destroy?.(); } catch { /* replaced */ }
    inner = null;
    col.dataset.view = view;
    note.textContent = '';
    col.replaceChildren(h('p', { class: 'bv-quiet', role: 'status', text: 'Loading…' }));
    const signal = control.signal;
    try { await DRAW[view](signal); } catch (error) { if (!signal.aborted && !disposed) col.replaceChildren(h('p', { class: 'bv-quiet', role: 'alert', text: `This page could not load. ${error?.message || ''}`.trim() }), button('Try again', () => show(view))); }
  }

  const DRAW = {
    async bots(signal) {
      applyBotsPrefs();
      const pref = name => getPref(name);
      const set = (name, value) => { setPref(name, String(value)); saved('Saved on this device.'); };
      let person = 'local';
      try { person = (await api('/api/auth/status', { signal, toast: false }))?.username || 'local'; } catch { /* the local layout */ }
      // A save replaces every saved default, so without what is saved there is nothing to save from.
      let defaults = null;
      try { defaults = (await api('/api/agents/defaults', { signal, toast: false })).defaults || {}; } catch { /* said in its row */ }
      const cap = await readBotCap(signal);
      if (signal.aborted) return;
      const concurrency = numberPill('Thread concurrency', defaults ? defaults.thread_limit || 3 : '', 1, 16); concurrency.classList.add('is-round'); concurrency.disabled = !defaults;
      concurrency.addEventListener('change', async () => {
        if (!defaults) return;
        try { const data = await api('/api/agents/defaults', { method: 'PUT', signal, toast: false, body: JSON.stringify({ defaults: { ...defaults, thread_limit: Number(concurrency.value) } }) }); defaults = data.defaults || defaults; saved('Saved.'); }
        catch { saved('Thread limit could not save. Try again.'); }
      });
      const sendKeys = [['enter', 'Enter'], ['mod-enter', 'Ctrl or Cmd + Enter']];
      if (pref('sendKey') === 'shift-enter') sendKeys.splice(1, 0, ['shift-enter', 'Shift + Enter']);
      const replay = async which => {
        try {
          if (which === 'welcome') (await import('./botsWelcome.js')).openWelcome({ force: true, signal });
          else if (which === 'tour') (await import('./botsTour.js')).openTour();
          else {
            const host = h('div', { class: 'bv-tile bv-set-setup' });
            col.insertBefore(host, note);
            inner = await (await import('./botsSetupChecklist.js')).mount(host, { signal });
          }
        } catch { saved('That could not load. Try again.'); }
      };
      // Density changes the phone's Bots list only; the desktop's rows have one height, so the row is not shown there.
      const densityRow = line('Sidebar density', seg('Sidebar density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], sidebarDensity(person) === 'compact' ? 'compact' : 'comfortable', v => { setSidebarDensity(person, v); saved('Saved on this device.'); }));
      densityRow.dataset.pref = 'density';
      const desktopWidth = matchMedia('(min-width: 769px)'), showDensity = () => { densityRow.style.display = desktopWidth.matches ? 'none' : ''; };
      showDensity(); desktopWidth.addEventListener('change', showDensity, { signal });
      col.replaceChildren(
        ...group('Look', [
          line('Chat width', seg('Chat width', [['default', 'Default'], ['wide', 'Wide'], ['full', 'Full']], pref('width'), v => set('width', v))),
          line('Chat font', seg('Chat font', [['system', 'System'], ['inter', 'Inter'], ['serif', 'Serif']], pref('font'), v => set('font', v))),
          line('Colour user bubbles', toggle('Colour user bubbles', pref('bubbles') === 'true', v => set('bubbles', v))),
          densityRow,   // last: hidden, it leaves no line behind
        ]),
        ...group('Chat', [
          line('Send key', seg('Send key', sendKeys, pref('sendKey'), v => set('sendKey', v))),
          line('Show tool calls', toggle('Show tool calls', pref('tools') === 'true', v => set('tools', v))),
          line('Show threads', toggle('Show threads', pref('threads') === 'true', v => set('threads', v))),
          line('Run card', toggle('Run card', pref('runCard') === 'true', v => set('runCard', v))),
          line('Thread concurrency', concurrency, defaults ? '' : 'Thread concurrency could not load. Try again in a moment.'),
        ]),
        ...group('Pins', [
          line('Pinned circles', toggle('Pinned circles', pref('pins') === 'true', v => set('pins', v))),
          line('Universal pins', toggle('Universal pins', pref('universalPins') === 'true', v => set('universalPins', v))),
        ]),
        ...group('New bots', [line('New bot defaults', button('Open', () => import('./botsCreate.js').then(m => m.openBotDefaults()))), ...(cap ? [capRow(cap, signal, 'bv-ac-row bv-set-row')] : [])]),
        ...group('Get started', [line('Setup', button('Check setup', () => replay('setup'))), line('Welcome', button('Replay welcome', () => replay('welcome'))), line('Tour', button('Replay tour', () => replay('tour')))]),
        note);
      note.textContent = 'Saved on this device.';
    },

    async voice(signal) {
      const data = await api('/api/bot-voice/live-settings', { signal, toast: false });
      if (signal.aborted) return;
      const state = { voice: data.voice, read_typed: !!data.read_typed, idle_minutes: data.idle_minutes };
      const put = async () => {
        try { const settings = await api('/api/bot-voice/live-settings', { method: 'PUT', signal, toast: false, body: JSON.stringify(state) }); document.dispatchEvent(new CustomEvent('kairos:bots-live-settings', { detail: settings })); saved('Voice changes apply to your next call.'); }
        catch { saved('Call settings could not save. Try again.'); }
      };
      const chip = h('button', { type: 'button', class: 'bv-chip rd-press', 'aria-haspopup': 'menu', 'aria-label': 'Voice' });
      const paint = () => { chip.textContent = state.voice.replace(/^./, c => c.toUpperCase()); };
      chip.addEventListener('click', async () => { const { openMenu } = await import('./botsUi.js');
        openMenu(chip, VOICES.map(v => ({ label: v.replace(/^./, c => c.toUpperCase()), checked: v === state.voice ? true : undefined, onSelect: () => { state.voice = v; paint(); put(); } })), { className: 'bl-menu bv-menu' }); });
      paint();
      const idle = h('button', { type: 'button', class: 'bv-chip rd-press', 'aria-haspopup': 'menu', 'aria-label': 'End an idle call after' });
      const paintIdle = () => { idle.textContent = `${state.idle_minutes} min`; };
      idle.addEventListener('click', async () => { const { openMenu } = await import('./botsUi.js');
        openMenu(idle, [1, 2, 5, 10, 15, 30, 60].map(m => ({ label: `${m} min`, checked: m === state.idle_minutes ? true : undefined, onSelect: () => { state.idle_minutes = m; paintIdle(); put(); } })), { className: 'bl-menu bv-menu' }); });
      paintIdle();
      col.replaceChildren(...group('', [line('Voice', chip), line('Read typed replies', toggle('Read typed replies', state.read_typed, v => { state.read_typed = v; put(); })), line('End an idle call after', idle)]), note);
      note.textContent = 'Voice changes apply to your next call.';
    },

    async computers(signal) {
      const data = await api('/api/bot-workbench/computers', { signal, toast: false });
      if (signal.aborted) return;
      const max = numberPill('Running computers', data.settings.max_running, 1, 8);
      const idle = numberPill('Idle minutes', data.settings.idle_minutes, 5, 1440);
      const save = button('Save limits', async () => {
        if (!max.checkValidity() || !idle.checkValidity()) { saved('Running computers is 1 to 8; idle minutes 5 to 1440.'); return; }
        save.disabled = true;
        try { await api('/api/bot-workbench/computers/settings', { method: 'PUT', body: JSON.stringify({ max_running: Number(max.value), idle_minutes: Number(idle.value) }), signal, toast: false }); show('computers'); }
        catch (error) { saved(error.message); save.disabled = false; }
      }, 'is-gold', 'check');
      const bots = await api('/api/agents', { signal, toast: false }).catch(() => []);
      const byId = new Map((Array.isArray(bots) ? bots : []).map(b => [b.id, b]));
      const runtime = h('section', { class: 'bv-tile bv-set-tile' }, [line('Computer runtime', h('span', { class: 'bv-set-right' }, [
        h('span', { class: `bv-pill${data.docker.available ? ' is-ok' : ''}`, text: data.docker.available ? 'Ready' : 'Needs setup' }), button('Check again', () => show('computers'))]),
      `Docker · ${data.docker.available ? 'contained computers on this machine' : data.docker.reason || 'not found'}`)]);
      const rows = data.computers.length ? data.computers.map(bot => line(bot.name, h('span', { class: 'bv-set-right' }, [
        h('span', { class: `bv-pill${bot.running ? ' is-gold' : ''}`, text: bot.running ? bot.taken_over ? 'You have the wheel' : 'Running' : 'Asleep' }),
        bot.running ? button('Sleep', async event => { event.currentTarget.disabled = true; try { await api(`/api/bot-workbench/${encodeURIComponent(bot.bot_id)}/computer/sleep`, { method: 'POST', signal, toast: false }); show('computers'); } catch (error) { saved(error.message); } }) : null]))) : [line('No bot computers', h('span'))];
      rows.forEach((row, i) => { const bot = byId.get(data.computers[i]?.bot_id); if (bot) row.prepend(faceOf(bot, 22)); });
      col.replaceChildren(runtime,
        ...group('Limits', [line('Running computers', max, 'From 1 to 8'), line('Idle minutes', idle, 'From 5 to 1440'), h('div', { class: 'bv-set-foot' }, [save])]),
        ...group(['Bot computers', data.computers.length], rows), note);
    },

    async usage(signal) {
      const now = new Date();
      const params = new URLSearchParams({ ...periodRange('month', now), group_by: 'bot' });
      const [budget, summary, prices, house, bots] = await Promise.all([api('/api/bot-usage/budget', { signal, toast: false }), api(`/api/bot-usage/summary?${params}`, { signal, toast: false }).catch(() => null),
        api('/api/bot-usage/prices', { signal, toast: false }).catch(() => null), api('/api/bot-usage/housekeeping', { signal, toast: false }).catch(() => null), api('/api/agents', { signal, toast: false }).catch(() => [])]);
      if (signal.aborted) return;
      const byName = new Map((Array.isArray(bots) ? bots : []).flatMap(b => [[b.id, b], [b.name, b]]));
      const spent = Number(budget.spent_usd) || 0, cap = budget.monthly_usd;
      const bar = h('span', { class: 'bv-set-bar' }, [h('i')]);
      bar.firstChild.style.width = `${cap ? Math.min(100, spent / cap * 100) : 0}%`;
      const groups = (summary?.groups || []).filter(g => g.cost_usd).sort((a, b) => b.cost_usd - a.cost_usd);
      // Each bot's bar is its share of the month's total (as drawn), not of the largest bot.
      const top = Math.max(0.0001, groups.reduce((sum, g) => sum + (Number(g.cost_usd) || 0), 0), spent || 0);
      const perBot = groups.map(g => { const bot = byName.get(g.key) || { id: g.key, name: g.label || g.key }; const fill = h('span', { class: 'bv-set-bar' }, [h('i')]); fill.firstChild.style.width = `${g.cost_usd / top * 100}%`;
        return h('div', { class: 'bv-set-spend' }, [faceOf(bot, 20), h('span', { class: 'bv-row-title', text: bot.name || g.key }), fill, h('span', { class: 'bv-faint', text: money(g.cost_usd) })]); });
      const month = now.toLocaleDateString([], { month: 'long' });
      const total = h('section', { class: 'bv-tile bv-set-tile bv-set-total' }, [
        h('div', { class: 'bv-set-total-head' }, [h('span', { class: 'bv-set-big', text: money(spent) }), h('span', { class: 'bv-faint', text: cap ? `of ${money(cap)} · ${month}` : month })]), bar, ...perBot,
        summary ? null : unread('Each bot’s share could not load. Try again in a moment.'),
        h('p', { class: 'bv-faint bv-set-small', text: 'List-price equivalent, not billed. Unknown costs are excluded.' })]);
      const capField = numberPill('Monthly cap in USD', cap ?? '', 0, 100000, 0.01);
      capField.placeholder = 'No cap';
      const putCap = async value => { try { await api('/api/bot-usage/budget', { method: 'PUT', signal, toast: false, body: JSON.stringify({ monthly_usd: value, warn_percent: budget.warn_percent }) }); show('usage'); } catch { saved('Cap could not save. Try again.'); } };
      const capRow = line('Monthly cap in USD', h('span', { class: 'bv-set-right' }, [unitPill(capField, '$', true), button('No cap', () => putCap(null)), button('Save cap', () => { if (capField.checkValidity()) putCap(capField.value === '' ? null : Number(capField.value)); }, 'is-gold', 'check')]));
      const days = numberPill('Keep trace details for days', house?.event_retention_days, 1, 3650);
      const size = numberPill('Trace size cap in MB', house?.event_size_cap_mb, 0.25, 4096, 0.25);
      const saveHouse = button('Save housekeeping', async () => {
        try { await api('/api/bot-usage/housekeeping', { method: 'PUT', signal, toast: false, body: JSON.stringify({ event_retention_days: Number(days.value), event_size_cap_mb: Number(size.value) }) }); saved('Saved. Applies on the next daily cleanup.'); }
        catch { saved('Housekeeping could not save. Try again.'); }
      });
      const priceHost = h('div', { class: 'bv-set-prices', hidden: '' });
      const openPrices = button('Open', () => {
        priceHost.hidden = !priceHost.hidden;
        if (priceHost.childElementCount) return;
        if (!prices) { priceHost.append(unread('Prices could not load. Try again in a moment.')); return; }
        const editor = h('textarea', { class: 'bv-set-code', 'aria-label': 'Price overrides', rows: '6' });
        editor.value = JSON.stringify(prices.prices_override, null, 2);
        priceHost.append(h('p', { class: 'bv-faint bv-set-small', text: `USD per million tokens: input, output, cache_read, cache_write. Prices as of ${prices.as_of}.` }), editor,
          h('div', { class: 'bv-set-foot' }, [button('Save prices', async () => { try { await api('/api/bot-usage/prices', { method: 'PUT', signal, toast: false, body: JSON.stringify({ prices_override: JSON.parse(editor.value) }) }); saved('Prices saved for future runs.'); } catch { saved('Prices could not save. Check the values.'); } })]));
      });
      col.replaceChildren(total,
        ...group('Monthly spend cap', [capRow]),
        ...group('Housekeeping', !house ? [unread('Housekeeping could not load. Try again in a moment.')] : [line('Keep trace details for', unitPill(days, 'days')), line('Trace size cap', unitPill(size, 'MB')), h('div', { class: 'bv-set-foot' }, [h('span', { class: 'bv-faint bv-set-small bv-push', text: 'Run totals and usage history are kept.' }), saveHouse])]),
        ...group('Prices', [line('Price overrides', openPrices), priceHost]), note);
    },

    // Backup as drawn: Workspace backup (password, gold Download encrypted backup); Restore a backup (file, its own password,
    // Preview backup); the preview tile with "Type REPLACE" and Replace workspace in the danger colour. The calls and the
    // recent sign-in check are today's (botsBackup.js).
    async backup(signal) {
      const [{ request, uploadFile, download }, { canRestore, failure, plural, readyWords }, { requestRecentAuth }] = await Promise.all([
        import('./botsTemplates.js'), import('./botsPackageModel.js'), import('./recentAuth.js')]);
      if (signal.aborted) return;
      const pass = (label) => h('input', { type: 'password', class: 'bv-input bv-set-pass', minlength: '12', maxlength: '1024', autocomplete: 'new-password', 'aria-label': label });
      const savePass = pass('Backup password');
      const restorePass = pass('Backup password for restore');
      const file = h('input', { type: 'file', accept: '.kbackup', 'aria-label': 'Backup file', hidden: '' });
      const fileName = h('span', { class: 'bv-faint' });
      const confirm = h('input', { type: 'text', class: 'bv-input', placeholder: 'Type REPLACE', 'aria-label': 'Type REPLACE', autocomplete: 'off' });
      let uploadId = '';
      const work = async (button, fn) => { button.disabled = true; try { await fn(); } catch (error) { if (!signal.aborted) saved(failure(error)); } finally { if (!signal.aborted) validate(); } };
      const save = button('Download encrypted backup', () => work(save, async () => {
        const headers = await requestRecentAuth('Download workspace backup', { localBackup: true });
        if (!headers || signal.aborted) return;
        await download('/backups/export', { password: savePass.value }, signal, 'workspace.kbackup', headers);
        if (!signal.aborted) saved(`${readyWords()} Keep the password separately.`);
      }), 'is-gold', 'upload');
      const previewTile = h('section', { class: 'bv-tile bv-set-tile bv-set-preview', hidden: '' });
      const inspect = button('Preview backup', () => work(inspect, async () => {
        const data = await uploadFile('/backups/preview', file.files[0], signal, restorePass.value); if (signal.aborted) return;
        uploadId = data.upload_id;
        const when = data.created_at ? new Date(data.created_at * (data.created_at > 1e12 ? 1 : 1000)).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
        previewTile.hidden = false;
        previewTile.replaceChildren(h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title bv-push', text: 'Preview' }),
          h('span', { class: 'bv-faint', text: [when, plural(data.counts.bots, 'bot'), plural(data.counts.routines, 'routine'), plural(data.counts.chats, 'chat')].filter(Boolean).join(' · ') })]),
          h('p', { class: 'bv-set-small', text: 'Restore replaces this workspace and pauses all automation.' }),
          h('div', { class: 'bv-set-foot' }, [confirm, restore]));
      }), '', 'eye');
      const restore = button('Replace workspace', () => work(restore, async () => {
        const headers = await requestRecentAuth('Restore workspace backup', { localBackup: true });
        if (!headers || signal.aborted) return;
        const result = await request('/backups/restore', { upload_id: uploadId, password: restorePass.value, confirm: confirm.value }, signal, headers);
        if (signal.aborted) return;
        saved(result.restart_required ? 'Restore is staged. Restart Kairos to apply it. Automation will stay paused.' : 'Restore staged.');
        uploadId = ''; restorePass.value = ''; confirm.value = ''; previewTile.hidden = true;
      }), 'is-danger');
      function validate() {
        save.disabled = savePass.value.length < 12;
        inspect.disabled = restorePass.value.length < 12 || !file.files.length;
        restore.disabled = !uploadId || !canRestore(restorePass.value, confirm.value);
      }
      const reset = () => { uploadId = ''; previewTile.hidden = true; validate(); };
      savePass.addEventListener('input', validate);
      restorePass.addEventListener('input', reset);
      file.addEventListener('change', () => { fileName.textContent = file.files[0]?.name || ''; reset(); });
      confirm.addEventListener('input', validate);
      col.replaceChildren(
        ...group('Workspace backup', [h('label', { class: 'bv-set-label' }, [h('span', { class: 'bv-row-detail', text: 'Backup password' }), savePass]),
          h('div', { class: 'bv-set-foot is-plain' }, [h('span', { class: 'bv-faint bv-set-small bv-push', text: 'Keep the password separately.' }), save])]),
        ...group('Restore a backup', [line('Backup file', h('span', { class: 'bv-set-right' }, [fileName, button('Choose file', () => file.click()), file])),
          line('Backup password', restorePass), h('div', { class: 'bv-set-foot' }, [inspect])]),
        previewTile, note);
      // As drawn: no footnote. The 12-character rule is the field's placeholder and the buttons' hint.
      savePass.placeholder = 'At least 12 characters';
      save.title = inspect.title = 'The password needs at least 12 characters.';
      validate();
    },
  };

  show(view);
  return { dispose() { disposed = true; control.abort(); try { inner?.destroy?.(); } catch { /* going */ } head.dispose(); } };
}
