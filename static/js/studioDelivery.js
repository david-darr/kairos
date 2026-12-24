// Studio's Delivery check (2.4.0, designed on the Studio 2.4 canvas): one finished file's checks as a full page, from
// the report Kairos made when it finished the file (core/video_delivery.py). A problem never stops a save: it is the
// person's to judge. The page shows what was checked, the stills at the joins and the contact sheets full size, the
// file's fingerprint when this Kairos binds reports to the bytes (delivery_digest), the workprint and the master at the
// same moment, and the other formats made from it. Saving a copy downloads the file; publishing stays in Content.
import { api, el, toast } from './api.js';
import { ago, button, call, clock, icon, page, row, showPicture } from './studioPages.js';

const BASE = '/api/tab-studio';
const FINISHED = /^(16-9|9-16|1-1)-([vw])(\d+)\.(mp4|webm|mov|gif)$/;
const megabytes = bytes => `${(Number(bytes || 0) / 1048576).toFixed(1)} MB`;
const aspectOf = file => (FINISHED.exec(file)?.[1] || '16-9').replace('-', ':');
const isMaster = file => FINISHED.exec(file)?.[2] === 'v';
const cutOf = file => Number(FINISHED.exec(file)?.[3] || 0);
const at = epoch => new Date(epoch * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const checkedWhen = epoch => !Number.isFinite(epoch) ? 'when it was made' : (new Date(epoch * 1000).toDateString() === new Date().toDateString() ? `today at ${at(epoch)}` : `${ago(epoch)} at ${at(epoch)}`);

/** ctx: { videoId, file (optional), openProject(id), openContent() }. Returns a cleanup. */
export async function mountDelivery(host, ctx) {
  let disposed = false, project, resources, file = ctx.file || '', report = null, unchecked = false, problem = '';
  const frame = page({ crumb: 'Delivery check', title: 'Delivery check', label: 'Delivery check',
    actions: [button('Timeline', () => ctx.openProject(ctx.videoId), { glyph: 'back' })], side: { title: 'Delivery' } });
  const body = el('div', { class: 'stu-delivery-body' });
  frame.main.append(body);
  host.replaceChildren(frame.node);

  async function load() {
    [project, resources] = await Promise.all([api(`/api/videos/${ctx.videoId}`, { toast: false }), api(`${BASE}/videos/${ctx.videoId}/resources`, { toast: false })]);
    const finished = resources.renders.filter(f => FINISHED.test(f));
    // Newest master MP4 first; a workprint only when there is no master yet.
    const masters = finished.filter(f => isMaster(f) && f.endsWith('.mp4'));
    if (!finished.includes(file)) file = masters.at(-1) || finished.filter(f => f.endsWith('.mp4')).at(-1) || finished.at(-1) || '';
    // The report on disk, or the one the finished job carries (the editor reads both the same way).
    report = file ? resources.delivery?.[file] || (resources.jobs || []).findLast(j => j.file === file && j.status === 'ready' && j.delivery)?.delivery || null : null;
    unchecked = !!file && (!report || (resources.publish?.[file] || '').includes('changed'));
  }
  async function checkAgain() {
    problem = '';
    try { report = await call(`/api/videos/${ctx.videoId}/renders/${file}/check`, 'POST'); await load(); toast('Checked.'); }
    catch (error) { problem = error.message; }
    if (!disposed) draw();
  }

  function fileCard() {
    const still = report?.stills?.[0]?.url;
    const media = el('div', { class: 'stu-media', 'data-aspect': aspectOf(file) }, [
      ...(still ? [el('img', { src: still, alt: '' })] : resources.thumbnail ? [el('img', { src: `/api/videos/${ctx.videoId}/renders/${resources.thumbnail}`, alt: '' })] : []),
      el('span', { class: 'stu-badge stu-badge-right', text: clock(report?.expected?.seconds || 0) })]);
    const facts = [file.split('.').pop().toUpperCase(), report?.expected?.width && report?.expected?.height ? `${report.expected.width} × ${report.expected.height}` : '',
      report?.expected?.fps ? `${report.expected.fps} fps` : '', report?.expected?.seconds ? clock(report.expected.seconds) : '', report?.bytes ? megabytes(report.bytes) : ''].filter(Boolean);
    const digest = report?.sha256;
    return el('section', { class: 'stu-file', 'aria-label': 'Checked file' }, [media,
      el('div', {}, [el('h2', { text: `${project.title} · ${aspectOf(file)} ${isMaster(file) ? 'master' : 'workprint'}` }), el('p', { text: facts.join(' · ') }),
        ...(digest ? [el('p', {}, ['Fingerprint (SHA-256) ', el('code', { title: digest, text: `${digest.slice(0, 8)}…${digest.slice(-8)}` })])] : [])]),
      ...(digest ? [button('Copy fingerprint', async () => { await navigator.clipboard.writeText(digest); toast('Fingerprint copied.'); }, { glyph: 'copy' })] : [])]);
  }
  function checkRow(check) {
    const word = check.note ? 'Note' : check.ok ? 'Passed' : 'Problem';
    return el('li', { 'data-check': check.id, 'data-ok': String(!!check.ok), ...(check.note ? { 'data-note': '' } : {}) }, [
      icon(check.ok ? 'check' : 'warn', { class: 'stu-icon stu-check-mark' }), el('strong', { text: check.label }), el('span', { text: check.message }), el('b', { text: word })]);
  }
  function draw() {
    const checks = report?.checks || [];
    const passed = checks.filter(c => c.ok && !c.note).length, failed = checks.filter(c => !c.ok).length;
    frame.setMeta(!file ? 'No finished file yet' : unchecked ? 'Not checked since this file was made' : `${passed} passed · ${failed} ${failed === 1 ? 'problem' : 'problems'} · checked ${checkedWhen(report?.checked_at)}`);
    const finished = resources.renders.filter(f => FINISHED.test(f));
    body.replaceChildren(
      ...(!file ? [el('div', { class: 'stu-callout' }, [el('strong', { text: 'Nothing to check yet' }), el('p', { text: 'Make a workprint or a master on the timeline. Every finished file is checked when it is made.' })])] : []),
      ...(problem ? [el('div', { class: 'stu-callout', 'data-tone': 'problem', role: 'alert' }, [el('strong', { text: 'The checks could not run' }), el('p', { text: problem })])] : []),
      ...(finished.length > 1 ? [el('label', { class: 'stu-pair' }, [el('span', { text: 'File' }), (() => {
        const pick = el('select', { 'aria-label': 'File to check' }, finished.map(f => el('option', { value: f, text: `${aspectOf(f)} ${isMaster(f) ? 'master' : 'workprint'} · cut ${cutOf(f)} · ${f}` })));
        pick.value = file; pick.addEventListener('change', async () => { file = pick.value; await load(); if (!disposed) draw(); });
        return pick;
      })()])] : []),
      ...(file ? [fileCard()] : []),
      ...(file && unchecked ? [el('div', { class: 'stu-callout', 'data-tone': 'problem', role: 'status' }, [el('strong', { text: report ? 'This file changed after it was checked' : 'This file has not been checked' }),
        el('p', { text: (resources.publish?.[file]) || 'Check it again before you save or post it.' })])] : []),
      ...(report ? [
        el('div', { class: 'stu-checks-head' }, [el('h2', { class: 'stu-h2', text: 'Checks' }), el('span', { text: 'A problem does not stop you saving. It is yours to judge.' })]),
        el('ul', { class: 'stu-checks', 'aria-label': 'Checks' }, checks.map(checkRow)),
        ...(report.stills?.length ? [el('div', { class: 'stu-checks-head' }, [el('h2', { class: 'stu-h2', text: 'Stills' }), el('span', { text: 'One at each join. Each opens full size.' }),
          ...(report.sheets?.length ? [button('Contact sheet', () => showPicture(report.sheets[0].url, `Contact sheet ${clock(report.sheets[0].from)} to ${clock(report.sheets[0].to)}`), { glyph: 'expand' })] : [])]),
        el('div', { class: 'stu-stills' }, report.stills.map((still, i) => {
          const caption = `Still ${i + 1}${Number.isFinite(still.time) ? ` at ${clock(still.time)}` : ''}`;
          return el('button', { type: 'button', 'aria-label': `Open ${caption} full size`, onclick: () => showPicture(still.url, caption) },
            [el('div', { class: 'stu-media', 'data-aspect': aspectOf(file) }, [el('img', { src: still.url, alt: '' }), el('span', { class: 'stu-badge stu-badge-left', text: String(i + 1).padStart(2, '0') })])]);
        }))] : [])] : []));
    drawSide();
  }
  function drawSide() {
    const others = resources.renders.filter(f => f !== file && (f === 'soundtrack.wav' || (FINISHED.test(f) && cutOf(f) === cutOf(file) && !f.endsWith('.mp4'))));
    const workprint = resources.renders.filter(f => /-w\d+\.mp4$/.test(f) && aspectOf(f) === aspectOf(file)).at(-1);
    const moment = Math.min(16, Math.max(0, (report?.expected?.seconds || 0) / 2));
    const frameOf = (f, label) => el('figure', {}, [el('div', { class: 'stu-media', 'data-aspect': aspectOf(f) }, [el('img', { src: `/api/videos/${ctx.videoId}/renders/${f}/frame?t=${moment.toFixed(2)}`, alt: `${label} at ${clock(moment)}` })]), el('figcaption', { text: label })]);
    const formatName = f => f === 'soundtrack.wav' ? 'Soundtrack (WAV)' : f.split('.').pop().toUpperCase();
    frame.drawSide({
      title: 'Delivery',
      rows: [
        [row('film', project.title, file ? `Cut ${cutOf(file)} · ${isMaster(file) ? 'Master' : 'Workprint'} saved in the project` : 'No finished file yet'),
          ...(report ? [row('check', 'Checked file', `This file · ${checkedWhen(report.checked_at)}`)] : [])],
        ...(file && isMaster(file) && workprint && file.endsWith('.mp4') ? [el('div', { class: 'stu-rows' }, [
          el('div', { class: 'stu-pair' }, [el('strong', { text: 'Before and after' }), el('span', { text: `Same moment · ${clock(moment)}` })]),
          el('div', { class: 'stu-before-after' }, [frameOf(workprint, 'Workprint'), frameOf(file, 'Master')])])] : []),
        ...(others.length ? [el('div', { class: 'stu-formats', 'aria-label': 'Other formats' }, others.map(f => el('a', { href: `/api/videos/${ctx.videoId}/renders/${f}`, download: f, text: formatName(f) })))] : []),
        [row('folder', 'Saving a copy', 'Downloads the file to this computer'), row('arrow', 'Publishing', 'A separate decision, made in Content.', ctx.openContent)],
      ],
      note: 'Saving a copy puts the file on this computer. It posts nothing and shares nothing.',
      foot: file ? [button('Check again', checkAgain, { glyph: 'redo' }),
        el('a', { class: 'stu-btn stu-primary', href: `/api/videos/${ctx.videoId}/renders/${file}`, download: file }, [icon('save'), 'Save a copy'])] : [],
    });
  }

  try { await load(); } catch (error) { if (!disposed) body.replaceChildren(el('p', { role: 'alert', text: error.message })); return () => { disposed = true; }; }
  if (!disposed) draw();
  return () => { disposed = true; };
}
