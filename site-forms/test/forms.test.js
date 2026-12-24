import { test } from "node:test";
import assert from "node:assert/strict";
import { ORIGIN, GOOD_TOKEN, makeEnv, makeFetch, makeDeps, goodBody, post, run, decodeBody, headerLines } from "./fakes.js";
import { Limiter, LIMIT, WINDOW_MS } from "../src/limiter.js";

async function expectFail(request, status, opts) {
  const out = await run(request, opts);
  assert.equal(out.res.status, status);
  assert.equal(out.body.ok, false);
  assert.equal(typeof out.body.error, "string");
  assert.ok(out.body.error.length > 5);
  assert.equal(out.env.EMAIL.sent.length, 0);
  return out;
}

test("happy path, contact", async () => {
  const fetchFn = makeFetch();
  const { res, body, env } = await run(post(goodBody()), { deps: makeDeps(fetchFn) });
  assert.equal(res.status, 200);
  assert.deepEqual(body, { ok: true });
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(env.EMAIL.sent.length, 1);
  const msg = env.EMAIL.sent[0];
  assert.equal(msg.from, "forms@kairos-agents.com");
  assert.equal(msg.to, "owner@example.com");
  const headers = headerLines(msg.raw);
  assert.ok(headers.includes("Reply-To: <ada@example.org>"));
  assert.ok(headers.includes("Subject: Kairos website: contact message from Ada Lovelace"));
  const text = decodeBody(msg.raw);
  for (const part of ["Ada Lovelace", "ada@example.org", "Analytical Co", "Hello there.", "2026-12-12T10:00:00.000Z"]) assert.ok(text.includes(part), part);
  assert.equal(fetchFn.calls.length, 1);
  assert.equal(fetchFn.calls[0].remoteip, "203.0.113.7");
  assert.equal(fetchFn.calls[0].secret, "turnstile-secret-for-tests");
});

test("happy path, demo, with no company", async () => {
  const { res, body, env } = await run(post(goodBody({ kind: "demo", company: undefined })));
  assert.equal(res.status, 200);
  assert.deepEqual(body, { ok: true });
  assert.ok(headerLines(env.EMAIL.sent[0].raw).includes("Subject: Kairos website: demo request from Ada Lovelace"));
  assert.ok(decodeBody(env.EMAIL.sent[0].raw).includes("Company: (not given)"));
});

test("non-ASCII name is encoded in the subject and survives in the body", async () => {
  const { env } = await run(post(goodBody({ name: "Zoë Müller", message: "Grüße \u{1F600}" })));
  const subject = headerLines(env.EMAIL.sent[0].raw).find((l) => l.startsWith("Subject:"));
  assert.match(subject, /^Subject: (=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= ?)+$/);
  assert.ok(decodeBody(env.EMAIL.sent[0].raw).includes("Grüße \u{1F600}"));
});

test("validation errors", async () => {
  const cases = {
    "bad kind": { kind: "sales" },
    "missing kind": { kind: undefined },
    "empty name": { name: "   " },
    "name too long": { name: "n".repeat(101) },
    "name not a string": { name: 5 },
    "no email": { email: "" },
    "email without domain": { email: "ada@example" },
    "email with spaces": { email: "a da@example.org" },
    "email too long": { email: `${"a".repeat(250)}@example.org` },
    "company too long": { company: "c".repeat(121) },
    "company not a string": { company: {} },
    "empty message": { message: "  " },
    "message too long": { message: "m".repeat(4001) },
  };
  for (const [label, over] of Object.entries(cases)) {
    const out = await expectFail(post(goodBody(over)), 400);
    assert.ok(out.body.error, label);
  }
  // The edges are accepted.
  const edge = await run(post(goodBody({ name: "n".repeat(100), company: "c".repeat(120), message: "m".repeat(4000) })));
  assert.equal(edge.res.status, 200);
});

