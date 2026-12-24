// The main window's last page address (routes plan, 2026-12-09): remembered as the person moves around, and loaded at
// the next launch instead of bare "/", so a restart lands where they were. Only a page address of this backend is
// kept (never another origin, a reserved server path or a popped-out chat), and the saved value is checked again
// before it is loaded, since it is a file anyone with the profile could edit. The reserved server paths come from
// the backend's static/reserved-paths.json (the one list; main.js passes its folder), read once.
const FILE = 'last-address.json';
let reserved = null;
function reservedPrefixes(fs, path, repoRoot) {
  if (reserved) return reserved;
  try {
    const list = JSON.parse(fs.readFileSync(path.join(repoRoot, 'static', 'reserved-paths.json'), 'utf8')).prefixes;
    if (Array.isArray(list) && list.every(item => typeof item === 'string' && item.startsWith('/'))) reserved = list;
  } catch { /* Unreadable: nothing is treated as a page but "/" (below). */ }
  return reserved;
}

// The path and query to keep from a full address, or null when it is not a page of `origin`. Without the reserved
// list only "/" counts, so a broken install never restores a server path.
function pageAddress(url, origin, RESERVED = reserved) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.origin !== origin || parsed.username || parsed.password) return null;
  const path = parsed.pathname;
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(path)) return null;
  if (!RESERVED) return path === '/' && !parsed.search ? '/' : null;
  if (RESERVED.some(prefix => path === prefix || path.startsWith(prefix + '/'))) return null;
  if (path.replace(/\/+$/, '').split('/').pop().includes('.')) return null;
  if (parsed.searchParams.get('window') === 'chat') return null;   // a popped-out chat is its own window
  const address = path + parsed.search;
  return address.length <= 600 ? address : null;
}

// What to load at launch: the backend with the saved address, or the backend alone.
function launchUrl(backendUrl, { fs, path, folder, repoRoot }) {
  const origin = new URL(backendUrl).origin;
  reservedPrefixes(fs, path, repoRoot);
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(folder, FILE), 'utf8'));
    const address = typeof saved?.address === 'string' ? pageAddress(new URL(saved.address, origin).href, origin) : null;
    if (address && address !== '/') return origin + address;
  } catch { /* First launch, or an unreadable file: the start page. */ }
  return backendUrl;
}

// Follows the window's address (pushState moves and full loads) and saves it, at most a few times a second.
function watch(webContents, backendUrl, { fs, path, folder, repoRoot }) {
  const origin = new URL(backendUrl).origin;
  reservedPrefixes(fs, path, repoRoot);
  let pending = null, timer = null;
  const flush = () => {
    timer = null;
    if (pending === null) return;
    const address = pending; pending = null;
    try { fs.writeFileSync(path.join(folder, FILE), JSON.stringify({ address })); } catch { /* Best effort. */ }
  };
  const seen = (_event, url, ...rest) => {
    const isMainFrame = typeof rest[0] === 'boolean' ? rest[0] : true;   // did-navigate-in-page passes isMainFrame
    if (!isMainFrame) return;
    const address = pageAddress(url, origin);
    if (!address) return;
    pending = address;
    if (!timer) timer = setTimeout(flush, 400);
  };
  webContents.on('did-navigate-in-page', seen);
  webContents.on('did-navigate', seen);
  webContents.once('destroyed', () => { if (timer) { clearTimeout(timer); flush(); } });
}

module.exports = { pageAddress, launchUrl, watch, reservedPrefixes, FILE };
