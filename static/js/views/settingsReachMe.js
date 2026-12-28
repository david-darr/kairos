import { api, el, toast } from '../api.js';
import { group, row, note, pill, toggle } from '../settingsKit.js';
import { fieldFeatureOn } from '../fieldFeatures.js';
import { keepTyped } from '../typedKeep.js';

// Settings > Personal > Reach me (Kairos 2.3.0, core/reach_me.py): where your bots message and call you, in your
// order, quiet hours, a per-bot choice, and the one STOP. Saved for this account only.

// A part that could not be read says so in place of its controls: an empty field or "none" would be saved, or believed.
const unread = (what) => el('p', { class: 'set-note set-error', role: 'alert', text: `${what} could not load. Try again in a moment.` });
const errorText = (error) => String((error && error.message) || 'That could not be saved.').replace(/^\d+: /, '');

export const LOCKED_PHONE_NOTE = 'What reaches a locked phone: only a real phone call (Settings > Connections > Phone lines) rings like a call. '
  + 'A Kairos ring on a phone is a notification, not a call screen, and on iPhone it is a plain banner. Telegram, WhatsApp, '
  + 'Discord, iMessage, Signal and texts arrive as those apps\' own notifications. Nothing works when this computer is off '
  + 'or asleep: every message and call starts here.';

