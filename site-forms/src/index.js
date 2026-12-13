// The Worker entry point. The only file that touches Cloudflare's own mail
// class, so the rest runs under plain node in the tests.

import { EmailMessage } from "cloudflare:email";
import { handle } from "./handler.js";

export { Limiter } from "./limiter.js";

const deps = {
  fetchFn: (...args) => fetch(...args),
  now: () => new Date(),
  id: () => crypto.randomUUID(),
  makeMessage: (from, to, raw) => new EmailMessage(from, to, raw),
};

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env, deps);
    } catch {
      console.log(JSON.stringify({ event: "forms", status: 500, kind: null }));
      return Response.json({ ok: false, error: "Something went wrong. Please try again later." }, { status: 500 });
    }
  },
};
