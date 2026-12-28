// Replies laid out like a document (Designs/Chats "Replies with pictures, video and files", approved 2026-12-18):
// the pure part. Which way a file shows in a Kairos reply, how two pictures sit, what a document's line says, and
// which copies the viewer's tools made of a picture. No DOM work: scripts/test_media_reply_model.cjs loads it in Node.
import { extensionOf, formatBytes, formatDuration, typeLabel } from './mediaItems.js';

// A document shows its first page with Save and Open; any other file is a gold link in the text.
const DOCUMENT_EXT = ['pdf', 'docx', 'pptx', 'xlsx', 'md', 'markdown', 'txt'];
export const isDocument = name => DOCUMENT_EXT.includes(extensionOf(name));

// The page's text is read only for the plain kinds; PDF draws its real first page; Office files show their outline.
export function pageKind(name) {
  const ext = extensionOf(name);
  if (ext === 'pdf') return 'pdf';
  if (['md', 'markdown', 'txt'].includes(ext)) return 'text';
  if (['docx', 'pptx', 'xlsx'].includes(ext)) return 'office';
  return 'none';
}

// Two pictures: wide ones are stacked in one frame, tall ones stand side by side. One tall and one wide stack too,
// so neither is squeezed. Unknown sizes (not loaded yet) count as wide.
export function pairShape(a, b) {
  const tall = ratio => Number.isFinite(ratio) && ratio > 0 && ratio < 0.95;
  return tall(a) && tall(b) ? 'side' : 'stack';
}

// How a run of pictures shows: one, a pair, or one large with thumbnails beside it.
export const groupKind = count => (count <= 1 ? 'single' : count === 2 ? 'pair' : 'thumbs');

// "PDF · 4 pages · 1.2 MB": the type, then what is known.
export function documentFacts({ name = '', pages, pageUnit = 'pages', size } = {}) {
  const ext = extensionOf(name);
  const label = typeLabel(name);
  const parts = [ext === 'pdf' ? 'PDF' : ext ? ext.toUpperCase() : label];
  if (pages > 0) parts.push(`${pages} ${pages === 1 ? pageUnit.replace(/s$/, '') : pageUnit}`);
  const bytes = formatBytes(size);
  if (bytes) parts.push(bytes);
  return parts.join(' · ');
}

// A video whose name says it compares two takes labels its halves BEFORE and AFTER.
export const isBeforeAfter = name => /before[\s._-]*(?:and|&|vs|to|-)?[\s._-]*after|side[\s._-]*by[\s._-]*side|comparison/i.test(String(name));

export const playerTime = (now, total) => `${formatDuration(now || 0) || '0:00'} / ${formatDuration(total) || '0:00'}`;

// The copies the viewer's tools made of one picture, oldest first (services/chat_media_edits.py media_copies).
export function copiesOf(copies, url) {
  if (!Array.isArray(copies) || !url) return [];
  return copies.filter(copy => copy && copy.source === url && typeof copy.url === 'string'
    && /^\/generated-images\/[^/?#]+$/.test(copy.url)).sort((a, b) => (a.at || 0) - (b.at || 0));
}

// The chip under the viewer: the picture, the picture with your marks, or the area you marked.
export function chipLabel(name, marks) {
  const base = String(name || 'Picture').replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[-_]+/g, ' ').trim() || 'Picture';
  const title = base.charAt(0).toUpperCase() + base.slice(1);
  if (marks === 'markup') return `${title} · your marks`;
  if (marks === 'comment') return `${title} · the area you marked`;
  return title;
}

// What goes with marks when nothing was typed. Never the file's name: that is the file's word, not the person's. The server
// knows these two sentences (core/full_autonomy.py; compared by scripts/test_own_words_doors.py).
export const markWords = marks => marks === 'comment' ? 'Look at the area I marked on the attached picture.' : 'Look at the marks I drew on the attached picture.';

// A box dragged on the picture, in the picture's own pixels, kept inside it, with left < right and top < bottom.
export function normalBox(a, b, width, height) {
  const clamp = (v, max) => Math.min(Math.max(0, v), max);
  const left = clamp(Math.min(a.x, b.x), width), right = clamp(Math.max(a.x, b.x), width);
  const top = clamp(Math.min(a.y, b.y), height), bottom = clamp(Math.max(a.y, b.y), height);
  return { left, top, right, bottom, empty: right - left < 4 || bottom - top < 4 };
}

// Resize: the other side follows the picture's shape when the link is on.
export function linkedSize(changed, value, natural) {
  const v = Math.max(1, Math.min(8000, Math.round(Number(value) || 1)));
  const ratio = natural.width / natural.height || 1;
  return changed === 'width' ? { width: v, height: Math.max(1, Math.round(v / ratio)) }
    : { width: Math.max(1, Math.round(v * ratio)), height: v };
}

// The viewer's facts line in the document look: "1 of 5 · 2400 × 1200 · PNG" (a video or document adds its length).
export function viewerFacts(index, total, { name = '', width, height, pages, pageUnit = 'pages', duration } = {}) {
  const parts = [`${index + 1} of ${total}`];
  if (width > 0 && height > 0) parts.push(`${Math.round(width)} × ${Math.round(height)}`);
  const ext = extensionOf(name);
  if (ext) parts.push(ext.toUpperCase());
  if (pages > 0) parts.push(`${pages} ${pages === 1 ? pageUnit.replace(/s$/, '') : pageUnit}`);
  const time = duration > 0 ? formatDuration(duration) : '';
  if (time) parts.push(time);
  return parts;
}

// A picture's marks in the picture's own pixels: the pen's width and the dashed box's line grow with the picture,
// so they read the same on the screen whatever its size.
export const markWidth = (width, height) => Math.max(3, Math.round(Math.max(width || 0, height || 0) / 240));
