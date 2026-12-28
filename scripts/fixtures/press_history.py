"""How two earlier states of the app read a control before pressing it, kept as they were (core/computer_driver.py ELEMENT),
so scripts/test_computer_labels.py can show that nothing the published one stopped is pressed now. Not for the app; do not edit.

PUBLISHED is release 2.3.5. EVERY_NAME is the state that also counted every name of the whole row, card and picture around."""

PUBLISHED = r"""e => {if (!e) return {}; const a = e.closest('a,button,input,textarea,select,[role=button],[contenteditable=true]') || e;
const f = a.closest('form');
const signals = n => [n.getAttribute('aria-label'), n.labels?.[0]?.innerText, n.innerText,
  n.matches('button,input[type=submit],input[type=button],input[type=reset],input[type=image],[role=button]') ? n.value : '',
  n.getAttribute('alt'), n.getAttribute('placeholder'), n.getAttribute('title')].map(v => (v || '').trim()).filter(Boolean);
const labels = signals(a);
const submitControls = f ? Array.from(document.querySelectorAll('button:not([type]),button[type=submit],input[type=submit],input[type=image]')).filter(n => n.form === f) : [];
return {tag:a.tagName.toLowerCase(), type:(a.getAttribute('type')||'').toLowerCase(), autocomplete:(a.getAttribute('autocomplete')||'').toLowerCase(), role:a.getAttribute('role')||'', label:(labels[0] || '').slice(0,160),
submit: a.matches('button:not([type]),button[type=submit],input[type=submit],input[type=image]') || !!(f && a.type === 'submit'),
signals:labels, form_submits:submitControls.map(n => ({label:(signals(n)[0] || '').slice(0,160), signals:signals(n)})),
form:!!f, href:a.href||''};}"""

EVERY_NAME = r"""e => {if (!e) return {}; const tidy = v => (v || '').trim();
const up = (n, what) => { for (let at = n; at; at = at.getRootNode().host) { const hit = at.closest(what); if (hit) return hit; } return null; };
const named_by = n => (n.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => n.getRootNode().getElementById?.(id)).filter(Boolean)
  .flatMap(m => [m.getAttribute('aria-label'), m.textContent, ...Array.from(m.querySelectorAll('[alt]'), k => k.getAttribute('alt'))]);
const by_style = (n, where) => { const c = getComputedStyle(n, where).content; if (!c || c === 'none' || c === 'normal') return '';
  return (c.replace(/url\((?:"[^"]*"|[^)]*)\)/g, '').replace(/attr\(\s*([\w-]+)[^)]*\)/g, (all, name) => JSON.stringify(n.getAttribute(name) || ''))
    .match(/"(?:[^"\\]|\\.)*"/g) || []).map(v => v.slice(1, -1)).join(''); };
const reversed = s => s.unicodeBidi.includes('override') && s.direction === 'rtl';
const inside = root => { const own = [], all = []; let left = 300, turned = false;
  const walk = n => { if (left-- <= 0) return;
    if (n.nodeType === 3) { all.push(n.data); return; }
    if (n.nodeType !== 1 || /^(script|style|template|noscript)$/i.test(n.nodeName)) return;
    if (n.localName === 'title' && n.namespaceURI !== 'http://www.w3.org/1999/xhtml') { own.push(n.textContent); all.push(' ', n.textContent, ' '); return; }
    const s = getComputedStyle(n); if (s.display === 'none' && n !== root) return;
    const seen = s.visibility === 'visible', gap = n !== root && !s.display.startsWith('inline');
    if (reversed(s) && tidy(n.textContent)) turned = true;
    if (gap) all.push(' ');
    if (seen) { all.push(by_style(n, '::before'));
      if (n !== root) { const said = [n.getAttribute('aria-label'), ...named_by(n), n.getAttribute('alt'), n.getAttribute('title')].map(tidy).filter(Boolean);
        own.push(...said); if (said.length) all.push(' ', said[0], ' '); } }
    const parts = n.shadowRoot ? n.shadowRoot.childNodes : n.localName === 'slot' && n.assignedNodes().length ? n.assignedNodes() : n.childNodes;
    for (const part of parts) { if (part.nodeType === 3 && !seen) continue; walk(part); }
    if (seen) all.push(by_style(n, '::after')); if (gap) all.push(' '); };
  walk(root); return {said: [...own, all.join('')], turned}; };
const pushed = 'input[type=submit],input[type=button],input[type=reset],input[type=image]';
const called = (n, deep) => { const press = n.matches(pushed), text = tidy(n.textContent) || (press ? tidy(n.value) : '');
  const writes = !press && (n.isContentEditable || n.matches('textarea,select,input,[role=textbox],[role=searchbox],[role=combobox]'));
  const found = !writes && deep ? inside(n) : {said: [], turned: false};
  for (let at = n, i = 0; at && i < 6 && !found.turned && !writes; at = at.parentElement, i++) { const s = getComputedStyle(at); if (reversed(s)) found.turned = !!text; if (!s.display.startsWith('inline')) break; }
  const said = [n.getAttribute('aria-label'), n.labels?.[0]?.innerText, n.innerText,
    press || n.matches('button,[role=button]') ? n.value : '',
    n.getAttribute('alt'), n.getAttribute('placeholder'), n.getAttribute('title'),
    ...named_by(n), ...Array.from(n.labels || []).slice(1).map(l => l.innerText), ...found.said].map(tidy).filter(Boolean), kept = new Set();
  return {signals: said.filter(v => { const key = v.replace(/\s+/g, ' '); return !kept.has(key) && kept.add(key); }), turned: found.turned}; };
const a = up(e, 'a,button,input,textarea,select,[role=button],[contenteditable=true]') || e;
const f = a.closest('form'), root = a.getRootNode();
const near = up(e, 'a,button,input,textarea,select,summary,label,[contenteditable=true],[role=button],[role=link],[role^=menuitem],[role=option],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=treeitem],[onclick],[tabindex="0"]');
const facts = [called(a, a !== e || a === near || (a.textContent || '').length <= 200)];
if (a === e && a.ownerSVGElement) facts.push(called(e.closest('svg'), true));
if (near && near !== a && (a === e || a.contains(near)) && (near.textContent || '').length <= 200) facts.push(called(near, true));
if (near && near.control && near.control !== a) facts.push(called(near.control, true));
const labels = [...new Set(facts.flatMap(one => one.signals))];
const submitControls = f ? Array.from(root.querySelectorAll('button:not([type]),button[type=submit],input[type=submit],input[type=image]')).filter(n => n.form === f) : [];
const row = n => { const one = called(n, true); return {label:(one.signals[0] || '').slice(0,160), signals:one.signals, ...(one.turned ? {turned:true} : {})}; };
return {tag:a.tagName.toLowerCase(), type:(a.getAttribute('type')||'').toLowerCase(), autocomplete:(a.getAttribute('autocomplete')||'').toLowerCase(), role:a.getAttribute('role')||'', label:(labels[0] || '').slice(0,160),
submit: a.matches('button:not([type]),button[type=submit],input[type=submit],input[type=image]') || !!(f && a.type === 'submit'),
signals:labels, ...(facts.some(one => one.turned) ? {turned:true} : {}), form_submits:submitControls.map(row),
form:!!f, href:a.href||'',
card_page:!!document.querySelector('[autocomplete^="cc-"]')};}"""
