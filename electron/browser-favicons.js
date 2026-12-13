// One cache and request queue per Browse profile. Restored/discarded tabs
// and pinned sites can look up their icons without creating a web page.
const TYPES = /^image\/(?:png|x-icon|vnd\.microsoft\.icon|gif|jpeg|webp|svg\+xml)$/i;
const MAX_ICON = 64 * 1024;
const MAX_HEAD = 96 * 1024;
const MAX_PENDING = 512;

async function readBytes(response, limit, prefix = false) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        if (!prefix) return null;
        chunks.push(value.subarray(0, limit - size));
        return Buffer.concat(chunks);
      }
      size += value.length;
      chunks.push(value);
    }
    return size ? Buffer.concat(chunks) : null;
  } finally {
    reader.cancel().catch(() => {});
  }
}

function declaredIcons(html) {
  // Use only link tags in the document head. No script or page is run.
  const head = html.split(/<\/head\s*>|<body\b/i, 1)[0].replace(/<!--[\s\S]*?(?:-->|$)|<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, "");
  const icons = [];
  for (const match of head.matchAll(/<link\s+([^<>]{1,2048})>/gi)) {
    const attrs = Object.fromEntries([...match[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
      .map(([, key, double, single, plain]) => [key.toLowerCase(), double ?? single ?? plain]));
    const rel = attrs.rel?.toLowerCase().split(/\s+/) || [];
    if ((rel.includes("icon") || rel.includes("apple-touch-icon")) && attrs.href) icons.push(attrs.href.replace(/&amp;/gi, "&"));
    if (icons.length === 3) break;
  }
  return icons;
}

function createFavicons({ store, gate, session, changed = () => {} }) {
  const lifetime = new AbortController();
  const pending = new Map();
  const tried = new Set();
  let running = 0;

  function address(raw, base, sameOrigin) {
    try {
      const candidate = new URL(raw, base);
      if (candidate.username || candidate.password) return null;
      if (sameOrigin && candidate.origin !== sameOrigin) return null;
      return gate.safeUrl(candidate.href, { allowLoopback: candidate.origin === new URL(base).origin });
    } catch { return null; }
  }

  async function fetchSameOrigin(url, signal) {
    const origin = new URL(url).origin;
    for (let redirects = 0; url && redirects < 4; redirects += 1) {
      const response = await session.fetch(url, { credentials: "omit", redirect: "manual", signal });
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get("location");
        response.body?.cancel().catch(() => {});
        url = next && address(next, url, origin);
      } else return response;
    }
    return null;
  }

  async function image(url, signal) {
    if (!url) return null;
    const response = await fetchSameOrigin(url, signal);
    const type = response?.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
    if (!response?.ok || !TYPES.test(type)) {
      response?.body?.cancel().catch(() => {});
      return null;
    }
    const bytes = await readBytes(response, MAX_ICON);
    return bytes ? `data:${type};base64,${bytes.toString("base64")}` : null;
  }

  async function findIcon(origin, job) {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(6000)]);
    if (job.urls) {
      for (const raw of job.urls.slice(0, 4)) {
        const icon = await image(address(raw, job.page), signal).catch(() => null);
        if (icon) return icon;
      }
      return null;
    }
    const home = new URL("/", origin).href;
    const fallback = await image(address("/favicon.ico", home, origin), signal).catch(() => null);
    if (fallback || signal.aborted) return fallback;
    const response = await fetchSameOrigin(home, signal);
    if (!response?.ok || !/^text\/html\b/i.test(response.headers.get("content-type") || "")) {
      response?.body?.cancel().catch(() => {});
      return null;
    }
    const head = await readBytes(response, MAX_HEAD, true);
    for (const raw of head ? declaredIcons(head.toString("utf8")) : []) {
      const icon = await image(address(raw, response.url || home, origin), signal).catch(() => null);
      if (icon) return icon;
    }
    return null;
  }

  function pump() {
    while (!lifetime.signal.aborted && running < 4) {
      const next = [...pending].find(([, job]) => !job.running);
      if (!next) return;
      const [origin, job] = next;
      job.running = true;
      running += 1;
      findIcon(origin, job).then((icon) => {
        if (lifetime.signal.aborted) return;
        if (icon && store.saveFavicon(origin, icon)) changed(origin);
      }).catch(() => {}).finally(() => {
        pending.delete(origin);
        running -= 1;
        if (job.followUp && !lifetime.signal.aborted) enqueue(job.followUp.page, job.followUp.urls);
        pump();
      });
    }
  }

  function enqueue(page, urls = null) {
    const safe = !lifetime.signal.aborted && address(page, page);
    if (!safe) return;
    const origin = new URL(safe).origin;
    const existing = pending.get(origin);
    if (existing && urls && !existing.urls) {
      if (existing.running) existing.followUp = { page: safe, urls };
      else Object.assign(existing, { page: safe, urls });
      return;
    }
    if (existing || pending.size >= MAX_PENDING || (!urls && (store.favicon(origin) || tried.has(origin)))) return;
    if (!urls) {
      if (tried.size >= MAX_PENDING) tried.delete(tried.values().next().value);
      tried.add(origin);
    }
    pending.set(origin, { page: safe, urls, running: false });
    pump();
  }

  return { cached: (url) => store.favicon(url), enqueue, close: () => { lifetime.abort(); pending.clear(); } };
}

module.exports = { createFavicons };
