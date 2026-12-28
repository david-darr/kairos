// The three Node calls the sample backends make, for the browser build of the website demo (scripts/build_site_demo.py).
const teams = require('../../static/data/bots-teams.json');
const ready = require('../../static/data/bots-ready.json');

export const fs = { readFileSync: file => JSON.stringify(String(file).endsWith('bots-teams.json') ? teams : ready) };
export const path = { join: (...parts) => parts.join('/') };
// Not a real digest: the samples only need the same text to give the same name.
export const crypto = {
  createHash: () => {
    let text = '';
    const hasher = {
      update(more) { text += more; return hasher; },
      digest() {
        let out = '';
        for (let seed = 0; out.length < 64; seed++) {
          let h = 2166136261 ^ seed;
          for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
          out += (h >>> 0).toString(16).padStart(8, '0');
        }
        return out;
      },
    };
    return hasher;
  },
  randomUUID: () => globalThis.crypto.randomUUID(),
};
export const Buffer = { byteLength: text => new TextEncoder().encode(String(text ?? '')).length };
