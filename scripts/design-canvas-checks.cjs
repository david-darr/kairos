// The Design canvas in the app (vault: Design Canvas (Build Spec)): pan, zoom,
// fit, focus, live redraw on design_changed, select to edit, and the phone
// board list and pager at 390x844 and 430x932. Run from scripts/ui-smoke.cjs,
// whose synthetic server hands /api/designs* and /api/design-fonts/* to
// serve() below. Boards render with the real viewer script and the real board
// reset, both read from core/design_render.py, behind the same hash-pinned
// policy as the backend.
//
// Round 7 (David, 2026-10-22): designs live in Library (no Design tab); a
// chat's design pane opens as soon as the design exists, mid-turn; boards are
// made in named formats and sit in rows by format, so a drag or resize pushes
// the neighbours instead of overlapping them; Select, Comment and Text work on
// every frame type at any zoom; the design view has the chat's model picker.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
// Python reads its source with universal newlines, so the backend serves LF;
// a CRLF checkout (core.autocrlf) must hash the same text or the policy blocks it.
const source = fs.readFileSync(path.join(root, 'core', 'design_render.py'), 'utf8').replace(/\r\n/g, '\n');
const VIEWER = source.match(/VIEWER_SCRIPT = r"""([\s\S]*?)"""/)[1];
// A render URL can be visible to Electron before its document has a root.
const BOARD_MODE_PROBE = 'document.documentElement?.dataset.kdMode';
const HASH = 'sha256-' + crypto.createHash('sha256').update(VIEWER, 'utf8').digest('base64');
const RESET = source.match(/\nRESET = """([\s\S]*?)"""/)[1];
const reset = (w, h, min) => RESET.replace(/%\((w|h|min)\)s/g, (_, k) => ({ w, h, min })[k]).replace(/%%/g, '%');
const ID = 'd5e5e5e5e5e5', MID = 'e6e6e6e6e6e6', PID = 'f7f7f7f7f7f7', DID = 'a8a8a8a8a8a8', SID = 'b9b9b9b9b9b9';
// A printed page for the Pages view (any PNG; the real ones come from the desktop app's print).
const PAGE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');
// A board's own palette lives inside its frame; these are the Kairos system's values.
const TOKENS = ':root{--ds-bg:#F3EADB;--ds-surface:#FBF6EE;--ds-text:#3A2A20;--ds-text-dim:#6B5646;--ds-accent:#B8893B;--ds-accent-text:#83601F;--ds-hairline:rgba(184,137,59,.55);--ds-hairline-soft:rgba(184,137,59,.25);--ds-success:#5E7A4A;--ds-font-sans:Jost,system-ui,sans-serif;--ds-font-serif:"Cormorant Garamond",Georgia,serif;--ds-size-1:12px;--ds-size-2:14px;--ds-size-3:16px;--ds-size-4:20px;--ds-size-5:28px;--ds-size-6:36px;--ds-size-7:56px;--ds-space-2:8px;--ds-space-3:12px;--ds-space-4:16px;--ds-space-5:24px;--ds-space-6:32px;--ds-space-7:48px;--ds-space-8:72px;--ds-radius-m:12px;--ds-radius-l:20px;--ds-radius-pill:999px}';

// core/design_formats.py, mirrored for the synthetic server.
const CHROME = { phone: [36, 12, 22], tablet: [22, 18, 22], browser: [40, 0, 0] };
const LABELS = { document: 'Document · US Letter', 'app:phone': 'App · Phone', 'app:tablet': 'App · Tablet', 'website:desktop': 'Website · Desktop', 'website:mobile': 'Website · Mobile', slides: 'Slides', poster: 'Poster', social: 'Social' };
function layout(boards) {
  const order = Object.keys(boards).sort((a, b) => boards[a].order - boards[b].order);
  const rows = new Map();
  for (const slug of order) { if (!rows.has(boards[slug].section)) rows.set(boards[slug].section, []); rows.get(boards[slug].section).push(slug); }
  let y = 0;
  for (const slugs of rows.values()) {
    y += Math.max(...slugs.map(s => (CHROME[boards[s].frame] || [0])[0])) + 34;
    let x = 0, bottom = 0;
    for (const slug of slugs) {
      const b = boards[slug], [, side, below] = CHROME[b.frame] || [0, 0, 0];
      x += side; b.x = x; b.y = y; x += b.w + side + 120; bottom = Math.max(bottom, b.h + below);
    }
    y += bottom + 320;
  }
  return order;
}
const board = (title, order, format, size, orientation, frame, w, h, more = {}) => {
  const grows = format === 'website' || format === 'document';
  return { title, order, format, size, orientation, frame, w, h, x: 0, y: 0, grows, ratio: grows || !format ? null : w / h,
    min_h: grows ? Math.min(h, format === 'document' ? 1056 : size === 'mobile' ? 844 : 900) : undefined, section: format === 'website' || format === 'app' ? `${format}:${size}` : format,
    format_label: more.label || LABELS[format === 'website' || format === 'app' ? `${format}:${size}` : format], ...more };
};
const page = (heading, body, extra = '') => `<main style="min-height:100%;padding:var(--ds-space-7);background:var(--ds-bg);color:var(--ds-text);font-family:var(--ds-font-sans)">${extra}<h1 style="margin:0 0 var(--ds-space-4);font-size:var(--ds-size-6);font-weight:500">${heading}</h1><p style="margin:0;color:var(--ds-text-dim);font-size:var(--ds-size-4)">${body}</p></main>`;
const SITE = (mobile) => `<header style="display:flex;justify-content:space-between;align-items:center;padding:var(--ds-space-5) var(--ds-space-${mobile ? 5 : 8});border-bottom:1px solid var(--ds-hairline-soft)"><strong style="font-size:var(--ds-size-4);letter-spacing:.2em">KAIROS</strong><span style="color:var(--ds-accent-text)">Download</span></header>
<section style="padding:var(--ds-space-8) var(--ds-space-${mobile ? 5 : 8});display:grid;gap:var(--ds-space-5)${mobile ? '' : ';grid-template-columns:1.2fr 1fr;align-items:center'}"><div><h1 style="margin:0 0 var(--ds-space-4);font-family:var(--ds-font-serif);font-style:italic;font-weight:400;font-size:${mobile ? 44 : 84}px;line-height:1">Not more time. The right time.</h1><p style="margin:0 0 var(--ds-space-6);color:var(--ds-text-dim);font-size:var(--ds-size-4)">Kairos is a calm assistant that works beside you, on your own computer.</p><button style="min-height:52px;padding:0 var(--ds-space-6);border:0;border-radius:var(--ds-radius-pill);background:var(--ds-text);color:var(--ds-bg);font-size:var(--ds-size-3)">Get Kairos</button></div><div style="aspect-ratio:4/3;border:1px solid var(--ds-hairline);border-radius:var(--ds-radius-l);background:var(--ds-surface)"></div></section>
<section style="padding:var(--ds-space-8) var(--ds-space-${mobile ? 5 : 8});display:grid;gap:var(--ds-space-5);grid-template-columns:${mobile ? '1fr' : 'repeat(3,1fr)'}">${['Chats', 'Agents', 'Design'].map(t => `<div style="padding:var(--ds-space-5);border:1px solid var(--ds-hairline-soft);border-radius:var(--ds-radius-m);background:var(--ds-surface)"><h3 style="margin:0 0 var(--ds-space-2);font-size:var(--ds-size-4);font-weight:500">${t}</h3><p style="margin:0;color:var(--ds-text-dim)">One place for the work that matters.</p></div>`).join('')}</section>
<footer style="padding:var(--ds-space-7) var(--ds-space-${mobile ? 5 : 8});color:var(--ds-text-dim);border-top:1px solid var(--ds-hairline-soft)">Made for focus.</footer>`;
const POSTER = (wide) => `<section style="display:flex;flex-direction:column;justify-content:space-between;height:100%;min-height:${wide ? 1200 : 1800}px;padding:var(--ds-space-8);background:var(--ds-text);color:var(--ds-bg)"><p style="margin:0;letter-spacing:.3em;font-size:var(--ds-size-4)">KAIROS · 2026</p><h1 style="margin:0;font-family:var(--ds-font-serif);font-style:italic;font-weight:400;font-size:${wide ? 150 : 170}px;line-height:.95">The right time.</h1><p style="margin:0;font-size:var(--ds-size-5);color:var(--ds-accent)">A calm assistant for focused work</p></section>`;
const SLIDE = (n, title) => `<section style="display:flex;flex-direction:column;justify-content:center;height:1080px;padding:0 160px;background:var(--ds-bg);color:var(--ds-text)"><p style="margin:0 0 var(--ds-space-4);color:var(--ds-accent-text);font-size:28px">${n} of 3</p><h1 style="margin:0;font-size:96px;font-weight:500;line-height:1.05">${title}</h1></section>`;

const designs = {
  [ID]: { title: 'Habit onboarding', chat: 'dz1', render: false, version: 1, comments: [], boards: {
    welcome: board('Welcome', 1, 'app', 'phone', 'portrait', 'phone', 390, 844),
    'pick-a-habit': board('Pick a habit', 2, 'app', 'phone', 'portrait', 'phone', 390, 844),
    landing: board('Landing', 3, 'website', 'desktop', null, 'browser', 1440, 900) },
  html: {
    welcome: '<main data-kd="main1" style="padding:48px 24px;min-height:844px;background:var(--ds-bg);color:var(--ds-text)"><h1 data-kd="h1">Build a habit</h1><p data-kd="p1">One small step a day.</p><button data-kd="btn1" data-kd-goto="pick-a-habit" style="width:60%;min-height:52px">Continue</button></main>',
    'pick-a-habit': '<main data-kd="main1" style="padding:48px 24px"><h1 data-kd="h1">Pick a habit</h1><button data-kd="btn1" style="min-height:52px">Continue</button></main>',
    landing: '<section data-kd="sec1" style="padding:64px"><h1 data-kd="h1">Habits, kept</h1><button data-kd="btn1" data-kd-toggle="p1">More</button><p data-kd="p1" hidden>Hidden detail</p></section>' } },
  // Every frame type, with a desktop render window (thumbnails below 35%), as David's app has.
  [MID]: { title: 'Frame matrix', chat: 'dz1', render: true, version: 1, comments: [], boards: {
    'm-desktop': board('Home', 1, 'website', 'desktop', null, 'browser', 1440, 2300),
    'm-mobile': board('Home (mobile)', 2, 'website', 'mobile', null, 'phone', 390, 3000),
    'm-phone': board('Phone 1', 3, 'app', 'phone', 'portrait', 'phone', 390, 844),
    'm-phone-2': board('Phone 2', 4, 'app', 'phone', 'portrait', 'phone', 390, 844),
    'm-phone-3': board('Phone 3', 5, 'app', 'phone', 'portrait', 'phone', 390, 844),
    'm-tablet': board('Tablet', 6, 'app', 'tablet', 'portrait', 'tablet', 820, 1180),
    'm-slide': board('Slide 1', 7, 'slides', '16:9', 'landscape', 'slide', 1920, 1080),
    'm-slide-2': board('Slide 2', 8, 'slides', '16:9', 'landscape', 'slide', 1920, 1080),
    'm-slide-3': board('Slide 3', 9, 'slides', '16:9', 'landscape', 'slide', 1920, 1080),
    'm-poster': board('Poster', 10, 'poster', '2:3', 'portrait', 'none', 1200, 1800, { label: 'Poster · 2:3 portrait' }),
    'm-poster-wide': board('Poster (landscape)', 11, 'poster', '2:3', 'landscape', 'none', 1800, 1200, { label: 'Poster · 2:3 landscape' }),
    'm-social': board('Square post', 12, 'social', 'post', 'square', 'none', 1080, 1080, { label: 'Social · Post square' }),
    // A board from before formats: frame none, an odd size, nearest format offered.
    'm-custom': board('Old page', 13, null, null, null, 'none', 1468, 5200, { section: 'website:desktop', format_label: 'Custom', grows: false,
      format_guess: { format: 'website', size: 'desktop', orientation: null, w: 1440, h: 900, label: 'Website · Desktop' } }) },
  html: {
    'm-desktop': SITE(false), 'm-mobile': SITE(true),
    'm-phone': page('Phone one', 'A phone screen.'), 'm-phone-2': page('Phone two', 'A phone screen.'), 'm-phone-3': page('Phone three', 'A phone screen.'),
    'm-tablet': page('Tablet', 'A tablet screen.'), 'm-slide': SLIDE(1, 'One idea per slide'), 'm-slide-2': SLIDE(2, 'Calm by design'), 'm-slide-3': SLIDE(3, 'Ready when you are'),
    'm-poster': POSTER(false), 'm-poster-wide': POSTER(true), 'm-social': page('Square post', 'Made for a feed.'), 'm-custom': page('Old page', 'Made before formats.') } },
  // The design a chat makes mid-turn (the pane opens on its first event).
  [PID]: { title: 'Launch site', chat: 's1', render: false, version: 1, comments: [], hidden: true, boards: {
    home: board('Home', 1, 'website', 'desktop', null, 'browser', 1440, 1700) },
  html: { home: SITE(false), 'home-mobile': SITE(true) } },
  // A document board (Phase 2): it prints on real pages, so the canvas offers Pages and Word.
  [DID]: { title: 'Spring guide', chat: 's1', render: true, version: 1, comments: [], hidden: true, boards: {
    guide: board('Guide', 1, 'document', 'letter', null, 'none', 816, 2400) },
  html: { guide: page('Spring coaching guide', 'Eight Saturdays of first touch, passing and teamwork.') } },
};
// The Makes pane's stepper fixture: a design with three stored versions (multi: its /versions lists v1..v3 and each opens read only).
designs[SID] = { title: 'Pricing page', chat: 's1', render: false, version: 3, multi: true, comments: [], hidden: true, boards: {
  home: board('Home', 1, 'website', 'desktop', null, 'browser', 1440, 900),
  plans: board('Plans', 2, 'website', 'desktop', null, 'browser', 1440, 900) },
html: { home: '<main data-kd="main1" style="padding:48px"><h1 data-kd="h1">Pricing that fits</h1><p data-kd="p1">Three plans, one price list.</p></main>',
  plans: '<main data-kd="main1" style="padding:48px"><h1 data-kd="h1">Plans</h1><p data-kd="p1">Pick one.</p></main>' } };
for (const d of Object.values(designs)) layout(d.boards);
const FORMATS = [
  { id: 'website', label: 'Website', options: [{ format: 'website', size: 'desktop', orientation: null, label: 'Website · Desktop', w: 1440, h: 900, grows: true }, { format: 'website', size: 'mobile', orientation: null, label: 'Website · Mobile', w: 390, h: 844, grows: true }] },
  { id: 'app', label: 'App', options: [{ format: 'app', size: 'phone', orientation: 'portrait', label: 'App · Phone portrait', w: 390, h: 844 }, { format: 'app', size: 'tablet', orientation: 'portrait', label: 'App · Tablet portrait', w: 820, h: 1180 }] },
  { id: 'poster', label: 'Poster', options: [{ format: 'poster', size: '2:3', orientation: 'portrait', label: 'Poster · 2:3 portrait', w: 1200, h: 1800 }, { format: 'poster', size: '2:3', orientation: 'landscape', label: 'Poster · 2:3 landscape', w: 1800, h: 1200 }] },
  { id: 'slides', label: 'Slides', options: [{ format: 'slides', size: '16:9', orientation: 'landscape', label: 'Slides · 16:9', w: 1920, h: 1080 }] },
];
const state = { posts: [], designMode: [], model: { endpoint: 'm1', model: null, effort: null } };

