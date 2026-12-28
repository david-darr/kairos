// A connector product's mark (feat/connector-accounts, 2026-12-03), for the chat's connector chips, the + > Connectors
// popup and the Connectors page. What it draws, in order:
//   1. the MCP server's own icon, when its server info sent one (a checked data: image, core/mcp_client.py) — in an <img>,
//      where an SVG cannot run anything;
//   2. the product's Simple Icons brand icon (static/vendor/simple-icons/, CC0; connectorIcons.js) in its official colour,
//      or the theme's ink where that colour would not read on Night or on Parchment;
//   3. a logo bundled in the app: the single-colour marks in static/img/model-marks/ (LobeHub, MIT; see the NOTICE
//      there) for the products Simple Icons lacks (Microsoft), tinted with the product's colour;
//   4. a built-in glyph for a connector that is no brand (a folder for Local files);
//   5. otherwise the product's initial on its colour, or a neutral plug for a connector with no colour (appMark: the initial
//      on the theme's own ground).
// Nothing is loaded from another site. The product data comes from core/connector_products.py (mark, color, icon).
import { el } from './api.js';
import { connectorIcon, connectorIconKey } from './connectorIcons.js';

const BUNDLED = { microsoft: 'microsoft', 'microsoft-learn': 'microsoft', outlook: 'microsoft', onedrive: 'microsoft',
  hugging_face: 'huggingface', claude: 'claude', anthropic: 'claude', openai: 'openai', perplexity: 'perplexity',
  mistral: 'mistral', nvidia: 'nvidia', meta: 'meta' };
const PLUG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>';
// Built-in glyphs (drawn here, nothing fetched) for connectors that are not a brand: a folder for Local files.
const FOLDER = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
const GLYPHS = { localfiles: FOLDER };
const SAFE_ICON = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const SAFE_COLOR = /^#[0-9a-fA-F]{3,8}$/;

/** Relative luminance (0 black .. 1 white) of "#rrggbb". */
export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A mark for `info` ({ mark, color, icon, name|product }). `size` in px (default 18). */
export function connectorMark(info = {}, size = 18) {
  const name = String(info.name || info.product || '?');
  const node = el('span', { class: 'connector-mark', 'aria-hidden': 'true' });
  node.style.setProperty('--cm-size', `${size}px`);
  const color = SAFE_COLOR.test(info.color || '') ? info.color : '';
  if (typeof info.icon === 'string' && SAFE_ICON.test(info.icon) && info.icon.length <= 48000) {
    node.classList.add('is-image');
    node.append(el('img', { src: info.icon, alt: '', width: String(size), height: String(size), loading: 'lazy', decoding: 'async' }));
    return node;
  }
  const brand = connectorIcon(info.mark, info.product);
  if (brand) {
    node.classList.add('is-logo');
    node.style.setProperty('--cm-logo', `url('${brand.src}')`);
    node.style.setProperty('--cm-color', brand.color);
    // A brand colour too dark for Night, or too light for Parchment, gives way to the theme's ink there (connectors.css).
    const light = luminance(brand.color);
    if (light < 0.13) node.classList.add('cm-dark'); else if (light > 0.26) node.classList.add('cm-light');
    return node;
  }
  const bundled = BUNDLED[info.mark] || BUNDLED[info.product];
  if (bundled) {
    node.classList.add('is-logo');
    node.style.setProperty('--cm-logo', `url('/static/img/model-marks/${bundled}.svg')`);
    if (color) node.style.setProperty('--cm-color', color);
    return node;
  }
  const glyph = [info.mark, info.product, info.name].map(connectorIconKey).map(k => GLYPHS[k]).find(Boolean);
  if (glyph) { node.classList.add('is-neutral', 'is-glyph'); node.innerHTML = glyph; return node; }
  if (!color && !info.initial) { node.classList.add('is-neutral'); node.innerHTML = PLUG; return node; }
  node.classList.add('is-initial');
  if (color) node.style.setProperty('--cm-color', color); else node.classList.add('is-neutral');
  node.textContent = (name.trim()[0] || '?').toUpperCase();
  return node;
}

/** A connected app's mark where its name stands beside it: one without a colour has its initial on the theme's own ground. */
export const appMark = (app, size) => connectorMark({ ...app, initial: true }, size);

// Marks for what Kairos does itself (the chat's work strip, chatWorkStrip.js): drawn here, nothing fetched. One per kind of
// step: Terminal, Files (edited and read), Search, Web, Browser, Computer, Memory, Skills.
const S = d => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const BUILTIN = {
  terminal: S('<path d="M4 17l6-5-6-5"/><path d="M12 19h8"/>'),
  edit: S('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  read: S('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>'),
  search: S('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'),
  web: S('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  browser: S('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>'),
  computer: S('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  memory: S('<path d="M12 3a6 6 0 0 0-6 6c0 2 1 3 1 5h10c0-2 1-3 1-5a6 6 0 0 0-6-6z"/><path d="M10 18h4M10.5 21h3"/>'),
  skills: S('<path d="M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z"/>'),
  agent: S('<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>'),
  pen: S('<path d="M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8l-1.3 4.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5z"/><path d="m15 5 4 4"/>'),   // an edit, in the work strip's list
  other: S('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>'),
};
/** A built-in step's mark (a neutral tile, like a connector with no logo). `kind` as core/work_steps.kind_of names it. */
export function builtinMark(kind, size = 16) {
  const node = el('span', { class: 'connector-mark is-neutral is-builtin', 'aria-hidden': 'true', 'data-kind': kind });
  node.style.setProperty('--cm-size', `${size}px`);
  node.innerHTML = BUILTIN[kind] || BUILTIN.other;
  return node;
}
