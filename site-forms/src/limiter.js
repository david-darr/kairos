// The per-address limit: at most LIMIT sends per WINDOW_MS. One Durable Object
// per salted address hash. It holds a few timestamps and wipes itself with an
// alarm once the window has passed, so nothing lingers.

export const LIMIT = 5;
export const WINDOW_MS = 10 * 60 * 1000;

export class Limiter {
  constructor(state) {
    this.state = state;
  }

  async fetch() {
    const now = Date.now();
    const kept = ((await this.state.storage.get("hits")) || []).filter((t) => now - t < WINDOW_MS);
    if (kept.length >= LIMIT) {
      const retryAfter = Math.max(1, Math.ceil((kept[0] + WINDOW_MS - now) / 1000));
      return Response.json({ allowed: false, retry_after: retryAfter });
    }
    kept.push(now);
    await this.state.storage.put("hits", kept);
    await this.state.storage.setAlarm(now + WINDOW_MS + 1000);
    return Response.json({ allowed: true });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

// Asks the limiter for one more send from this address. `key` is already a
// salted hash, never the address. If the limiter itself breaks, sends are
// refused rather than let through (an open form is the worse failure).
export async function checkLimit(env, key) {
  try {
    const stub = env.LIMITER.get(env.LIMITER.idFromName(key));
    const res = await stub.fetch("https://limiter/hit", { method: "POST" });
    const data = await res.json();
    return { allowed: data.allowed === true, retryAfter: data.retry_after || 0, broken: false };
  } catch {
    return { allowed: false, retryAfter: 60, broken: true };
  }
}
