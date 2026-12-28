// The bot's own page as drawn for 2.4.0 (host feature bots_redesign, static/js/botsChatPage.js): the right bot is open and a person can
// read its name there. The name stands on the button under the bot's face; the page before 2.4.0 had it in .bots-head-name.
// Shared by the window checks that open a bot from somewhere else (a chat's card, a report).
const assert = require('node:assert/strict');

// The first visit to Bots shows "Meet your bots" once, over the page. It is left as a person leaves it, with Not now.
async function leaveWelcome(js, waitFor) {
  if (!(await js("!!document.querySelector('dialog.bots-welcome[open]')"))) return false;
  await js("[...document.querySelectorAll('dialog.bots-welcome[open] button')].find(b => b.textContent.trim() === 'Not now').click(); true");
  await waitFor("!document.querySelector('dialog.bots-welcome')", 5000);
  return true;
}

// `bot` is the bot as the server has it ({ id, name }): the open page must be that bot's, not only one with the same word on it.
async function botPageShows({ js, waitFor, bot, welcome = false }) {
  assert.ok(bot?.id && bot?.name, 'the bot is there on the server');
  const id = JSON.stringify(bot.id), name = JSON.stringify(bot.name);
  await waitFor(`document.querySelector('.bots-shell')?.dataset.agentId === ${id} && document.querySelector('.bots-shell .bv-who .bv-name')?.textContent === ${name}`, 20000);
  // On a fresh profile the welcome comes a moment after the page; reading the page before it would prove nothing about what is seen.
  if (welcome) await waitFor("!!document.querySelector('dialog.bots-welcome[open]')", 10000);
  await leaveWelcome(js, waitFor);
  // Readable: whole, inside the window, not see-through, and nothing over it anywhere along the word.
  const read = `(() => {
    const n = document.querySelector('.bots-shell .bv-who .bv-name'); if (!n) return { gone: true };
    const words = document.createRange(); words.selectNodeContents(n);
    const r = words.getBoundingClientRect(), box = n.getBoundingClientRect(), y = r.top + r.height / 2;
    let opacity = 1; for (let e = n; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
    const covered = [.05, .5, .95].map(f => document.elementFromPoint(r.left + r.width * f, y)).filter(hit => !hit || !n.contains(hit)).map(hit => hit ? hit.tagName + '.' + hit.className : 'nothing');
    return { size: parseFloat(getComputedStyle(n).fontSize), wide: r.width, opacity, covered,
      whole: r.left >= box.left - 1 && r.right <= box.right + 1, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
  })()`;
  const good = r => !r.gone && r.wide > 0 && r.size >= 11 && r.opacity > .95 && r.whole && r.inside && !r.covered.length;
  let seen;
  for (const until = Date.now() + 5000; ;) {
    seen = await js(read);
    if (good(seen) || Date.now() > until) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(good(seen), `${bot.name}'s name can be read on its page: ` + JSON.stringify(seen));
}

module.exports = { botPageShows, leaveWelcome };
