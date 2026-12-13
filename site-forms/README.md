# kairos-forms

A small Cloudflare Worker that receives the kairos-agents.com "Talk to us" and "Book a demo" forms and emails each message to the site owner. Plain JavaScript, no runtime dependencies, no build step. It stores nothing.

## What it does

`POST https://forms.kairos-agents.com/v1/contact` with a JSON body:

```json
{"kind": "contact", "name": "...", "email": "...", "company": "...", "message": "...", "turnstile_token": "...", "website": ""}
```

`kind` is `contact` or `demo`. `company` is optional. `website` is the hidden honeypot field and must be empty. It answers `{"ok":true}` or `{"ok":false,"error":"<plain sentence>"}`:

| Status | Meaning |
|---|---|
| 200 | Sent (a filled honeypot also gets 200 and sends nothing) |
| 400 | Bad input: kind, name 1 to 100, email at most 254, company at most 120, message 1 to 4000, JSON content-type only |
| 403 | Turnstile failed, or the page's origin is not allowed |
| 413 | Body over 16 KB |
| 429 | Over 5 messages per 10 minutes from one network address (`Retry-After` is set) |
| 500 | The email could not be sent |

CORS allows only `https://www.kairos-agents.com`, `https://kairos-agents.com` and `https://david-darr.github.io`, plus anything in the `DEV_ORIGINS` var. The `OPTIONS` preflight is answered. A request with no `Origin` is refused.

## How a message goes

1. Check the origin, size, content type and fields.
2. Honeypot: a filled `website` field is told "ok" and dropped.
3. Rate limit: a Durable Object (`Limiter`) per salted hash of the visitor's address (`HASH_SALT`). It keeps at most 5 timestamps and wipes itself 10 minutes later. The Workers rate-limiting binding only counts over 10 or 60 seconds, so it cannot do 5 per 10 minutes. If the limiter itself breaks, the send is refused.
4. Turnstile: the token is checked with `TURNSTILE_SECRET`, and Cloudflare must report one of the hostnames in `TURNSTILE_HOSTNAMES`.
5. Send through Email Routing's `send_email` binding, locked to one verified address. From `forms@kairos-agents.com`, Reply-To the visitor, subject `Kairos website: demo request from <name>`, plain-text body with every field and the time. Line breaks and other control characters are removed from every header value.

Never logged: names, email addresses, messages, tokens, network addresses. A log line is `{"event":"forms","status":200,"kind":"demo"}`. The tests check this.

## Tests

`npm install` once (it fetches `wrangler` only), then `npm test` (same as `node --experimental-test-isolation=none --test test/*.test.js`, Node 22). The tests use a fake Turnstile, a fake email binding and a fake Durable Object namespace around the real `Limiter`. Nothing leaves the test process.

`npm run check` runs `npx wrangler deploy --dry-run` against the template to prove it builds. No login needed.

## Your steps

Nothing has been deployed, and no real address, id or key exists anywhere in the code. These are the steps only you can do, in order. Every secret value stays in your password manager. Never paste one into a chat, a note or a file in a repository.

| Value | Where it lives |
|---|---|
| Your destination email address | `OWNER_ADDRESS` and `destination_address` in `site-forms/wrangler.local.toml` (git ignores it) |
| Turnstile secret key | Worker secret `TURNSTILE_SECRET` |
| Turnstile site key (public) | `TURNSTILE_SITE_KEY` in the website code |
| Salt for the limiter | Worker secret `HASH_SALT` (nobody needs to read it again) |

`wrangler.toml` is a template and stays that way: this is a public repository.

### 1. Email Routing

1. In the Cloudflare dashboard, open the kairos-agents.com zone, then **Email**, then **Email Routing**, and turn it on. Cloudflare adds its MX and SPF records. Say yes.
2. Under **Destination addresses**, add your own address. Cloudflare emails it a link. Click the link to verify it. Until it shows **Verified**, sending fails.

### 2. The Turnstile widget

1. Open **Turnstile**, then **Add widget**.
2. Name: `kairos-forms`. Hostnames: `www.kairos-agents.com` and `kairos-agents.com`. Widget mode: **Managed**.
3. Cloudflare shows a **site key** (step 6) and a **secret key** (step 4).

### 3. The config

1. In `site-forms/`, copy `wrangler.toml` to `wrangler.local.toml`.
2. In the copy, put your verified address in both `OWNER_ADDRESS` and `destination_address`. They must match.
3. Leave the rest as it is. For local testing only, `DEV_ORIGINS = "http://localhost:8000"`. Empty it again before deploying.

### 4. The secrets

Each command asks you to paste the value. From `site-forms/`:

- `npx wrangler login` once, if you have not.
- `npx wrangler secret put TURNSTILE_SECRET -c wrangler.local.toml` (the secret key from step 2).
- `npx wrangler secret put HASH_SALT -c wrangler.local.toml`, with a random value: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.

### 5. Deploy

1. `npx wrangler deploy -c wrangler.local.toml`. This also makes the custom domain `forms.kairos-agents.com`, which uses one of the zone's DNS records.
2. A browser request to `https://forms.kairos-agents.com/v1/contact` should answer `{"ok":false,"error":"This page is not allowed to send messages here."}`. That means it is live.

### 6. The website

Paste the Turnstile site key into the website constant `TURNSTILE_SITE_KEY`, then publish the site.

### 7. Send a test message

1. Open the website, fill in "Talk to us" and send it.
2. The message arrives at your address within a minute, from `forms@kairos-agents.com`, and replying goes to the address you typed. Check spam the first time.
3. Do the same with "Book a demo". The subject says `demo request`.
4. If nothing arrives: `npx wrangler tail -c wrangler.local.toml` shows the status codes. 403 is Turnstile (hostnames wrong), 500 is the email (destination not verified, or the two addresses differ).

## Not verified yet

Only fakes have run. Validate the real Turnstile answer, Email Routing delivery and the limiter's alarm against a real account (step 7).
