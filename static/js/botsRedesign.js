// Whether this Kairos draws the 2.4.0 Bots pages (host feature bots_redesign; Designs/Bots/spec.md, the "Kairos Bots" canvas).
// One read per window (GET /api/bot-pulse/features); a Kairos without the route, or an error, keeps today's pages. While it is
// on, the root carries `bots-v24`, which every rule of the new pages is scoped to.
const FEATURES = '/api/bot-pulse/features';
let read = null, on = false;

export function botsRedesignOn() { return on; }

export function botsRedesignReady() {
  read ||= import('./api.js')
    .then(({ api }) => api(FEATURES, { toast: false }))
    .then(found => !!found?.bots_redesign, () => false)
    .then(value => {
      on = value;
      document.documentElement.classList.toggle('bots-v24', value);
      return value;
    });
  return read;
}

// Tests and a settings change can ask again.
export function forgetBotsRedesign() { read = null; }
