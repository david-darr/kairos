// The rules and words of the one offer to turn learning on (learningOffer.js). Pure; scripts/test_bots_skill_share_model.cjs.

// What the card shows: '' (no card), ask, going, failed, on, helper or connect. `turnedOn`: said yes here, on this page.
export function offerState(offer, { needs = 0, going = false, failed = false, turnedOn = false } = {}) {
  if (!offer) return '';
  if (turnedOn) return offer.learner === 'choose' ? 'helper' : offer.learner === 'connect' ? 'connect' : offer.learner === 'off' ? '' : 'on';
  if (offer.answered || offer.on || !offer.worked || needs > 0) return '';
  return going ? 'going' : failed ? 'failed' : 'ask';
}
const TITLE = 'Kairos can learn from work that goes well';
const LINE = 'When work goes well, Kairos can keep a short note on how it did it, and use it the next time. You can read, change or forget any of it.';
// Said wherever learning is offered or on, when the only thing that can write the notes is billed by use.
export const PAID_KEY = 'It uses your API key, which costs money.';
export const offerLine = (state, offer) => `${OFFER_WORDS[state].line || ''}${offer?.paid_key && ['ask', 'going', 'on'].includes(state) ? ` ${PAID_KEY}` : ''}`;
export const OFFER_WORDS = {
  ask: { icon: 'book-open', title: TITLE, line: LINE }, going: { icon: 'book-open', title: TITLE, line: LINE }, failed: { icon: 'book-open', title: TITLE, bad: 'Could not turn it on. Try again.' },
  on: { icon: 'check', good: true, title: 'Learning is on', line: 'What it learns is in Settings › Know-how.' },
  helper: { icon: 'cpu', title: 'Learning is on, but it needs a helper model', line: 'Pick one and it starts. Until then nothing is learned.' },
  connect: { icon: 'cpu', title: 'Learning is on, but it needs a model', line: 'Any one will do: Claude, ChatGPT, Gemini, an API key or a model on this computer.' },
};
