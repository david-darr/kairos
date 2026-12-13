// The Share sheet for a make or a canvas design in its Library tab (Library Redesign build spec section 3; phase 4a,
// 2026-12-11; People and Link built 2026-12-13, Share build: Kairos Media/design-viewer/share-proposal.md).
//
//   - Everyone on this Kairos: the shared library (libraryShare.js shareWithKairos, kind "make"), a snapshot others add as
//     their own copy. A canvas design shows it as coming soon (the shared library's "design" kind is a design system).
//   - Copy, Download, Export (a make) or the Export formats (a design).
//   - People: invite by email as Viewer or Editor, for 1, 7 or 30 days (7 by default) or, for an Editor, permanently.
//     Kairos emails the invite from your connected mail account; with none, you copy the invite link and send it yourself.
//     They open it in a browser (view only) or add it in their own Kairos (Library > Makes > Shared with you), which
//     emails them a code first. Change a role, extend, resend, or remove someone at once.
//   - Link: anyone with the link can view, never edit; 1, 7 or 30 days; revoke at once. A link is shown once, when made.
// People and Link go through your Kairos address (routes/share_manage_routes.py, routes/share_routes.py): they work while
// this computer is on and connected, and the sheet says so. With no address set up, both say where to set it up.
import { api, el, toast } from './api.js';
import { openPanelDialog, select, textButton, textField, tooltip } from './libraryControls.js';
import { ICONS } from './icons.js';
import { shareWithKairos } from './libraryShare.js';

const icon = name => { const span = el('span', { class: 'kc-icon', 'aria-hidden': 'true' }); span.innerHTML = ICONS[name] || ''; return span; };
const ROLES = [{ value: 'viewer', text: 'Can view' }, { value: 'editor', text: 'Can edit' }];
const DAYS = [{ value: '1', text: '1 day' }, { value: '7', text: '7 days' }, { value: '30', text: '30 days' }];
const PERMANENT = { value: 'permanent', text: 'No end date' };
const STATUS = { invited: 'Invited', accepted: 'Added in Kairos', expired: 'Ended' };

function soon(id) { return el('span', { class: 'lib-make-soon', id, text: 'Coming soon' }); }

function until(row) {
  if (row.permanent) return 'No end date';
  const left = Math.max(0, row.expires * 1000 - Date.now());
  const days = Math.round(left / 86400000);
  return days >= 1 ? `${days} day${days === 1 ? '' : 's'} left` : left > 0 ? 'Ends today' : 'Ended';
}

async function copyText(text, button) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch (_) { toast('Could not copy. Select the link and copy it.', 'error'); }
  button?.focus?.();
}

