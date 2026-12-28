import { api } from './api.js';

// Which parts of "Replies with pictures, video and files" are on here (host features chat_reply_media,
// chat_media_tools, chat_media_cutout; GET /api/chat/media/features), whether replies draw formulas (chat_maths,
// chatMath.js) and note boxes (chat_note_boxes, chatNotes.js) and diagrams in Kairos's colours (reply_shapes, chatMermaid.js), and the copies the viewer's tools made in each
// chat (GET /api/chat/media/{chat}/copies). Read once; an older Kairos, or one with them off, answers nothing and every
// part stays as it was. When a read changes what a reply should show, `kairos:reply-media-changed` says so.

const OFF = Object.freeze({ reply_media: false, tools: false, cutout: false, maths: false, notes: false, shapes: false });
let features = OFF;
let featureRead = null;
const copies = new Map();      // chat id -> list
const copyReads = new Map();   // chat id -> promise

const changed = sessionId => document.dispatchEvent(new CustomEvent('kairos:reply-media-changed', { detail: { sessionId } }));

export const mediaFeatures = () => features;

export function loadMediaFeatures() {
  featureRead ||= api('/api/chat/media/features', { toast: false }).then(found => {
    const next = { reply_media: !!found?.reply_media, tools: !!found?.reply_media && !!found?.tools, cutout: !!found?.reply_media && !!found?.cutout,
      maths: !!found?.maths, notes: !!found?.notes, shapes: !!found?.shapes };
    const turnedOn = ['reply_media', 'maths', 'notes', 'shapes'].some(name => next[name] && !features[name]);
    features = Object.freeze(next);
    if (turnedOn) changed(null);
    return features;
  }, error => { if (!/^404\b/.test(error?.message || '')) featureRead = null; return features; });   // failed: asked again
  return featureRead;
}

// Tests and the demo's switch: read again.
export function resetMediaFeatures() { featureRead = null; features = OFF; copies.clear(); copyReads.clear(); }

export function mediaCopies(sessionId) {
  if (!features.reply_media || !sessionId) return [];
  if (!copyReads.has(sessionId)) {
    copyReads.set(sessionId, api(`/api/chat/media/${encodeURIComponent(sessionId)}/copies`, { toast: false }).then(found => {
      const list = Array.isArray(found?.copies) ? found.copies : [];
      copies.set(sessionId, list);
      if (list.length) changed(sessionId);
    }, () => {}));
  }
  return copies.get(sessionId) || [];
}

export function addMediaCopy(sessionId, copy) {
  copies.set(sessionId, [...(copies.get(sessionId) || []), copy]);
  changed(sessionId);
}