const view = id => {
  const d = designs[id], order = layout(d.boards);
  const sections = [];
  for (const slug of order) {
    const b = d.boards[slug], [top, side] = CHROME[b.frame] || [0, 0];
    const at = sections.find(s => s.key === b.section);
    if (at) { at.x = Math.min(at.x, b.x - side); at.y = Math.min(at.y, b.y - top); }
    else sections.push({ key: b.section, label: LABELS[b.section] || 'Custom', x: b.x - side, y: b.y - top });
  }
  const chats = { dz1: 'Design chat', s1: 'Workspace planning' };
  return { id, title: d.title, owner: 'demo', boards: d.boards, notes: [], version: d.version, updated: Date.now() / 1000, created: Date.now() / 1000,
    chat_ids: [d.chat], chats: [{ id: d.chat, title: chats[d.chat] }], design_system: 'kairos', first_board: order[0], order, token_overrides: {},
    comments: d.comments, render_available: d.render, layout: 'auto', sections, formats: FORMATS,
    system: { id: 'kairos', name: 'Kairos', variables: { '--ds-bg': '#F3EADB', '--ds-text': '#3A2A20', '--ds-space-4': '16px' }, defaults: {} } };
};
// The same rules as design_formats.resize and design_tools "move" (row layout).
function act(d, body) {
  const b = d.boards[body.board];
  if (body.action === 'move') {
    const order = Object.keys(d.boards).sort((x, y) => d.boards[x].order - d.boards[y].order);
    const row = order.filter(s => s !== body.board && d.boards[s].section === b.section);
    const centre = body.x + b.w / 2, before = row.find(s => centre < d.boards[s].x + d.boards[s].w / 2);
    const rest = order.filter(s => s !== body.board);
    rest.splice(before ? rest.indexOf(before) : rest.indexOf(row.at(-1)) + 1, 0, body.board);
    rest.forEach((s, n) => { d.boards[s].order = n + 1; });
  } else if (body.action === 'resize') {
    if (b.grows) b.h = Math.max(600, body.h);
    else if (b.ratio) { b.w = Math.round(body.w); b.h = Math.round(body.w / b.ratio); }
    else { b.w = body.w; b.h = body.h; }
  }
  d.version++;
  return `Version ${d.version}: ${body.action} ${body.board}.`;
}

function serve(url, req, res) {
  const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
  const read = handle => { let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { let parsed = {}; try { parsed = JSON.parse(body || '{}'); } catch { /* Not JSON. */ } state.posts.push({ path: url.pathname, body: parsed }); handle(parsed); }); return true; };
  if (url.pathname.startsWith('/api/design-fonts/')) {
    const file = path.join(root, 'static', 'fonts', path.basename(url.pathname));
    res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Content-Type', 'font/woff2');
    try { res.end(fs.readFileSync(file)); } catch { res.writeHead(404); res.end(); }
    return true;
  }
  // Tool Store > Design systems: Kairos, two bundled looks and a saved system (core/design_looks.py).
  if (url.pathname === '/api/design-systems') return json([{ id: 'kairos', name: 'Kairos', builtin: true },
    { id: 'sport', name: 'Sport', builtin: false, bundled: true, mood: ['energetic', 'competitive', 'bold'] },
    { id: 'editorial', name: 'Editorial', builtin: false, bundled: true, mood: ['literate', 'considered', 'warm'] },
    { id: 'acme-1a2b3c', name: 'Acme', builtin: false, source: 'pasted CSS' }]);
  // New style from references (Phase 1b): a draft, an adjust and a save.
  const draftLook = () => ({ id: 'draft-0123456789ab', name: 'Bakery menus', mood: ['airy', 'warm', 'calm'], fonts: { display: state.draftFont || 'fraunces', body: 'manrope' },
    shape: { button: 'soft', radius: '14px' }, color: { bg: '#F6EBDD', surface: '#FBF6F0', text: '#4A2E22', 'text-dim': '#7B655A', accent: '#D84D61',
      'accent-text': '#C62C42', 'on-accent': '#111111', 'accent-2': '#8FD3B6' } });
  const draftReply = () => ({ id: 'draft-0123456789ab', look: draftLook(), sources: ['menu.png'], skipped: [], preview_token: 'tok',
    changes: ['colours read from 1 reference', 'text-dim changed from #816A5E to #7B655A so it reads on bg (4.6:1)'],
    font_options: [{ id: 'fraunces', name: 'Fraunces' }, { id: 'lora', name: 'Lora' }, { id: 'manrope', name: 'Manrope' }] });
  if (url.pathname === '/api/design-systems/drafts' && req.method === 'POST') {
    let size = 0; req.on('data', c => { size += c.length; }); req.on('end', () => { state.posts.push({ path: url.pathname, body: { size } }); json(draftReply()); });
    return true;
  }
  if (url.pathname === '/api/design-systems/drafts/draft-0123456789ab' && req.method === 'POST') return read(body => { state.draftFont = body.fonts?.display; json(draftReply()); });
  if (url.pathname === '/api/design-systems/drafts/draft-0123456789ab/save' && req.method === 'POST') return read(() => json({ id: 'bakery-menus-a1b2c3', name: 'Bakery menus' }));
  if (url.pathname === '/api/design-systems/default/look' && req.method === 'GET') return json({ id: state.defaultLook ?? null });
  if (url.pathname === '/api/design-systems/default/look' && req.method === 'POST') return read(body => { state.defaultLook = body.id ?? null; json({ id: state.defaultLook }); });
  const sys = url.pathname.match(/^\/api\/design-systems\/([a-z0-9-]+)$/);
  if (sys) {
    const looks = { sport: { mood: ['energetic', 'competitive', 'bold'], fonts: { display: 'Bebas Neue', body: 'Barlow Condensed' } },
                    editorial: { mood: ['literate', 'considered', 'warm'], fonts: { display: 'Fraunces', body: 'Source Serif 4' } } };
    const names = { kairos: 'Kairos', sport: 'Sport', editorial: 'Editorial', 'acme-1a2b3c': 'Acme' };
    if (!names[sys[1]]) return false;
    return json({ id: sys[1], name: names[sys[1]], builtin: sys[1] === 'kairos', bundled: !!looks[sys[1]], look: looks[sys[1]],
      source: sys[1] === 'acme-1a2b3c' ? 'pasted CSS' : undefined, guide: '# x\nA guide line.', variables: { '--ds-bg': '#101418', '--ds-accent': '#C6FF3D' } });
  }
  const preview = url.pathname.match(/^\/api\/design-looks\/([a-z0-9-]+)\/preview$/);
  if (preview) {
    state.previews = (state.previews || 0) + 1;
    res.setHeader('Content-Type', 'text/html'); res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'");
    res.end(`<!doctype html><html><body style="margin:0;width:1200px;height:800px;background:#101418;color:#fff"><h1 style="font-size:104px;margin:80px">${preview[1]}</h1></body></html>`);
    return true;
  }
  // The design's linked chat and its model (designModelPicker.js).
  if (url.pathname === '/api/sessions/dz1' && req.method === 'GET') return json({ id: 'dz1', title: 'Design chat', messages: [], model_endpoint_id: state.model.endpoint, model_override: state.model.model, model_effort: state.model.effort });
  if (url.pathname === '/api/sessions/dz1/model' && req.method === 'POST') return read(body => {
    state.model = { endpoint: body.model_endpoint_id, model: body.model_override ?? null, effort: body.effort ?? null };
    json({ ok: true, model_endpoint_id: state.model.endpoint, model_override: state.model.model, effort: state.model.effort });
  });
  const mode = url.pathname.match(/^\/api\/designs\/mode\/([^/]+)$/);
  if (mode) return json({ session_id: mode[1], design_mode: state.designMode.includes(mode[1]) });
  if (!url.pathname.startsWith('/api/designs')) return false;
  if (url.pathname === '/api/designs' && req.method === 'GET') {
    const chat = url.searchParams.get('chat');
    return json(Object.keys(designs).filter(id => !designs[id].hidden && (!chat || designs[id].chat === chat)).map(id => {
      const v = view(id);
      return { ...v, boards: v.order.length, board_titles: v.order.map(s => v.boards[s].title).slice(0, 6), chat_title: v.chats[0].title };
    }));
  }
  if (url.pathname === '/api/designs/render-status') return json({ available: false, message: 'Needs the Kairos desktop app' });
  const m = url.pathname.match(/^\/api\/designs\/([a-f0-9]{12})(\/.*)?$/);
  const d = m && designs[m[1]];
  if (!d) return false;
  const rest = m[2] || '';
  const render = rest.match(/^\/boards\/([a-z0-9-]+)\/render$/);
  if (render) {
    const info = d.boards[render[1]];
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; font-src http://${req.headers.host}/api/design-fonts/; script-src '${HASH}'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`);
    const min = info.grows ? info.min_h : info.h;
    res.end(`<!doctype html><html><head><meta charset="utf-8"><style>@font-face{font-family:Jost;src:url("/api/design-fonts/kairos/Jost-Variable.woff2")}${TOKENS}${reset(info.w, info.h, min)}</style><style id="kd-live-tokens"></style></head><body data-kd-board="${render[1]}">${addIds(d.html[render[1]] || '')}<script>${VIEWER}</script></body></html>`);
    return true;
  }
  if (/^\/boards\/[a-z0-9-]+\/thumb$/.test(rest)) { res.writeHead(404); res.end('{"detail":"No thumbnail"}'); return true; }
  const pages = rest.match(/^\/boards\/([a-z0-9-]+)\/pages(?:\/(\d+))?$/);
  if (pages && d.boards[pages[1]]?.format === 'document') {
    if (!pages[2]) return json({ count: 3, key: 'k1' });
    res.setHeader('Content-Type', 'image/png'); res.end(PAGE_PNG); return true;
  }
  if (rest === '' && req.method === 'GET') return json(view(m[1]));
  if (rest === '/comments' && req.method === 'GET') return json(d.comments);
  if (rest === '/comments' && req.method === 'POST') return read(body => {
    const comment = { id: 'c' + (d.comments.length + 1), board: body.board, element_ids: body.element_ids || [], point: body.point, text: body.text, status: 'open', made_on_version: d.version };
    d.comments.push(comment); json(comment);
  });
  if (rest === '/versions') return json(Array.from({ length: d.multi ? d.version : 1 }, (_, i) => ({ n: i + 1, at: Date.now() / 1000 - (d.version - i) * 60, by: 'Claude', tool: i ? 'design_edit' : 'design_create', summary: i ? `Edit ${i + 1}` : 'Created', boards_changed: Object.keys(d.boards), changed_ids: {}, user_edit: false })));
  // One stored version: the manifest as it was (the boards stay where they are) and a board's HTML, at a version or now (the Code view).
  if (/^\/versions\/\d+$/.test(rest)) {
    const entry = { n: Number(rest.slice(10)), manifest: { boards: d.boards, version: Number(rest.slice(10)) } };
    if (d.versionDelay) { setTimeout(() => json(entry), d.versionDelay); return true; }  // a slow version load (the stepper race)
    return json(entry);
  }
  const source = rest.match(/^\/boards\/([a-z0-9-]+)\/html$/);
  if (source && d.html[source[1]] !== undefined) { const v = url.searchParams.get('v'); return json({ html: d.html[source[1]] + (v ? `<!-- version ${v} -->` : ''), outline: [] }); }
  if (rest === '/board-action') return read(body => { const message = body.board && d.boards[body.board] ? act(d, body) : 'ok'; json({ message, design: view(m[1]) }); });
  const fit = rest.match(/^\/boards\/([a-z0-9-]+)\/fit-height$/);
  if (fit) return read(body => { const b = d.boards[fit[1]]; if (b?.grows) b.h = Math.max(b.min_h, Math.round(body.h)); json({ h: b?.h, design: view(m[1]) }); });
  if (/^\/boards\/[a-z0-9-]+\/text$/.test(rest)) return read(() => { d.version++; json({ version: d.version, changed: {} }); });
  if (rest === '/boards' && req.method === 'POST') return read(body => {
    const option = FORMATS.flatMap(f => f.options).find(o => o.format === body.format && o.size === body.size && (o.orientation || null) === (body.orientation || null));
    const slug = 'added-' + (Object.keys(d.boards).length + 1);
    d.boards[slug] = board(body.title, Object.keys(d.boards).length + 1, option.format, option.size, option.orientation, 'none', option.w, option.h, { label: option.label });
    d.html[slug] = page(body.title, 'Added from the menu.');
    json({ slug, slugs: [slug], design: view(m[1]) });
  });
  return false;
}
// The server gives every element an id; the fixture's own pages get them here.
function addIds(html) {
  let n = 0;
  return html.replace(/<(main|section|header|footer|div|h1|h3|p|button|strong|span)(?![^>]*data-kd=)/g, (all, tag) => `<${tag} data-kd="${tag[0]}${++n}"`);
}