test("body is not JSON, or not an object, or the wrong content type", async () => {
  await expectFail(post(null, { raw: "{not json" }), 400);
  await expectFail(post(null, { raw: "[1,2]" }), 400);
  await expectFail(post(null, { raw: "null" }), 400);
  await expectFail(post(goodBody(), { headers: { "content-type": "text/plain" } }), 400);
  await expectFail(post(goodBody(), { headers: { "content-type": "application/x-www-form-urlencoded" } }), 400);
  const ok = await run(post(goodBody(), { headers: { "content-type": "application/json; charset=utf-8" } }));
  assert.equal(ok.res.status, 200);
});

test("body over 16 KB gets 413, declared or streamed", async () => {
  await expectFail(post(goodBody({ message: "x".repeat(20000) })), 413);
  // No content-length given up front: the reader stops it.
  const big = JSON.stringify(goodBody({ message: "x".repeat(20000) }));
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
  const req = new Request("https://forms.kairos-agents.com/v1/contact", {
    method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: stream, duplex: "half",
  });
  await expectFail(req, 413);
});

test("Turnstile failure gives 403 and sends nothing", async () => {
  await expectFail(post(goodBody({ turnstile_token: "bad-token-from-a-bot" })), 403);
  await expectFail(post(goodBody({ turnstile_token: undefined })), 403);
  await expectFail(post(goodBody()), 403, { deps: makeDeps(makeFetch({ hostname: "evil.example.net" })) });
  await expectFail(post(goodBody()), 403, { deps: makeDeps(makeFetch({ down: true })) });
  await expectFail(post(goodBody()), 403, { env: makeEnv({ TURNSTILE_HOSTNAMES: "" }) });
  await expectFail(post(goodBody()), 403, { env: makeEnv({ TURNSTILE_SECRET: "" }) });
});

test("Turnstile accepts the bare domain too", async () => {
  const { res } = await run(post(goodBody()), { deps: makeDeps(makeFetch({ hostname: "kairos-agents.com" })) });
  assert.equal(res.status, 200);
});

test("honeypot: a filled website field looks like success but sends nothing", async () => {
  const fetchFn = makeFetch();
  const { res, body, env } = await run(post(goodBody({ website: "http://spam.example" })), { deps: makeDeps(fetchFn) });
  assert.equal(res.status, 200);
  assert.deepEqual(body, { ok: true });
  assert.equal(env.EMAIL.sent.length, 0);
  assert.equal(fetchFn.calls.length, 0);
});

test("rate limit: the sixth send from one address in 10 minutes gets 429", async () => {
  const env = makeEnv();
  for (let i = 0; i < LIMIT; i++) assert.equal((await run(post(goodBody()), { env })).res.status, 200);
  const sixth = await run(post(goodBody()), { env });
  assert.equal(sixth.res.status, 429);
  assert.equal(sixth.body.ok, false);
  assert.ok(Number(sixth.res.headers.get("retry-after")) > 0);
  assert.equal(env.EMAIL.sent.length, LIMIT);
  // Another address is not affected.
  assert.equal((await run(post(goodBody(), { ip: "198.51.100.9" }), { env })).res.status, 200);
});

test("the limiter stores only a salted hash, never the address", async () => {
  const env = makeEnv();
  await run(post(goodBody(), { ip: "203.0.113.7" }), { env });
  const keys = [...env.LIMITER.objects.keys()];
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^[0-9a-f]{64}$/);
  assert.ok(!keys[0].includes("203"));
  const other = makeEnv({ HASH_SALT: "another-salt" });
  await run(post(goodBody(), { ip: "203.0.113.7" }), { env: other });
  assert.notEqual([...other.LIMITER.objects.keys()][0], keys[0]);
});

test("the limiter frees itself after the window and wipes on its alarm", async () => {
  const data = new Map();
  const storage = { async get(k) { return data.get(k); }, async put(k, v) { data.set(k, v); }, async setAlarm() {}, async deleteAll() { data.clear(); } };
  const lim = new Limiter({ storage });
  const t0 = Date.now();
  data.set("hits", Array.from({ length: LIMIT }, () => t0 - WINDOW_MS - 1));
  assert.equal((await (await lim.fetch()).json()).allowed, true);
  await lim.alarm();
  assert.equal(data.size, 0);
});

