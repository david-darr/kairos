import { api, el } from './api.js';
import { pill } from './settingsKit.js';
import { calledKip } from './kipCompanion.js';

// Settings > Models and connections: one status chip per connection (2.4.0 field reports, host feature limit_watch;
// Designs/Field reports/spec.md, section 6). Signed out (red, with Sign in), "92% used · resets 16:40" (gold) at 80% or
// more, or Working (green). The route answers 404 while the feature is off, and then no chip is drawn.

const clock = (at) => new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export async function connectionStatus() {
  const answer = await api('/api/field/connection-status', { toast: false }).catch(() => null);
  if (!answer?.connections) return null;
  return new Map(answer.connections.map(chip => [chip.endpoint_id, chip]));
}

export function chipText(chip) {
  if (!chip) return '';
  if (chip.state === 'signed_out') return 'Signed out';
  if (chip.state === 'blocked' || chip.state === 'near') {
    const used = `${chip.state === 'blocked' ? 100 : chip.used_percent}% used`;
    return chip.resets_at ? `${used} · resets ${clock(chip.resets_at)}` : used;
  }
  return 'Working';
}

// The chip, and for a signed-out sign-in a Sign in button that runs the same sign-in as the row at the top of the page.
export function connectionChip(chip) {
  if (!chip) return [];
  const tone = chip.state === 'signed_out' ? 'error' : chip.state === 'working' ? 'ok' : 'warn';
  const node = pill(chipText(chip), tone);
  node.classList.add('connection-chip');
  node.dataset.state = chip.state;
  if (chip.state !== 'signed_out') return [node];
  const signIn = el('button', { type: 'button', class: 'btn primary connection-sign-in', text: 'Sign in', onclick: () => {
    // The sign-in this connection belongs to (settingsSignIns.js marks each row with its connections): its own Sign in.
    const own = document.querySelector(`.sign-in-row[data-endpoint-ids~="${CSS.escape(chip.endpoint_id)}"]`);
    const target = [...(own || document).querySelectorAll(own ? '.btn.primary' : '.sign-in-row .btn.primary')].find(button => button.textContent === 'Sign in');
    (own || target?.closest('.sign-in-row'))?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target?.click();
  } });
  return [node, signIn];
}

export const connectionsNote = () => `${calledKip()} also tells you in a message when one is signed out or close to its limit.`;
