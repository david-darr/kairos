// Settings > Layout (David, 2026-10-07): the sidebar's groups and order, which
// tabs show, and the order and visibility of Home's panels. Rows can be
// dragged, or moved with their up and down buttons (keyboard and touch);
// each change saves at once and the sidebar and Home follow (layout.js).
import { api, el } from '../api.js';
import { group, toggle } from '../settingsKit.js';
import { segmented } from '../kairosParts.js';
import { HOME_SECTIONS, ALWAYS_SHOWN, getLayout, saveLayout, knownTabs, sidebarLayout,
  resetSidebarLayout, resetHomeLayout, setHomeCards, knownHomeCards, setPinned, setTop, FIXED_TOP, MAX_TOP, tabStyle, setTabStyle } from '../layout.js';

const GROUP_TITLES = { main: 'Top', workspace: 'Workspace', intelligence: 'Intelligence' };

export function renderLayoutPanel(body) {
  const sidebarHost = el('div', { class: 'layout-lists' });
  const homeHost = el('div', { class: 'layout-lists' });
  const pinsHost = el('div', { class: 'layout-lists layout-pins', id: 'layout-pins' });
  const topHost = el('div', { class: 'layout-lists layout-pins', id: 'layout-top' });
  // How the window's open tabs show in the desktop app's top bar (2026-12-10): T1 tabs, or T3 a count that opens a shelf.
  const tabStyleControl = segmented({ label: 'Window tabs', value: tabStyle(),
    options: [{ value: 't1', text: 'Tabs in the bar' }, { value: 't3', text: 'Tab count and shelf' }], onChange: setTabStyle });
  tabStyleControl.classList.add('layout-tab-style');
  body.replaceChildren(
    group({ title: 'Window tabs', description: 'How your open pages and chats show at the top of the desktop app. Tabs in the bar shows each one as a tab. Tab count and shelf keeps the bar quiet: a count of open tabs that opens the list. Ctrl+Tab switches either way.' }, [tabStyleControl]),
    group({ title: 'Top of the sidebar', description: `Home, Chats and Bots always lead the desktop sidebar. Add up to ${MAX_TOP} more tabs under them. You can also right-click any tab.` }, [topHost]),
    group({ title: 'Pinned', description: 'The tab icons under Search in the desktop sidebar. Use the arrows to reorder them.' }, [pinsHost]),
    group({ title: 'Sidebar', description: 'Drag tabs, or use the arrows, to reorder them or move them between groups. Home always shows.',
      actions: [el('button', { class: 'btn quiet', text: 'Reset sidebar', onclick: () => { resetSidebarLayout(); draw(); } })] }, [sidebarHost]),
    group({ title: 'Home', description: "The cards on Home, in order. Hidden ones come back any time.",
      actions: [el('button', { class: 'btn quiet', text: 'Reset Home', onclick: () => { resetHomeLayout(); draw(); } })] }, [homeHost]),
  );

  // An ordered list of tabs (the pinned strip, the top of the sidebar), with Add for any tab not in it yet.
  function drawOrdered({ host, key, set, group: groupId, empty, addLabel, removeText, removeLabel, exclude = [], max = Infinity }) {
    const redraw = () => drawOrdered(arguments[0]);
    const labels = new Map(knownTabs().map((t) => [t.id, t.label]));
    const saved = getLayout()[key];
    const shown = saved.filter((id) => labels.has(id));
    // A tab this mode cannot render (Bots outside desktop Kairos) is never dropped: it keeps its place in what is saved.
    const keep = (visible) => { const queue = visible.slice(); const out = saved.map((id) => (labels.has(id) ? queue.shift() : id)).filter((id) => id !== undefined); return [...out, ...queue]; };
    const ol = el('ol', { class: 'layout-list', 'data-group': groupId });
    shown.forEach((id, index) => {
      const label = labels.get(id);
      const step = (delta) => {
        const next = shown.slice(); next.splice(index, 1); next.splice(index + delta, 0, id);
        set(keep(next)); redraw();
        host.querySelector(`[data-id="${id}"] .layout-move:nth-of-type(${delta < 0 ? 1 : 2})`)?.focus();
      };
      ol.append(el('li', { class: 'layout-item', 'data-id': id }, [
        el('span', { class: 'layout-label', text: label }),
        el('button', { type: 'button', class: 'layout-move', 'aria-label': `Move ${label} up`, text: '↑', disabled: index === 0, onclick: () => step(-1) }),
        el('button', { type: 'button', class: 'layout-move', 'aria-label': `Move ${label} down`, text: '↓', disabled: index === shown.length - 1, onclick: () => step(1) }),
        el('button', { type: 'button', class: 'btn quiet layout-unpin', text: removeText, 'aria-label': removeLabel(label),
          onclick: () => { set(keep(shown.filter((other) => other !== id))); redraw(); } }),
      ]));
    });
    if (!shown.length) ol.dataset.empty = empty;
    const hidden = getLayout().hiddenTabs;  // a hidden tab would not show in the sidebar
    const choices = [...labels].filter(([id]) => id !== ALWAYS_SHOWN && !exclude.includes(id) && !shown.includes(id) && !hidden.includes(id));
    const add = el('select', { class: 'layout-pin-add', 'aria-label': addLabel }, [
      el('option', { value: '', text: `${addLabel}…` }), ...choices.map(([id, label]) => el('option', { value: id, text: label }))]);
    add.disabled = !choices.length || saved.length >= max;
    add.addEventListener('change', () => { if (add.value) { set(keep([...shown, add.value])); redraw(); } });
    host.replaceChildren(ol, add);
  }
  const drawPins = () => drawOrdered({ host: pinsHost, key: 'pinned', set: setPinned, group: 'pinned', empty: 'Nothing pinned yet.',
    addLabel: 'Pin a tab', removeText: 'Unpin', removeLabel: (label) => `Unpin ${label}` });
  const drawTop = () => drawOrdered({ host: topHost, key: 'top', set: setTop, group: 'top', empty: 'Only Home, Chats and Bots for now.',
    addLabel: 'Add a tab to the top', removeText: 'Remove', removeLabel: (label) => `Remove ${label} from the top`, exclude: FIXED_TOP, max: MAX_TOP });

  // Reads the lists back as the layout and saves it.
  function save() {
    const layout = getLayout();
    for (const list of sidebarHost.querySelectorAll('.layout-list')) layout.groups[list.dataset.group] = [...list.children].map((li) => li.dataset.id);
    layout.hiddenTabs = [...sidebarHost.querySelectorAll('.layout-item.is-hidden')].map((li) => li.dataset.id);
    layout.home = [...homeHost.querySelectorAll('.layout-item')].map((li) => li.dataset.id);
    layout.hiddenHome = [...homeHost.querySelectorAll('.layout-item.is-hidden')].map((li) => li.dataset.id);
    saveLayout(layout);
    syncButtons();
  }

  function item(id, label, hidden, { lockShown = false } = {}) {
    const li = el('li', { class: 'layout-item' + (hidden ? ' is-hidden' : ''), draggable: 'true', 'data-id': id });
    const up = el('button', { type: 'button', class: 'layout-move', 'aria-label': `Move ${label} up`, text: '↑', onclick: () => move(li, -1) });
    const down = el('button', { type: 'button', class: 'layout-move', 'aria-label': `Move ${label} down`, text: '↓', onclick: () => move(li, 1) });
    const shown = toggle({ label: `Show ${label}`, checked: !hidden, disabled: lockShown,
      onChange: (on) => {
        li.classList.toggle('is-hidden', !on);
        // A tab card joins Home's order when shown and returns to "From
        // your tabs" when hidden, so the arrows place it among the sections.
        if (id.startsWith('tab:')) homeHost.querySelector(`.layout-list[data-group="${on ? 'home' : 'home-tabs'}"]`)?.append(li);
        save();
      } });
    li.append(el('span', { class: 'layout-handle', 'aria-hidden': 'true', text: '⠿' }), el('span', { class: 'layout-label', text: label }), up, down, shown);
    li.addEventListener('dragstart', (e) => { li.classList.add('is-dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); });
    li.addEventListener('dragend', () => {
      li.classList.remove('is-dragging');
      // Dropping a tab card into a Home list shows or hides it, like its switch.
      const group = li.parentElement?.dataset.group;
      if (id.startsWith('tab:') && (group === 'home' || group === 'home-tabs')) {
        li.classList.toggle('is-hidden', group === 'home-tabs');
        shown.checked = group === 'home';
      }
      save();
    });
    return li;
  }

  // Up and down step through the list, and past its end into the next group.
  function move(li, step) {
    const list = li.parentElement;
    const sibling = step < 0 ? li.previousElementSibling : li.nextElementSibling;
    if (sibling) { step < 0 ? sibling.before(li) : sibling.after(li); }
    else if (list.dataset.group.startsWith('home')) return; // Home's lists mean shown vs. not added
    else {
      const lists = [...li.closest('.layout-lists').querySelectorAll('.layout-list')];
      const next = lists[lists.indexOf(list) + step];
      if (!next) return;
      step < 0 ? next.append(li) : next.prepend(li);
    }
    li.querySelector(step < 0 ? '.layout-move' : '.layout-move:nth-of-type(2)')?.focus();
    save();
  }

  function dropZone(list) {
    list.addEventListener('dragover', (e) => {
      const dragged = list.closest('.layout-lists').querySelector('.is-dragging');
      if (!dragged) return;
      e.preventDefault();
      const after = [...list.children].find((child) => child !== dragged && e.clientY < child.getBoundingClientRect().top + child.offsetHeight / 2);
      if (after) after.before(dragged); else list.append(dragged);
    });
  }

  function list(groupId) {
    const ol = el('ol', { class: 'layout-list', 'data-group': groupId });
    dropZone(ol);
    return ol;
  }

  function draw() {
    const layout = getLayout();
    const labels = new Map(knownTabs().map((t) => [t.id, t.label]));
    sidebarHost.replaceChildren(...sidebarLayout([...labels.keys()], { includeHidden: true }).map((g) => {
      const ol = list(g.id);
      ol.append(...g.ids.map((id) => item(id, labels.get(id), layout.hiddenTabs.includes(id), { lockShown: id === ALWAYS_SHOWN })));
      return el('section', { class: 'layout-group' }, [el('h4', { text: GROUP_TITLES[g.id] || g.label }), ol]);
    }));
    const titles = new Map(HOME_SECTIONS.map((s) => [s.id, s.label]));
    for (const card of knownHomeCards()) titles.set(card.id, `${card.title} (${card.tab_name})`);
    // Built-in sections and shown tab cards share Home's order; tab cards
    // not added yet wait under "From your tabs".
    const ol = list('home'), tabList = list('home-tabs');
    tabList.dataset.empty = knownHomeCards().length ? 'Every tab card is on Home.' : 'No tab offers a Home card yet.';
    for (const id of layout.home) {
      const label = titles.get(id) || `${id.split(':')[2]} (${id.split(':')[1]}, currently unavailable)`;
      const hidden = layout.hiddenHome.includes(id);
      (id.startsWith('tab:') && hidden ? tabList : ol).append(item(id, label, hidden));
    }
    homeHost.replaceChildren(ol, el('section', { class: 'layout-group' }, [
      el('h4', { text: 'From your tabs' }),
      el('p', { class: 'meta', text: 'Turn a card on to add it to Home, then use the arrows to place it.' }), tabList,
    ]));
    syncButtons();
    drawPins();
    drawTop();
  }

  // The very first row can't go up, nor the very last down.
  function syncButtons() {
    for (const host of [sidebarHost, homeHost]) {
      const rows = [...host.querySelectorAll('.layout-item')];
      rows.forEach((li, i) => {
        const [up, down] = li.querySelectorAll('.layout-move');
        up.disabled = i === 0; down.disabled = i === rows.length - 1;
      });
    }
  }

  draw();
  api('/api/home/tab-cards').then(result => {
    if (!homeHost.isConnected || !Array.isArray(result?.cards)) return;
    setHomeCards(result.cards);
    draw();
  }).catch(() => {
    if (homeHost.isConnected) homeHost.append(el('p', { class: 'meta', text: "Couldn't check tab cards. Reopen Layout to try again." }));
  });
}

