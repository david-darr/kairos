// Turnstile, Cloudflare's check that a person is there. The page's widget
// makes a token; the Worker asks Cloudflare whether it is good, and on which
// hostname it was made, before anything is sent.

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstile({ env, fetchFn, token, remoteIp }) {
  if (typeof token !== "string" || token.length < 10 || token.length > 2048) return { ok: false, reason: "bad_token" };
  if (typeof env.TURNSTILE_SECRET !== "string" || !env.TURNSTILE_SECRET) return { ok: false, reason: "not_configured" };
  const hosts = String(env.TURNSTILE_HOSTNAMES || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  // With no hostname set, nothing passes: a token made on any site using the same widget would otherwise do.
  if (hosts.length === 0) return { ok: false, reason: "not_configured" };
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  if (remoteIp) form.append("remoteip", remoteIp);
  let data;
  try {
    const res = await fetchFn(SITEVERIFY_URL, { method: "POST", body: form });
    data = await res.json();
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (!data || data.success !== true) return { ok: false, reason: "refused" };
  if (typeof data.hostname !== "string" || !hosts.includes(data.hostname.toLowerCase())) return { ok: false, reason: "wrong_host" };
  return { ok: true };
}
