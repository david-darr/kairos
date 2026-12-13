// Stand-ins for Turnstile, the email binding and the limiter's Durable Object.
// No request leaves the test process.

import { Limiter } from "../src/limiter.js";
import { handle } from "../src/handler.js";

export const ORIGIN = "https://www.kairos-agents.com";
export const GOOD_TOKEN = "good-turnstile-token-for-tests";

function makeStorage() {
  const data = new Map();
  return {
    alarm: null,
    async get(k) {
      return data.get(k);
    },
    async put(k, v) {
      data.set(k, v);
    },
    async setAlarm(t) {
      this.alarm = t;
    },
    async deleteAll() {
      data.clear();
    },
    data,
  };
}

// A fake DurableObjectNamespace around the real Limiter class.
export function makeLimiterNamespace() {
  const objects = new Map();
  return {
    objects,
    idFromName: (name) => name,
    get(id) {
      if (!objects.has(id)) objects.set(id, new Limiter({ storage: makeStorage() }));
      const obj = objects.get(id);
      return { fetch: (url, init) => obj.fetch(new Request(url, init)) };
    },
  };
}

export function makeEnv(over = {}) {
  const sent = [];
  const env = {
    TURNSTILE_SECRET: "turnstile-secret-for-tests",
    HASH_SALT: "salt-for-tests",
    OWNER_ADDRESS: "owner@example.com",
    FROM_ADDRESS: "forms@kairos-agents.com",
    TURNSTILE_HOSTNAMES: "www.kairos-agents.com,kairos-agents.com",
    DEV_ORIGINS: "",
    LIMITER: makeLimiterNamespace(),
    EMAIL: {
      sent,
      failNext: false,
      async send(msg) {
        if (this.failNext) throw new Error("email down");
        sent.push(msg);
      },
    },
    ...over,
  };
  return env;
}

// Fake Turnstile: GOOD_TOKEN passes on the given hostname, anything else is refused.
export function makeFetch({ hostname = "www.kairos-agents.com", down = false } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, secret: init.body.get("secret"), response: init.body.get("response"), remoteip: init.body.get("remoteip") });
    if (down) throw new Error("network");
    const ok = init.body.get("response") === GOOD_TOKEN;
    return Response.json(ok ? { success: true, hostname } : { success: false, "error-codes": ["invalid-input-response"] });
  };
  fetchFn.calls = calls;
  return fetchFn;
}

export function makeDeps(fetchFn = makeFetch()) {
  return {
    fetchFn,
    now: () => new Date("2026-12-12T10:00:00Z"),
    id: () => "test-id",
    makeMessage: (from, to, raw) => ({ from, to, raw }),
  };
}

export function goodBody(over = {}) {
  return { kind: "contact", name: "Ada Lovelace", email: "ada@example.org", company: "Analytical Co", message: "Hello there.", turnstile_token: GOOD_TOKEN, website: "", ...over };
}

export function post(body, { origin = ORIGIN, ip = "203.0.113.7", headers = {}, raw } = {}) {
  const h = { "content-type": "application/json", "cf-connecting-ip": ip, ...headers };
  if (origin) h.origin = origin;
  return new Request("https://forms.kairos-agents.com/v1/contact", { method: "POST", headers: h, body: raw ?? JSON.stringify(body) });
}

export async function run(request, { env = makeEnv(), deps = makeDeps() } = {}) {
  const res = await handle(request, env, deps);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  return { res, body, env };
}

// Decodes the base64 body of a raw message back to text.
export function decodeBody(raw) {
  const [, b64] = raw.split("\r\n\r\n");
  return Buffer.from(b64.replace(/\r\n/g, ""), "base64").toString("utf8");
}
export function headerLines(raw) {
  return raw.split("\r\n\r\n")[0].split("\r\n");
}
