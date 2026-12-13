// The whole request: CORS, size and shape checks, honeypot, per-address
// limit, Turnstile, then the email. Nothing is stored. The log line carries
// the status and the kind only, never a name, an address or a message.

import { verifyTurnstile } from "./turnstile.js";
import { checkLimit } from "./limiter.js";
import { buildRawEmail } from "./mail.js";

export const PATH = "/v1/contact";
export const MAX_BODY_BYTES = 16 * 1024;
export const ALLOWED_ORIGINS = ["https://www.kairos-agents.com", "https://kairos-agents.com", "https://david-darr.github.io"];
const KINDS = ["contact", "demo"];
const EMAIL_RE = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;

const MESSAGES = {
  bad_origin: "This page is not allowed to send messages here.",
  not_found: "Not found.",
  method: "Use POST.",
  content_type: "Send the form as JSON.",
  too_big: "That message is too big. Please shorten it.",
  bad_json: "The form could not be read.",
  bad_kind: "Choose contact or demo.",
  bad_name: "Please enter your name (up to 100 characters).",
  bad_email: "Please enter a valid email address.",
  bad_company: "The company name is too long (up to 120 characters).",
  bad_message: "Please write a message (up to 4000 characters).",
  turnstile: "The human check failed. Please reload the page and try again.",
  limited: "Too many messages from your network. Please try again later.",
  send_failed: "We could not send your message. Please try again later.",
};

function allowedOrigins(env) {
  const extra = String(env.DEV_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);
  return [...ALLOWED_ORIGINS, ...extra];
}

function respond(status, body, kind, corsOrigin, extra = {}) {
  console.log(JSON.stringify({ event: "forms", status, kind: kind || null }));
  const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra };
  if (corsOrigin) {
    headers["access-control-allow-origin"] = corsOrigin;
    headers["vary"] = "Origin";
  }
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

function reject(status, code, kind, corsOrigin, extra) {
  return respond(status, { ok: false, error: MESSAGES[code] }, kind, corsOrigin, extra);
}

// Reads the body as text, stopping as soon as it passes the limit.
async function readLimited(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

const isStr = (v) => typeof v === "string";

export function validate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "bad_json";
  if (!KINDS.includes(body.kind)) return "bad_kind";
  const name = isStr(body.name) ? body.name.trim() : "";
  if (name.length < 1 || name.length > 100) return "bad_name";
  const email = isStr(body.email) ? body.email.trim() : "";
  if (email.length > 254 || !EMAIL_RE.test(email)) return "bad_email";
  if (body.company != null && (!isStr(body.company) || body.company.trim().length > 120)) return "bad_company";
  const message = isStr(body.message) ? body.message.trim() : "";
  if (message.length < 1 || message.length > 4000) return "bad_message";
  return null;
}

async function saltedHash(salt, ip) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}|${ip}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// deps: { fetchFn, now(), makeMessage(from, to, raw), id() } so tests can fake the network, the clock and the mail class.
export async function handle(request, env, deps) {
  const url = new URL(request.url);
  if (url.pathname !== PATH) return reject(404, "not_found", null, null);

  const origin = request.headers.get("origin");
  const corsOrigin = origin && allowedOrigins(env).includes(origin) ? origin : null;

  if (request.method === "OPTIONS") {
    if (!corsOrigin) return respond(403, null, null, null);
    return respond(204, null, null, corsOrigin, {
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Content-Type",
      "access-control-max-age": "86400",
    });
  }
  // A browser always sends Origin on a cross-site POST. No Origin, or a stranger's, is refused.
  if (!corsOrigin) return reject(403, "bad_origin", null, null);
  if (request.method !== "POST") return reject(405, "method", null, corsOrigin, { allow: "POST, OPTIONS" });

  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") || "")) return reject(400, "content_type", null, corsOrigin);

  const text = await readLimited(request);
  if (text === null) return reject(413, "too_big", null, corsOrigin);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return reject(400, "bad_json", null, corsOrigin);
  }
  const problem = validate(body);
  const kind = KINDS.includes(body?.kind) ? body.kind : null;
  if (problem) return reject(400, problem, kind, corsOrigin);

  // The honeypot: a person never sees this field. A bot that fills it is told all is well and nothing is sent.
  if (body.website != null && body.website !== "") return respond(200, { ok: true }, kind, corsOrigin);

  const ip = request.headers.get("cf-connecting-ip") || "";
  const key = await saltedHash(env.HASH_SALT || "", ip);
  const limit = await checkLimit(env, key);
  if (!limit.allowed) {
    return limit.broken
      ? reject(500, "send_failed", kind, corsOrigin)
      : reject(429, "limited", kind, corsOrigin, { "retry-after": String(limit.retryAfter) });
  }

  const check = await verifyTurnstile({ env, fetchFn: deps.fetchFn, token: body.turnstile_token, remoteIp: ip });
  if (!check.ok) return reject(403, "turnstile", kind, corsOrigin);

  const when = deps.now();
  const fields = {
    kind,
    name: body.name.trim(),
    email: body.email.trim(),
    company: isStr(body.company) ? body.company.trim() : "",
    message: body.message.trim(),
  };
  try {
    const raw = buildRawEmail({ from: env.FROM_ADDRESS, to: env.OWNER_ADDRESS, fields, when, messageId: deps.id() });
    await env.EMAIL.send(deps.makeMessage(env.FROM_ADDRESS, env.OWNER_ADDRESS, raw));
  } catch {
    return reject(500, "send_failed", kind, corsOrigin);
  }
  return respond(200, { ok: true }, kind, corsOrigin);
}

