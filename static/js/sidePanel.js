// The right-side panel, as one shell (2026-12-04). David found two different panels on Kip's page (the old bot settings sheet and Kip's
// Details); this is the one shell both were folded into, built to be shared: Kip uses it now (kipPanel.js), and the chat workspace and the
// Session Rail can adopt it. The shell owns the box and its header (one width, one title row, one close button, an optional Back for a
// second level, one scrolling body, an optional footer) and the grid every row sits on. What goes inside belongs to the caller.
// Look: static/css/side-panel.css (Kairos tokens, --rd-*; loaded by index.html). No imports.
//
//   const panel = createSidePanel({ id, label, title, onClose });
//   parent.append(panel.root);                // an <aside class="side-panel" hidden>; put it beside the page it belongs to (a flex row)
//   panel.open({ focus: true });              // shows it; focus goes to Close (or Back when there is one)
//   panel.setTitle('Look'); panel.setBack(() => ...); panel.setActions([saveButton]);
//   panel.body.replaceChildren(panelSection('Devices', [panelRow({ lead: panelMark('PC'), title: 'This computer', detail: '...' })]));
//   panel.close();                            // hides it and calls nothing; onClose runs for Close and Escape only
//   panel.dispose();
//
// Parts (all return plain nodes; every class starts with sp-):
//   panelSection(title, children)                     a titled group of rows
//   panelRow({ lead, title, detail, tail, wrap })     one row on the shared grid: a 28 px lead column, the text (one line each, cut with an
//                                                     ellipsis; wrap: true lets the detail wrap), a tail that keeps its width
//   panelMark(text)                                   the square letter mark for a lead column
//   panelSwitch({ label, on, disabled, onToggle })    a switch (role=switch)
//   panelButton(label, { kind, icon, onClick, disabled })   kind: 'wide' (filled, full width), 'ghost' (outlined, full width), 'chip' (small), 'primary' (gold)
//   panelNote(text, { error })                        a quiet line; error: true makes it an alert
const ICONS = {
  close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>',
};

function make(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;  // only ever one of the fixed icon strings above
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

export function createSidePanel({ id = '', label = '', title = '', onClose } = {}) {
  let back = null, disposed = false;
  const backButton = make('button', { type: 'button', class: 'sp-icon sp-back rd-press rd-press-round', 'aria-label': 'Back', title: 'Back', hidden: true, html: ICONS.back, onclick: () => back?.() });
  const heading = make('h2', { class: 'sp-title', text: title });
  const actions = make('div', { class: 'sp-actions' });
  const closeButton = make('button', { type: 'button', class: 'sp-icon sp-close rd-press rd-press-round', 'aria-label': 'Close', title: 'Close', html: ICONS.close, onclick: () => onClose?.() });
  const head = make('header', { class: 'sp-head' }, [backButton, heading, actions, closeButton]);
  const body = make('div', { class: 'sp-body' });
  const foot = make('footer', { class: 'sp-foot', hidden: true });
  const root = make('aside', { class: 'side-panel', id: id || undefined, 'aria-label': label || title || undefined, hidden: true }, [head, body, foot]);
  // Escape closes the panel when the key was pressed inside it: one level back first when there is one.
  const onKey = event => {
    // A view that handles its own Escape (the chat panel's side panes) says so with data-own-escape.
    if (event.key !== 'Escape' || event.defaultPrevented || root.hidden || root.dataset.ownEscape === 'true') return;
    event.preventDefault(); event.stopPropagation();
    if (back) back(); else onClose?.();
  };
  root.addEventListener('keydown', onKey);
  return {
    root, head, body, foot, closeButton, backButton,
    isOpen: () => !root.hidden,
    open({ focus = false } = {}) { root.hidden = false; if (focus) (back ? backButton : closeButton).focus(); },
    close() { root.hidden = true; },
    setTitle(text) { heading.textContent = text; },
    setLabel(text) { root.setAttribute('aria-label', text); },
    // A second level (an editor inside the panel): pass what Back does, or null for the first level.
    setBack(fn) { back = typeof fn === 'function' ? fn : null; backButton.hidden = !back; },
    setActions(nodes = []) { actions.replaceChildren(...[].concat(nodes).filter(Boolean)); },
    setFooter(node) { foot.replaceChildren(...(node ? [node] : [])); foot.hidden = !node; },
    dispose() { if (disposed) return; disposed = true; root.removeEventListener('keydown', onKey); root.remove(); },
  };
}

export const panelSection = (title, children = []) => make('section', { class: 'sp-sec' }, [title ? make('h3', { class: 'sp-sec-title', text: title }) : null, ...[].concat(children)]);
export const panelMark = text => make('span', { class: 'sp-mark', 'aria-hidden': 'true', text });
export function panelRow({ lead = null, title = '', detail = '', tail = null, wrap = false } = {}) {
  return make('div', { class: `sp-row${lead ? '' : ' no-lead'}${wrap ? ' is-wrap' : ''}` }, [
    lead ? make('span', { class: 'sp-lead' }, [lead]) : null,
    make('span', { class: 'sp-text' }, [make('span', { class: 'sp-row-title', text: title }), detail ? make('small', { class: 'sp-row-detail', text: detail }) : null]),
    tail ? make('span', { class: 'sp-tail' }, [].concat(tail)) : null]);
}
export function panelSwitch({ label, on = false, disabled = false, onToggle } = {}) {
  return make('button', { type: 'button', class: 'sp-switch', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, disabled, onclick: () => onToggle?.(!on) });
}
export function panelButton(label, { kind = 'chip', icon = null, onClick, disabled = false } = {}) {
  return make('button', { type: 'button', class: `sp-btn sp-btn-${kind} rd-press`, disabled, onclick: onClick }, [icon, make('span', { text: label })]);
}
export const panelNote = (text, { error = false } = {}) => make('p', { class: `sp-note${error ? ' is-error' : ''}`, role: error ? 'alert' : undefined, text });
