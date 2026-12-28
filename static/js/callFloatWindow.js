// The page of the desktop app's floating call window (static/call-float.html, electron/call-float.js; 2.4.0 step D).
// It draws the same floating call as inside the app (chatCallFloat.js) over the window's bridge: the state comes from
// the app's window, every press is an ask that window carries out, and moving the row moves the window.
import { mountCallFloat } from './chatCallFloat.js';

const bridge = typeof window !== 'undefined' ? window.callFloatWindow : null;
// The bridge as the floating call's adapter and mover. `said` is what main answered to hello. Exported for its test.
export function windowAdapter(bridge, said) {
  let snap = { ...said.state, line: { state: said.state.state } }, sides = said.sides, shown = !!said.shown;
  const listeners = new Set(), talk = new Set();
  bridge.onState(next => { snap = { ...next, line: { state: next.state } }; for (const fn of listeners) fn(snap); });
  const shownListeners = new Set();
  bridge.onConfig(config => { shown = config?.shown !== false; for (const fn of shownListeners) fn(shown); });
  // The talk shows as bubbles whenever this window is shown: the app minimised, or only behind another window (David,
  // 2026-12-17: with Kairos merely out of focus the words did not show).
  bridge.onBubble(line => { if (shown) for (const fn of talk) fn(line); });
  const ask = (name, value) => bridge.ask(name, value);
  return {
    adapter: {
      snapshot: () => snap,
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      bubbles(fn) { talk.add(fn); return () => talk.delete(fn); },
      toggleMic: () => ask('toggleMic'), toggleVoice: () => ask('toggleVoice'), hangup: () => ask('hangup'), back: () => ask('back'),
      send: text => { ask('send', text); return true; },
      devices: {
        mics: async () => (await ask('mics')) || [], chooseMic: id => ask('chooseMic', id),
        speakers: async () => (await ask('speakers')) || [], chooseSpeaker: id => ask('chooseSpeaker', id),
        volume: async () => { const value = await ask('volume'); return typeof value === 'number' ? value : 1; },
        setVolume: value => ask('setVolume', value),
      },
    },
    onShown(fn) { shownListeners.add(fn); },
    mover: { drag: (dx, dy) => bridge.drag(dx, dy), drop: () => bridge.drop(), sides: () => sides, onSides(fn) { bridge.onSides(next => { sides = next; fn(next); }); } },
  };
}

async function start() {
  const probe = { width: 230, height: 40 };
  const said = await bridge.hello(probe);
  if (!said) return;
  const { adapter, mover, onShown } = windowAdapter(bridge, said);
  const look = () => { document.documentElement.dataset.appearance = adapter.snapshot().appearance || ''; };
  look();
  const float = mountCallFloat({ adapter, mover });
  adapter.subscribe(look);
  mover.onSides(next => float.setSides(next));
  // Hidden (the person is back in Kairos): the menus, the typing piece and the bubbles are put away and a drag ends,
  // so the next showing starts clean. Out of sight the window is see-through and keeps drawing (electron/call-float.js).
  const shown = on => {
    document.documentElement.dataset.shown = String(on);
    if (!on) { float.cancelDrag(); float.menus.close(); float.showType(false); float.clearTalk(); }
  };
  shown(said.shown !== false); onShown(shown);
  // The row's real size, so main keeps exactly the row on screen.
  bridge.hello({ width: float.row.offsetWidth, height: float.row.offsetHeight });
  // The window takes clicks only while the cursor is over a piece; anywhere else they reach what is underneath. Main
  // decides that from where the cursor is, so the page tells it where the pieces are whenever that changes.
  let told = '';
  const pieces = () => {
    const now = [...float.root.querySelectorAll('.chat-call-float-row > *, .chat-call-float-type, .chat-call-menu')].filter(node => node.getClientRects().length)
      .map(node => { const r = node.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; });
    const text = JSON.stringify(now);
    if (text !== told) { told = text; bridge.setPieces?.(now); }
  };
  pieces(); setInterval(pieces, 120);
  new MutationObserver(() => requestAnimationFrame(pieces)).observe(float.root, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  // The keyboard only while the typing piece is open.
  new MutationObserver(() => bridge.setFocus(!float.root.querySelector('.chat-call-float-type').hidden))
    .observe(float.root.querySelector('.chat-call-float-type'), { attributes: true, attributeFilter: ['hidden'] });
  window.__callFloat = float;
}
if (bridge) start();
