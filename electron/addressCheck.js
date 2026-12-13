// The Kairos address check (Settings, Remote access, Kairos address): the Cloudflare check runs on the address
// service's own claims page. The app never opens a second Electron window, and an in-app Browse tab would sit behind
// Settings, so exactly this page goes to the person's own browser. The desktop polls the claim by its id, so the check
// finishes from any browser. Any other address keeps the normal link handling.
const DEFAULT_CONNECT_URL = "https://connect.kairos-agents.com";

function connectOrigin(env = process.env) {
  try {
    return new URL(env.KAIROS_CONNECT_URL || DEFAULT_CONNECT_URL).origin.toLowerCase();
  } catch {
    return new URL(DEFAULT_CONNECT_URL).origin;
  }
}

function isAddressCheckUrl(url, env = process.env) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== "https:" && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(parsed.origin)) return false;
  if (parsed.username || parsed.password) return false;
  return parsed.origin.toLowerCase() === connectOrigin(env) && /^\/v1\/claims\/[A-Za-z0-9_-]+\/verify$/.test(parsed.pathname);
}

module.exports = { isAddressCheckUrl, connectOrigin };
