// The lines that name a message's chips. The composer writes one "@kind: label" line per chip at the end of what was typed: the
// model reads them, and they are in the saved text. The chat shows the chips themselves, so a bubble leaves the lines out.
// Pure; scripts/test_chat_reference_text.cjs.

const line = ref => `@${ref.kind}: ${ref.label}`;

// What is sent: the words, then a line for each chip.
export function withReferenceLines(words, references = []) {
  return [words, references.map(line).join('\n')].filter(Boolean).join('\n\n');
}

// The words alone. Only the last lines, one for each chip in the chips' order, are taken off, never a line of the person's own.
// The kind must be the chip's; the name may differ, since the server writes an app message's own ("App message") and an agent or a
// make can be renamed. A chip whose kind is in `keep` keeps its line.
export function withoutReferenceLines(text, references = [], keep = []) {
  if (typeof text !== 'string' || !references?.length) return text;
  const whole = references.map(line).join('\n');   // a name of several lines
  let words, lines;
  if (text === whole || text.endsWith(`\n\n${whole}`)) { words = text.slice(0, text.length - whole.length); lines = references.map(line); }
  else {
    const all = text.split('\n'), from = all.length - references.length;
    lines = all.slice(Math.max(0, from));
    if (from < 0 || (from > 0 && all[from - 1] !== '') || !references.every((ref, i) => lines[i].startsWith(`@${ref.kind}: `))) return text;
    words = all.slice(0, from).join('\n');
  }
  if (words.endsWith('\n\n')) words = words.slice(0, -2);
  else if (words.endsWith('\n')) words = words.slice(0, -1);
  return [words, lines.filter((_, i) => keep.includes(references[i].kind)).join('\n')].filter(Boolean).join('\n\n');
}