test("a broken limiter refuses the send", async () => {
  const env = makeEnv({ LIMITER: { idFromName: () => { throw new Error("down"); } } });
  await expectFail(post(goodBody()), 500, { env });
});

test("CORS: allowed origins get headers", async () => {
  for (const origin of [ORIGIN, "https://kairos-agents.com", "https://david-darr.github.io"]) {
    const { res } = await run(post(goodBody(), { origin }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
  }
});

test("CORS: DEV_ORIGINS adds a local origin", async () => {
  const env = makeEnv({ DEV_ORIGINS: "http://localhost:8000, http://127.0.0.1:8000" });
  const { res } = await run(post(goodBody(), { origin: "http://localhost:8000" }), { env });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:8000");
});

test("CORS: other origins, and no origin, are refused with no CORS headers", async () => {
  for (const origin of ["https://evil.example.net", "http://localhost:8000", "https://www.kairos-agents.com.evil.net", null]) {
    const out = await expectFail(post(goodBody(), { origin }), 403);
    assert.equal(out.res.headers.get("access-control-allow-origin"), null);
  }
});

test("CORS preflight", async () => {
  const pre = (origin) => new Request("https://forms.kairos-agents.com/v1/contact", {
    method: "OPTIONS", headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
  });
  const ok = await run(pre(ORIGIN));
  assert.equal(ok.res.status, 204);
  assert.equal(ok.res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.match(ok.res.headers.get("access-control-allow-methods"), /POST/);
  assert.match(ok.res.headers.get("access-control-allow-headers"), /Content-Type/i);
  const bad = await run(pre("https://evil.example.net"));
  assert.equal(bad.res.status, 403);
  assert.equal(bad.res.headers.get("access-control-allow-origin"), null);
});

test("header injection: CR and LF in the visitor's text never reach a header", async () => {
  const evil = "Eve\r\nBcc: attacker@example.net\r\nX-Evil: 1";
  const { res, env } = await run(post(goodBody({ name: evil, company: "Co\r\nBcc: x@example.net" })));
  assert.equal(res.status, 200);
  const raw = env.EMAIL.sent[0].raw;
  const headers = headerLines(raw);
  assert.ok(!headers.some((l) => /^(Bcc|X-Evil):/i.test(l)));
  assert.equal(headers.filter((l) => l.startsWith("Subject:")).length, 1);
  assert.match(headers.find((l) => l.startsWith("Subject:")), /^Subject: Kairos website: contact message from Eve Bcc: attacker@example.net X-Evil: 1$/);
  assert.ok(!decodeBody(raw).split("\n").some((l) => /^(Bcc|X-Evil):/i.test(l)));
});

test("header injection through the email field is refused", async () => {
  await expectFail(post(goodBody({ email: "a@example.org\r\nBcc: x@example.net" })), 400);
  await expectFail(post(goodBody({ email: "a@example.org>\nBcc: x@example.net" })), 400);
});

test("send failure gives 500 with a plain sentence", async () => {
  const env = makeEnv();
  env.EMAIL.failNext = true;
  const out = await expectFail(post(goodBody()), 500, { env });
  assert.match(out.body.error, /could not send/i);
});

test("logs carry the status and the kind only", async () => {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    await run(post(goodBody({ kind: "demo", name: "Secret Person", email: "secret@example.org", message: "secret words" })));
    await run(post(goodBody({ name: "Secret Person", email: "secret@example.org", message: "secret words", turnstile_token: "bad-token-from-a-bot" })));
  } finally {
    console.log = orig;
  }
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]), { event: "forms", status: 200, kind: "demo" });
  for (const l of lines) for (const s of ["Secret", "secret", "203.0.113"]) assert.ok(!l.includes(s));
});

test("other paths and methods", async () => {
  const other = new Request("https://forms.kairos-agents.com/nope", { method: "POST", headers: { origin: ORIGIN } });
  assert.equal((await run(other)).res.status, 404);
  const get = new Request("https://forms.kairos-agents.com/v1/contact", { method: "GET", headers: { origin: ORIGIN } });
  assert.equal((await run(get)).res.status, 405);
});
