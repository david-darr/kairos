// "Use in Studio" under what a connected app made (chatAppResult.js): New video, or one of the person's recent videos. The
// chat's own file is copied into the video (the app's address is never used) and put at its end: a picture as a shot, a video
// over a plain shot of its length, a sound on a sound track. Then the video opens in Studio, where Undo takes it out again.
import { api, el, openOptionMenu, toast } from './api.js';
import { videoLength } from './chatDeliverableModel.js';
import * as S from './studioEditorModel.js';

const RECENT = 5;
const send = (path, body, method = 'POST') => api(path, { method, body: JSON.stringify(body), toast: false });

/**
 * The project with one more thing at its end. `added` is what POST .../assets answered, `seconds` how long the film was,
 * `fresh` a new video whose one placeholder shot this replaces. Pure; scripts/test_chat_app_result.cjs.
 */
export function placed(project, { kind, added, info = {}, seconds = 0, fresh = false }) {
  const p = structuredClone(project), name = String(info.name || '').slice(0, 60);
  if (fresh && kind !== 'audio') { p.beats = []; seconds = 0; }
  const shot = extra => { const id = S.uniqueId(p, 'b'); p.beats.push({ id, bars: 2, ...(name ? { name } : {}), ...extra }); };
  const clip = (trackKind, title, made) => {
    p.tracks = [...S.tracksOf(p)];
    const length = S.clipLength(made);
    let track = p.tracks.find(t => t.kind === trackKind && !t.locked && !t.hidden && t.clips.length < S.MAX_TRACK_CLIPS && S.fits(t, made.start, length));
    if (!track) {
      if (p.tracks.length >= S.MAX_TRACKS) throw new Error(`A video holds at most ${S.MAX_TRACKS} tracks.`);
      track = { id: S.uniqueId(p, 't'), kind: trackKind, name: title, hidden: false, locked: false, clips: [] };
      p.tracks.push(track);
    }
    track.clips.push(made);
  };
  if (kind === 'image') shot({ kind: 'image', text: '', image: added.asset });
  else if (kind === 'video') {
    const made = { ...S.videoClip(p, seconds, added.media.media, info), box: { x: 0, y: 0, w: 1, h: 1 } };
    shot({ kind: 'statement', text: '', bars: Math.max(.5, Math.min(8, Math.round(S.clipLength(made) * (p.bpm || 120) / 240 * 2) / 2)) });
    clip('overlay', 'Overlay', { ...made, id: S.uniqueId(p, 'k') });
  } else clip('audio', 'Sound', S.newClip(p, 'sound', 0, { audio: added.asset, out: Math.max(.5, added.audio?.seconds || 3) }));
  return p;
}

async function put(videoId, item) {
  let project = null;
  const fresh = !videoId;
  const response = await fetch(item.src);
  if (!response.ok) throw new Error('That file could not be read.');
  const blob = await response.blob();
  try {
    if (fresh) {
      const { default: look = 'kairos' } = await api('/api/tab-studio/looks', { toast: false }).catch(() => ({}));
      project = await send('/api/videos', { title: String(item.name || '').replace(/\.[^.]+$/, '').slice(0, 120) || 'Untitled video', look,
        beats: [{ id: 'title', kind: 'title', text: 'Your title', bars: 2 }] });
      videoId = project.id;
    } else project = await api(`/api/videos/${videoId}`, { toast: false });
    const form = new FormData();
    form.append('file', new File([blob], item.name || 'file', { type: blob.type }));
    const added = await api(`/api/videos/${videoId}/assets`, { method: 'POST', headers: {}, body: form, toast: false });
    let seconds = 0, info = { name: String(item.name || '').replace(/\.[^.]+$/, '') };
    if (item.kind === 'video') {
      const clock = fresh ? null : await api(`/api/videos/${videoId}/clock`, { toast: false }).catch(() => null);
      seconds = clock?.fps ? clock.frames / clock.fps : (project.beats || []).reduce((sum, beat) => sum + (beat.bars || 0), 0) * 240 / (project.bpm || 120);
      info = { ...info, ...(await api(`/api/videos/${videoId}/media`, { toast: false })).media?.[added.media.media] };
    }
    await send(`/api/videos/${videoId}`, placed(project, { kind: item.kind, added, info, seconds, fresh }), 'PUT');
    return videoId;
  } catch (error) {
    // A video made only for this, and still empty, does not stay behind.
    if (fresh && project?.id) await api(`/api/videos/${project.id}`, { method: 'DELETE', toast: false }).catch(() => {});
    throw error;
  }
}

/** The menu under the button. */
export async function useInStudio(anchor, { item }) {
  let videos = [], tabs = [];
  anchor.disabled = true;
  try {
    [videos, tabs] = await Promise.all([api('/api/videos', { toast: false }), api('/api/system/custom-tabs', { toast: false })]);
  } catch (error) { toast(String(error?.message || '').replace(/^\d{3}:\s*/, '') || 'Your videos could not be read.', 'error'); return; }
  finally { anchor.disabled = false; }
  if (!tabs.some(tab => tab.id === 'studio')) {
    toast('Turn on Studio first.');
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'tool-store', category: 'Tabs', query: 'Studio' } }));
    return;
  }
  const picture = video => {
    const image = video.beats?.find(beat => /^assets\//.test(beat.image || ''))?.image;
    return el('span', { class: 'ar-studio-thumb' }, image ? [el('img', { alt: '', src: `/api/videos/${video.id}/assets/${image.slice(7)}` })] : []);
  };
  const plus = el('span', { class: 'ar-studio-new' });
  plus.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  openOptionMenu(anchor, [{ value: '', text: 'New video', icon: plus },
    ...videos.slice(0, RECENT).map(video => ({ value: video.id, text: video.title, icon: picture(video), description: videoLength(video) }))], async id => {
    anchor.disabled = true; anchor.setAttribute('aria-busy', 'true');
    try {
      const videoId = await put(id, item);
      document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'studio', videoId } }));
    } catch (error) { toast(String(error?.message || '').replace(/^\d{3}:\s*/, '') || 'It could not be put in the video.', 'error'); }
    finally { anchor.disabled = false; anchor.removeAttribute('aria-busy'); }
  }, { className: 'ar-studio' });
}
