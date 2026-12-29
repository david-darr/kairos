// Sharing your screen in a call with Kip or a bot (2.4.0 Voice §4, host feature call_screen_share; Designs/Kip "Share your
// screen"). The browser's own picker chooses what is shared. Kairos does not watch it like a video: it takes ONE still frame
// when you finish speaking (a small JPEG, sent for that turn only, kept nowhere) and says "Sharing your screen" with Stop
// sharing for as long as it is on. Stopping the share in the browser's own bar stops it here too. Kip, bot and Chats calls all share this one core (agentCall.js controls.screen).
export const FRAME = { maxWidth: 1280, quality: 0.7 };

// The size a frame is drawn at: never larger than maxWidth, same shape. Pure.
export function frameSize(width, height, maxWidth = FRAME.maxWidth) {
  const w = Math.max(1, Number(width) || 0), h = Math.max(1, Number(height) || 0);
  if (w <= maxWidth) return { width: w, height: h };
  return { width: maxWidth, height: Math.max(1, Math.round(h * maxWidth / w)) };
}
export const supported = (nav = globalThis.navigator) => typeof nav?.mediaDevices?.getDisplayMedia === 'function';

// A still frame of the stream as a data URL, or null. `draw` makes the picture (the page's video and canvas; a test passes its own).
export async function stillFrame(stream, { draw = defaultDraw } = {}) {
  try { const url = await draw(stream, FRAME); return typeof url === 'string' && url.startsWith('data:image/') ? url : null; } catch { return null; }
}
async function defaultDraw(stream, { maxWidth, quality }) {
  const video = document.createElement('video'); video.muted = true; video.srcObject = stream;
  await video.play();
  await new Promise(resolve => { if (video.videoWidth) resolve(); else video.addEventListener('loadedmetadata', resolve, { once: true }); });
  const size = frameSize(video.videoWidth, video.videoHeight, maxWidth);
  const canvas = document.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
  canvas.getContext('2d').drawImage(video, 0, 0, size.width, size.height);
  video.pause(); video.srcObject = null;
  return canvas.toDataURL('image/jpeg', quality);
}

// The one share of a call. `request(path, init)` is the api function, `callId()` the call's id, `display()` opens the picker.
export function createScreenShare({ request, callId, display = () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }), draw } = {}) {
  let stream = null, stops = 0; const listeners = new Set();
  const changed = () => { for (const fn of [...listeners]) { try { fn(!!stream); } catch { /* one listener's trouble is its own */ } } };
  async function send() {
    const shared = stream, id = callId();
    if (!shared || !id) return false;
    const frame = await stillFrame(shared, { draw });
    // The call ended, or the sharing did, while the picture was taken: it goes nowhere, least of all into the next call.
    if (!frame || stream !== shared || callId() !== id) return false;
    try { await request(`/api/agent-calls/${id}/screen`, { method: 'POST', toast: false, body: JSON.stringify({ frame }) }); return true; } catch { return false; }
  }
  async function stop({ tell = true } = {}) {
    const old = stream; stream = null; stops++;
    for (const track of old?.getTracks?.() || []) { try { track.stop(); } catch { /* already stopped */ } }
    if (old && tell && callId()) { try { await request(`/api/agent-calls/${callId()}/screen`, { method: 'DELETE', toast: false }); } catch { /* the call may be over */ } }
    if (old) changed();
  }
  return {
    isOn: () => !!stream,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // The browser's picker; false when the person cancels it.
    async start() {
      if (stream) return true;
      const asked = stops; let got; try { got = await display(); } catch { return false; }
      // The call ended (or sharing was stopped) while the picker was open: what was picked is let go, never shared.
      if (asked !== stops) { for (const track of got.getTracks?.() || []) { try { track.stop(); } catch { /* already stopped */ } } return false; }
      stream = got;
      for (const track of got.getVideoTracks?.() || []) track.addEventListener?.('ended', () => stop());   // the browser's own Stop sharing
      changed();
      return send();
    },
    stop,
    // Before a turn goes out: a fresh frame, so the model sees the screen as it is now.
    async beforeTurn() { return send(); },
  };
}
