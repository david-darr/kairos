// What leaving this page would cost: a call that is on, files in Forge that are not saved. Each holder says so here
// (callKeepAlive.js, views/forgeShell.js). A browser asks its own question on beforeunload; the desktop app asks this page
// (window.kairosLeaving, electron/leave-question.js) before it quits, restarts or closes a window. Once the person has
// said yes, or the account is gone, letPageGo() ends the call and nothing here holds the page any more.
// scripts/test_leave_question.cjs
const holders = new Map();   // kind ('call' | 'unsaved') -> { on, release }
let going = false;

export const CALL_WORDS = 'A call is on. Leaving ends it.';
export const UNSAVED_WORDS = 'Files in Forge are not saved. Leaving loses those changes.';

// The same, when it is (also) in another window or tab of this account (accountSwitcher.js askToLeave).
export const unsavedWords = (here, elsewhere) => (!elsewhere ? UNSAVED_WORDS
  : `Files in Forge are not saved${here ? ', here and in' : ' in'} another window. Leaving loses those changes.`);

export function holdPage(kind, on, release = null) { holders.set(kind, { on, release }); }
export const mayGo = () => going;
export function pageHolds() {
  const holds = kind => { try { return !going && !!holders.get(kind)?.on(); } catch { return false; } };
  return { call: holds('call'), unsaved: holds('unsaved') };
}
export function letPageGo() {
  going = true;
  for (const { release } of holders.values()) try { release?.(); } catch { /* the page goes all the same */ }
}

if (typeof window !== 'undefined') window.kairosLeaving = { holds: pageHolds, go: () => { letPageGo(); return true; } };