const when = (at) => new Date(at * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function orderEditor(kind, state, channels, save) {
  const list = el('div', { class: 'reach-order', 'data-reach-order': kind });
  const draw = () => {
    const chosen = state[kind];
    const rest = channels.map(c => c.id).filter(id => !chosen.includes(id));
    list.replaceChildren(...[...chosen, ...rest].map((id) => {
      const channel = channels.find(c => c.id === id);
      const at = chosen.indexOf(id);
      const on = at >= 0;
      const move = (step) => el('button', { type: 'button', class: 'btn quiet', text: step < 0 ? 'Up' : 'Down',
        'aria-label': `Move ${channel.label} ${step < 0 ? 'up' : 'down'}`,
        disabled: !on || at + step < 0 || at + step >= chosen.length,
        onclick: async () => {
          const next = chosen.slice(); [next[at], next[at + step]] = [next[at + step], next[at]];
          await save({ [kind]: next });
        } });
      return row({
        title: on ? `${at + 1}. ${channel.label}` : channel.label,
        description: channel.detail,
        attrs: { 'data-reach-channel': id },
        control: [pill(channel.ready ? 'Ready' : 'Not set up', channel.ready ? 'ok' : 'muted'), move(-1), move(1),
          toggle({ checked: on, label: `Use ${channel.label}`, onChange: async (value) => {
            await save({ [kind]: value ? [...chosen, id] : chosen.filter(c => c !== id) });
          } })],
      });
    }));
  };
  draw();
  return list;
}

function botChoice(kind, bot, state, channels, save) {
  const current = (state.bots[bot.id] || {})[kind];
  const select = el('select', { 'aria-label': `${bot.name}: ${kind === 'message' ? 'messages' : 'calls'}`, 'data-reach-bot': `${bot.id}:${kind}` }, [
    el('option', { value: 'default', text: 'Your order' }),
    el('option', { value: 'never', text: 'Never' }),
    ...channels.map(c => el('option', { value: c.id, text: `Only ${c.label}` })),
  ]);
  select.value = current == null ? 'default' : current.length === 0 ? 'never' : current.length === 1 ? current[0] : 'default';
  select.addEventListener('change', async () => {
    const bots = { ...state.bots };
    const entry = { ...(bots[bot.id] || {}) };
    if (select.value === 'default') delete entry[kind]; else entry[kind] = select.value === 'never' ? [] : [select.value];
    if (Object.keys(entry).length) bots[bot.id] = entry; else delete bots[bot.id];
    await save({ bots });
  });
  return select;
}

export async function renderReachMePanel(content) {
  const root = el('section', { class: 'reach-panel' });
  content.replaceChildren(root);
  const status = el('p', { class: 'set-note', role: 'status', 'aria-live': 'polite' });
  let state;
  let bots = [];
  // "Send a test alert" (2.4.0 field runs, host feature alert_self_test): which way reached the phone, and a plain line when none is.
  let testOn = false;
  let testStatus = null;
  let testResult = null;
  // The watchdog token (host feature watchdog_status): made here, shown once, revocable. A watchdog outside Kairos reads
  // GET /api/system/watchdog with it.
  let watchdogOn = false;
  let tokens = [];
  let freshToken = null;
  // Who may read the automation status (watch_status_tool) and the backup contact (watch_backup_contact).
  let rolesOn = false;
  let roles = {};
  let backupOn = false;
  let backup = null;
  const typed = keepTyped();
  try {
    testOn = await fieldFeatureOn('alert_self_test');
    if (testOn) testStatus = await api('/api/reach-me/test', { toast: false }).catch(() => null);
    watchdogOn = await fieldFeatureOn('watchdog_status');
    rolesOn = await fieldFeatureOn('watch_status_tool');
    if (rolesOn) roles = await api('/api/system/watch-roles', { toast: false }).then((read) => read.roles || {}, () => null);
    backupOn = await fieldFeatureOn('watch_backup_contact');
    if (backupOn) backup = await api('/api/system/watch-backup', { toast: false }).catch(() => null);
    if (watchdogOn) tokens = await api('/api/system/watchdog-tokens', { toast: false }).then((read) => read.tokens || [], () => null);
  } catch { testOn = false; }
  try {
    [state, bots] = await Promise.all([api('/api/reach-me'), api('/api/agents').catch(() => [])]);
  } catch (error) { root.append(note(errorText(error), 'set-error')); return; }
  if (!root.isConnected) return;

  async function save(patch) {
    status.textContent = '';
    try {
      state = await api('/api/reach-me', { method: 'PUT', toast: false, body: JSON.stringify(patch) });
      draw();
    } catch (error) { status.textContent = errorText(error); throw error; }
  }

  function draw() {
    const paused = state.paused;
    const pauseRow = row({
      title: paused ? 'Paused: bots will not message or call you' : 'Bots may message and call you',
      description: paused ? `Paused ${when(paused.at)}${paused.by === 'reply' ? ` by a STOP reply on ${paused.channel}` : ' here'}. Reply START anywhere, or turn this on.`
        : 'Reply STOP on any channel (Telegram, WhatsApp, Discord, iMessage, Signal or a text) to pause every bot on every channel at once. START turns it back on.',
      control: toggle({ checked: !paused, label: 'Bots may reach me', onChange: async (on) => {
        state = await api('/api/reach-me/pause', { method: 'POST', body: JSON.stringify({ paused: !on }) });
        toast(on ? 'Bots can reach you again' : 'Paused everywhere', 'success');
        draw();
      } }),
      attrs: { 'data-reach-pause': paused ? 'paused' : 'on' },
    });
    const quiet = state.quiet;
    const start = el('input', { type: 'time', value: quiet.start, 'aria-label': 'Quiet hours start', 'data-reach-quiet': 'start' });
    const end = el('input', { type: 'time', value: quiet.end, 'aria-label': 'Quiet hours end', 'data-reach-quiet': 'end' });
    const saveQuiet = (enabled) => save({ quiet: { enabled, start: start.value, end: end.value } });
    start.addEventListener('change', () => saveQuiet(quiet.enabled).catch(() => {}));
    end.addEventListener('change', () => saveQuiet(quiet.enabled).catch(() => {}));
    const visible = (Array.isArray(bots) ? bots : []).filter(b => !b.hidden);
    const recent = (state.log || []).map(item => row({
      title: `${item.bot_name || 'A bot'} ${item.kind === 'call' ? 'called' : 'messaged'} you${item.ok ? (item.channel ? `: ${(item.kind === 'call' ? state.call_channels : state.message_channels).find(c => c.id === item.channel)?.label || item.channel}` : '') : ': not delivered'}`,
      description: [when(item.at), item.note, ...(item.tried || []).map(t => `skipped ${t.channel}: ${t.reason}`)].filter(Boolean).join(' · '),
    }));
    typed.around(root, () => root.replaceChildren(...[
      note('Where your bots reach you when they have something for you, in the order you choose. A bot tries the first way that is set up, then the next.'),
      group({ title: 'Messages and calls from bots' }, [pauseRow]),
      group({ title: 'Message me', description: 'For results and things to look at soon. The first way here that is set up and takes it wins.' },
        [orderEditor('message', state, state.message_channels, save)]),
      group({ title: 'Call me', description: 'For something urgent, or when you asked a bot to call. The first way here is also "When a bot calls you" on a Discord bot page. When you name a way yourself ("call me on Discord"), the bot tries that one first. A daily limit or a busy line is reported to the bot, not worked around on another way.' },
        [orderEditor('call', state, state.call_channels, save)]),
      group({ title: 'Quiet hours', description: 'In your own time zone. Messages wait until quiet hours end; calls are not made.' }, [
        row({ title: 'Quiet hours', description: state.quiet_now ? 'It is quiet hours now.' : '', control: toggle({ checked: quiet.enabled, label: 'Quiet hours', onChange: (on) => saveQuiet(on) }) }),
        row({ title: 'From', control: start }), row({ title: 'Until', control: end }),
      ]),
      visible.length ? group({ title: 'Each bot', description: 'A bot can use your order, only one way, or never reach out.' },
        visible.map(bot => row({ title: bot.name, attrs: { 'data-reach-bot-row': bot.id },
          control: [botChoice('message', bot, state, state.message_channels, save), botChoice('call', bot, state, state.call_channels, save)] }))) : null,
      testOn ? group({ title: 'Test an alert', description: 'Sends one real test through your order above and says which way reached your phone.' }, [
        row({ title: testResult ? testResult.line : (testStatus ? testStatus.line : 'Checking for a phone...'),
          attrs: { 'data-reach-test-line': testResult ? (testResult.reached_phone ? 'phone' : 'no-phone') : (testStatus?.ready ? 'ready' : 'none') },
          control: el('button', { type: 'button', class: 'btn', text: 'Send a test alert', 'data-reach-test': '', onclick: async (event) => {
            event.currentTarget.disabled = true;
            try { testResult = await api('/api/reach-me/test', { method: 'POST', toast: false }); testStatus = testResult.status || testStatus; }
            catch (error) { testResult = { line: errorText(error), reached_phone: false }; }
            draw();
          } }) })]) : null,
      watchdogOn ? group({ title: 'Watchdog', description: 'A token for a watchdog outside Kairos. It reads one status page: when the scheduler last ran, the last run of each task and routine, and any failures or stalls. It cannot change anything.' }, [
        freshToken ? row({ title: 'Copy this token now. It is not shown again.', description: freshToken,
          attrs: { 'data-watchdog-fresh': '' },
          control: el('button', { type: 'button', class: 'btn', text: 'Copy', onclick: () => { navigator.clipboard?.writeText(freshToken); toast('Copied', 'success'); } }) }) : null,
        ...(tokens ? [] : [unread('Tokens')]),
        ...(tokens || []).filter(t => !t.revoked_at).map(t => row({ title: t.label, attrs: { 'data-watchdog-token': t.id },
          description: t.last_used_at ? `Last used ${when(t.last_used_at)}` : 'Not used yet',
          control: el('button', { type: 'button', class: 'btn quiet', text: 'Revoke', onclick: async () => {
            try { await api(`/api/system/watchdog-tokens/${t.id}`, { method: 'DELETE', toast: false }); tokens = tokens.filter(x => x.id !== t.id); status.textContent = ''; }
            catch (error) { status.textContent = errorText(error); }
            draw();
          } }) })),
        row({ title: 'Make a token', description: 'Address: /api/system/watchdog with the header Authorization: Bearer <token>.',
          control: el('button', { type: 'button', class: 'btn', text: 'Make a token', 'data-watchdog-make': '', onclick: async () => {
            try {
              const made = await api('/api/system/watchdog-tokens', { method: 'POST', toast: false, body: JSON.stringify({}) });
              freshToken = made.token; tokens = tokens && [...tokens, made]; status.textContent = '';
            } catch (error) { status.textContent = errorText(error); }
            draw();
          } }) }),
      ].filter(Boolean)) : null,
      rolesOn ? group({ title: 'Bots that watch your automations', description: 'A manager or security bot may read the list of every routine and task with its last run and state. It cannot change anything, and a bot cannot mark itself.' },
        !roles ? [unread('Watchers')] : (Array.isArray(bots) ? bots : []).filter(b => !b.hidden).map(bot => row({ title: bot.name, attrs: { 'data-watch-role': bot.id },
          control: (() => {
            const pick = el('select', { 'aria-label': `${bot.name}: watcher role` }, [
              el('option', { value: '', text: 'Not a watcher' }), el('option', { value: 'manager', text: 'Manager' }), el('option', { value: 'security', text: 'Security' })]);
            pick.value = roles[bot.id] || '';
            pick.addEventListener('change', async () => {
              try { roles = (await api(`/api/system/watch-roles/${bot.id}`, { method: 'PUT', toast: false, body: JSON.stringify({ role: pick.value || null }) })).roles; }
              catch (error) { status.textContent = errorText(error); }
              draw();
            });
            return pick;
          })() }))) : null,
      backupOn ? group({ title: 'Backup contact', description: 'If a scheduled task stops, is stuck or fails and you have not acknowledged the alert in time, Kairos emails this one address a short fixed message. No model writes it.' }, !backup ? [unread('The backup contact')] : [
        (() => {
          const email = el('input', { type: 'email', value: backup.email || '', placeholder: 'name@example.com', 'aria-label': 'Backup contact email', 'data-backup-email': '' });
          const minutes = el('input', { type: 'number', min: '15', max: '1440', value: String(backup.after_minutes || 60), 'aria-label': 'Minutes before the backup contact is told', 'data-backup-minutes': '' });
          const saveBackup = async () => {
            const written = [email.value, minutes.value];
            try { backup = { ...backup, ...(await api('/api/system/watch-backup', { method: 'PUT', toast: false, body: JSON.stringify({ email: email.value, after_minutes: Number(minutes.value) }) })) }; typed.sent(email, written[0]); typed.sent(minutes, written[1]); status.textContent = ''; }
            catch (error) { status.textContent = errorText(error); }
          };
          email.addEventListener('change', saveBackup); minutes.addEventListener('change', saveBackup);
          return row({ title: 'Email and wait time', description: 'Minutes you have to acknowledge before the contact is told (15 to 1440).', control: [email, minutes] });
        })(),
        ...(backup.alerts || []).map(alert => row({ title: alert.text, attrs: { 'data-watch-alert': alert.id }, description: when(alert.at),
          control: el('button', { type: 'button', class: 'btn', text: 'Acknowledge', onclick: async () => {
            try { await api(`/api/system/watch-alerts/${alert.id}/ack`, { method: 'POST', toast: false }); backup.alerts = backup.alerts.filter(a => a.id !== alert.id); status.textContent = ''; }
            catch (error) { status.textContent = errorText(error); }
            draw();
          } }) })),
      ]) : null,
      group({ title: 'What reaches you, honestly' }, [note(LOCKED_PHONE_NOTE)]),
      group({ title: 'Recent' }, recent.length ? recent : [row({ title: 'Nothing sent yet.' })]),
      status,
    ].filter(Boolean)));
  }
  draw();
}
