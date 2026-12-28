// The one offer to turn learning on (2.4.0 "Last screens" row 9, host feature learning_offer): a card at the top of the Bots
// home briefing for people who already have Kairos, and a switch in first run's last step for new people. The answer is kept
// on the account (GET and POST /api/know-how/offer), so either one ends it on every device. Never in a chat, on Home or in
// Kip's conversation.
import { api } from './api.js';
import { h, loadBotsCss } from './botsUi.js';
import { icon } from './botsIcons.js';
import { fieldFeatures } from './fieldFeatures.js';
import { offerState, offerLine, OFFER_WORDS, PAID_KEY } from './learningOfferModel.js';

const CSS = '/static/css/bots-skill-share.css';
const URL_ = '/api/know-how/offer';
// Nothing is asked of the server and no style is loaded while the feature is off.
const read = async (fresh = false) => ((await fieldFeatures({ fresh })).has('learning_offer') ? loadBotsCss(CSS).then(() => api(URL_, { toast: false })).catch(() => null) : null);
// `paid`: what was shown said that it uses their API key and costs money. Without that a yes is no yes to the key.
const send = (answer, paid) => api(URL_, { method: 'POST', toast: false, body: JSON.stringify({ answer, use_key: answer === 'yes' && !!paid }) });

const openSettings = section => import('./views/settings.js').then(m => m.openSettingsWindow(section));

// One per Bots home page. node(needs) is the card for the briefing, or null; onChange runs when it should be drawn again.
export function createLearningOffer(onChange) {
  let offer = null, going = false, failed = '', turnedOn = false, gone = false;
  const changed = () => { if (!gone) onChange(); };
  const load = async () => { const next = await read(); if (!going) { offer = next; changed(); } };
  load();
  async function answer(value) {
    if (going) return;
    going = value === 'yes'; failed = '';
    const before = offer;
    if (value === 'no') offer = { ...offer, answered: true };
    changed();
    try { const next = await send(value, before?.paid_key); offer = next; turnedOn = value === 'yes' && next.on; }
    catch { offer = before; failed = value; }
    going = false; changed();
  }
  const button = (label, onclick, kind, extra = []) => h('button', { type: 'button', class: `bss-btn rd-press ${kind}`, 'data-offer': label, disabled: going ? true : undefined, onclick }, [...extra, h('span', { text: label })]);
  return {
    key: needs => offerState(offer, { needs, going, failed: !!failed, turnedOn }) + failed,
    refresh: load,
    node(needs) {
      const state = offerState(offer, { needs, going, failed: !!failed, turnedOn });
      if (!state) return null;
      const words = OFFER_WORDS[state], bad = state === 'failed' && failed === 'no' ? 'Could not save that. Try again.' : words.bad;
      const tools = state === 'on' ? [button('Open', () => openSettings('know-how'), '')]
        : state === 'helper' ? [button('Choose a model', () => openSettings('bot-keys'), 'is-gold')]
          : state === 'connect' ? [button('Connect a model', () => import('./modelSetup.js').then(m => m.openModelSetup({ onConnected: load })), 'is-gold')]
            : state === 'going' ? [h('span', { class: 'bss-act-said', role: 'status' }, [h('span', { class: 'bss-spin', 'aria-hidden': 'true' }), h('span', { text: 'Turning on' })])]
              : [button('No thanks', () => answer('no'), 'is-quiet'), failed === 'no' ? button('Turn on', () => answer('yes'), 'is-gold') : button(state === 'failed' ? 'Try again' : 'Turn on', () => answer('yes'), 'is-gold')];
      return h('section', { class: 'bss-learn', 'aria-label': words.title, 'data-state': state }, [
        h('span', { class: `bss-learn-mark${words.good ? ' is-good' : ''}`, 'aria-hidden': 'true' }, [icon(words.icon, { size: 17 })]),
        h('div', { class: 'bss-learn-text' }, [h('h3', { text: words.title }), bad ? h('p', { class: 'bss-bad', role: 'alert', text: bad }) : h('p', { role: state === 'ask' ? undefined : 'status', text: offerLine(state, offer) })]),
        h('span', { class: 'bss-learn-tools' }, tools)]);
    },
    dispose() { gone = true; },
  };
}

// First run: the switch for the last step, already on for a new person, or null (feature off, or answered on another device).
// When only an API key can do the learning it starts off and says that it costs money: spending is theirs to turn on.
export async function firstRunSwitch() {
  const offer = await read(true);   // fresh: a read before sign-in counted as all off
  if (!offer || offer.answered || offer.on) return null;
  let on = !offer.paid_key, paid = !!offer.paid_key, touched = false, ready = null;
  return {
    row() {
      const toggle = h('button', { type: 'button', role: 'switch', class: 'bss-switch', 'aria-checked': String(on), 'aria-label': 'Learn from work that goes well' }, [h('i')]);
      const line = h('span', { class: 'bss-first-line' });
      const draw = () => { toggle.setAttribute('aria-checked', String(on));
        line.textContent = `Kairos keeps short notes on how it did things.${paid ? ` ${PAID_KEY}` : ''} Change this any time in Settings › Know-how.`; };
      toggle.addEventListener('click', () => { on = !on; touched = true; draw(); });
      draw();
      // The model is often connected during first run itself, after the first read.
      ready = read().then(now => { if (!now) return; paid = !!now.paid_key; if (!touched) on = !paid; draw(); });
      return h('div', { class: 'bss-first' }, [h('div', {}, [h('span', { class: 'bss-first-title', text: 'Learn from work that goes well' }),
        line]), toggle]);
    },
    // Never keeps anyone out: an answer that could not be saved leaves the offer for Bots home.
    // A switch that started off and was not touched is no answer either.
    save: async () => { await ready; if (on || touched) await send(on ? 'yes' : 'no', paid).catch(() => {}); },
  };
}
