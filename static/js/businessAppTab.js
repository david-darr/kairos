// A business app as a tab (Kairos Business, 2026-11-19): a tab named for the app's key (a brand.json `apps`
// entry) calls renderBusinessApp to frame the business's own app, opened with this install's theme so they match it
// (embed contract: ?embed=kairos&theme=<base64url JSON>, plus a "kairos-theme" message on load).
import { api, el } from './api.js';
import { loadBusinessBrand, brandTheme, encodeTheme } from './businessBrand.js';

export async function renderBusinessApp(container, { key, title, blurb }) {
  container.innerHTML = '';
  container.classList.add('business-app-tab');
  const brand = await loadBusinessBrand();
  const app = brand?.apps?.[key];
  if (!app) {
    const identity = await api('/api/auth/status').catch(() => null);
    container.append(el('div', { class: 'view-constrained' }, [
      el('div', { class: 'view-header' }, [el('div', {}, [el('h2', { text: title }), el('div', { class: 'sub', text: blurb })])]),
      emptyState(key, title, identity?.is_admin, () => renderBusinessApp(container, { key, title, blurb })),
    ]));
    return;
  }
  const theme = brandTheme();
  const url = new URL(app.url);
  url.searchParams.set('embed', 'kairos');
  if (theme) url.searchParams.set('theme', encodeTheme(theme));
  const frame = el('iframe', { class: 'business-app-frame', src: url.href, title: `${brand.name} ${app.label}`,
    allow: 'clipboard-write', referrerpolicy: 'strict-origin-when-cross-origin' });
  frame.addEventListener('load', () => { try { frame.contentWindow.postMessage({ type: 'kairos-theme', theme }, url.origin); } catch { /* the app reads ?theme= anyway */ } });
  const bar = el('div', { class: 'business-app-bar' }, [
    el('span', { class: 'business-app-title', text: `${brand.name} ${app.label}` }),
    el('a', { class: 'btn business-app-open', href: url.href, target: '_blank', rel: 'noopener', text: 'Open in a window' }),
  ]);
  const style = el('style', { text: `.business-app-tab { display: flex; flex-direction: column; height: 100%; min-height: calc(100vh - 24px); }
.business-app-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; border-bottom: 1px solid var(--border); }
.business-app-title { font-weight: 600; letter-spacing: .04em; }
.business-app-frame { flex: 1; width: 100%; border: 0; background: var(--bg); min-height: 520px; }
@media (max-width: 760px) { .business-app-open { display: none; } }` });
  container.append(style, bar, frame);
}

function emptyState(key, title, isAdmin, done) {
  const box = el('div', { class: 'disclosure-panel', style: 'padding:18px;max-width:560px' }, [
    el('p', { text: `This install has no ${title} app connected yet.` }),
  ]);
  if (!isAdmin) { box.append(el('p', { class: 'sub', text: 'Ask your admin to connect it.' })); return box; }
  const input = el('input', { type: 'url', placeholder: 'https://', style: 'width:100%;margin:8px 0' });
  const note = el('div', { class: 'sub' });
  const save = el('button', { type: 'button', class: 'btn', text: `Connect ${title}`, onclick: async () => {
    try {
      const current = (await api('/api/business/brand'))?.brand;
      if (!current) { note.textContent = 'Set up the business brand first.'; return; }
      const apps = { ...(current.apps || {}), [key]: { label: title, url: input.value.trim() } };
      await api('/api/business/brand', { method: 'PUT', body: JSON.stringify({ ...current, apps }) });
      done();
    } catch (error) { note.textContent = error?.message || 'Could not save.'; }
  } });
  box.append(input, save, note);
  return box;
}
