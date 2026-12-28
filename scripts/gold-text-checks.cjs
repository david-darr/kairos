// Gold text in the places no other check opens in both looks (F110): the effort's name in the model button's card
// (prompt-bar.css), a background task's state (background-tasks.css) and what a reference's trait rests on
// (studio-references.css). ui-smoke --gold-text-only, and the full run.
// The other places are measured where their own checks draw them: two-step-checks, working-files-checks, bots-chat24-checks
// and notch-redesign-checks all call gold-text.cjs.
const fs = require('node:fs'), path = require('node:path');
const goldText = require('./gold-text.cjs');

module.exports = async ({ js, win, waitFor, delay, navigate, root }) => {
  const q = JSON.stringify, folder = path.join(root, 'data', 'ui-review', 'gold-text'); fs.mkdirSync(folder, { recursive: true });
  const start = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const look = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(500); };
  const shot = async name => fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG());
  const tasks = items => js(`document.dispatchEvent(new CustomEvent('kairos:bg-tasks', { detail: { sessionId: 's1', items: ${q(items)}, notes: [] } })), true`);
  const now = Date.now() / 1000;
  win.setContentSize(1440, 900); await delay(300);
  await navigate('chat', { sessionId: 's1' });
  await waitFor("document.querySelectorAll('#chat-messages .msg').length > 0 && !!document.querySelector('#chat-model-btn')?.getClientRects().length");
  // The demo's model has no effort levels: a second model button, the app's own, beside the chat's, for a model with four.
  await js(`import('/static/js/modelEffortPopup.js').then(m => { const model = window.__goldModel = m.createModelButton({ placement: 'up', loadModels: () => [] });
    model.update({ name: 'Made-up model', levels: ['low', 'medium', 'high', 'max'].map(effort => ({ effort })), current: 'high', defaultEffort: 'medium' });
    document.querySelector('#chat-model-btn').closest('.mep').after(model.wrap); return true; })`);
  // Studio's own panels of a read video, on a card, with made-up answers.
  await js(`(async () => {
    const m = await import('/static/js/studioReferences.js'); await m.loadReferenceStyles();
    const real = window.fetch; window.fetch = async (url, options) => /style-references\\/made-up\\/traits/.test(String(url)) ? new Response(JSON.stringify({ traits: { colour: { basis: 'measured' }, pacing: { basis: 'measured' } } }), { headers: { 'Content-Type': 'application/json' } }) : real(url, options);
    const card = Object.assign(document.createElement('div'), { id: 'gold-studio', hidden: true });
    card.style.cssText = 'position:fixed;left:300px;top:80px;width:520px;z-index:900;padding:12px;background:var(--bg-panel-solid)';
    try { card.append(await m.traitsPanel('made-up'), m.scorePanel({ scorecard: [{ measure: 'Shot length', reference: '2.1 s', sample: '2.0 s', close: true }] })); } finally { window.fetch = real; }
    document.body.append(card); return true; })()`);
  try {
    for (const [mode, name] of [['night', 'Night'], ['default', 'Parchment']]) {
      await look(mode);
      await js('__goldModel.button.click(); true'); await waitFor("!!document.querySelector('.mep-pop:not([hidden]) .mep-lvl')?.getClientRects().length"); await delay(450);
      await goldText(js, `${name}, the effort's name`, ['.mep-lvl']); await shot(`${name}-effort`);
      await js('__goldModel.close(); true'); await waitFor("!document.querySelector('.mep-pop:not([hidden])')");
      await tasks([{ id: 't1', kind: 'command', label: 'npm test', status: 'running', startedAt: now - 30, activity: 'Running 40 tests' }, { id: 't2', kind: 'agent', label: 'Research helper', status: 'waiting', startedAt: now - 90 }]);
      const open = "document.querySelector('.chat-pane-toolbar [aria-label^=\"Background tasks\"]')";
      await waitFor(`${open} && !${open}.hidden`); await js(`${open}.click(); true`);
      await waitFor("document.querySelectorAll('.bg-task-row').length === 2"); await delay(600);
      await goldText(js, `${name}, background tasks`, ['.bg-task-status-running', '.bg-task-status-waiting']); await shot(`${name}-background-tasks`);
      await js("document.getElementById('gold-studio').hidden = false; true"); await delay(200);
      await goldText(js, `${name}, a reference's traits`, ['.sref-trait[data-basis="measured"] .sref-basis', '.sref-m-word.is-close']); await shot(`${name}-reference-traits`);
      await js("document.getElementById('gold-studio').hidden = true; true");
      await js("document.querySelector('.chat-background-pane [aria-label=\"Close background tasks\"]')?.click(); true"); await tasks([]); await delay(400);
    }
  } finally { await js('__goldModel.close(); __goldModel.wrap.remove(); document.getElementById("gold-studio")?.remove(); true'); await look(start); }
};