// People and Link: live, through this Kairos's address.
function mountPeopleAndLink({ kind, id, people, link }) {
  const base = `/api/shares/${kind}/${encodeURIComponent(id)}`;
  const peopleNote = el('p', { class: 'lib-make-share-note', text: 'Loading...' });
  const email = textField({ label: 'Email address', placeholder: 'Email address', hideLabel: true });
  email.input.type = 'email';
  let role = 'viewer';
  let days = '7';
  const daysSelect = () => select({ label: 'How long', options: role === 'editor' ? [...DAYS, PERMANENT] : DAYS, value: days, onChange: v => { days = v; } });
  let howLong = daysSelect();
  const roleSelect = select({ label: "New person's access", options: ROLES, value: role, onChange: v => {
    role = v; if (role !== 'editor' && days === 'permanent') days = '7';
    const next = daysSelect(); howLong.replaceWith(next); howLong = next;
  } });
  const result = el('div', { class: 'lib-make-share-result', hidden: true });
  const list = el('ul', { class: 'lib-make-share-people' });
  const invite = textButton({ label: 'Invite', kind: 'primary', onClick: async () => {
    const address = email.value.trim();
    if (!address) { email.input.focus(); return; }
    invite.setBusy(true);
    try {
      const answer = await api(`${base}/people`, { method: 'POST', body: JSON.stringify({ email: address, role,
        days: days === 'permanent' ? null : Number(days), permanent: days === 'permanent' }) });
      email.value = '';
      showInvite(answer.invite);
      paint(answer);
    } catch (_) { /* api() showed why */ } finally { invite.setBusy(false); }
  } });
  const showInvite = made => {
    if (made.emailed) {
      result.replaceChildren(el('p', { class: 'lib-make-share-note', text: `Invitation emailed to ${made.email} from ${made.sent_from}.` }));
    } else {
      const field = el('input', { class: 'kc-field-input lib-make-share-url', readonly: '', value: made.link, 'aria-label': `Invite link for ${made.email}` });
      result.replaceChildren(
        el('p', { class: 'lib-make-share-note', text: made.mail_error || `Send ${made.email} this link.` }),
        el('div', { class: 'lib-make-share-row' }, [field, textButton({ label: 'Copy invite link', kind: 'secondary', iconName: 'link', onClick: e => copyText(made.link, e.currentTarget) })]),
        el('p', { class: 'lib-make-share-note', text: 'This link is shown once. To send it again later, choose Resend.' }));
    }
    result.hidden = false;
  };
  const personRow = row => {
    const change = async body => {
      try { await api(`/api/shares/grants/${row.id}`, { method: 'PATCH', body: JSON.stringify(body) }); await refresh(); } catch (_) { /* shown */ }
    };
    const roleOf = select({ label: `Access for ${row.email}`, options: ROLES, value: row.role, onChange: v => change({ role: v }) });
    const lengthOf = select({ label: `How long for ${row.email}`, options: [{ value: '', text: until(row) }, ...DAYS.map(d => ({ value: d.value, text: `Extend to ${d.text}` })),
      ...(row.role === 'editor' && !row.permanent ? [{ value: 'permanent', text: 'No end date' }] : [])], value: '',
      onChange: v => { if (v === 'permanent') change({ permanent: true }); else if (v) change({ days: Number(v) }); } });
    const resend = row.status !== 'accepted' ? textButton({ label: 'Resend', kind: 'secondary', onClick: async () => {
      try { showInvite(await api(`/api/shares/grants/${row.id}/resend`, { method: 'POST' })); await refresh(); } catch (_) { /* shown */ }
    } }) : null;
    const remove = textButton({ label: 'Remove', kind: 'secondary', onClick: async () => {
      try { await api(`/api/shares/grants/${row.id}`, { method: 'DELETE' }); toast(`${row.email} no longer has access.`); await refresh(); } catch (_) { /* shown */ }
    } });
    return el('li', { class: 'lib-make-share-person', 'data-grant': row.id }, [
      el('span', { class: 'kc-avatar kc-avatar-tone-1', 'aria-hidden': 'true', text: (row.email[0] || '?').toUpperCase() }),
      el('span', { class: 'lib-make-share-person-name' }, [el('span', { text: row.email }),
        el('span', { class: 'lib-make-share-person-status', text: STATUS[row.status] || row.status })]),
      roleOf, lengthOf, resend, remove].filter(Boolean));
  };
  const linkNote = el('p', { class: 'lib-make-share-note', text: 'Anyone with the link can view. A link never lets anyone edit.' });
  let linkDays = '7';
  const linkLength = select({ label: 'How long the link works', options: DAYS, value: linkDays, onChange: v => { linkDays = v; } });
  const linkResult = el('div', { class: 'lib-make-share-result', hidden: true });
  const linkList = el('ul', { class: 'lib-make-share-people' });
  const makeLink = textButton({ label: 'Create link', kind: 'secondary', iconName: 'link', onClick: async () => {
    makeLink.setBusy(true);
    try {
      const answer = await api(`${base}/link`, { method: 'POST', body: JSON.stringify({ days: Number(linkDays) }) });
      const field = el('input', { class: 'kc-field-input lib-make-share-url', readonly: '', value: answer.link.url, 'aria-label': 'The new link' });
      linkResult.replaceChildren(el('div', { class: 'lib-make-share-row' }, [field, textButton({ label: 'Copy link', kind: 'primary', iconName: 'link', onClick: e => copyText(answer.link.url, e.currentTarget) })]),
        el('p', { class: 'lib-make-share-note', text: 'Copy it now: a link is shown once. Make a new one any time.' }));
      linkResult.hidden = false;
      paint(answer);
    } catch (_) { /* shown */ } finally { makeLink.setBusy(false); }
  } });
  const linkRow = row => el('li', { class: 'lib-make-share-person', 'data-grant': row.id }, [
    icon('link'),
    el('span', { class: 'lib-make-share-person-name' }, [el('span', { text: 'Link, view only' }),
      el('span', { class: 'lib-make-share-person-status', text: `${until(row)} · opened ${row.views} time${row.views === 1 ? '' : 's'}` })]),
    textButton({ label: 'Revoke', kind: 'secondary', onClick: async () => {
      try { await api(`/api/shares/grants/${row.id}`, { method: 'DELETE' }); toast('That link no longer works.'); await refresh(); } catch (_) { /* shown */ }
    } })]);
  const inviteRow = el('div', { class: 'lib-make-share-invite' }, [email, roleSelect, howLong, invite]);
  // roleSelect swaps howLong in place, so keep it inside inviteRow.
  const owner = el('li', { class: 'lib-make-share-person' }, [
    el('span', { class: 'kc-avatar kc-avatar-tone-0', 'aria-hidden': 'true', text: 'Y' }),
    el('span', { class: 'lib-make-share-person-name', text: 'You' }), el('span', { class: 'lib-make-share-person-role', text: 'Owner' })]);
  people.append(peopleNote, inviteRow, result, list);
  link.append(linkNote, el('div', { class: 'lib-make-share-row' }, [linkLength, makeLink]), linkResult, linkList);
  const setEnabled = on => {
    email.setDisabled(!on); invite.disabled = !on; roleSelect.disabled = !on; howLong.disabled = !on; linkLength.disabled = !on; makeLink.disabled = !on;
  };
  const paint = data => {
    const where = data.address || {};
    if (!where.configured) {
      setEnabled(false);
      peopleNote.textContent = `${where.message || 'Set up your Kairos address first.'}`;
      linkNote.textContent = 'A link needs your Kairos address too.';
    } else {
      setEnabled(true);
      const mail = data.mail?.can_send ? `Invitations are emailed from ${data.mail.from}.` : 'No mail account that can send is connected, so you copy the invite link and send it yourself.';
      peopleNote.textContent = `${mail} They can view in a browser, or add it in their own Kairos. Shares work while this computer is on and connected.`;
      linkNote.textContent = 'Anyone with the link can view. A link never lets anyone edit.';
    }
    list.replaceChildren(owner, ...(data.people || []).map(personRow));
    linkList.replaceChildren(...(data.links || []).map(linkRow));
  };
  const refresh = async () => { try { paint(await api(base)); } catch (error) { console.warn('Share sheet', error); peopleNote.textContent = 'Sharing could not be loaded.'; } };
  setEnabled(false);
  refresh();
}

