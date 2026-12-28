// Note boxes in replies (host feature chat_note_boxes): `> [!NOTE]`, tip, important, warning and caution, and a quote that
// opens with "**Note:**". A paragraph that starts with the mark is one too: small local models leave the "> " out. The iPhone's look (its ReplyBlocks.swift NoteCallout): a gold bar on a gold tile, 12 px corner,
// with the kind named so a warning reads as one. Works on the sanitized fragment chatContent.js built; adds no markup of
// the reply's own.
import { el } from './api.js';

const KINDS = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };
const NAMES = Object.keys(KINDS).join('|');
const MARK = new RegExp(`^\\s*\\[!(${NAMES})\\][+-]?[ \\t]*`, 'i');
const BOLD = new RegExp(`^(${NAMES})(:?)$`, 'i');
// While a reply streams: "[", "[!", "[!WAR", so the mark is never seen being typed.
const TYPING = /^\s*\[(?:!([a-z]{0,9})\]?)?$/i;

export const mayHoldNote = text => new RegExp(`^[ \\t]*(?:[-*+] |\\d+[.)] |> ?)*(?:\\[!(?:${NAMES})\\]|> ?(?:\\*\\*|__)(?:${NAMES})\\b)`, 'im').test(text);

function kindOf(quote, live) {
  const first = quote.firstElementChild;
  if (first?.tagName !== 'P') return null;
  const lead = first.firstChild;
  if (lead?.nodeType === Node.TEXT_NODE) {
    const mark = lead.data.match(MARK);
    if (mark) { lead.data = lead.data.slice(mark[0].length); return { kind: mark[1].toLowerCase(), marked: true }; }
    const typing = live && first.childNodes.length === 1 && quote.children.length === 1 && lead.data.match(TYPING);
    if (typing) {
      const begun = (typing[1] || '').toLowerCase(), kind = begun && Object.keys(KINDS).find(name => name.startsWith(begun));
      if (begun && !kind) return null;
      lead.data = '';
      return { kind: kind || 'note', unnamed: !kind };
    }
    return null;
  }
  if (lead?.nodeName !== 'STRONG') return null;
  const bold = lead.textContent.trim().match(BOLD), after = lead.nextSibling;
  if (!bold || !(bold[2] || (after?.nodeType === Node.TEXT_NODE && /^\s*:/.test(after.data)))) return null;
  if (after?.nodeType === Node.TEXT_NODE) after.data = after.data.replace(/^\s*:?\s*/, '');
  lead.remove();
  return { kind: bold[1].toLowerCase() };
}

// "[!NOTE] A title" over more lines: the words beside the mark are the box's title.
function takeTitle(paragraph) {
  const title = [];
  for (const node of [...paragraph.childNodes]) {
    const at = node.nodeType === Node.TEXT_NODE ? node.data.indexOf('\n') : -1;
    if (at < 0) { title.push(node); continue; }
    const words = node.data.slice(0, at);
    node.data = node.data.slice(at + 1);
    if (words.trim()) title.push(document.createTextNode(words));
    return title.length ? el('p', { class: 'chat-note-title' }, title) : null;
  }
  return null;
}

// "[!WARNING]" with no "> ": the paragraph, or the one after it when the mark stands alone, becomes the quote it was meant to be.
function quoteBare(fragment, live) {
  const paragraphs = [...fragment.querySelectorAll('p')].filter(p => !p.closest('blockquote') && !p.closest('.chat-math'));
  for (const paragraph of paragraphs) {
    const lead = paragraph.firstChild;
    if (lead?.nodeType !== Node.TEXT_NODE) continue;
    const mark = lead.data.match(MARK), alone = mark && !paragraph.textContent.slice(mark[0].length).trim();
    const typing = live && paragraph === paragraphs.at(-1) && paragraph.childNodes.length === 1 && /^\s*\[!/.test(lead.data) && TYPING.test(lead.data);
    if (!mark && !typing) continue;
    const next = paragraph.nextElementSibling, quote = document.createElement('blockquote');
    paragraph.before(quote); quote.append(paragraph);
    if (alone && ['P', 'UL', 'OL'].includes(next?.tagName)) quote.append(next);
  }
}

export function mountNotes(fragment, { live = false } = {}) {
  quoteBare(fragment, live);
  const quotes = [...fragment.querySelectorAll('blockquote')];
  for (const quote of quotes) {
    const found = kindOf(quote, live && quote === quotes.at(-1));
    if (!found) continue;
    const first = quote.firstElementChild, title = found.marked ? takeTitle(first) : null;
    if (title) first.before(title);
    if (!first.textContent.trim() && !first.querySelector('img, code')) first.remove();
    const box = el('div', { class: 'chat-note', role: 'note' }, [
      el('div', { class: 'chat-note-kind', text: found.unnamed ? '\u00a0' : KINDS[found.kind] }), ...quote.childNodes]);
    box.dataset.kind = found.kind;
    quote.replaceWith(box);
  }
}
