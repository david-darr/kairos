// A connector product's mark (feat/connector-accounts, 2026-12-03), for the chat's connector chips, the + > Connectors
// popup and the Connectors page. What it draws, in order:
//   1. the MCP server's own icon, when its server info sent one (a checked data: image, core/mcp_client.py) — in an <img>,
//      where an SVG cannot run anything;
//   2. the product's Simple Icons brand icon (static/vendor/simple-icons/, CC0; connectorIcons.js) in its official colour,
//      or the theme's ink where that colour would not read on Night or on Parchment;
//   3. a logo bundled in the app: the single-colour marks in static/img/model-marks/ (LobeHub, MIT; see the NOTICE
//      there) for the products Simple Icons lacks (Microsoft), tinted with the product's colour;
//   4. a built-in glyph for a connector that is no brand (a folder for Local files);
//   5. otherwise the product's initial on its colour, or a neutral plug for a connector with no colour.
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
  if (!color) { node.classList.add('is-neutral'); node.innerHTML = PLUG; return node; }
  node.classList.add('is-initial');
  node.style.setProperty('--cm-color', color);
  node.textContent = (name.trim()[0] || '?').toUpperCase();
  return node;
}