async function run({ js, waitFor, delay, navigate, win, capture, liveBroadcast, overflow, liveRuns, liveFinish, writes, demoState }) {
  // The newest frame showing that board (Focus opens after the canvas's own).
  const frameJs = async (slug, code, design = null) => {
    const frames = win.webContents.mainFrame.framesInSubtree.filter(frame => frame !== win.webContents.mainFrame && frame.url.includes(`/boards/${slug}/render`) && (!design || frame.url.includes(design)));
    if (!frames.length) throw new Error('No live frame for ' + slug);
    return frames.at(-1).executeJavaScript(code);
  };
  const C = "document.querySelector('.design-canvas').designCanvas";
  win.setContentSize(1440, 900); await delay(200);
  // Toasts left by the step before (the Agents routines checks PATCH /api/tasks/g1,
  // a fixture that answers 404) are not the canvas's: clear them, then hold the
  // Design view to no error toast of its own.
  await js("document.querySelectorAll('#toast-host .toast').forEach(t => t.remove())");
  const clean = () => js("document.querySelectorAll('#toast-host .toast').forEach(t => t.remove()); 1");
  const noErrorToasts = async where => assert.deepEqual(await js("[...document.querySelectorAll('#toast-host .toast.error')].map(t => t.textContent)"), [], 'no error toast: ' + where);

  // -- Library > Designs is the home for designs; there is no Design tab ---------
  await navigate('library', { section: 'designs' });
  await waitFor("document.querySelectorAll('.design-card').length === 2");
  assert.equal(await js("!!document.querySelector('.nav-item[data-tab=\"design\"]')"), false, 'no Design tab in the sidebar');
  assert.equal(await js("document.querySelector('.nav-item[data-tab=\"library\"]')?.getAttribute('aria-current')"), 'page', 'designs live in Library');
  // Library > Makes holds the designs (Makes unit D): Library > Designs is that gallery on its Designs filter.
  assert.equal(await js("document.querySelector('[data-library-section=makes]:is([aria-selected=true], [aria-pressed=true])')?.textContent"), 'Makes');
  assert.equal(await js("document.querySelector('.makes-filter [data-make-type=design]')?.getAttribute('aria-checked')"), 'true');
  assert.match(await js("document.querySelector('.design-card').textContent"), /Habit onboarding.*3 boards/);
  await capture('design-library');
  await js("document.querySelector('.design-card').click()");
  await waitFor(`!!document.querySelector('#view-content[data-view="library"] .lib-design[data-design-id="${ID}"]')`);
  await waitFor("document.querySelectorAll('.design-board').length === 3 && document.querySelectorAll('.design-board iframe').length === 3");
  await waitFor("location.pathname === '/library/designs/" + ID + "' && !location.hash");   // its own address (routes plan)
  assert.equal(await js("document.querySelector('.nav-item[data-tab=\"library\"]')?.getAttribute('aria-current')"), 'page', 'a design opens inside Library');
  const transform = () => js("document.querySelector('.design-world').style.transform");
  const zoom = () => js("document.querySelector('.design-zoom').textContent");
  // Fit all, then the keys: 0 is 100%, + zooms in, Shift+1 fits again.
  await waitFor("document.querySelector('.design-zoom').textContent !== '100%'");
  const fitted = await zoom();
  const key = (k, extra = {}) => js(`document.querySelector('.design-canvas').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, ...${JSON.stringify(extra)} }))`);
  await key('0'); assert.equal(await zoom(), '100%');
  await key('+'); assert.equal(await zoom(), '125%');
  await key('!', { shiftKey: true }); await delay(300); assert.equal(await zoom(), fitted, 'Shift+1 fits all boards');
  // Pan with the wheel, zoom at the cursor with Ctrl+wheel.
  const before = await transform();
  await js("document.querySelector('.design-stage').dispatchEvent(new WheelEvent('wheel', { deltaX: 120, deltaY: 80, bubbles: true, cancelable: true }))");
  assert.notEqual(await transform(), before, 'the wheel pans');
  const zoomBefore = await zoom();
  await js("(() => { const r = document.querySelector('.design-stage').getBoundingClientRect(); document.querySelector('.design-stage').dispatchEvent(new WheelEvent('wheel', { deltaY: -200, ctrlKey: true, clientX: r.left + 200, clientY: r.top + 200, bubbles: true, cancelable: true })); })()");
  assert.notEqual(await zoom(), zoomBefore, 'Ctrl+wheel zooms');
  // Drag the empty canvas to pan.
  const panned = await transform();
  await js("(() => { const s = document.querySelector('.design-stage'); const r = s.getBoundingClientRect(); const at = (t, x) => s.dispatchEvent(new PointerEvent(t, { clientX: r.left + x, clientY: r.bottom - 20, pointerId: 7, button: 0, bubbles: true })); at('pointerdown', 40); at('pointermove', 140); at('pointerup', 140); })()");
  assert.notEqual(await transform(), panned, 'dragging the canvas pans');
  await key('!', { shiftKey: true }); await delay(300);
  await noErrorToasts('design-canvas');
  await capture('design-canvas');
  // Focus: one board at real size; arrows move; Escape closes.
  await key('ArrowRight'); await delay(400);
  await key('Enter');
  await waitFor("!!document.querySelector('.design-focus iframe')");
  assert.match(await js("document.querySelector('.design-focus-bar strong').textContent"), /1 \/ 3 · Welcome/);
  await waitFor("document.querySelector('.design-focus iframe').contentWindow !== null");
  await delay(600);
  // A click-through in Focus opens the board it names.
  await frameJs('welcome', "document.querySelectorAll('[data-kd-goto]').forEach(n => n.closest('html').dataset.kdMode === 'browse' && n.click()); 1");
  await waitFor("/2 \\/ 3/.test(document.querySelector('.design-focus-bar strong').textContent)");
  await noErrorToasts('design-focus');
  await capture('design-focus');
  await key('Escape');
  await waitFor("!document.querySelector('.design-focus')");
  // Live redraw: a design_changed packet on the chat stream reloads only the changed board.
  const srcs = () => js("Object.fromEntries([...document.querySelectorAll('.design-board')].map(b => [b.dataset.slug, b.querySelector('iframe')?.src || '']))");
  const old = await srcs();
  designs[ID].version = 2;
  liveBroadcast({ type: 'design_changed', designId: ID, version: 2, boards: ['pick-a-habit'], changed: { 'pick-a-habit': ['btn1'] }, by: 'Claude', tool: 'design_edit', summary: 'Edited', sessionId: 'dz1', manifestChanged: false });
  await waitFor(`(() => { const b = document.querySelector('.design-board[data-slug="pick-a-habit"] iframe'); return b && b.src !== ${JSON.stringify(old['pick-a-habit'])}; })()`);
  const now = await srcs();
  assert.equal(now.welcome, old.welcome, 'an unchanged board is not reloaded');
  assert.equal(now.landing, old.landing);
  // Select to edit: an element picked on a board becomes a chip for the chat.
  await js("[...document.querySelectorAll('.design-mode')].find(b => b.textContent === 'Select').click()");
  await waitFor("document.querySelector('.design-canvas').dataset.mode === 'select'");
  await delay(300);
  await frameJs('landing', "document.querySelector('h1').click(); 1");
  await waitFor("document.querySelectorAll('.design-composer-chips .chat-reference-chip').length === 1");
  assert.match(await js("document.querySelector('.design-composer-chips').textContent"), /Landing · h1 "Habits, kept"/);
  assert.equal(await frameJs('landing', "document.querySelector('h1').getAttribute('data-kd-mark')"), 'picked');
  await js("[...document.querySelectorAll('.design-mode')].find(b => b.textContent === 'Pan').click()");
  await noErrorToasts('design-select');
  await capture('design-select');
  await js("document.querySelectorAll('.design-composer-chips .chat-reference-chip button').forEach(b => b.click())");

  // -- the Library's frame (libraryDesign.js): the make's header, footer and surface around the same canvas ------------
  const frame = await js(`(() => { const r = document.querySelector('.lib-design'); const text = n => n?.textContent.trim();
    return { back: text(r.querySelector('.lib-make-back')), title: text(r.querySelector('.lib-make-title')), detail: text(r.querySelector('.lib-make-detail')),
      modes: [...r.querySelectorAll('.lib-make-tools .design-mode')].map(text), placeholder: r.querySelector('.design-composer-input').placeholder, ask: text(r.querySelector('.design-composer-send')),
      tools: [...r.querySelectorAll('.lib-make-head .kc-btn')].map(text), ownToolbar: getComputedStyle(r.querySelector('.design-canvas > .design-toolbar')).display,
      hint: text(r.querySelector('.lib-make-pan-help')), surface: getComputedStyle(r.querySelector('.design-stage')).backgroundImage.startsWith('radial-gradient') }; })()`);
  assert.equal(frame.back, 'All makes'); assert.equal(frame.title, 'Habit onboarding');
  assert.match(frame.detail, /^Design · v\d+ · Edited .+/, 'the make header\'s meta line: ' + frame.detail);
  assert.deepEqual(frame.modes, ['Pan', 'Select', 'Comment', 'Text']);
  assert.equal(frame.placeholder, 'Change this design...'); assert.equal(frame.ask, 'Ask Kairos'); assert.equal(frame.hint, 'Drag the canvas to pan');
  for (const name of ['Add board', 'Tokens', 'Comments', 'Versions', 'Export', 'Share']) assert.ok(frame.tools.some(t => t.startsWith(name)), `the header has ${name}: ${frame.tools}`);
  // The footer reads as one line (David, 2026-12-12: the zoom number and the model line sat loose): the zoom number is centred on
  // the zoom select, and the chat's model sits on the same row as "Sends to" and Open chat.
  const footer = async when => {
    const foot = await js(`(() => { const r = document.querySelector('.lib-design-foot'); const mid = n => { const b = n.getBoundingClientRect(); return b.top + b.height / 2; };
      const z = r.querySelector('.lib-design-zoom'), status = r.querySelector('.design-composer-status'), input = r.querySelector('.design-composer-input'), hint = r.querySelector('.lib-make-pan-help');
      return { zoom: Math.abs(mid(z) - mid(r.querySelector('.lib-make-zoom'))), zoomHeight: z.getBoundingClientRect().height,
        model: Math.abs(mid(r.querySelector('.design-model-host')) - mid(r.querySelector('.design-composer-meta'))), statusCut: status ? status.scrollWidth > status.clientWidth + 1 : false,
        prompt: input.clientWidth, hintLines: Math.round(hint.getBoundingClientRect().height / parseFloat(getComputedStyle(hint).lineHeight) || 1) }; })()`);
    assert.ok(foot.zoom <= 3, `${when}: the zoom number is centred on the zoom select: ` + JSON.stringify(foot));
    assert.ok(foot.zoomHeight <= 20, `${when}: the zoom number box is its text, not a tall box with the number at its top: ` + JSON.stringify(foot));
    assert.ok(!foot.statusCut, `${when}: Sends to {chat} is not cut off at 1440px: ` + JSON.stringify(foot));
    assert.ok(foot.model <= 3, `${when}: the model sits on one row with Sends to and Open chat: ` + JSON.stringify(foot));
    assert.ok(foot.prompt >= 200 && foot.hintLines <= 1, `${when}: the prompt has room for its words and the hint is one line: ` + JSON.stringify(foot));
  };
  // With the Bots list open beside the page (it stays open over any tab, 2026-12-18) and with it closed; left as it was found.
  const listOpen = () => js("import('/static/js/botsPopout.js').then(m => m.isBotsPopoutOpen())");
  const list = async open => { await js(`import('/static/js/botsPopout.js').then(m => { ${open ? 'm.openBotsPopout()' : 'm.closeBotsPopout()'}; return true; })`); await waitFor(`!!document.querySelector('#rd-bots-popout') === ${open}`); await delay(500); };
  const wasOpen = await listOpen(), said = open => `the Bots list ${open ? 'open' : 'closed'}`;
  await footer(said(wasOpen));
  await list(!wasOpen); await capture(`design-foot-list-${wasOpen ? 'closed' : 'open'}`); await footer(said(!wasOpen)); await list(wasOpen);
  assert.equal(frame.ownToolbar, 'none', 'the canvas\'s own toolbar is not drawn in the Library frame'); assert.ok(frame.surface, 'the make\'s dotted surface');
  // Select from the header: the same picking as the canvas's own button, and the header follows the canvas's mode.
  await js("[...document.querySelectorAll('.lib-design .lib-make-tools .design-mode')].find(b => b.textContent === 'Select').click()");
  await waitFor("document.querySelector('.design-canvas').dataset.mode === 'select'");
  await delay(300);
  await frameJs('landing', "document.querySelector('h1').click(); 1");
  await waitFor("document.querySelectorAll('.design-composer-chips .chat-reference-chip').length === 1");
  assert.match(await js("document.querySelector('.design-composer-chips').textContent"), /Landing · h1 "Habits, kept"/, 'Select picks from the header too');
  await js("document.querySelectorAll('.design-composer-chips .chat-reference-chip button').forEach(b => b.click())");
  await key('h'); await waitFor("document.querySelector('.lib-design .lib-make-tools [role=radio][aria-checked=true]')?.textContent === 'Pan'");
  // The side panels open from the header and the button shows it is on.
  await js("[...document.querySelectorAll('.lib-design .lib-make-tools .kc-btn')].find(b => b.textContent.startsWith('Versions')).click()");
  await waitFor("!!document.querySelector('.lib-design .design-panel:not([hidden])') && [...document.querySelectorAll('.lib-design .lib-make-tools .kc-btn')].find(b => b.textContent.startsWith('Versions')).getAttribute('aria-pressed') === 'true'");
  await js("[...document.querySelectorAll('.lib-design .lib-make-tools .kc-btn')].find(b => b.textContent.startsWith('Versions')).click()");
  await waitFor("document.querySelector('.lib-design .design-panel')?.hidden !== false");
  // The rare actions are in the "..." menu: chats, Duplicate, Delete (an admin also sees Build in Forge).
  await js("document.querySelector('.lib-design .lib-design-more').click()");
  await waitFor("!!document.querySelector('.kc-menu .bots-menu-row')");
  const rows = await js("[...document.querySelectorAll('.kc-menu .bots-menu-row')].map(b => b.textContent.trim())");
  for (const name of ['Focus on the selected boardF', 'Link another chat...', 'Duplicate', 'Delete']) assert.ok(rows.includes(name), `the menu has ${name}: ${rows}`);
  await key('Escape'); await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  // Share: Export formats work; Everyone on this Kairos, People and Link are coming soon.
  await js("document.querySelector('.lib-design .lib-make-share').click()");
  await waitFor("!!document.querySelector('.lib-make-share-section')");
  await waitFor("/Kairos address/.test(document.querySelector('.lib-make-sheet').textContent)");
  const share = await js("({ soon: document.querySelectorAll('.lib-make-share-section.is-soon').length, buttons: [...document.querySelectorAll('.lib-make-share-section .kc-btn')].map(b => b.textContent.trim() + (b.disabled ? ' (off)' : '')) })");
  assert.equal(share.soon, 1, 'only Everyone on this Kairos is coming soon for a design: People and Link are built (Share build)');
  assert.ok(share.buttons.includes('Invite (off)') && share.buttons.includes('Create link (off)'), 'People and Link wait for the Kairos address: ' + share.buttons);
  assert.ok(share.buttons.some(b => b === 'HTML zip (opens offline)'), 'the Share sheet exports a design: ' + share.buttons);
  await capture('design-share');
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await waitFor("!document.querySelector('.lib-make-share-section')");
  await capture('design-library-frame');

  // -- the model picker: the linked chat's connection, version and reasoning -------
  await waitFor("/Claude/.test(document.querySelector('.design-model-btn')?.textContent || '')");
  await js("document.querySelector('.design-model-btn').click()");
  await waitFor("!document.querySelector('.design-model-menu').hidden && document.querySelectorAll('.design-model-menu .model-connection-item').length >= 2");
  // The desktop card shows the chat's own connection; another connection's models come up in search.
  await waitFor("!!document.querySelector('.design-model-menu .model-other-catalog-list[data-endpoint-id=\"m2\"] .model-other-catalog-item')");
  await js("{ const s = document.querySelector('.design-model-menu .rd-model-search'); s.value = 'Workspace Fast'; s.dispatchEvent(new Event('input')); }");
  await waitFor("!!document.querySelector('.design-model-menu .model-other-catalog-list[data-endpoint-id=\"m2\"] .model-other-catalog-item')?.offsetParent");
  await js("[...document.querySelectorAll('.design-model-menu .model-other-catalog-list[data-endpoint-id=\"m2\"] .model-other-catalog-item')].find(b => b.textContent.includes('Workspace Fast')).click()");
  await waitFor("/^Codex/.test(document.querySelector('.design-model-btn').textContent) && !!document.querySelector('.design-model-menu .model-catalog-item')");
  assert.deepEqual(state.posts.filter(p => p.path === '/api/sessions/dz1/model').at(-1).body, { model_endpoint_id: 'm2', model_override: 'workspace-fast', effort: null });
  await js("document.querySelector('.design-model-btn').click()");
  await js("[...document.querySelectorAll('.design-model-menu .model-catalog-item')].find(b => b.textContent.includes('Workspace Fast')).click()");
  await waitFor("document.querySelector('.design-model-btn').textContent === 'Codex · Workspace Fast' && document.querySelector('.design-model-menu').hidden");
  await js("document.querySelector('.design-model-btn').click()");
  await waitFor("!!document.querySelector('.design-model-menu .model-effort-btn')");
  await js("[...document.querySelectorAll('.design-model-menu .model-effort-btn')].find(b => b.textContent === 'high').click()");
  await waitFor("document.querySelector('.design-model-btn').textContent === 'Codex · Workspace Fast · high'");
  assert.deepEqual(state.posts.filter(p => p.path === '/api/sessions/dz1/model').at(-1).body, { model_endpoint_id: 'm2', model_override: 'workspace-fast', effort: 'high' });
  await clean(); await capture('design-model-picker');
  // A send from the design's composer goes to that chat, which now runs on that model.
  const sentFrom = writes.length;
  await js("(() => { const i = document.querySelector('.design-composer-input'); i.value = 'Make the header warmer'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.design-composer-send').click(); })()");
  for (let i = 0; i < 60 && !writes.slice(sentFrom).some(w => w.path === '/api/chat/live'); i++) await delay(50);
  assert.equal(JSON.parse(writes.slice(sentFrom).find(w => w.path === '/api/chat/live').body).session_id, 'dz1', 'the design composer sends to the chat whose model was picked');

  // -- leaving: an unsent message stays with the design; a comment being written asks first (leaveGuard.js)
  await js("(() => { const i = document.querySelector('.design-composer-input'); i.value = 'Not sent yet'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await navigate('library', { section: 'documents' });
  await waitFor("!document.querySelector('.design-page, .lib-design')");
  await navigate('library', { section: 'designs', designId: ID });
  await waitFor(`!!document.querySelector('.lib-design[data-design-id="${ID}"] .design-composer-input')`);
  assert.equal(await js("document.querySelector('.design-composer-input').value"), 'Not sent yet', 'the unsent message is kept with the design');
  await js("(() => { const i = document.querySelector('.design-composer-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await waitFor("document.querySelectorAll('.design-board iframe').length === 3");
  await js(`${C}.setMode('comment')`); await delay(400);
  await frameJs('landing', "document.querySelector('h1').click(); 1");
  await waitFor("!document.querySelector('.design-popover').hidden");
  await js("document.querySelector('.design-popover textarea').value = 'Half a thought'");
  await js("import('/static/js/app.js').then(m => { m.switchTab('library', { section: 'documents' }); return 1; })");
  await waitFor("!!document.querySelector('.confirm-panel') && /Leave this design/.test(document.querySelector('.confirm-panel').textContent)");
  await js("[...document.querySelectorAll('.confirm-panel .btn')].find(b => b.textContent === 'Cancel').click()");
  await waitFor("!document.querySelector('.confirm-panel')");
  assert.ok(await js(`!!document.querySelector('.lib-design[data-design-id="${ID}"]') && document.querySelector('.design-popover textarea').value === 'Half a thought'`), 'Cancel keeps the design and the comment');
  await js("document.querySelector('.design-popover').hidden = true");
  await js(`${C}.setMode('pan')`);

  // -- the older link form still opens the design, in Library ----------------------
  // (Live boards for the pictures; the render window's thumbnails are checked below.)
  designs[MID].render = false;
  await js(`location.hash = '#/design/${MID}'`);
  await waitFor(`!!document.querySelector('#view-content[data-view="library"] .lib-design[data-design-id="${MID}"]')`);
  await waitFor(`document.querySelectorAll('.design-board').length === ${Object.keys(designs[MID].boards).length}`);
  await waitFor("location.pathname === '/library/designs/" + MID + "' && !location.hash");   // rewritten to the new address

  // -- rows by format, section labels, and an older board offered its format -------
  await delay(600);
  assert.deepEqual(await js("[...document.querySelectorAll('.design-section-label')].map(n => n.textContent)"),
    ['Website · Desktop', 'Website · Mobile', 'App · Phone', 'App · Tablet', 'Slides', 'Poster', 'Social'], 'one labelled row per format');
  assert.equal(await js("document.querySelector('.design-fit-format').hidden"), false, 'an older board offers Fit to format');
  assert.match(await js("document.querySelector('.design-board[data-slug=\"m-custom\"] .design-board-meta').textContent"), /Custom · 1468x5200 · nearest Website · Desktop/);
  assert.match(await js("document.querySelector('.design-board[data-slug=\"m-desktop\"] .design-board-meta').textContent"), /Website · Desktop · 1440 wide/);
  const boxes = () => js(`(() => { const CH = ${JSON.stringify(CHROME)}; return [...document.querySelectorAll('.design-board')].map(b => { const [t, s, d] = CH[b.dataset.frame] || [0, 0, 0]; const x = parseFloat(b.style.left), y = parseFloat(b.style.top), w = parseFloat(b.style.width), h = parseFloat(b.style.height); return { slug: b.dataset.slug, x1: x - s, y1: y - t - 34, x2: x + w + s, y2: y + h + d }; }); })()`);
  const overlaps = list => list.flatMap((a, i) => list.slice(i + 1).filter(b => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2).map(b => `${a.slug}/${b.slug}`));
  assert.deepEqual(overlaps(await boxes()), [], 'no board overlaps another');
  // Natural formats, captured: the website pair, posters both ways, a slide deck.
  await clean();
  await js(`${C}.fitBoards(['m-poster', 'm-poster-wide'])`); await delay(1500);
  await capture('design-posters');
  await js(`${C}.fitBoards(['m-slide', 'm-slide-2', 'm-slide-3'])`); await delay(1500);
  await capture('design-slides');
  // A website board grows with its page: the viewer measures it and the board follows (no version).
  // (Live here in Select mode; at a zoom that fits it, the desktop app's render window measures it.)
  await js(`${C}.setMode('select'); ${C}.zoomToBoard('m-desktop')`);
  for (let i = 0; i < 80 && !state.posts.some(p => p.path.endsWith('/m-desktop/fit-height')); i++) await delay(50);
  const fitPost = state.posts.find(p => p.path.endsWith('/m-desktop/fit-height'));
  assert.ok(fitPost && fitPost.body.h > 900 && fitPost.body.h < 2300, 'the desktop page reports its own height: ' + JSON.stringify(fitPost));
  await waitFor(`parseFloat(document.querySelector('.design-board[data-slug="m-desktop"]').style.height) === ${designs[MID].boards['m-desktop'].h}`);
  assert.deepEqual(overlaps(await boxes()), [], 'the rows below moved up to the page\'s height');
  await js(`${C}.setMode('pan')`);

  // -- Select, Comment and Text on every frame type, at the fitted zoom ------------
  designs[MID].render = true; await js(`${C}.reload()`); await delay(500);
  // The desktop app has a render window, so below 35% boards are thumbnails; in
  // these modes the boards in view are live anyway (they used to stay pictures).
  await js(`${C}.fit(false)`); await delay(600);
  const fitZoom = await js(`${C}.state().zoom`);
  assert.ok(fitZoom < 0.35, 'the whole matrix fits below the live zoom: ' + fitZoom);
  await js(`${C}.setMode('pan')`); await delay(400);
  assert.ok(await js("document.querySelectorAll('.design-board iframe').length === 0"), 'Pan at this zoom shows thumbnails (the desktop app)');
  const slugs = Object.keys(designs[MID].boards);
  const results = [];
  for (const mode of ['select', 'comment', 'text']) {
    for (const slug of slugs) {
      await js(`${C}.setMode('pan'); ${C}.clearSelection(); document.querySelector('.design-popover').hidden = true; document.querySelectorAll('.design-composer-chips .chat-reference-chip button').forEach(b => b.click()); 1`);
      await js(`${C}.fit(false); ${C}.setMode('${mode}'); 1`);
      await waitFor(`!!document.querySelector('.design-board[data-slug="${slug}"] iframe')`);
      // The frame is the board: the viewer's click lands where the page shows it.
      for (let i = 0; i < 40; i++) { if (await frameJs(slug, BOARD_MODE_PROBE, MID).catch(() => null) === mode) break; await delay(50); }
      const posts = state.posts.length;
      const spot = await frameJs(slug, "(() => { const r = document.querySelector('h1').getBoundingClientRect(); return { x: (r.left + 4) / innerWidth, y: (r.top + r.height / 2) / innerHeight }; })()", MID);
      await frameJs(slug, `(() => { const t = document.querySelector('h1'); const r = t.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + r.height / 2, view: window };
        t.dispatchEvent(new MouseEvent('click', o)); ${mode === 'text' ? "t.dispatchEvent(new MouseEvent('dblclick', o));" : ''} return 1; })()`, MID);
      let ok = false;
      if (mode === 'select') {
        ok = await js(`(async () => { for (let i = 0; i < 30; i++) { if ([...document.querySelectorAll('.design-composer-chips .chat-reference-chip')].some(c => c.textContent.includes(${JSON.stringify(designs[MID].boards[slug].title)}))) return true; await new Promise(r => setTimeout(r, 50)); } return false; })()`);
      } else if (mode === 'comment') {
        ok = await js(`(async () => { for (let i = 0; i < 30; i++) { if (!document.querySelector('.design-popover').hidden) return true; await new Promise(r => setTimeout(r, 50)); } return false; })()`);
        if (ok) {
          await js(`(() => { const i = document.querySelector('.design-popover textarea'); i.value = 'Warmer here'; [...document.querySelectorAll('.design-popover .btn')].find(b => b.textContent === 'Pin comment').click(); })()`);
          for (let i = 0; i < 40 && !state.posts.slice(posts).some(p => p.path.endsWith('/comments')); i++) await delay(50);
          const pinned = state.posts.slice(posts).find(p => p.path.endsWith('/comments'))?.body;
          ok = pinned?.board === slug && pinned.element_ids.length === 1 && Math.abs(pinned.point.x - spot.x) < 0.01 && Math.abs(pinned.point.y - spot.y) < 0.01;
          // The pin sits on the board exactly where it was dropped, at any size of board.
          const b = designs[MID].boards[slug];
          // The pin is drawn once its post has answered: until then the newest one on screen is the board's before.
          await waitFor(`(() => { const p = [...document.querySelectorAll('.design-pin')].at(-1); return !!p && Math.abs(parseFloat(p.style.left) - ${b.x + spot.x * b.w}) < 3 && Math.abs(parseFloat(p.style.top) - ${b.y + spot.y * b.h}) < 3; })()`, 3000).catch(() => {});
          const pin = await js("(() => { const p = [...document.querySelectorAll('.design-pin')].at(-1); return p ? { x: parseFloat(p.style.left), y: parseFloat(p.style.top) } : null; })()");
          ok = ok && pin && Math.abs(pin.x - (b.x + spot.x * b.w)) < 3 && Math.abs(pin.y - (b.y + spot.y * b.h)) < 3;
          if (!ok) results.push(`comment ${slug} detail: ${JSON.stringify({ pinned, spot, pin, b: { x: b.x, y: b.y, w: b.w, h: b.h } })}`);
        }
      } else {
        ok = await frameJs(slug, "!!document.querySelector('[contenteditable]')", MID);
        if (ok) {
          await frameJs(slug, `(() => { const n = document.querySelector('[contenteditable]'); n.innerText = 'Edited ${slug}'; n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return 1; })()`, MID);
          for (let i = 0; i < 40 && !state.posts.slice(posts).some(p => p.path.endsWith(`/boards/${slug}/text`)); i++) await delay(50);
          ok = state.posts.slice(posts).find(p => p.path.endsWith(`/boards/${slug}/text`))?.body.text === `Edited ${slug}`;
        }
      }
      results.push(`${mode} ${slug}: ${ok ? 'ok' : 'FAILED'}`);
    }
  }
  assert.deepEqual(results.filter(r => !r.endsWith(': ok')), [], 'Select, Comment and Text on every frame type:\n' + results.join('\n'));
  await js(`${C}.setMode('pan'); ${C}.clearSelection(); document.querySelectorAll('.design-composer-chips .chat-reference-chip button').forEach(b => b.click()); 1`);

  // -- reflow: a drag moves a board along its row; its neighbours make room --------
  designs[MID].render = false; await js(`${C}.reload()`); await clean();
  await js(`${C}.fitBoards(['m-phone', 'm-phone-2', 'm-phone-3', 'm-tablet'])`); await delay(800);
  const start = Object.fromEntries((await boxes()).map(b => [b.slug, b]));
  const drag = (selector, dx, dy, steps = 6) => js(`(async () => { const t = document.querySelector(${JSON.stringify(selector)}); const r = t.getBoundingClientRect(); const x = r.left + Math.min(20, r.width / 2), y = r.top + r.height / 2;
    const at = (type, px, py) => t.dispatchEvent(new PointerEvent(type, { clientX: px, clientY: py, pointerId: 9, button: 0, buttons: 1, bubbles: true }));
    at('pointerdown', x, y); for (let i = 1; i <= ${steps}; i++) { at('pointermove', x + ${dx} * i / ${steps}, y + ${dy} * i / ${steps}); await new Promise(r => setTimeout(r, 30)); }
    window.__dragHold = () => at('pointerup', x + ${dx}, y + ${dy}); return 1; })()`);
  const rowStep = start['m-phone-2'].x1 - start['m-phone'].x1;
  const dxScreen = await js(`${rowStep * 2.6} * ${C}.state().zoom`);
  await drag('.design-board[data-slug="m-phone"] .design-board-title', dxScreen, 20);
  // Mid-drag: Phone 2 and 3 have slid left into the gap; the tablet row is untouched.
  const during = Object.fromEntries((await boxes()).map(b => [b.slug, b]));
  assert.equal(Math.round(during['m-phone-2'].x1), Math.round(start['m-phone'].x1), 'the neighbour slides into the gap while dragging');
  assert.equal(Math.round(during['m-phone-3'].x1), Math.round(start['m-phone-2'].x1));
  assert.equal(await js("document.querySelector('.design-canvas').dataset.dropOrder.split(',').filter(s => /^m-phone/.test(s)).join()"), 'm-phone-2,m-phone-3,m-phone');
  await delay(300); await capture('design-reflow-dragging');
  const moveFrom = state.posts.length;
  await js('window.__dragHold()');
  for (let i = 0; i < 40 && !state.posts.slice(moveFrom).some(p => p.body.action === 'move'); i++) await delay(50);
  assert.equal(state.posts.slice(moveFrom).find(p => p.body.action === 'move').body.reflow, true, 'a drop is saved as the row layout');
  await waitFor(`${C}.design.order.filter(s => /^m-phone/.test(s)).join() === 'm-phone-2,m-phone-3,m-phone'`);
  await delay(400);
  const after = Object.fromEntries((await boxes()).map(b => [b.slug, b]));
  assert.equal(Math.round(after['m-phone'].x1), Math.round(start['m-phone-3'].x1), 'the board lands at the end of its row');
  assert.equal(Math.round(after['m-phone'].y1), Math.round(start['m-phone'].y1), 'and stays in its row');
  assert.deepEqual(overlaps(Object.values(after)), [], 'nothing overlaps after the drop');
  await clean(); await capture('design-reflow');
  // A corner drag on a poster keeps 2:3 and pushes the landscape poster along.
  await js(`${C}.fitBoards(['m-poster', 'm-poster-wide', 'm-social'])`); await delay(800);
  const posters = Object.fromEntries((await boxes()).map(b => [b.slug, b]));
  await js("document.querySelector('.design-board[data-slug=\"m-poster\"]').classList.add('selected')");
  await drag('.design-board[data-slug="m-poster"] .design-resize', 120, 10);
  const growing = await js("(() => { const b = document.querySelector('.design-board[data-slug=\"m-poster\"]'); return parseFloat(b.style.width) / parseFloat(b.style.height); })()");
  assert.ok(Math.abs(growing - 2 / 3) < 0.01, 'a poster resizes at 2:3: ' + growing);
  assert.ok((await boxes()).find(b => b.slug === 'm-poster-wide').x1 > posters['m-poster-wide'].x1 + 50, 'the next poster is pushed along');
  await js('window.__dragHold()');
  for (let i = 0; i < 40 && !state.posts.some(p => p.body.action === 'resize'); i++) await delay(50);
  await delay(500);
  assert.deepEqual(overlaps(await boxes()), [], 'nothing overlaps after a resize');
  // Titles and row labels at very low zoom: they shrink with the canvas, then
  // step aside (row labels first), so no text ever overlaps a board or other text.
  const textClash = () => js(`(() => {
    const visible = n => getComputedStyle(n).visibility !== 'hidden' && n.getClientRects().length;
    const box = n => { const r = n.getBoundingClientRect(); return { n, x1: r.left, y1: r.top, x2: r.right, y2: r.bottom }; };
    const texts = [...document.querySelectorAll('.design-board-title, .design-section-label')].filter(visible).map(box);
    const chrome = [...document.querySelectorAll('.design-board')].map(b => ({ ...box(b.querySelector('.design-chrome')), board: b }));
    const hit = (a, b) => a.x1 < b.x2 - 0.5 && b.x1 < a.x2 - 0.5 && a.y1 < b.y2 - 0.5 && b.y1 < a.y2 - 0.5;
    const name = t => t.n.classList.contains('design-section-label') ? 'label ' + t.n.textContent : 'title ' + t.n.closest('.design-board').dataset.slug;
    const out = [];
    texts.forEach((t, i) => {
      for (const c of chrome) if (c.board !== t.n.closest('.design-board') && hit(t, c)) out.push(name(t) + ' on board ' + c.board.dataset.slug);
      for (const u of texts.slice(i + 1)) if (hit(t, u)) out.push(name(t) + ' on ' + name(u));
    });
    return { out, titles: texts.filter(t => !t.n.classList.contains('design-section-label')).length, labels: texts.filter(t => t.n.classList.contains('design-section-label')).length };
  })()`);
  for (const level of [0.05, 0.1, 0.2]) {
    await js(`${C}.fit(false); ${C}.zoomTo(${level})`); await delay(300);
    const clash = await textClash();
    assert.deepEqual(clash.out, [], `no text overlaps at ${level * 100}% zoom`);
    if (level === 0.05) assert.equal(clash.titles + clash.labels, 0, 'at 5% titles and labels step aside');
    if (level === 0.1) assert.ok(clash.titles > 0 && clash.labels > 0, 'at 10% titles and labels show, scaled to fit');
    await clean(); await capture(`design-zoom-${Math.round(level * 100)}`);
  }
  await js(`${C}.fit(false)`);
  // Add board offers formats, not free frames.
  await js("[...document.querySelectorAll('.design-toolbar .btn')].find(b => b.textContent === 'Add board').click()");
  await waitFor("!!document.querySelector('.design-format-menu')");
  assert.deepEqual(await js("[...document.querySelectorAll('.design-format-menu .design-menu-heading')].map(n => n.textContent)"), ['Website', 'App', 'Poster', 'Slides']);
  assert.ok(await js("[...document.querySelectorAll('.design-format-menu .design-menu-item')].some(b => b.textContent === 'Desktop and mobile pair')"));
  await js("document.querySelector('.design-format-menu').remove()");
  await noErrorToasts('design-matrix');

  // -- the design pane opens at the start of a chat's turn, and updates live -------
  await navigate('chat', { sessionId: 's1' });
  await waitFor("!!document.querySelector('.chat-layout')");
  await js("import('/static/js/chatContent.js').then(m => { m.closeArtifact(); return 1; })");
  // The reader keeps their place when the design takes half the window (chatScrollAnchor.js):
  // a long conversation, read from the middle, then the design opens beside it.
  await js(`(() => { const m = document.querySelector('#chat-messages'); for (let i = 0; i < 40; i++) { const d = document.createElement('div'); d.className = 'msg assistant design-reading-filler'; d.dataset.n = i; d.innerHTML = '<p>Reading line ' + i + ': a paragraph long enough to wrap when the chat column narrows beside the design pane.</p>'; m.append(d); } m.scrollTop = m.querySelector('[data-n="20"]').offsetTop - 120; return 1; })()`);
  await delay(300);
  // The line at the middle of the chat is the reader's place (what chatScrollAnchor.js keeps).
  await js("(() => { const m = document.querySelector('#chat-messages'), r = m.getBoundingClientRect(); const c = document.caretRangeFromPoint(r.left + m.clientWidth / 2, r.top + m.clientHeight / 2); window.__readingAt = { node: c.startContainer, offset: c.startOffset }; return 1; })()");
  const readingTop = () => js("(() => { const m = document.querySelector('#chat-messages'), a = window.__readingAt; const range = document.createRange(); range.setStart(a.node, a.offset); range.setEnd(a.node, Math.min(a.offset + 1, a.node.length)); return range.getClientRects()[0].top - m.getBoundingClientRect().top; })()");
  const readingBefore = await readingTop();
  state.designMode = ['s1'];
  liveRuns.s1 = { turnId: 'design-turn', sessionTitle: 'Workspace planning', prompt: 'Design our launch site', text: '', startedAt: Date.now() / 1000,
    status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
  liveBroadcast({ type: 'started', sessionId: 's1', run: structuredClone(liveRuns.s1) });
  await waitFor("document.querySelector('.artifact-empty')?.dataset.designPending === 's1' && document.querySelector('.artifact-empty').offsetParent !== null");
  assert.match(await js("document.querySelector('.artifact-empty').textContent"), /Starting the design/);
  await delay(600); const readingPlaceholder = await readingTop();
  await capture('design-pane-placeholder');
  // design_create's first event: the pane shows the design while the reply is still running.
  designs[PID].hidden = false;
  liveBroadcast({ type: 'design_changed', designId: PID, version: 1, boards: ['home'], changed: {}, by: 'Claude', tool: 'design_create', summary: 'Created', sessionId: 's1', manifestChanged: true });
  await waitFor("document.querySelector('.makes-pane')?.textContent.includes('Launch site') && document.querySelectorAll('.artifact-panel .design-board').length === 1");
  assert.equal(await js("import('/static/js/chatStream.js').then(m => m.getInFlight('s1')?.status)"), 'processing', 'the pane opened mid-turn');
  assert.equal(await js("document.querySelector('.artifact-panel').contains(document.activeElement)"), false, 'opening it took no focus from the chat');
  await delay(600);
  const readingAfter = await readingTop();
  assert.ok(Math.abs(readingAfter - readingBefore) <= 4, `the chat keeps its reading place when the design pane opens: ${readingBefore} -> ${readingPlaceholder} -> ${readingAfter}`);
  // The next board arrives with design_add_board: the pane redraws without waiting for the reply.
  const home = designs[PID].boards.home;
  designs[PID].boards['home-mobile'] = board('Home (mobile)', 2, 'website', 'mobile', null, 'phone', 390, 2600);
  layout(designs[PID].boards); designs[PID].version = 2; void home;
  liveBroadcast({ type: 'design_changed', designId: PID, version: 2, boards: ['home-mobile'], changed: {}, by: 'Claude', tool: 'design_add_board', summary: 'Added board', sessionId: 's1', manifestChanged: true });
  await waitFor("document.querySelectorAll('.artifact-panel .design-board').length === 2");
  await delay(600); await clean();
  await capture('design-pane-mid-turn');
  // The same interactive canvas, at roughly the mockup's 560px pane width.
  await js("(() => { const host = document.querySelector('.chat-layout'), handle = host.querySelector('.chat-pane-resizer'); const target = host.clientWidth - 588; const delta = target - Number(handle.getAttribute('aria-valuenow')); for (let i = 0; i < Math.round(Math.abs(delta) / 24); i++) handle.dispatchEvent(new KeyboardEvent('keydown', { key: delta > 0 ? 'ArrowRight' : 'ArrowLeft', bubbles: true })); })()");
  await delay(300);
  assert.ok(await js("Math.abs(document.querySelector('.makes-pane').getBoundingClientRect().width - 560) < 28"), 'canvas pane is about 560px wide');
  assert.ok(await js("!!document.querySelector('.makes-pane .design-model-btn')?.offsetParent"), 'the chat design pane keeps its model picker');
  await js(`window.__paneCanvas = ${C}; ${C}.zoomToBoard('home'); document.querySelector('.makes-pane [aria-label="Zoom in"]').click()`);
  const paneZoom = await js(`${C}.state().zoom`);
  await js("document.querySelector('.makes-pane [aria-label=\"Zoom out\"]').click()");
  assert.ok(await js(`${C}.state().zoom < ${paneZoom}`), 'pane zoom buttons work');
  await js(`${C}.root.focus(); ${C}.root.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }))`);
  assert.ok(Math.abs(await js(`${C}.state().zoom`) - paneZoom) < 0.001, 'focused pane keyboard zoom works');
  await js(`${C}.setMode('pan'); document.querySelector('#chat-input').focus(); document.querySelector('#chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }))`);
  assert.equal(await js(`${C}.state().mode`), 'pan', 'composer typing cannot switch canvas tools');
  for (const mode of ['select', 'comment', 'text']) {
    await js(`${C}.setMode('${mode}'); ${C}.zoomToBoard('home')`);
    await waitFor("!!document.querySelector('.makes-pane .design-board[data-slug=\"home\"] iframe')");
    for (let i = 0; i < 40; i++) { if (await frameJs('home', BOARD_MODE_PROBE, PID).catch(() => null) === mode) break; await delay(50); }
    const posts = state.posts.length;
    await frameJs('home', `(() => { const t = document.querySelector('h1'), r = t.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + r.height / 2, view: window }; t.dispatchEvent(new MouseEvent('click', o)); ${mode === 'text' ? "t.dispatchEvent(new MouseEvent('dblclick', o));" : ''} return 1; })()`, PID);
    const box = () => js("(() => { const b = document.querySelector('.makes-pane .msc-box'); return b && !b.hidden ? [b.querySelector('.msc-note-words').textContent, b.querySelector('.msc-input').placeholder] : null; })()");
    if (mode === 'select') {
      await waitFor("!!document.querySelector('.chat-reference-chip')");
      // One layer selected (chat_scoped_edits): the box at the pane's foot says that only it changes, and sends it with the words.
      const id = await frameJs('home', "document.querySelector('h1').dataset.kd", PID), words = /\d/.test(id) ? '' : id.replace(/-/g, ' ');
      assert.deepEqual(await box(), words ? [`Only the ${words} layer changes`, `Change the ${words}…`] : ['Only this layer changes', 'Change this layer…']);
      await capture('design-pane-layer');
      await js("(() => { const n = document.querySelector('#chat-input'); n.value = 'Also'; n.dispatchEvent(new Event('input', { bubbles: true })); const i = document.querySelector('.makes-pane .msc-input'); i.value = 'Make it calmer'; document.querySelector('.makes-pane .msc-send').click(); })()");
      await waitFor("document.querySelector('#chat-input').value === 'Also\\n\\nMake it calmer'");
      assert.equal(await js("document.querySelectorAll('.chat-reference-chip').length"), 1, 'the selection is sent once, not twice');
      await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); })()");
      // No words, but a file's chip beside the layer's: that message is the person's, so the change joins it and is not sent.
      const sentTo = () => writes.filter(w => w.path === '/api/chat/live').length, sentBefore = sentTo();
      await js("import('/static/js/artifactReview.js').then(m => m.reviewComposer().add({ kind: 'file', id: 'notes.txt', label: 'notes.txt' }))");
      await js("(() => { const i = document.querySelector('.makes-pane .msc-input'); i.value = 'Make it bolder'; document.querySelector('.makes-pane .msc-send').click(); })()");
      await waitFor("document.querySelector('#chat-input').value === 'Make it bolder'"); await delay(300);
      assert.equal(sentTo(), sentBefore, 'nothing was sent'); assert.equal(await js("document.querySelectorAll('.chat-reference-chip').length"), 2, 'both chips stay');
      await js("(() => { document.querySelector('[aria-label=\"Remove notes.txt\"]').click(); const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); })()");
      // No words and no other chip, but a picture attached with the paperclip: it is the person's too, so nothing is sent.
      demoState.replyMedia = true;
      await js("(() => { const data = new DataTransfer(); data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'picture.png', { type: 'image/png' })); const f = document.querySelector('.composer input[type=\"file\"][multiple], input[type=\"file\"][multiple]'); f.files = data.files; f.dispatchEvent(new Event('change', { bubbles: true })); })()");
      await waitFor("document.querySelector('#attach-strip').childElementCount === 1");
      await js("(() => { const i = document.querySelector('.makes-pane .msc-input'); i.value = 'Make it wider'; document.querySelector('.makes-pane .msc-send').click(); })()");
      await waitFor("document.querySelector('#chat-input').value === 'Make it wider'"); await delay(300);
      assert.equal(sentTo(), sentBefore, 'the attached picture is not sent for the person'); assert.equal(await js("document.querySelector('#attach-strip').childElementCount"), 1, 'and it stays');
      demoState.replyMedia = false;
      await js("(() => { document.querySelector('#attach-strip button[title=\"Remove\"]').click(); const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await js(`${C}.setMode('pan')`);
      assert.equal(await box(), null, 'nothing selected: no limit is offered');
      await js(`${C}.setMode('select')`);
    }
    else if (mode === 'comment') {
      await waitFor("!document.querySelector('.makes-pane .design-popover').hidden");
      await js("(() => { const p = document.querySelector('.makes-pane .design-popover'); p.querySelector('textarea').value = 'Pane comment'; [...p.querySelectorAll('button')].find(b => b.textContent === 'Pin comment').click(); })()");
      for (let i = 0; i < 40 && !state.posts.slice(posts).some(p => p.path.endsWith('/comments')); i++) await delay(50);
      assert.equal(state.posts.slice(posts).find(p => p.path.endsWith('/comments'))?.body.text, 'Pane comment');
    } else {
      // The frame turns the heading editable a moment after the click; poll instead of reading once (flaky under the full run's load).
      for (let i = 0; i < 60 && !(await frameJs('home', "!!document.querySelector('[contenteditable]')", PID).catch(() => false)); i++) await delay(50);
      assert.ok(await frameJs('home', "!!document.querySelector('[contenteditable]')", PID), 'pane text tool edits live elements');
      await frameJs('home', "(() => { const t = document.querySelector('[contenteditable]'); t.innerText = 'Edited from pane'; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return 1; })()", PID);
      for (let i = 0; i < 40 && !state.posts.slice(posts).some(p => p.path.endsWith('/text')); i++) await delay(50);
      assert.equal(state.posts.slice(posts).find(p => p.path.endsWith('/text'))?.body.text, 'Edited from pane');
    }
  }
  await js(`${C}.setMode('select'); document.querySelector('.makes-pane .artifact-maximize').click()`);
  assert.ok(await js(`${C} === window.__paneCanvas && document.querySelector('#chat-main').inert`), 'expand retains the live instance');
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  assert.ok(await js("!document.querySelector('#chat-main').inert && !!document.querySelector('.makes-pane')"), 'Escape restores the pane');
  await capture('design-pane-editable-560');
  // Makes unit A (2026-11-25): a document opens in the same pane as the design (one Makes pane, two makes); Background tasks
  // join it as a second pane, split by an adjustable divider.
  await js("(async () => { const card = document.querySelector('#chat-messages :is(.artifact-card, .mr-doc-preview)'); card.click(); for (let i = 0; i < 600 && !document.querySelector('.media-viewer-pane:not([hidden])'); i++) await new Promise(r => setTimeout(r, 25)); const pane = document.querySelector('.media-viewer-pane:not([hidden])'); if (!pane) throw new Error('the viewer did not offer Open beside chat'); pane.click(); return true; })()");
  await waitFor("document.querySelector('.makes-pane')?.dataset.count === '2'");
  assert.equal(await js("document.querySelectorAll('.chat-pane-stack > .chat-stacked-pane').length"), 1, 'the design and the document share one pane');
  assert.equal(await js("document.querySelectorAll('.makes-pane .design-canvas').length"), 1, 'the design is still in it');
  assert.equal(await js("document.querySelectorAll('.chat-pane-stack-resizer').length"), 0, 'one pane has no divider');
  await delay(700); await clean();
  await capture('design-and-documents');
  const bgAt = Date.now() / 1000;
  await js(`document.dispatchEvent(new CustomEvent('kairos:bg-tasks', { detail: { sessionId: 's1', items: [{ id: 'b1', kind: 'agent', label: 'Research helper', status: 'running', startedAt: ${bgAt - 40}, activity: 'Reading the brief' }, { id: 'b2', kind: 'command', label: 'npm test', status: 'running', startedAt: ${bgAt - 12}, activity: 'Running 40 tests' }], notes: [] } })); true`);
  await waitFor("!!document.querySelector('.bg-tasks-pill')?.getClientRects().length || !document.querySelector('.chat-pane-icon[aria-label^=\"Background tasks\"]')?.hidden");
  await js("(document.querySelector('.chat-pane-icon[aria-label^=\"Background tasks\"]:not([hidden])') || document.querySelector('.bg-tasks-pill')).click()");
  await waitFor("!!document.querySelector('.chat-pane-stack .chat-background-pane .bg-task-row')");
  assert.ok(await js("!!document.querySelector('.chat-pane-stack-resizer')"), 'a divider splits the Makes pane and Background tasks');
  const splitBefore = await js("document.querySelector('.chat-pane-stack-resizer').getAttribute('aria-valuenow')");
  await js("{ const r = document.querySelector('.chat-pane-stack-resizer'); r.focus(); for (let i = 0; i < 4; i++) r.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); true }");
  assert.notEqual(await js("document.querySelector('.chat-pane-stack-resizer').getAttribute('aria-valuenow')"), splitBefore, 'the divider moves');
  await delay(700); await clean();
  await capture('design-documents-background');
  // Nothing overlaps or spills in the chat and its three panes at any size or divider position.
  await require('./overlap-check.cjs').sweepChatFit({ js, win, delay, assert });
  win.setContentSize(1440, 900); await delay(400);
  liveFinish('s1');
  state.designMode = [];
  await js("document.querySelectorAll('.design-reading-filler').forEach(n => n.remove()); 1");
  await js("import('/static/js/chatContent.js').then(m => { m.closeArtifact(); return 1; })");
  await noErrorToasts('design-pane');
  // The site it made, full page in Library: a desktop and mobile pair in their own rows.
  await navigate('library', { section: 'designs', designId: PID });
  assert.ok(await js(`${C} === window.__paneCanvas && ${C}.state().mode === 'select'`), 'Library reuses the live canvas and tool state');
  assert.ok(await js("!!document.querySelector('.lib-design .design-model-btn')?.offsetParent"), 'Library keeps its desktop model picker after moving the shared canvas');
  // Both boards are on the page. The canvas runs a board's frame only while the board is in view (designCanvas.js
  // setLive), and Library keeps the pane's zoom, so the mobile row can start below a shorter canvas: Fit brings both
  // into view, and then both run (2026-12-11: the Library's taller head moved that row out of view at this size).
  await waitFor(`document.querySelectorAll('.lib-design[data-design-id="${PID}"] .design-board').length === 2`);
  await js("[...document.querySelectorAll('.lib-design .design-toolbar button')].find(b => b.textContent === 'Fit').click(); true");
  await waitFor(`document.querySelectorAll('.lib-design[data-design-id="${PID}"] .design-board iframe').length === 2`);
  assert.deepEqual(await js("[...document.querySelectorAll('.design-section-label')].map(n => n.textContent)"), ['Website · Desktop', 'Website · Mobile']);
  assert.equal(await js("document.querySelector('.kc-libtab.is-active [role=tab]')?.textContent.trim()"), 'Launch site', "the design's tab takes the design's name");
  await delay(1500); await clean();
  await capture('design-website-pair');

  // -- Phones: Library's board list and the one-board pager, no sideways scroll, 44px targets.
  for (const [width, height] of [[390, 844], [430, 932]]) {
    win.setContentSize(width, height); await delay(400);
    await navigate('design', { designId: ID });
    try { await waitFor("document.querySelector('.design-page .design-canvas')?.dataset.view === 'list' && document.querySelectorAll('.design-page .design-list-card').length === 3"); }
    catch (error) { throw new Error(error.message + ' ' + JSON.stringify(await js("({ canvases: [...document.querySelectorAll('.design-canvas')].map(c => [c.dataset.view, c.closest('#artifact-pane-parking') ? 'parked pane' : c.closest('.design-page') ? 'library' : 'elsewhere']), cards: document.querySelectorAll('.design-list-card').length, hash: location.hash })"))); }
    assert.equal(await js("document.querySelector('#view-content').dataset.view"), 'library', 'the old Design route lands in Library on a phone too');
    assert.deepEqual(await js(`[...document.querySelectorAll('.design-page, .design-canvas, .design-list, .design-composer')].filter(e => e.scrollWidth > e.clientWidth + 2).map(e => e.className)`), [], `no sideways scroll at ${width}`);
    if (overflow) assert.deepEqual(await overflow(), [], `the page fits at ${width}`);
    // Rounded: a box at a fractional position can measure 43.99999px.
    const small = await js(`[...document.querySelectorAll('.design-toolbar .btn, .design-modes .btn, .design-composer .btn, .design-page-header .btn')].filter(b => b.offsetParent && Math.round(b.getBoundingClientRect().height) < 44).map(b => b.textContent)`);
    assert.deepEqual(small, [], `44px targets at ${width}`);
    assert.ok(await js("!!document.querySelector('.design-model-btn') && document.querySelector('.design-model-btn').offsetParent !== null"), 'the model picker is on the phone too');
    // 2026-12-07: at 600px and under the design covers the screen under floating pills (makesPane.js createMakesPhoneBar): close on the
    // left; comments, share and export and more on the right; the page's own back and options buttons give way to them.
    assert.ok(await js(`(() => {
      const page = document.querySelector('.design-page').getBoundingClientRect();
      const bar = document.querySelector('.design-page .makes-phone-bar').getBoundingClientRect();
      const buttons = [...document.querySelectorAll('.design-page .makes-phone-bar button')].filter(n => n.getClientRects().length);
      const labels = buttons.map(n => n.getAttribute('aria-label'));
      const model = document.querySelector('.design-page .design-model-btn').getBoundingClientRect();
      const old = [...document.querySelectorAll('.design-page-header > button')].filter(n => n.getClientRects().length);
      return Math.round(page.width) === innerWidth && Math.round(page.bottom) === innerHeight && !old.length
        && labels[0] === 'Close' && ['Comments', 'Share and export', 'More'].every(l => labels.some(x => x.startsWith(l)))
        && buttons.every(n => { const r = n.getBoundingClientRect(); return Math.round(r.width) >= 44 && Math.round(r.height) >= 44 && r.right <= innerWidth + 1; })
        && model.top >= bar.bottom - 1;
    })()`), `a design from Library covers the phone under its pills, with the model picker below them at ${width}`);
    // The phone sidebar's menu button (mobileSidebar.js) stays off a full-screen design: Close is the way back.
    await waitFor("document.querySelector('.ms-menu-btn').hidden");
    await noErrorToasts(`phone ${width}`);
    await capture(`design-phone-${width}`);
    // More lists every tab but Home and Chats; Design is not one of them any more.
    await js("import('/static/js/mobileTabSheet.js').then(m => { m.openMoreSheet(document.body); return 1; })");
    await waitFor("document.querySelectorAll('.ms-tab-tile').length > 0");
    const tiles = await js("[...document.querySelectorAll('.ms-tab-tile')].map(t => t.textContent.trim())");
    assert.ok(tiles.includes('Library') && !tiles.includes('Design'), 'More has Library and no Design: ' + tiles.join(', '));
    await js("import('/static/js/mobileTabSheet.js').then(m => { m.closeMoreSheet(); return 1; })");
    await delay(300);
    await js("document.querySelectorAll('.design-list-card')[0].click()");
    await waitFor("!!document.querySelector('.design-focus iframe')");
    await waitFor("document.querySelector('.ms-menu-btn').hidden");
    const pagerBelowHeader = () => js(`(() => {
      const header = document.querySelector('.design-page-header').getBoundingClientRect();
      const model = document.querySelector('.design-page .design-model-btn');
      const r = model.getBoundingClientRect();
      return model.offsetParent !== null && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.design-model-btn') === model
        && [...document.querySelectorAll('.design-focus-bar button')].filter(n => n.getClientRects().length).every(n => n.getBoundingClientRect().top >= header.bottom - 0.5);
    })()`);
    assert.ok(await pagerBelowHeader(), `the model stays exposed and pager controls start below the phone header at ${width}`);
    assert.ok(await js(`(() => {
      const title = document.querySelector('.design-focus-bar strong').getBoundingClientRect();
      const close = document.querySelector('.design-focus-bar [aria-label="Close focus"]').getBoundingClientRect();
      return Math.abs(close.top - title.top) <= 1 && Math.round(close.width) === 46 && Math.round(close.height) === 46
        && [...document.querySelectorAll('.design-focus-controls button')].filter(n => n.getClientRects().length).every(n => n.getBoundingClientRect().top >= title.bottom);
    })()`), `Previous/Next and width controls sit below the pager title at ${width}`);
    // Parking keeps the open board; returning must also keep it below the header.
    await navigate('library', { section: 'documents' });
    await navigate('library', { section: 'designs', designId: ID });
    await waitFor("!!document.querySelector('.design-focus iframe')");
    assert.ok(await pagerBelowHeader(), `the retained shared pager stays below the header at ${width}`);
    await js("(() => { const s = document.querySelector('.design-focus-stage'); const r = s.getBoundingClientRect(); const at = (t, x) => s.dispatchEvent(new PointerEvent(t, { clientX: x, clientY: r.top + 200, isPrimary: true, bubbles: true })); at('pointerdown', r.right - 30); at('pointerup', r.left + 30); })()");
    await waitFor("/2 \\/ 3/.test(document.querySelector('.design-focus-bar strong').textContent)");
    await capture(`design-phone-pager-${width}`);
    await js("document.querySelector('.design-focus-bar [aria-label=\"Close focus\"]').click()");
    await waitFor("!document.querySelector('.design-focus iframe') && document.querySelector('.ms-menu-btn').hidden");
    // A draft keeps the composer clear of the bottom edge.
    await js("(() => { const i = document.querySelector('.design-composer-input'); i.value = 'warmer'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    // The draft grows the composer (is-active); its geometry settles a frame or two later.
    await waitFor("Math.abs(document.querySelector('.design-composer').getBoundingClientRect().bottom - (innerHeight - 12)) <= 1");
    assert.ok(true, 'Draft composer clears the bottom edge by 12px');
    await js("(() => { const i = document.querySelector('.design-composer-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await waitFor("document.querySelector('.ms-menu-btn').hidden");
    await navigate('chat', { sessionId: 's1', mobileConversation: true });
    await js(`import('/static/js/chatContent.js').then(m => m.openDesignTab('s1', '${PID}'))`);
    await waitFor("!!document.querySelector('.makes-pane .design-model-btn')?.offsetParent && !document.querySelector('.makes-pane .design-model-btn').disabled");
    assert.ok(await js(`${C} === window.__paneCanvas`), `phone chat reuses Library's live canvas at ${width}`);
    // Measure the settled pane (2026-12-02). Below 1100px the Makes pane enters on the sheet spring (makes-enter in
    // makes-pane.css: from translateX(24px)), and the chat behind it reveals (ms-chat-reveal). getBoundingClientRect
    // includes those transforms, so read in the first frames the Close button's right edge sits past the window and a
    // 44px button can read 43.99998px. That, not a small control, is what failed --design-only at 390 and 430; at rest
    // every header control is 44px or more and inside the window. The full run never saw it because part 2 still has
    // prefers-reduced-motion emulated from the website checks, which cuts every animation to 0.01ms (style.css).
    const settling = "(() => { const pane = document.querySelector('.makes-pane'); return document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity && a.effect?.target?.nodeType === 1 && (pane.contains(a.effect.target) || a.effect.target.contains(pane))); })()";
    await waitFor(`${settling}.length === 0`, 4000);
    assert.deepEqual(await js(`${settling}.map(a => a.animationName || a.transitionProperty || 'a script animation')`), [], `the Makes pane is measured once it has settled at ${width}`);
    // 2026-12-07: the pane covers the phone under floating pills instead of its header (makes-pane.css "Phones: full screen").
    assert.ok(await js(`(() => {
      const pane = document.querySelector('.makes-pane'), r = pane.getBoundingClientRect();
      const bar = pane.querySelector('.makes-phone-bar').getBoundingClientRect();
      const buttons = [...pane.querySelectorAll('.makes-phone-bar button')].filter(n => n.getClientRects().length);
      const model = pane.querySelector('.design-model-btn'), m = model.getBoundingClientRect();
      return r.width <= innerWidth && Math.round(r.bottom) === innerHeight && buttons.length >= 4 && buttons.every(n => { const b = n.getBoundingClientRect();
        return Math.round(b.width) >= 44 && Math.round(b.height) >= 44 && b.right <= innerWidth + 1;
      }) && getComputedStyle(pane.querySelector('.artifact-tab-panel:not([hidden]) .makes-head')).display === 'none'
        && m.top >= bar.bottom - 1 && document.elementFromPoint(m.left + m.width / 2, m.top + m.height / 2)?.closest('.design-model-btn') === model;
    })()`), `a design in the Makes pane covers the phone under its pills, with 44px targets and an accessible model picker at ${width}`);
    // A tap focuses the button first (a script's click() does not), and the sheet gives focus back to what had it.
    await js("(() => { const b = document.querySelector('.makes-pane .design-model-btn'); b.focus(); b.click(); })()");
    // Phone menus move into the board's modal sheet, outside the chat pane.
    // Follow the trigger's ownership link and check the visible provider tabs
    // as well as the original connection choices and model radio rows.
    await waitFor(`(() => {
      const trigger = document.querySelector('.makes-pane .design-model-btn');
      const sheet = document.getElementById(trigger.getAttribute('aria-controls'));
      return trigger.getAttribute('aria-expanded') === 'true' && sheet?.matches('.ms-model-sheet[open]')
        && sheet.querySelectorAll('.model-connection-item').length >= 2
        && [...sheet.querySelectorAll('.ms-provider-tabs [role="tab"]')].filter(n => n.getClientRects().length).length >= 2
        && !!sheet.querySelector('.ms-provider-tabs [aria-selected="true"]')
        && !!sheet.querySelector('.model-catalog-item[role="radio"]')?.offsetParent;
    })()`);
    await capture(`design-chat-phone-${width}`);
    await js("document.querySelector('.ms-model-sheet .ms-sheet-header [aria-label=\"Close\"]').click()");
    try { await waitFor("!document.querySelector('.ms-model-sheet') && document.querySelector('.makes-pane .design-model-btn').getAttribute('aria-expanded') === 'false' && document.querySelectorAll('.makes-pane .model-connection-item').length >= 2 && document.activeElement === document.querySelector('.makes-pane .design-model-btn')"); }
    catch (error) { throw new Error(error.message + ' ' + JSON.stringify(await js("({ sheet: !!document.querySelector('.ms-model-sheet'), expanded: document.querySelector('.makes-pane .design-model-btn')?.getAttribute('aria-expanded'), items: document.querySelectorAll('.makes-pane .model-connection-item').length, active: String(document.activeElement?.className).slice(0, 60), panes: document.querySelectorAll('.makes-pane').length })"))); }
    await js("document.querySelector('.makes-pane .makes-phone-close').click()");
    await waitFor("!document.querySelector('.chat-layout .makes-pane')");
    // Closing hides the pane and keeps its makes (the Design pane was disposed); close them too so the next width starts clean.
    await js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  }
  win.setContentSize(1440, 900); await delay(300);
  await navigate('library', { section: 'documents' });
  await looks({ js, waitFor, delay, navigate, win, capture, overflow });
  await documents({ js, waitFor, delay, navigate, win, capture, overflow });
}

// A document board (Creative Output Quality Phase 2): Pages shows the printed pages; Export offers the
// editable PowerPoint, exact picture slides, Word and the design-fonts choice; on desktop and a phone.
async function documents({ js, waitFor, delay, navigate, win, capture, overflow }) {
  const openExport = async () => {
    await js("[...document.querySelectorAll('.design-export-btn')].find(b => b.textContent === 'Export' && b.offsetParent).click()");
    await waitFor("!!document.querySelector('.design-export-menu')");
  };
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    win.setContentSize(width, height); await delay(300);
    await navigate('design', { designId: DID });
    await waitFor("[...document.querySelectorAll('.design-export-btn')].some(b => b.textContent === 'Export' && b.offsetParent)");
    // The Library page slides in (rd-push-in); measure once it has landed.
    await waitFor("(document.querySelector('.design-page')?.getAnimations({ subtree: true }) || []).every(a => a.playState !== 'running')");
    await openExport();
    const items = await js("[...document.querySelectorAll('.design-export-menu .design-menu-item')].map(b => [b.dataset.export || 'pages', b.textContent, b.disabled])");
    assert.deepEqual(items.map(i => i[0]), ['pages', 'html', 'png', 'pdf', 'pptx', 'pptx-pictures', 'docx'], `every export at ${width}`);
    assert.ok(items.some(i => i[1] === 'PowerPoint (editable)') && items.some(i => i[1] === 'Word (document boards)') && items[0][1] === 'See printed pages',
      'the export names say what they make');
    assert.ok(items.every(i => !i[2]), `with the desktop app every export is offered at ${width}`);
    assert.ok(await js("!!document.querySelector('.design-export-menu .design-menu-check input[type=checkbox]')"), 'Keep design fonts is offered');
    if (overflow) assert.deepEqual(await overflow(), [], `no sideways scroll with the export menu open at ${width}`);
    await capture(`design-export-menu-${width}`);
    await js("document.querySelector('.design-see-pages').click()");
    await waitFor("document.querySelectorAll('.design-pages .design-print-page img').length === 3");
    assert.deepEqual(await js("[...document.querySelectorAll('.design-print-page figcaption')].map(f => f.textContent)"),
      ['Page 1 of 3', 'Page 2 of 3', 'Page 3 of 3'], `the printed pages are listed at ${width}`);
    assert.ok(await js("[...document.querySelectorAll('.design-print-page img')].every(i => i.src.includes('/boards/guide/pages/') && i.alt.startsWith('Page '))"), 'each page is an image with alt text');
    assert.ok(await js("document.activeElement?.textContent === 'Close'"), 'focus moves into the pages view');
    if (overflow) assert.deepEqual(await overflow(), [], `no sideways scroll on the pages view at ${width}`);
    await capture(`design-pages-${width}`);
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("!document.querySelector('.design-pages') && document.activeElement?.textContent === 'Export'");
  }
  win.setContentSize(1440, 900); await delay(300);
}

// Tool Store > Design systems: the looks with their previews, Use as default, on desktop and a phone.
async function looks({ js, waitFor, delay, navigate, win, capture, overflow }) {
  for (const width of [1440, 1240, 390, 320]) {
    win.setContentSize(width, width <= 390 ? 844 : 900); await delay(300);
    state.previews = 0;
    await navigate('tool-store');
    await waitFor("!![...document.querySelectorAll('.tool-store-filters button')].find(b => b.textContent === 'Design systems')");
    await js("[...document.querySelectorAll('.tool-store-filters button')].find(b => b.textContent === 'Design systems').click()");
    await waitFor("document.querySelectorAll('.design-look-card').length === 3");
    assert.ok(await js("[...document.querySelectorAll('.tool-store-heading')].some(h => h.textContent === 'Looks · 3') && [...document.querySelectorAll('.tool-store-heading')].some(h => h.textContent === 'Saved systems · 1')"),
      `looks and saved systems are listed apart at ${width}`);
    await waitFor("[...document.querySelectorAll('.design-look-frame')].every(f => f.getAttribute('sandbox') === '' && f.src.includes('/api/design-looks/'))");
    assert.ok(await js("document.querySelector('.design-look-card').textContent.includes('Kairos brand') && [...document.querySelectorAll('.design-look-card')].some(c => c.textContent.includes('Bebas Neue + Barlow Condensed'))"),
      `each look shows its mood and type at ${width}`);
    assert.ok(await js("[...document.querySelectorAll('.design-look-preview')].every(p => p.getBoundingClientRect().right <= innerWidth + 0.5)"), `previews fit the window at ${width}`);
    // The boards rescale in a ResizeObserver callback, a frame after the window changes size.
    await waitFor("[...document.querySelectorAll('.design-look-frame')].every(f => Math.abs(f.getBoundingClientRect().width - f.closest('.design-look-preview').getBoundingClientRect().width) <= 1)");
    assert.ok(await js(`([...document.querySelectorAll('.design-look-card')].every(card => {
      const bounds = card.getBoundingClientRect();
      return [...card.querySelectorAll('*')].every(element => {
        const rect = element.getBoundingClientRect();
        return !rect.width || !rect.height || (rect.left >= bounds.left - 0.5 && rect.right <= bounds.right + 0.5
          && rect.top >= bounds.top - 0.5 && rect.bottom <= bounds.bottom + 0.5);
      });
    }))`), `look cards keep their contents inside at ${width}`);
    assert.ok(await js("[...document.querySelectorAll('.design-look-frame')].every(f => Math.abs(f.getBoundingClientRect().width - f.closest('.design-look-preview').getBoundingClientRect().width) <= 1)"),
      `the whole preview board shows at ${width}`);
    if (overflow) assert.deepEqual(await overflow(), [], `no sideways scroll on Design systems at ${width}`);
    if (width === 1440) {
      const before = state.posts.length;
      await js("[...document.querySelectorAll('.design-look-card')].find(c => c.textContent.includes('Sport')).querySelector('button').click()");
      await waitFor("[...document.querySelectorAll('.design-look-card')].find(c => c.textContent.includes('Sport'))?.classList.contains('is-default')");
      assert.ok(state.posts.slice(before).some(p => p.path === '/api/design-systems/default/look' && p.body.id === 'sport'), 'Use as default saves the look');
      assert.ok(await js("[...document.querySelectorAll('.design-look-card')].find(c => c.textContent.includes('Sport')).querySelector('[aria-pressed=\"true\"]')?.textContent === 'Stop using as default'"),
        'the default look says so and can be undone');
    }
    if (width !== 1440 && width !== 390) {
      await capture(`design-looks-${width}`);
      continue;
    }
    // New style from references: a draft from a file, its editor, a font change, then Save.
    const posts = state.posts.length;
    await js(`(() => { const input = document.querySelector('.design-style-new input[type=file]');
      const canvas = document.createElement('canvas'); canvas.width = 8; canvas.height = 8;
      const bytes = atob(canvas.toDataURL('image/png').split(',')[1]); const data = new Uint8Array([...bytes].map(c => c.charCodeAt(0)));
      const list = new DataTransfer(); list.items.add(new File([data], 'menu.png', { type: 'image/png' })); input.files = list.files;
      document.querySelector('.design-style-new input[aria-label="Style name"]').value = 'Bakery menus';
      [...document.querySelectorAll('.design-style-new button')].find(b => b.textContent === 'Make a draft').click(); })()`);
    await waitFor("!document.querySelector('.design-style-draft').hidden && document.querySelectorAll('.design-style-draft input[type=color]').length === 7");
    assert.ok(state.posts.slice(posts).some(p => p.path === '/api/design-systems/drafts' && p.body.size > 0), `the references are uploaded at ${width}`);
    assert.ok(await js("document.querySelector('.design-style-draft').textContent.includes('reads on bg') && document.querySelector('.design-style-draft iframe').src.includes('/api/design-looks/draft-0123456789ab/preview?rt=tok')"),
      `the draft shows what changed and its private preview at ${width}`);
    assert.ok(await js("document.querySelector('.design-style-draft select[aria-label=\"Headline font\"]').value === 'fraunces'"), 'the matched font is selected');
    if (overflow) assert.deepEqual(await overflow(), [], `no sideways scroll with the style draft open at ${width}`);
    await js("document.querySelector('.design-style-new').scrollIntoView({ block: 'start' })"); await delay(200);
    await capture(`design-style-draft-${width}`);
    await js("(() => { const s = document.querySelector('.design-style-draft select[aria-label=\"Headline font\"]'); s.value = 'lora'; [...document.querySelectorAll('.design-style-draft button')].find(b => b.textContent === 'Save style').click(); })()");
    // Saving re-renders Design systems, which closes the draft editor.
    await waitFor("document.querySelector('.design-style-draft')?.hidden === true");
    assert.ok(state.posts.slice(posts).some(p => p.path === '/api/design-systems/drafts/draft-0123456789ab' && p.body.fonts?.display === 'lora'), `the edit is sent at ${width}`);
    assert.ok(state.posts.slice(posts).some(p => p.path === '/api/design-systems/drafts/draft-0123456789ab/save'), `Save style saves the draft at ${width}`);
    state.draftFont = null;
    await capture(`design-looks-${width}`);
  }
  state.defaultLook = null;
  win.setContentSize(1440, 900); await delay(300);
}

// -- The Makes pane (2026-11-25, Makes unit A): one pane for a chat's designs and files -----------------------------------------------
// Run by scripts/ui-smoke.cjs --makes-only (and in the full run). Each case runs in Night and Parchment, at the desktop width and at 1100px,
// and holds the renderer to no console error and no ResizeObserver loop. The file-only cases are in artifact-pane-checks.cjs (makes).
async function makes({ js, waitFor, delay, navigate, win, capture, base, errors, overflow }) {
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(250); };
  const pane = '.makes-pane', active = `${pane} .artifact-tab-panel:not([hidden])`;
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const escape = () => js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  const names = () => js(`[...document.querySelectorAll('.makes-picker-menu .makes-pick strong')].map(n => n.textContent)`);
  const count = () => js(`Number(document.querySelector('${pane}')?.dataset.count || 0)`);
  // Pick a make from the picker by its name.
  const pick = async name => {
    await click(`${pane} .makes-picker-btn`);
    try { await waitFor(`!!document.querySelector('.makes-picker-menu .makes-row')`); }
    catch (error) { throw new Error(error.message + ' ' + JSON.stringify(await js("({ menu: !!document.querySelector('.makes-picker-menu'), html: document.querySelector('.makes-picker-menu')?.innerText.slice(0, 120), inert: !!document.querySelector('.makes-picker-menu')?.closest('[inert]'), expanded: document.querySelector('.makes-picker-btn')?.getAttribute('aria-expanded'), fs: document.querySelector('.makes-pane')?.className })"))); }
    await js(`[...document.querySelectorAll('.makes-picker-menu .makes-pick')].find(b => b.querySelector('strong').textContent === ${JSON.stringify(name)}).click()`);
    await waitFor(`!document.querySelector('.makes-picker-menu')`);
  };
  const reload = async () => {
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
  };
  const open = (kind, name) => kind === 'design'
    ? js(`import('/static/js/chatContent.js').then(m => m.openDesignTab('s1', ${JSON.stringify(SID)}, null))`)
    : js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/generated-files/012345abcdef_${name}', '${name}', null))`);
  const close = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  const label = () => js(`document.querySelector('${active} .makes-step-label')?.textContent || ''`);
  const disabled = sel => js(`document.querySelector('${active} ${sel}').disabled`);
  designs[SID].hidden = false;
  try {
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      for (const [width, height] of [[1440, 900], [1100, 800]]) {
        const where = `${look} ${width}`;
        const failures = errors.length;
        win.setContentSize(width, height); await delay(350);
        await navigate('chat', { sessionId: 's1' });
        await waitFor("!!document.querySelector('.chat-layout')");
        await close(); await delay(150);

        // makes-pane-single: a design, then a file; one pane, and the old Design pane is gone.
        await open('design');
        await waitFor(`!!document.querySelector('${active} .design-board')`);
        await open('file', 'project-brief.md');
        await waitFor(`!!document.querySelector('${active} .artifact-document')`);
        assert.equal(await js(`document.querySelectorAll('${pane}').length`), 1, `one Makes pane (${where})`);
        assert.equal(await js("document.querySelectorAll('.chat-design-pane').length"), 0, `no Design pane (${where})`);
        assert.equal(await count(), 2, `two makes open (${where})`);
        assert.equal(await js(`document.querySelectorAll('.makes-controls').length`), 1, `one set of header controls (${where})`);
        await capture(`makes-file-${look}-${width}`);

        // makes-picker-switch: three switches; the canvas keeps the same root element and its live board frames.
        await pick('Pricing page');
        await waitFor(`!!document.querySelector('${active} .design-board')`);
        await js(`window.__makesRoot = document.querySelector('${pane} .design-canvas')`);
        await capture(`makes-design-${look}-${width}`);
        for (const name of ['project-brief.md', 'Pricing page', 'project-brief.md']) {
          await pick(name);
          await delay(100);
          assert.ok(await js(`document.querySelector('${pane} .design-canvas') === window.__makesRoot`), `the canvas root is the same element after switching to ${name} (${where})`);
          assert.equal(await js(`document.querySelector('${active} h2').textContent`), name, `${name} is showing (${where})`);
        }
        await pick('Pricing page');
        assert.equal(await js(`document.querySelectorAll('${pane} .design-canvas').length`), 1, `still one canvas (${where})`);
        // The picker lists this chat's makes, marks the one showing, and Escape closes it and returns focus.
        await click(`${pane} .makes-picker-btn`); await waitFor("!!document.querySelector('.makes-picker-menu .makes-row')");
        assert.ok((await names()).includes('Pricing page') && (await names()).includes('project-brief.md'), `the picker lists the design and the file (${where})`);
        assert.equal(await js("document.querySelector('.makes-picker-menu .custom-select-heading').textContent"), 'This chat');
        assert.equal(await js("document.querySelector('.makes-picker-menu .makes-row.is-active strong').textContent"), 'Pricing page', `the make showing is marked (${where})`);
        await capture(`makes-picker-${look}-${width}`);
        await escape(); await waitFor("!document.querySelector('.makes-picker-menu')");
        assert.ok(await js(`document.activeElement === document.querySelector('${pane} .makes-picker-btn')`), `Escape returns focus to the picker button (${where})`);

        // makes-code-toggle: Code shows the picked board's HTML; Preview brings the canvas back untouched.
        assert.equal(await js(`document.querySelector('${active} .makes-switch').hidden`), false, `the switch shows for a design (${where})`);
        await click(`${active} [aria-label="Code"]`);
        await waitFor(`!!document.querySelector('${active} .makes-design-code .artifact-source')`);
        assert.ok(await js(`document.querySelector('${active} .makes-design-code').textContent.includes('Pricing that fits')`), `the board's HTML is visible as Code (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-design-code').getBoundingClientRect().height > 100`), true, `the source is on screen (${where})`);
        await capture(`makes-code-${look}-${width}`);
        await click(`${active} [aria-label="Preview"]`);
        await waitFor(`document.querySelector('${active} .makes-design-code').hidden`);
        assert.ok(await js(`document.querySelector('${pane} .design-canvas') === window.__makesRoot && !document.querySelector('${pane} .design-canvas').inert`), `Preview returns to the same canvas (${where})`);

        // makes-stepper: v1..v3. The label, the ends disabled, and a read-only preview of an older version.
        await waitFor(`document.querySelector('${active} .makes-stepper')?.hidden === false`);
        assert.equal(await label(), 'v3 of 3', `the stepper starts on the latest (${where})`);
        assert.equal(await disabled('.makes-step-next'), true, `no newer than the latest (${where})`);
        assert.equal(await disabled('.makes-step-prev'), false);
        await click(`${active} .makes-step-prev`);
        await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v2 of 3'`);
        assert.ok(await js(`document.querySelector('${active} .design-banner').textContent.includes('Previewing version 2')`), `an older version shows the read-only banner (${where})`);
        await click(`${active} .makes-step-prev`);
        await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v1 of 3'`);
        assert.equal(await disabled('.makes-step-prev'), true, `no older than the first (${where})`);
        assert.equal(await disabled('.makes-step-next'), false);
        await capture(`makes-stepper-${look}-${width}`);
        await click(`${active} [aria-label="Code"]`);
        await waitFor(`document.querySelector('${active} .makes-design-code .artifact-source')?.textContent.includes('version 1')`);
        assert.ok(await js(`document.querySelector('${active} .makes-design-code').dataset.board === 'home'`), `Code shows the picked board, at the version on show (${where})`);
        await click(`${active} [aria-label="Preview"]`);
        await click(`${active} .makes-step-next`); await click(`${active} .makes-step-next`);
        await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v3 of 3'`);
        assert.equal(await js(`document.querySelector('${active} .design-banner').hidden`), true, `the latest version is not a preview (${where})`);
        // Quick clicks while a version is still loading each take a step, and a late load never overrides a later step.
        designs[SID].versionDelay = 400;
        try {
          await js(`(() => { const b = document.querySelector('${active} .makes-step-prev'); b.click(); b.click(); return true; })()`);
          await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v1 of 3'`);
          await js(`(() => { const b = document.querySelector('${active} .makes-step-next'); b.click(); b.click(); return true; })()`);
          await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v3 of 3'`);
          await delay(600);  // past the v2 load the first click started: it must not bring v2 back
          assert.equal(await label(), 'v3 of 3', `two quick Newer clicks reach the latest and stay there (${where})`);
          assert.equal(await js(`document.querySelector('${active} .design-banner').hidden`), true, `no stale preview banner (${where})`);
        } finally { delete designs[SID].versionDelay; }

        // makes-fullscreen: a true overlay over the window; Escape leaves it and focus returns.
        await js(`(() => { const b = document.querySelector('${active} .makes-fullscreen-btn'); b.focus(); b.click(); })()`);  // a real press focuses the button first
        await waitFor(`document.querySelector('${pane}').classList.contains('makes-fullscreen') && document.querySelector('${pane}').getAnimations().every(a => a.playState !== 'running')`);
        const box = await js(`(() => { const r = document.querySelector('${pane}').getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), b: Math.round(r.bottom), w: innerWidth, h: innerHeight, parent: document.querySelector('${pane}').parentElement.tagName }; })()`);
        assert.ok(box.l === 0 && box.r === box.w && box.b === box.h && box.parent === 'BODY', `full screen covers the window: ${JSON.stringify(box)} (${where})`);
        assert.ok(await js(`!!document.querySelector('${pane} .design-board')`), `the canvas is still in the full screen pane (${where})`);
        await capture(`makes-fullscreen-${look}-${width}`);
        // A modal: a dialog, and the page behind it cannot be reached.
        assert.equal(await js(`document.querySelector('${pane}').getAttribute('role') + ':' + document.querySelector('${pane}').getAttribute('aria-modal')`), 'dialog:true', `full screen is a modal dialog (${where})`);
        assert.ok(await js("!!document.querySelector('#chat-input').closest('[inert]')"), `the chat composer is inert behind full screen (${where})`);
        // Picking another make keeps you in full screen and keeps focus inside the pane.
        await pick('project-brief.md');
        await waitFor(`!!document.querySelector('${active} .artifact-document')`);
        assert.ok(await js(`document.querySelector('${pane}').classList.contains('makes-fullscreen') && document.querySelector('${pane}').parentElement.tagName === 'BODY' && document.querySelector('${pane}').contains(document.activeElement)`), `switching makes keeps full screen and focus (${where})`);
        await pick('Pricing page');
        await waitFor(`!!document.querySelector('${active} .design-board')`);
        assert.ok(await js(`document.querySelector('${pane}').classList.contains('makes-fullscreen') && document.querySelector('${pane} .design-canvas') === window.__makesRoot`), `still full screen on the same canvas (${where})`);
        await escape();
        await waitFor(`!document.querySelector('${pane}').classList.contains('makes-fullscreen')`);
        assert.ok(await js("!document.querySelector('#chat-input').closest('[inert]')"), `the page is live again after full screen (${where})`);
        assert.ok(await js(`document.activeElement === document.querySelector('${pane} .makes-fullscreen-btn')`), `focus returns to the Full screen button (${where})`);
        assert.ok(await js(`document.querySelector('${pane}').parentElement.tagName !== 'BODY' && document.querySelector('${pane} .design-canvas') === window.__makesRoot`), `the pane is back in the chat and the canvas is the same (${where})`);

        // Export from the header: the whole menu is inside the window and its first item can be clicked (it used to open clipped off the top).
        await click(`${active} .makes-export`);
        await waitFor("!!document.querySelector('.design-export-menu .design-menu-item')");
        const menuBox = await js(`(() => { const m = document.querySelector('.design-export-menu'), i = m.querySelector('.design-menu-item'), r = m.getBoundingClientRect(), b = i.getBoundingClientRect();
          const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return { inside: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, hit: hit?.closest('.design-menu-item') === i }; })()`);
        assert.ok(menuBox.inside && menuBox.hit, `the header Export menu sits inside the window and is clickable: ${JSON.stringify(menuBox)} (${where})`);
        await capture(`makes-export-${look}-${width}`);
        await js("document.querySelector('.design-export-menu').remove()");

        // The canvas toolbar is one row at the pane's width, with the rest in a More menu.
        const rowTops = await js(`[...document.querySelectorAll('${active} .design-toolbar .btn')].filter(b => b.getClientRects().length).map(b => Math.round(b.getBoundingClientRect().top))`);
        assert.ok(rowTops.length >= 5 && Math.max(...rowTops) - Math.min(...rowTops) < 6, `the design toolbar is one row: ${JSON.stringify(rowTops)} (${where})`);
        await click(`${active} .design-more-btn`);
        await waitFor("!!document.querySelector('.design-more-menu')");
        assert.deepEqual(await js("[...document.querySelectorAll('.design-more-menu .design-menu-item')].map(b => b.textContent.replace(/ \\(\\d+\\)$/, ''))"), ['Add board', 'Fit all boards', 'Focus', 'Tokens', 'Versions', 'Comments'], `More holds the rest (${where})`);
        await js("[...document.querySelectorAll('.design-more-menu .design-menu-item')].find(b => b.textContent === 'Versions').click()");
        await waitFor(`!document.querySelector('${active} .design-panel').hidden`);
        await js(`document.querySelector('${active} .design-canvas').designCanvas.togglePanel('versions')`);

        // H1: Open in Library takes the shared canvas; coming back, the pane takes it again, with its callbacks.
        await click(`${active} .makes-open-library`);
        await waitFor(`!!document.querySelector('.lib-design[data-design-id="${SID}"] .design-board')`);
        await navigate('chat', { sessionId: 's1' });
        if (width <= 1100) await click(".chat-pane-icon[aria-label^='Makes']");
        await waitFor(`!!document.querySelector('${active} .design-canvas .design-board')`);
        assert.equal(await js(`document.querySelector('${pane} .design-canvas') === window.__makesRoot`), true, `the pane has its canvas back after Library (${where})`);
        await js(`(() => { const c = document.querySelector('${active} .design-canvas').designCanvas; c.setMode('select'); c.zoomToBoard('home'); })()`);
        await waitFor(`!!document.querySelector('${active} .design-board[data-slug="home"] iframe')`);
        const frame = () => win.webContents.mainFrame.framesInSubtree.filter(f => f !== win.webContents.mainFrame && f.url.includes(`/designs/${SID}/boards/home/render`)).at(-1);
        for (let i = 0; i < 60 && !(await frame()?.executeJavaScript(BOARD_MODE_PROBE).catch(() => null)); i++) await delay(50);
        await frame().executeJavaScript(`(() => { const t = document.querySelector('h1'), r = t.getBoundingClientRect(); t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + r.height / 2, view: window })); return 1; })()`);
        await waitFor("!!document.querySelector('.chat-reference-chip')");
        await js("document.querySelectorAll('.chat-reference-chip button').forEach(b => b.click()); document.querySelector('.makes-pane .design-canvas').designCanvas.setMode('pan')");
        await waitFor("!document.querySelector('.chat-reference-chip')");

        // The toolbar button follows deletes and links by event, and the first make opened is counted at once.
        // (In the full run the Design checks left other designs linked to this chat: hide them all for this one.)
        const hiddenBefore = Object.entries(designs).map(([id, d]) => [id, d.hidden]);
        for (const d of Object.values(designs)) d.hidden = true;
        await js(`document.dispatchEvent(new CustomEvent('kairos:design-changed', { detail: { designId: '${SID}', sessionId: null, listChanged: true, quiet: true } }))`);
        await close();
        await waitFor("!document.querySelector('.chat-pane-icon[aria-label^=\"Makes\"]').classList.contains('has-makes')");
        await open('file', 'project-brief.md');
        await waitFor("document.querySelector('.chat-pane-icon[aria-label^=\"Makes\"]').title === 'Makes (1 open)'");
        for (const [id, hidden] of hiddenBefore) designs[id].hidden = hidden;
        designs[SID].hidden = false;
        await close();
        await open('design');
        await waitFor(`!!document.querySelector('${active} .design-board')`);
        await open('file', 'project-brief.md'); await delay(600);
        await pick('Pricing page');
        await waitFor(`!!document.querySelector('${active} .design-board')`);

        // makes-restore: the same make is active after a restart, and Maximize is kept (it is the split's: not below 1100px).
        if (width > 1100) { await click(`${active} .artifact-maximize`); await waitFor("document.querySelector('.chat-layout').classList.contains('pane-maximized')"); }
        const activeName = await js(`document.querySelector('${active} h2').textContent`);
        await delay(150);
        await reload();
        await navigate('chat', { sessionId: 's1' });
        if (width <= 1100) await click(".chat-pane-icon[aria-label^='Makes']");
        await waitFor(`!!document.querySelector('${active} .design-board')`);
        assert.equal(await js(`document.querySelector('${active} h2').textContent`), activeName, `the same make is active after a restart (${where})`);
        assert.equal(await js("document.querySelector('.chat-layout').classList.contains('pane-maximized')"), width > 1100, `Maximize is kept (${where})`);
        assert.equal(await count(), 2, `both makes come back (${where})`);
        if (width > 1100) await click(`${active} .artifact-maximize`);
        // A design stacks beside the Computer pane (as the Design pane did) and its auto-open never closes it.
        if (width > 1100) {
          await close();
          await js("import('/static/js/chatComputerPane.js').then(m => m.openChatComputer('s1', { closed_at: 1, title: 'Saved computer' }))");
          await waitFor("!!document.querySelector('.chat-computer-pane')");
          await js(`import('/static/js/chatContent.js').then(m => m.openDesignTab('s1', ${JSON.stringify(SID)}, null, { quiet: true }))`);
          await waitFor(`!!document.querySelector('${pane} .design-board')`);
          assert.equal(await js("[...document.querySelectorAll('.chat-pane-stack > .chat-stacked-pane')].map(p => p.dataset.paneKind).sort().join()"), 'computer,design', `the design and the Computer pane are stacked (${where})`);
          await capture(`makes-with-computer-${look}-${width}`);
          // Closing the last pane under reduced motion: the chat column takes the room back at once, with the composer inside it.
          // 2026-12-01: style.css's reduced-motion rule gives every property a .01ms transition, and #chat-main's flex-grow went
          // 0 -> 1 from 0 while its basis jumped to 0%, so for that first frame the column was 0px wide and the composer 26px,
          // overflowing by its buttons (the "no sideways scroll" failure in ui-smoke part 2, which runs here under reduced motion).
          // Both panes close and the width is read in one task, so the transition is always at its start (it failed every time).
          const reducedBefore = await js("matchMedia('(prefers-reduced-motion: reduce)').matches");
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
          try {
            await delay(100);
            const closed = await js(`Promise.all([import('/static/js/chatComputerPane.js'), import('/static/js/chatContent.js')]).then(([computer, content]) => {
              computer.closeChatComputer(false); content.closeArtifact();
              // The one side panel settles in a microtask (chatSidePanel.js hostPane release), still before the frame is painted.
              return Promise.resolve().then(() => Promise.resolve()).then(() => {
              const m = document.querySelector('#chat-main').getBoundingClientRect(), l = document.querySelector('.chat-layout').getBoundingClientRect(), b = document.querySelector('.chat-input-bar');
              return { main: Math.round(m.width), gap: Math.round(l.right - m.right), bar: b.clientWidth, scroll: b.scrollWidth }; }); })`);
            assert.ok(closed.main >= 380 && Math.abs(closed.gap) <= 2 && closed.scroll <= closed.bar + 2,
              `closing the last pane under reduced motion gives the chat its width back in the same frame, composer inside: ${JSON.stringify(closed)} (${where})`);
          } finally {
            await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: reducedBefore ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] });
            await delay(100);
          }
        }

        if (overflow) assert.deepEqual(await overflow(), [], `no sideways scroll (${where})`);
        await close();
        assert.deepEqual(errors.slice(failures), [], `no console errors or ResizeObserver loop (${where})`);
        console.log(`PASS makes (design) ${where}`);
      }
    }
  } finally {
    designs[SID].hidden = true;
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
}

