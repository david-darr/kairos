// The app page's one inline script is the three.js import map (static/index.html); the backend's policy allows exactly
// its hash on the page's addresses only (core/middleware.py, core/app_pages.py, core/three_vendor.py). The test servers
// that mirror that policy add the same hash there so the page runs as it does in the app. scripts/test_video_tracks.py keeps the map and the hash equal.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const mapHash = file => {
  try {
    const map = /<script type="importmap">([^<]*)<\/script>/.exec(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
    return map ? `'sha256-${crypto.createHash('sha256').update(map[1], 'utf8').digest('base64')}'` : '';
  } catch { return ''; }
};
const IMPORT_MAP_HASH = mapHash('static/index.html');
// The website's demo (docs/demo, built from static/index.html) carries the same map with relative paths. The real site
// sends no policy; ui-smoke serves it under this one, so its page gets its own map's hash the same way.
const DEMO_MAP_HASH = mapHash('docs/demo/index.html');

// Page addresses (routes plan, 2026-12-09): the app page answers "/" and every address that is not under a reserved
// prefix and not file-like, as core/app_pages.py decides for the backend; the test servers use the same rule.
const RESERVED = require('../static/reserved-paths.json').prefixes;   // the one list (core/app_pages.py reads it too)
const isAppPagePath = pathname => {
  if (pathname === '/') return true;
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.startsWith('//') || pathname.length > 600) return false;
  if (/[\\\u0000-\u001f\u007f]/.test(pathname)) return false;
  if (RESERVED.some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'))) return false;
  return !pathname.replace(/\/+$/, '').split('/').pop().includes('.');
};

// The script-src sources for a response at `pathname`.
const scriptSrc = pathname => {
  const hash = /^\/(docs|kairos)\/demo\/(index\.html)?$/.test(pathname) ? DEMO_MAP_HASH : isAppPagePath(pathname) ? IMPORT_MAP_HASH : '';
  return hash ? `'self' ${hash}` : "'self'";
};

module.exports = { IMPORT_MAP_HASH, scriptSrc, isAppPagePath };
