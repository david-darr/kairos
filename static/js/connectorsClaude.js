// "Through your Claude sign-in" on Settings > Connectors (2026-12-02): the connectors a Claude chat in Kairos also gets
// from the Claude account it is signed in with (claude.ai Gmail, Slack, ...) and from Claude Code's own setup. Kairos
// does not hold their sign-ins, Claude Code does, so the list comes from `claude mcp list` (POST
// /api/mcp-connectors/claude/check), run only on the person's click because it checks each one over the network.
// One that says "Needs authentication" is signed in from Claude Code: run `claude`, then /mcp. With more than one Claude
// sign-in on this profile (Settings > Models and connections, core/cli_sign_ins.py), a picker chooses whose to list.
import { api, el } from './api.js';
import { Button, Card } from './botsUi.js';
import { desktopOnlyHere, hostName } from './hostCheck.js';

const LABEL = { connected: ['Connected', 'good'], needs_auth: ['Needs authentication', 'warn'], failed: ['Failed to connect', 'bad'],
  pending: ['Waiting for approval', 'quiet'], other: ['Unknown', 'quiet'] };

export function createClaudeConnectors(redraw) {
  const state = { checking: false, result: null, error: '', signIns: null, signIn: 'first' };
  // The profile's Claude sign-ins, read once; the default one is picked first.
  api('/api/model-sign-ins', { toast: false }).then(data => {
    state.signIns = (data?.sign_ins || []).filter(row => row.kind === 'claude');
    state.signIn = (state.signIns.find(row => row.default) || state.signIns[0] || { id: 'first' }).id;
    if (state.signIns.length > 1) redraw();
  }).catch(() => { state.signIns = []; });
  async function check() {
    // The check starts Claude Code on the computer Kairos runs on: from a remote account, that computer's own app does it.
    if (desktopOnlyHere()) { state.error = `Check Claude's connectors in Kairos on ${hostName()}.`; redraw(); return; }
    state.checking = true; state.error = ''; redraw();
    try { state.result = await api('/api/mcp-connectors/claude/check', { method: 'POST', toast: false, body: JSON.stringify({ sign_in: state.signIn }) }); }
    catch (problem) { state.error = (problem?.message || String(problem)).replace(/^\d+: /, ''); }
    finally { state.checking = false; redraw(); }
  }
  function row(item) {
    const [text, tone] = LABEL[item.state] || [item.status || 'Unknown', 'quiet'];
    return el('div', { class: 'bots-conn-item', 'data-claude-connector': item.name, 'data-state': item.state }, [
      el('div', { class: 'bots-row bots-conn-row' }, [
        el('span', { class: 'bots-conn-mark', 'aria-hidden': 'true', text: (item.name.replace(/^claude\.ai\s+/i, '')[0] || '?').toUpperCase() }),
        el('span', { class: 'bots-conn-main static' }, [
          el('span', { class: 'bots-row-title', text: item.name }),
          el('span', { class: 'bots-row-hint', text: item.state === 'needs_auth'
            ? 'Sign in to it in Claude Code: run claude, then type /mcp and pick it.'
            : (item.kind === 'claude.ai' ? 'From your Claude account' : item.kind === 'plugin' ? 'A Claude Code plugin' : 'Set up in Claude Code') + (item.host ? ` · ${item.host}` : '') }),
        ]),
        el('span', { class: `bots-conn-chip ${tone}`, text }),
      ]),
    ]);
  }
  return {
    card() {
      const button = Button({ label: state.checking ? 'Checking...' : state.result ? 'Check again' : "Check Claude's connectors", iconName: 'refresh-cw',
        disabled: state.checking, onClick: check });
      button.setAttribute('data-act', 'check-claude');
      let picker = null;
      if ((state.signIns || []).length > 1) {
        picker = el('select', { 'aria-label': 'Claude sign-in', 'data-field': 'claude-sign-in', class: 'conn-claude-picker' },
          state.signIns.map(row => el('option', { value: row.id, text: row.name + (row.default ? ' (default)' : '') })));
        picker.value = state.signIn;
        picker.addEventListener('change', () => { state.signIn = picker.value; state.result = null; state.error = ''; redraw(); });
      }
      const children = [el('div', { class: 'bots-row-hint bots-conn-card-note', text: "Your Claude chats in Kairos can also use the connectors of the Claude account they sign in with, and the servers set up in Claude Code. Kairos does not hold their sign-ins: Claude Code does. Bots and runs nobody watches use none of them, unless a scheduled task names one." }),
        el('div', { class: 'bots-conn-addrow' }, [picker, button])];
      if (state.error || state.result?.error) children.push(el('div', { class: 'bots-conn-status error', role: 'alert', text: state.error || state.result.error }));
      const rows = state.result?.connectors || [];
      if (state.result && !rows.length && !state.result.error) children.push(el('div', { class: 'bots-row-hint bots-conn-card-note', text: 'Claude Code lists no connectors for this sign-in.' }));
      if (rows.some(r => r.state === 'needs_auth')) children.push(el('div', { class: 'bots-conn-status warn', role: 'status', text: 'Some need authentication. Open Claude Code, type /mcp, and sign in to each one; then check again.' }));
      children.push(...rows.map(row));
      return Card({ label: 'Through your Claude sign-in', className: 'conn-claude-card', children });
    },
  };
}
