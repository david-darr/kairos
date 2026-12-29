// Which words of a call stand in its chat (views/chat.js draws them). Pure; scripts/test_chat_call_lines.cjs.
// What Kairos says comes two ways that do not wait for each other: the words as they are said (over the call's own answer) and
// the saved line (over the chat's live feed). Either may be first, also after the other is over, and the line stands once.
// Every turn has a card of its own (a number), so a reply is never written into the one before it, above the person's words.
const flat = text => String(text || '').replace(/\s+/g, ' ').trim();
const sameTurn = (line, words) => !!line && !!words && (line.startsWith(words) || words.startsWith(line));
// A reply the person cut off is saved as what was heard with a marker, or as the marker alone (services/agent_calls.py
// interrupted_content). The marker was never said.
const unmarked = text => flat(text).replace(/\s*\[interrupted[^\]]*\]$/, '');

export function spokenLines() {
  // The turn being said: its number, its card, its words, and whether they are still drawn as they come ('open'), stand in the
  // chat as the saved line already ('said', 'early'), or belong to finished work whose answer the chat shows itself ('answer').
  let turn = null, card = 0, words = '', state = 'none', waiting = '', over = false;
  let unsaved = [];   // turns before this one that are drawn but whose saved line has not come: { card, words }, oldest first
  return {
    card: () => card,
    /** The words so far of the reply being said. { draw } show them, { card } in this turn's card. `result`: they repeat finished work. */
    reply(text, { turn: number = null, result = false } = {}) {
      const now = flat(text), next = state === 'none' || (number !== null ? number !== turn : over || !now.startsWith(words));
      if (next) { if (state === 'open') unsaved.push({ card, words }); turn = number; card += 1; state = 'open'; over = false; }
      words = now;
      if (result) state = 'answer';
      else if (next && waiting && waiting.startsWith(now)) state = 'early';
      else if (state === 'early' && !waiting.startsWith(now)) { state = 'open'; waiting = ''; }
      return { draw: state === 'open', card };
    },
    /** A saved line of Kairos. { draw } it stands in the chat; { replaces } it takes the place of the words being said, or
     *  { card } of an earlier turn's, which came to its end without it. */
    line(text, { result = false, interrupted = false } = {}) {
      const line = interrupted ? unmarked(text) : flat(text), open = state === 'open';
      let at = unsaved.findIndex(t => t.words === line), mine = at < 0 && open && sameTurn(line, words);
      if (at < 0 && !mine) at = unsaved.findIndex(t => sameTurn(line, t.words));
      // Nothing was heard, or it is written as it was spoken: a cut-off line is still of the last turn that has none.
      if (at < 0 && !mine && interrupted) { if (unsaved.length) at = unsaved.length - 1; else mine = open; }
      // The lines come in their order, so a turn before this line's is not waited for any longer.
      if (at >= 0) { const [found] = unsaved.splice(0, at + 1).slice(-1); return { draw: !result, replaces: false, card: found.card }; }
      if (mine) { state = result ? 'answer' : 'said'; unsaved = []; } else if (!interrupted) waiting = line;
      return { draw: !result, replaces: mine, card: mine ? card : 0 };
    },
    /** The person spoke: a line whose words never came is over, and what is said next is a new turn. */
    you() { waiting = ''; over = true; },
  };
}
