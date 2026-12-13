import { api, el, openOptionMenu, confirmDialog, toast } from './api.js';
import { openProjectForm } from './forgeProjectForms.js';
import { forgeOverview, navigateForge, sessionStatus, changeTotals, diffCounts } from './forgeUi.js';
import { subscribeState } from './chatStream.js';

export function mountForgeRail(nav) {
  let disposed = false, version = 0, groups = [], selected = null;
  const add = el('button', { type: 'button', class: 'forge-icon-button', text: '+', 'aria-label': 'Add project' });
  const list = el('div', { class: 'forge-rail-projects' });
  const section = el('section', { class: 'forge-project-section', 'aria-label': 'Projects' }, [
    el('header', {}, [el('span', { text: 'Projects' }), add]), list,
  ]);
  nav.append(section);
  add.forgeProjectActions = (anchor = add) => {
    const menu = openOptionMenu(anchor, ['Open folder', 'Clone repo', 'New repo'].map((text, i) => ({ text, value: ['existing', 'clone', 'new'][i] })), kind =>
      openProjectForm(kind, { owner: section, opener: anchor, onSaved: () => document.dispatchEvent(new Event('kairos:forge-projects')) }));
    menu.classList.add('forge-project-menu');
  };
  add.onclick = () => add.forgeProjectActions();
  function draw() {
    if (disposed) return;
    list.replaceChildren(...groups.map(({ project, sessions }) => {
      const busy = sessions.some(s => sessionStatus(s).key === 'working');
      const totals = sessions.filter(s => !s.forge.removed).reduce((sum, s) => {
        const counts = changeTotals(s._changes || []); sum.added += counts.added; sum.removed += counts.removed; return sum;
      }, { added: 0, removed: 0 });
      const row = el('button', { type: 'button', class: `forge-project-row${busy ? ' busy' : ''}`, title: project.path,
        'data-forge-project': project.id, 'aria-label': project.name, 'aria-pressed': String(selected === project.id),
        onclick: () => { selected = project.id; draw(); navigateForge('forgeShell', { projectId: project.id, revealProject: true }); } }, [
        el('span', { class: 'forge-project-mark', text: project.name.slice(0, 1).toUpperCase(), 'aria-hidden': 'true' }),
        el('span', { class: 'forge-project-name', text: project.name }), diffCounts(totals),
        sessions.some(s => s._appRunning) && el('span', { class: 'status-dot ok forge-app-dot', 'aria-label': 'App running' }),
      ]);
      const context = (anchor = row) => openOptionMenu(anchor, [
        { value: 'home', text: 'Open on Home' }, { value: 'path', text: 'Copy path' }, { value: 'remove', text: 'Remove from list' },
      ], async action => {
        try {
          if (action === 'home') { await api(`/api/forge/projects/${encodeURIComponent(project.id)}/opened`, { method: 'POST' }); navigateForge('forgeHome', { projectId: project.id }); }
          if (action === 'path') { await navigator.clipboard.writeText(project.path); toast('Project path copied.', 'success'); }
          if (action === 'remove' && await confirmDialog({ title: 'Remove project from list?', message: `Remove ${project.name} from Forge? Its files stay in their folder.`, confirmLabel: 'Remove from list' })) {
            if (disposed) return;
            await api(`/api/forge/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
            document.dispatchEvent(new CustomEvent('kairos:forge-projects', { detail: { removed: project.id } }));
          }
        } catch (error) { toast(error.message, 'error'); }
      });
      row.forgeProjectActions = context;
      row.oncontextmenu = event => { event.preventDefault(); context(); };
      row.onkeydown = event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); context(); } };
      return row;
    }));
    if (!groups.length) list.append(el('p', { class: 'meta forge-rail-message', text: 'Open a folder to begin.' }));
  }
  async function refresh(initial = false) {
    const at = ++version;
    try {
      // Only the first load may share Forge Home's read; events and timers always read fresh.
      const { groups: next, apps } = await forgeOverview(initial !== true);
      for (const group of next) for (const session of group.sessions) session._appRunning = apps.some(app => app.session_id === session.id);
      await Promise.allSettled(next.flatMap(g => g.sessions.filter(s => !s.forge.removed).map(async s => {
        s._changes = (await api(`/api/forge/sessions/${encodeURIComponent(s.id)}/changes`)).files;
      })));
      if (disposed || at !== version) return;
      groups = next; draw();
    } catch { if (!disposed && at === version) list.replaceChildren(el('p', { class: 'meta forge-rail-message', text: 'Projects could not load.' })); }
  }
  const selection = event => { selected = event.detail.projectId; draw(); };
  const unsubscribe = subscribeState(() => { draw(); });
  document.addEventListener('kairos:forge-project-selected', selection);
  document.addEventListener('kairos:forge-projects', refresh);
  document.addEventListener('kairos:forge-unlocked', refresh);
  // The Forge shell already read every session's changes and publishes them: take those instead of
  // reading again. An event without them (a file save) still means "read fresh".
  const reviewed = event => {
    const changes = event.detail?.changes;
    if (!changes) { refresh(); return; }
    for (const group of groups) for (const session of group.sessions) if (changes[session.id]) session._changes = changes[session.id];
    draw();
  };
  // An app started or stopped: only the running-apps read changes, not projects, sessions or diffs.
  const appsChanged = async () => {
    const at = version;
    try {
      const apps = await api('/api/forge/apps/running');
      if (disposed || at !== version) return;
      // A session created since the last full read is not listed yet: read everything once instead.
      const known = new Set(groups.flatMap(group => group.sessions.map(session => session.id)));
      if (apps.some(app => !known.has(app.session_id))) { refresh(); return; }
      for (const group of groups) for (const session of group.sessions) session._appRunning = apps.some(app => app.session_id === session.id);
      draw();
    } catch { /* The next full refresh reports loading errors. */ }
  };
  document.addEventListener('kairos:forge-review', reviewed);
  document.addEventListener('kairos:forge-apps', appsChanged);
  // While the Forge shell is open its own poll reads the changes and publishes them above.
  const timer = setInterval(() => { if (!document.hidden && !document.querySelector('.forge-shell')) refresh(); }, 30000);
  refresh(true);
  return () => { disposed = true; ++version; clearInterval(timer); unsubscribe(); document.removeEventListener('kairos:forge-project-selected', selection); document.removeEventListener('kairos:forge-projects', refresh); document.removeEventListener('kairos:forge-unlocked', refresh); document.removeEventListener('kairos:forge-review', reviewed); document.removeEventListener('kairos:forge-apps', appsChanged); section.remove(); };
}
