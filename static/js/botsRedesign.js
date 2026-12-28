// Whether this Kairos draws the 2.4.0 Bots pages (host feature bots_redesign; Designs/Bots/spec.md, the "Kairos Bots" canvas).
// One read per window (GET /api/bot-pulse/features); a Kairos without the route, or an error, keeps today's pages. While it is
// on, the root carries `bots-v24`, which every rule of the new pages is scoped to.
const FEATURES = '/api/bot-pulse/features';
let read = null, on = false, accessPage = false, outward = false, messageCard = false;

export function botsRedesignOn() { return on; }
// Access as a page of its own, not the side card: where a bot can pick its model for each job (host feature bot_model_choice).
export function botsAccessPageOn() { return on && accessPage; }
// The outward switches (Post publicly and its two siblings) are enforced on this Kairos (host feature bot_outward_switches).
export function botsOutwardOn() { return outward; }

// The Team map's Message bots card (host feature bots_message_card).
export function botsMessageCardOn() { return on && messageCard; }

export function botsRedesignReady() {
  read ||= import('./api.js')
    .then(({ api }) => api(FEATURES, { toast: false }))
    .then(found => { accessPage = !!found?.bot_model_choice; outward = !!found?.bot_outward_switches; messageCard = !!found?.bots_message_card; return !!found?.bots_redesign; }, error => { if (!/^404\b/.test(error?.message || '')) read = null; return false; })   // failed: asked again
    .then(value => {
      on = value;
      document.documentElement.classList.toggle('bots-v24', value);
      return value;
    });
  return read;
}

// Tests and a settings change can ask again.
export function forgetBotsRedesign() { read = null; }
