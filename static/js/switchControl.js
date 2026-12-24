// The on/off switch (WAI-ARIA switch pattern): a button with role="switch" whose aria-checked is the state.
// Shared by the Bots row kit (botsUi.js SwitchRow and BotSwitch, class "bots-switch") and the Library
// components (libraryControls.js, class "kc-switch"); each styles its own class. Moved out of botsUi.js
// for the Library redesign, phase 1 (2026-12-10).
//
// No imports and nothing touches the DOM until it is called, so botsUi.js still loads in plain Node.
export function switchButton({ checked = false, onChange, disabled = false, label = '', labelledBy = '', className = 'kc-switch', busy = false } = {}) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  node.setAttribute('role', 'switch');
  node.setAttribute('aria-checked', checked ? 'true' : 'false');
  if (label) node.setAttribute('aria-label', label);
  else if (labelledBy) node.setAttribute('aria-labelledby', labelledBy);
  if (disabled) node.disabled = true;
  if (busy) node.setAttribute('aria-busy', 'true');
  node.addEventListener('click', event => {
    event.stopPropagation();
    if (node.disabled || node.getAttribute('aria-busy') === 'true') return;
    const next = node.getAttribute('aria-checked') !== 'true';
    node.setAttribute('aria-checked', next ? 'true' : 'false');
    onChange?.(next);
  });
  node.setChecked = value => node.setAttribute('aria-checked', value ? 'true' : 'false');
  node.setBusy = value => { if (value) node.setAttribute('aria-busy', 'true'); else node.removeAttribute('aria-busy'); };
  return node;
}
