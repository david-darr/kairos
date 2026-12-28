// The icons of the screens drawn in Designs/Undrawn screens (styles: ../css/drawn-states.css).
const PATHS = {
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  cross: '<path d="M6 6l12 12M18 6L6 18"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5M12 16.2v.2"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  again: '<path d="M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  text: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  call: '<path d="M6 4h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A15 15 0 0 1 4 6a2 2 0 0 1 2-2z"/>',
  tasks: '<path d="M4 7l2 2 3-4M4 16l2 2 3-4M13 7h7M13 16h7"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  lock: '<rect x="5.5" y="11" width="13" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  folder: '<path d="M4 7h6l2 2h8v10H4z"/>',
  play: '<path d="M8 5l11 7-11 7z"/>',
};

export function drawnIcon(name, size = 17) {
  const node = document.createElement('span');
  node.className = 'ds-icon';
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] || ''}</svg>`;
  return node;
}

/** A line with its icon. kind: 'bad' (a failure), 'good', or '' (ink, quiet icon). */
export function drawnMessage(text, { kind = '', icon = kind === 'good' ? 'check' : 'alert', role = kind === 'good' ? 'status' : 'alert' } = {}) {
  const node = document.createElement('p');
  node.className = `ds-msg${kind ? ` is-${kind}` : ''}`;
  node.setAttribute('role', role);
  const words = document.createElement('span');
  words.textContent = text;
  node.append(drawnIcon(icon, 15), words);
  return node;
}
