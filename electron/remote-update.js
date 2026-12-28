// Restart to update, asked for from another device (host feature remote_update; services/remote_update.py). Once
// electron-updater has downloaded and verified an update, the shell tells the backend which version and asks every few
// seconds whether the owner wants the restart. It only ever restarts into that downloaded version.
const POLL_MS = 5000;

function install({ post, restart, log = () => {}, setTimer = setInterval, clearTimer = clearInterval }) {
  let ready = null, timer = null, asking = false, done = false;
  async function tick() {
    if (!ready || asking || done) return;
    asking = true;
    try {
      const answer = await post({ ready });
      if (answer && answer.restart === ready) {
        done = true;
        clearTimer(timer);
        restart();
      }
    } catch (error) {
      log(`[remote-update] ${error.message}`);
    } finally {
      asking = false;
    }
  }
  return {
    downloaded(version) {
      ready = String(version);
      if (!timer) timer = setTimer(tick, POLL_MS);
      return tick();
    },
    tick,
  };
}

module.exports = { install, POLL_MS };
