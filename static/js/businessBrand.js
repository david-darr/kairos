// Kairos Business (2026-11-19): a business's own install wears its brand.
// /api/business/brand (core/business_brand.py) gives the name, colours, logo
// and the business's apps; with no brand file this module does nothing.
// The colours become the default look (a Color look on the brand's base) and
// the accent everywhere; the sidebar logo becomes the business's, "powered by Kairos".
import { api } from './api.js';

let brand = null;

export async function loadBusinessBrand() {
  try { brand = (await api('/api/business/brand'))?.brand || null; }
  catch { brand = null; }
  applyBrandStyle();
  return brand;
}

export function businessBrand() { return brand; }

// What a business install leaves out (David, 2026-11-20: "for kairos business, they dont need Cookbook or Forge").
// Cookbook (local model recipes) and Forge (building software on this computer) are for people running Kairos
// for themselves; a business's staff never see them. Plain Kairos, with no brand file, keeps both.
const BUSINESS_HIDDEN_TABS = new Set(['cookbook']);
const BUSINESS_HIDDEN_MODES = new Set(['forge']);
export function businessHidesTab(id) { return !!brand && BUSINESS_HIDDEN_TABS.has(id); }
export function businessHidesMode(mode) { return !!brand && BUSINESS_HIDDEN_MODES.has(mode); }

// The look an account starts with when it has not chosen one.
export function brandAppearanceDefaults() {
  const base = brand?.colors?.base;
  return base ? { mode: 'color', color: base } : null;
}

const rgb = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ');

function applyBrandStyle() {
  const root = document.documentElement;
  document.getElementById('business-brand-style')?.remove();
  if (!brand) { delete root.dataset.business; return; }
  root.dataset.business = brand.name;
  const c = brand.colors || {};
  const accent = c.accent, hi = c.accentHi || c.accent;
  if (!accent) return;
  // !important: the Color look writes its own accent inline on :root; the business's accent wins over it.
  const vars = {
    '--accent': hi, '--accent-rgb': rgb(hi), '--point': accent, '--sidebar-accent': hi,
    '--k-gold': accent, '--k-gold-hi': hi, '--k-gold-text': hi, '--k-gold-deep': accent,
    '--k-night-gold': hi, '--m-point': accent,
    '--crm-gold': accent, '--crm-gold-hi': hi, '--crm-gold-deep': hi,
  };
  if (c.signal) Object.assign(vars, { '--m-halo': c.signal, '--chart-1': c.signal });
  const body = Object.entries(vars).map(([k, v]) => `${k}: ${v} !important;`).join(' ');
  const style = Object.assign(document.createElement('style'), { id: 'business-brand-style' });
  style.textContent = `:root, :root[data-appearance] { ${body} }
.rd-brandbtn.is-business .rd-brand-mk img { width: 100%; height: 100%; object-fit: contain; display: block; }
.rd-brandbtn.is-business .rd-brand-name { letter-spacing: .12em; }
.rd-brandbtn.is-business .rd-brand-sub { opacity: .75; }`;
  document.head.append(style);
}

// The sidebar's logo button (appSwitcher.js) shows the business, still opening the same menu.
export function decorateBrandButton(button) {
  if (!brand || !button) return;
  button.classList.add('is-business');
  const name = button.querySelector('.rd-brand-name');
  const sub = button.querySelector('.rd-brand-sub');
  if (name) name.textContent = brand.name.toUpperCase();
  if (sub) sub.textContent = 'powered by Kairos';
  const mark = button.querySelector('.rd-brand-mk');
  if (mark && brand.mark_url) {
    const img = Object.assign(document.createElement('img'), { src: brand.mark_url, alt: '' });
    mark.replaceChildren(img);
  }
  button.setAttribute('aria-label', `${brand.name}, powered by Kairos`);
}

// The theme a business app is opened with, so it matches this install.
export function brandTheme() {
  if (!brand) return null;
  const c = brand.colors || {};
  const logo = brand.logo_url ? new URL(brand.logo_url, location.origin).href : '';
  return { name: brand.name, base: c.base || '', panel: c.panel || '', accent: c.accent || '', accentHi: c.accentHi || '',
    signal: c.signal || '', text: c.text || '', mode: brand.mode || 'dark', logo };
}

export function encodeTheme(theme) {
  const bytes = new TextEncoder().encode(JSON.stringify(theme));
  let text = '';
  bytes.forEach(b => { text += String.fromCharCode(b); });
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