export function openShareSheet({ opener, owner, make, shown, copy, download, exportHref, exports = null, kairosSoon = false }) {
  const kind = make.kind === 'design' ? 'design' : 'make';
  const people = el('section', { class: 'lib-make-share-section', 'aria-labelledby': `share-people-${make.id}` }, [
    el('div', { class: 'lib-make-share-head' }, [el('h3', { id: `share-people-${make.id}`, text: 'People' })])]);

  // This Kairos: today's shared library, which works.
  const kairosSoonPill = kairosSoon ? soon(`share-kairos-soon-${make.id}`) : null;
  const kairosButton = textButton({ label: 'Share with this Kairos', kind: 'secondary', disabled: kairosSoon, onClick: async () => {
    kairosButton.setBusy(true);
    try { await shareWithKairos('make', make.id); } finally { kairosButton.setBusy(false); }
  } });
  if (kairosSoon) kairosButton.setAttribute('aria-describedby', kairosSoonPill.id);
  const kairos = el('section', { class: `lib-make-share-section${kairosSoon ? ' is-soon' : ''}`, 'aria-labelledby': `share-kairos-${make.id}` }, [
    el('div', { class: 'lib-make-share-head' }, [el('h3', { id: `share-kairos-${make.id}`, text: 'Everyone on this Kairos' }), kairosSoonPill]),
    el('p', { class: 'lib-make-share-note', text: kairosSoon
      ? 'Sharing a design with everyone signed in here is coming soon. Until then, export it below and send the file.'
      : 'Everyone signed in here can see a copy of the latest version in the shared library and add it as their own. Your chat, comments and other versions stay with you. Share again to update it.' }),
    el('div', { class: 'lib-make-share-row' }, [kairosButton]),
  ]);

  const link = el('section', { class: 'lib-make-share-section', 'aria-labelledby': `share-link-${make.id}` }, [
    el('div', { class: 'lib-make-share-head' }, [el('h3', { id: `share-link-${make.id}`, text: 'Link' })])]);
  mountPeopleAndLink({ kind, id: make.id, people, link });

  // Copy, Download, Export: these work.
  const copyButton = textButton({ label: 'Copy', kind: 'secondary', iconName: 'file', onClick: () => copy() });
  const downloadLink = download?.href ? el('a', { class: 'kc-btn kc-btn-secondary lib-make-share-download', href: download.href, download: download.filename || '' },
    [icon('download'), el('span', { text: `Download v${shown}` })]) : null;
  const exportLink = exportHref ? el('a', { class: 'kc-btn kc-btn-secondary lib-make-share-download', href: exportHref, download: '' },
    [icon('upload'), el('span', { text: 'Export as one HTML file' })]) : null;
  // A design: one button per export format; a format that needs the desktop app's render window says so.
  const exportButtons = (exports || []).map(item => {
    const button = textButton({ label: item.label, kind: 'secondary', iconName: 'download', disabled: !item.ok, onClick: async () => {
      button.setBusy(true);
      try { await item.run(); } finally { if (button.isConnected) button.setBusy(false); }
    } });
    if (!item.ok) tooltip(button, 'Needs the Kairos desktop app');
    return button;
  });
  const files = el('section', { class: 'lib-make-share-section', 'aria-labelledby': `share-files-${make.id}` }, [
    el('div', { class: 'lib-make-share-head' }, [el('h3', { id: `share-files-${make.id}`, text: exports ? 'Export' : 'Copy or export' })]),
    el('p', { class: 'lib-make-share-note', text: exports ? `The design as it is now, v${shown}, as a file.` : exportHref ? 'The export runs offline on its own, with everything it needs inside.' : `The version on show, v${shown}.` }),
    el('div', { class: 'lib-make-share-row' }, exports ? exportButtons : [copyButton, downloadLink, exportLink].filter(Boolean)),
  ]);

  const done = textButton({ label: 'Done', kind: 'primary' });
  const dialog = openPanelDialog({ title: `Share ${make.title}`, body: el('div', { class: 'lib-make-sheet' }, [people, link, kairos, files]),
    footer: el('div', { class: 'lib-make-share-foot' }, [done]), opener, owner, className: 'lib-make-share-dialog', initialFocus: kairosButton,
    onClose: () => opener?.setAttribute('aria-expanded', 'false') });
  dialog.panel.dataset.view = 'library';
  done.addEventListener('click', () => dialog.close());
  opener?.setAttribute('aria-expanded', 'true');
  return dialog;
}
