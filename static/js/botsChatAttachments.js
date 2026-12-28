// Attachments for a Bots conversation (Phase 1, U3): staging uploads for the
// composer, and the gallery and preview under a sent message.
//
// Uploads use the app's existing staging (POST /api/chat/attachments). A sent file loads from the artifact route
// (/api/chat/artifacts/content, owner-checked, by its recorded /chat-files/ link); a picture with no such link
// falls back to the exact-session picture read (/api/chat/images/<session>/<id>). A tile that cannot load (a
// message still queued, a turn that never ran, bytes that are not what the name says) becomes a file chip, never
// a broken picture. Every preview blob URL made here is revoked on dispose.
import { h } from './botsMessageActions.js';
import { icon } from './botsIcons.js';

export const IMAGE_MIME = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MEDIA_MIME = ['video/mp4', 'video/webm', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/webm', 'audio/ogg'];
export const IMAGE_MAX = 10 * 1024 * 1024, FILE_MAX = 25 * 1024 * 1024, MAX_STAGED = 10;
export const PASTE_CHARS = 900, PASTE_LINES = 12;
const RETRY_STATUS = [408, 425, 429, 500, 502, 503, 504];

export const isImageName = name => /\.(png|jpe?g|gif|webp)$/i.test(name || '');
export const formatSize = bytes => !Number.isFinite(bytes) ? '' : bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
// Long pasted text becomes a file chip instead of flooding the editor.
export const shouldChipPaste = text => String(text || '').length > PASTE_CHARS || String(text || '').split('\n').length > PASTE_LINES;

// Returns an error sentence, or '' when the file may be staged.
export function validateFile(file) {
  if (!file || !file.size) return 'That file is empty.';
  const image = String(file.type || '').startsWith('image/');
  if (image && !IMAGE_MIME.includes(file.type)) return 'Images must be PNG, JPEG, GIF or WebP.';
  if (image && file.size > IMAGE_MAX) return 'Images can be up to 10 MB.';
  if (file.size > FILE_MAX) return 'Files can be up to 25 MB.';
  return '';
}

// The uploader the composer holds. Items: { key, name, size, type, state: 'uploading'|'ready'|'failed', id, preview, error }.
// `upload(file)` resolves to the staged record ({ id, name }) or throws an error with .status.
export function createUploader({ upload, onChange = () => {}, makePreview = file => URL.createObjectURL(file), revoke = url => URL.revokeObjectURL(url), initialIds = [] }) {
  let items = initialIds.map(id => ({ key: `kept-${id}`, id, name: 'Earlier attachment', state: 'ready' })), counter = 0, disposed = false;
  const previews = new Set();
  const emit = () => { if (!disposed) onChange(items.map(item => ({ ...item }))); };
  async function attempt(file) {
    try { return await upload(file); }
    catch (error) { if (RETRY_STATUS.includes(error?.status)) return upload(file); throw error; }
  }
  async function add(files) {
    const room = MAX_STAGED - items.length;
    const list = [...files].slice(0, Math.max(0, room));
    const problems = [];
    if (files.length > list.length) problems.push(`You can attach up to ${MAX_STAGED} files.`);
    await Promise.all(list.map(async file => {
      const refusal = validateFile(file);
      if (refusal) { problems.push(`${file.name || 'File'}: ${refusal}`); return; }
      const item = { key: `up-${++counter}`, name: file.name || 'file', size: file.size, type: file.type || '', state: 'uploading', id: null, preview: null, error: '' };
      if (item.type.startsWith('image/')) { try { item.preview = makePreview(file); previews.add(item.preview); } catch { /* A preview is optional. */ } }
      items.push(item); emit();
      try { const staged = await attempt(file); if (disposed) return; item.id = staged.id; item.name = staged.name || item.name; item.state = 'ready'; }
      catch (error) { item.state = 'failed'; item.error = error?.message || 'The upload failed.'; problems.push(`${item.name}: ${item.error}`); }
      emit();
    }));
    return problems;
  }
  return {
    add,
    items: () => items.map(item => ({ ...item })),
    ids: () => items.filter(item => item.state === 'ready' && item.id).map(item => item.id),
    // Files that a waiting message carried come back with its words; they are staged already.
    keep(files) { items.push(...files.map(file => ({ key: `kept-${file.id}`, id: file.id, name: file.filename || 'Earlier attachment', state: 'ready' }))); emit(); },
    // Submission waits for this: an upload in flight can neither be sent nor lost.
    busy: () => items.some(item => item.state === 'uploading'),
    remove(key) { const found = items.find(item => item.key === key); if (found?.preview) { revoke(found.preview); previews.delete(found.preview); } items = items.filter(item => item !== found); emit(); },
    // After a send is accepted only the files it carried leave; anything added meanwhile stays.
    removeIds(ids) { const gone = new Set(ids); for (const item of items.filter(i => gone.has(i.id))) { if (item.preview) { revoke(item.preview); previews.delete(item.preview); } } items = items.filter(i => !gone.has(i.id)); emit(); },
    clear() { for (const url of previews) revoke(url); previews.clear(); items = []; emit(); },
    dispose() { disposed = true; for (const url of previews) revoke(url); previews.clear(); },
  };
}

// `upload` for a page: the app's own staging route, its refusal as an error with .status and the plain sentence.
export const stageWith = api => async file => {
  const form = new FormData(); form.append('file', file);
  try { return await api('/api/chat/attachments', { method: 'POST', headers: {}, body: form, toast: false }); }
  catch (e) { const f = /^(\d{3}): ([\s\S]*)$/.exec(e?.message || ''); if (f) { e.status = +f[1]; e.message = f[2]; } throw e; }
};

// -- Gallery under a sent message ------------------------------------------------
export const galleryLimit = beneath => (beneath ? 6 : 4);
export function galleryItems(attachments, { expanded = false, beneath = false } = {}) {
  const all = Array.isArray(attachments) ? attachments : [];
  const limit = galleryLimit(beneath);
  return { shown: expanded ? all : all.slice(0, limit), hidden: expanded ? 0 : Math.max(0, all.length - limit) };
}
const VIDEO_EXT = /\.(mp4|m4v|webm|mov)$/i, AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
export const attName = att => att?.name || att?.filename || '';
export const kindOf = att => {
  const name = attName(att), mime = att.mime || '';
  if (IMAGE_MIME.includes(mime) || (!mime && isImageName(name))) return 'image';
  if (mime.startsWith('video/') || (!mime && VIDEO_EXT.test(name))) return 'video';
  if (mime.startsWith('audio/') || (!mime && AUDIO_EXT.test(name))) return 'audio';
  return 'file';
};
// The aspect ratio of a thumbnail is clamped so a tall or wide image keeps the row tidy.
export const clampAspect = ratio => Math.min(2.4, Math.max(0.6, Number.isFinite(ratio) && ratio > 0 ? ratio : 4 / 3));
export const fileUrl = (sessionId, att) => `/api/chat/images/${encodeURIComponent(sessionId)}/${encodeURIComponent(att.id)}`;
// Video and audio are not pictures, so /api/chat/images refuses them. They play through the artifact route, which
// serves only a file recorded for this chat (its /chat-files/ link), with its real type and byte ranges.
// A file on a room's message (host feature bot_room_files) comes with the room's own address.
export const roomFileUrl = att => (/^\/api\/bot-rooms\/[^/]+\/files\/[^/]+$/.test(att?.url || '') ? att.url : '');
export const mediaUrl = (sessionId, att) => roomFileUrl(att) || (att?.url && String(att.url).startsWith('/chat-files/')
  ? `/api/chat/artifacts/content?session_id=${encodeURIComponent(sessionId)}&url=${encodeURIComponent(att.url)}` : '');

// A picture loads like video and audio do, from the chat's recorded file; only a picture with no recorded link
// asks the pictures-only route.
export const pictureUrl = (sessionId, att) => mediaUrl(sessionId, att) || fileUrl(sessionId, att);

// Pictures that did not load, by address: a message is drawn again after every turn, and must not flash them as picture tiles.
const lost = new Set();

export function attachmentGallery(attachments, { sessionId, beneath = false } = {}) {
  if (!Array.isArray(attachments) || !attachments.length) return null;
  const root = h('div', { class: 'bots-gallery' });
  let expanded = false;
  const failed = new Set();  // tiles that could not load: they stay chips, and the viewer skips them
  const pictures = () => attachments.filter(a => kindOf(a) === 'image' && !failed.has(a));
  const preview = start => openPreview(pictures(), pictures().indexOf(start), sessionId);
  const draw = () => {
    const { shown, hidden } = galleryItems(attachments, { expanded, beneath });
    root.replaceChildren(...shown.map(att => tile(att)), ...(hidden ? [h('button', { type: 'button', class: 'bots-btn bots-gallery-more', text: `${hidden} more`, onclick: () => { expanded = true; draw(); } })] : []));
  };
  const chip = att => h('span', { class: 'bots-file-chip' }, [icon('paperclip', { size: 14 }), h('span', { class: 'bots-file-name', text: attName(att) || 'Attachment' }), att.size ? h('span', { class: 'bots-file-size', text: formatSize(att.size) }) : null]);
  function tile(att) {
    const kind = failed.has(att) ? 'file' : kindOf(att), label = attName(att) || 'Attachment';
    const giveUp = node => () => { failed.add(att); node.replaceWith(chip(att)); };
    if (kind === 'image' && (sessionId || roomFileUrl(att)) && att.id) {
      const src = pictureUrl(sessionId, att);
      if (lost.has(src)) {  // a chip while it is asked for once more, unseen: it may be there by now
        const node = chip(att), again = h('img', { src });
        failed.add(att);
        again.addEventListener('load', () => { lost.delete(src); failed.delete(att); node.replaceWith(tile(att)); });
        return node;
      }
      const img = h('img', { src, alt: label, loading: 'lazy', decoding: 'async' });
      const button = h('button', { type: 'button', class: 'bots-gallery-image', 'aria-label': `Open ${label}`, onclick: () => preview(att) }, [img]);
      img.addEventListener('load', () => { button.style.aspectRatio = String(clampAspect(img.naturalWidth / img.naturalHeight)); });
      img.addEventListener('error', () => lost.add(src));
      img.addEventListener('error', giveUp(button));
      // 2.4.0 (bots_redesign, Designs/Bots set 2): a made file is its picture with a chip under it (icon, name, Open), the time on the right.
      if (document.documentElement?.classList?.contains('bots-v24')) {
        const at = Number(att.created_at || att.at || 0);
        const made = h('div', { class: 'bv-made' }, [button, h('div', { class: 'bv-made-foot' }, [
          h('button', { type: 'button', class: 'bv-made-chip', onclick: () => preview(att) }, [icon('image', { size: 14 }), h('span', { text: label.replace(/\.[a-z0-9]+$/i, '') }), h('span', { class: 'bv-made-open', text: 'Open' })]),
          at ? h('span', { class: 'bv-made-time', text: new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }) : null])]);
        img.addEventListener('error', () => { failed.add(att); made.replaceWith(chip(att)); });
        return made;
      }
      return button;
    }
    if ((kind === 'video' || kind === 'audio') && (sessionId || roomFileUrl(att)) && mediaUrl(sessionId, att)) {
      const media = h(kind, { src: mediaUrl(sessionId, att), controls: true, preload: 'metadata', 'aria-label': label });
      const box = h('div', { class: 'bots-gallery-media' }, [media]);
      media.addEventListener('error', giveUp(box));
      return box;
    }
    return chip(att);
  }
  draw();
  return root;
}

// Preview: the app's one media viewer (mediaViewer.js, 2026-11-07), with this
// message's pictures: n of N, arrows and swipe, zoom, Save, a focus trap.
export function openPreview(images, start, sessionId) {
  if (!images.length || start < 0) return null;
  const opener = document.activeElement;
  const items = images.map(att => ({ kind: 'image', name: attName(att) || 'Attachment', src: pictureUrl(sessionId, att), url: '', sessionId: '' }));
  const viewer = import('./mediaViewer.js').then(m => m.openMediaViewer(items, start, { opener }));
  return { close: () => viewer.then(v => v?.close()) };
}

// The composer's strip of staged files: remove buttons, upload state and errors.
export function stagedStrip(items, { remove, disabled = false } = {}) {
  return items.map(item => h('div', { class: `bots-staged ${item.state}`, 'data-key': item.key }, [
    item.preview ? h('img', { src: item.preview, alt: '' }) : icon('paperclip', { size: 14 }),
    h('span', { class: 'bots-staged-name', text: item.name }),
    item.state === 'uploading' ? h('span', { class: 'bots-staged-state', text: 'Uploading' }) : null,
    item.state === 'failed' ? h('span', { class: 'bots-staged-state error', role: 'alert', text: item.error || 'Failed' }) : null,
    h('button', { type: 'button', class: 'bots-msg-act', 'aria-label': `Remove ${item.name}`, disabled, onclick: () => remove?.(item.key) }, [icon('x', { size: 14 })]),
  ]));
}