// Pictures of the pane with a design and with a file, in Night and Parchment, at the desktop width and on a phone. The "after" run adds
// Code, the picker, the stepper and full screen, which the pane before it did not have. The same script runs on both builds, so it only
// uses what both have (openDesignTab, openArtifact) for the common pictures.
async function makesShots({ js, waitFor, delay, navigate, win, capture, phase }) {
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(300); };
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const close = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  const openDesign = () => js(`import('/static/js/chatContent.js').then(m => m.openDesignTab('s1', ${JSON.stringify(SID)}, null))`);
  const openFile = () => js("import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/generated-files/012345abcdef_project-brief.md', 'project-brief.md', null))");
  // Only the build before the Makes pane has a separate Design pane to close (the "before" pictures).
  const closeDesignPane = () => phase === 'before' ? js("import('/static/js/chatDesignPane.js').then(m => m.closeChatDesign()).catch(() => {})") : null;
  designs[SID].hidden = false;
  try {
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
        win.setContentSize(width, height); await delay(400);
        await navigate('chat', { sessionId: 's1', ...(size === 'phone' ? { mobileConversation: true } : {}) });
        await waitFor("!!document.querySelector('.chat-layout')");
        await close(); await closeDesignPane(); await delay(200);
        await openDesign();
        await waitFor("!!document.querySelector('.design-board')");
        await delay(500);
        await capture(`${phase}-${look}-${size}-design`);
        if (phase === 'after' && size === 'desktop') {
          await click('.makes-pane .makes-picker-btn'); await waitFor("!!document.querySelector('.makes-picker-menu .makes-row')");
          await capture(`${phase}-${look}-${size}-picker-open`);
          await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
          await click('.makes-pane .makes-step-prev'); await waitFor("document.querySelector('.makes-step-label').textContent === 'v2 of 3'");
          await delay(500); await capture(`${phase}-${look}-${size}-stepper`);
          await click('.makes-pane .makes-step-next');
          await click('.makes-pane .makes-export'); await waitFor("!!document.querySelector('.design-export-menu .design-menu-item')");
          await capture(`${phase}-${look}-${size}-export-menu`);
          await js("document.querySelector('.design-export-menu').remove()");
          await click('.makes-pane .design-more-btn'); await waitFor("!!document.querySelector('.design-more-menu')");
          await capture(`${phase}-${look}-${size}-more-menu`);
          await js("document.querySelector('.design-more-menu').remove()");
          await click('.makes-pane [aria-label="Code"]'); await waitFor("!!document.querySelector('.makes-design-code .artifact-source')");
          await capture(`${phase}-${look}-${size}-design-code`);
          await click('.makes-pane [aria-label="Preview"]');
          await click('.makes-pane .makes-fullscreen-btn'); await waitFor("document.querySelector('.makes-pane').classList.contains('makes-fullscreen')");
          await delay(500); await capture(`${phase}-${look}-${size}-fullscreen`);
          await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
          await delay(300);
        }
        await openFile();
        await waitFor("!!document.querySelector('.artifact-document')");
        await delay(500);
        await capture(`${phase}-${look}-${size}-file`);
        if (phase === 'after') {
          await click('.makes-pane .artifact-tab-panel:not([hidden]) .makes-picker-btn'); await waitFor("!!document.querySelector('.makes-picker-menu .makes-row')");
          await capture(`${phase}-${look}-${size}-picker-file`);
          await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
          if (size === 'desktop') {
            await click('.makes-pane .makes-fullscreen-btn'); await waitFor("document.querySelector('.makes-pane').classList.contains('makes-fullscreen')");
            await delay(500); await capture(`${phase}-${look}-${size}-fullscreen-file`);
            await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
          }
        }
        await close(); await closeDesignPane();
      }
    }
  } finally {
    designs[SID].hidden = true;
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
}

// How many designs GET /api/designs?chat= lists for a chat here: the stand-in family answer carries it (ui-smoke.cjs).
const designCount = chat => Object.keys(designs).filter(id => !designs[id].hidden && designs[id].chat === chat).length;
module.exports = { serve, run, makes, makesShots, BOARD_MODE_PROBE, designCount };
