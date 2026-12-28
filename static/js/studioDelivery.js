// Studio's Delivery check (2.4.0, designed on the Studio 2.4 canvas): one finished file's checks as a full page, from
// the report Kairos made when it finished the file (core/video_delivery.py). A problem never stops a save: it is the
// person's to judge. The page shows what was checked, the stills at the joins and the contact sheets full size, the
// file's fingerprint when this Kairos binds reports to the bytes (delivery_digest), the workprint and the master at the
// same moment, and the other formats made from it. Saving a copy downloads the file; publishing stays in Content.
import { api, el, toast } from './api.js';
import { ago, button, call, clock, icon, menu, page, row, showPicture } from './studioPages.js';
import * as SL from './studioShotListModel.js';
import * as V from './studioVideo.js';
import * as C from './studioFileCutsModel.js';
import { askJobs } from './studioEditorModel.js';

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
  if (ctx.v2) return mountDeliveryV2(host, ctx);     // studio_editor_v2: the page as drawn with the editor's boards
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

// The Delivery check in the editor's look (Designs/Studio - Editor/spec.md, "Delivery check"): the top line with the file as one
// outlined button, the headline with problems first, the checks one row each, the stills (First, one tile per join, Last),
// the contact sheet and the workprint beside the master, and a side card with the file's facts, Publishing and the other
// formats. A file with no report says "Not checked" with a gold "Check this file". The same report as the older page.
async function mountDeliveryV2(host, ctx) {
  let disposed = false, project, resources, file = ctx.file || '', report = null, unchecked = false, problem = '', busy = false;
  let cuts = null, jobs = [], timer = null;     // which cut each file shows (studio_file_cuts), and the renders that are running
  const lineHost = el('div', { class: 'stv-cut-host', role: 'status' });
  const page = V.videoPage({ title: 'Delivery check', label: 'Delivery check', back: { label: 'Back to the timeline', action: () => ctx.openProject(ctx.videoId) } });
  const fileButton = el('button', { type: 'button', class: 'stv-btn', 'aria-haspopup': 'menu', 'aria-label': 'File to check', 'data-act': 'file' });
  if (ctx.features?.studio_file_cuts) { page.top.dataset.cuts = ''; page.top.querySelector('.stv-top-left').after(fileButton); }      // beside the title
  else page.top.querySelector('.stv-top-right').append(fileButton);
  host.replaceChildren(page.root); page.fit();
  page.main.append(el('p', { class: 'stv-meta', role: 'status', text: 'Loading...' }));
  const statusOf = r => (r?.status_label ? { label: r.status_label, tone: r.status_label === 'Posting blocked' ? 'problem' : r.status_label === 'Review incomplete' ? 'note' : r.status_label === 'Master checked' ? 'ok' : 'quiet', reasons: r.status_reasons || [] } : null);

  async function load() {
    [project, resources] = await Promise.all([api(`/api/videos/${ctx.videoId}`, { toast: false }), api(`${BASE}/videos/${ctx.videoId}/resources`, { toast: false })]);
    const finished = resources.renders.filter(f => FINISHED.test(f));
    const masters = finished.filter(f => isMaster(f) && f.endsWith('.mp4'));
    if (!finished.includes(file)) file = masters.at(-1) || finished.filter(f => f.endsWith('.mp4')).at(-1) || finished.at(-1) || '';
    report = file ? resources.delivery?.[file] || (resources.jobs || []).findLast(j => j.file === file && j.status === 'ready' && j.delivery)?.delivery || null : null;
    // The one label a person reads first (studio_delivery_status): read from the delivery route when this Kairos has it.
    if (file && report && ctx.features?.studio_delivery_status) { try { report = { ...report, ...(await api(`/api/videos/${ctx.videoId}/renders/${file}/delivery`, { toast: false })) }; } catch { /* the report stands without a label */ } }
    unchecked = !!file && (!report || (resources.publish?.[file] || '').includes('changed'));
    page.nameNode.textContent = project.title || '';
    if (ctx.features?.studio_file_cuts) {
      cuts = await api(`${BASE}/videos/${ctx.videoId}/cuts`, { toast: false }).catch(() => null);
      jobs = [...(resources.jobs || []).filter(j => j.id && C.liveJob(j))];
      watch();
    }
  }
  // While a newer cut of a file is being made, the line over the checks says how far it is; when it is done, the page reads again.
  function watch() {
    clearTimeout(timer);
    if (disposed || !jobs.some(C.liveJob)) return;
    timer = setTimeout(async () => {
      const said = await askJobs(jobs, jobId => api(`/api/video-jobs/${jobId}`, { toast: false }));
      if (disposed) return;
      jobs = jobs.map(j => said.find(s => s.id === j.id) || j);
      const failed = jobs.find(j => String(j.status).startsWith('failed:'));
      if (failed) toast(String(failed.status).slice(8), 'error');
      if (jobs.some(j => !C.liveJob(j))) { try { await load(); } catch { jobs = jobs.filter(C.liveJob); watch(); } if (!disposed) draw(); return; }
      drawLine(); watch();
    }, 2000);
  }
  async function openFile(name) { file = name; await load(); if (!disposed) draw(); }
  function drawLine() {
    const line = C.deliveryLine(cuts, file, jobs), key = line ? JSON.stringify(line) : '';
    if (lineHost.dataset.key === key) return;
    lineHost.dataset.key = key; lineHost.hidden = !line;
    if (!line) { lineHost.replaceChildren(); return; }
    const go = line.action ? el('button', { type: 'button', class: 'stv-btn stv-gold', 'data-act': line.open ? 'open-cut' : 'render-cut', text: line.action }) : null;
    go?.addEventListener('click', async () => {
      go.disabled = true;
      try {
        if (line.open) { await openFile(line.open); return; }
        const job = await call(`/api/videos/${ctx.videoId}/render`, 'POST', line.render);
        jobs = [...jobs.filter(j => j.id !== job.id), job]; drawLine(); watch();
      } catch (error) { toast(error.message, 'error'); } finally { if (go.isConnected) go.disabled = false; }
    });
    lineHost.replaceChildren(el('div', { class: 'stv-cut-line' }, [el('span', { class: 'stv-cut-line-words' }, [el('strong', { text: line.title }), ...(line.sub ? [el('span', { text: line.sub })] : [])]), ...(go ? [go] : [])]));
  }
  async function checkAgain() {
    problem = ''; busy = true; draw();
    try { await call(`/api/videos/${ctx.videoId}/renders/${file}/check`, 'POST'); await load(); toast('Checked.'); }
    catch (error) { problem = error.message; }
    busy = false; if (!disposed) draw();
  }
  const finishedFiles = () => resources.renders.filter(f => FINISHED.test(f));
  const entry = f => C.entryOf(cuts, f);
  const fileWords = f => cuts ? C.fileWords(cuts, f) : `Cut ${cutOf(f)} · ${isMaster(f) ? 'Master' : 'Workprint'} · ${aspectOf(f)}`;
  function drawFileButton() {
    fileButton.replaceChildren(...(ctx.features?.studio_file_cuts ? [icon('film')] : []), el('span', { text: file ? fileWords(file) : 'No file yet' }), ...(C.isOlder(entry(file)) ? [el('span', { class: 'stv-file-older', text: 'Older' })] : []));
    fileButton.disabled = !finishedFiles().length;
    fileButton.onclick = () => menu(fileButton, 'Finished files', cuts ? C.fileList(cuts, finishedFiles(), file) : finishedFiles().reverse().map(f => ({ value: f, name: fileWords(f), note: f, on: f === file })), item => openFile(item.value));
  }
  function checkRow(check) {
    const tone = check.note ? 'note' : check.ok ? 'ok' : 'problem', word = check.note ? 'Note' : check.ok ? 'Passed' : 'Problem';
    return el('li', { class: 'stv-check', 'data-check': check.id, 'data-ok': String(!!check.ok), 'data-tone': tone, ...(check.note ? { 'data-note': '' } : {}) }, [
      V.chip(word, tone), el('strong', { class: 'stv-check-name', text: check.label }), el('span', { class: 'stv-check-words', text: C.checkWords(entry(file), check.message) })]);
  }
  const tile = (still, caption, aspectName) => el('button', { type: 'button', class: 'stv-still', 'aria-label': `Open ${caption} full size`, onclick: () => showPicture(still.url, caption) },
    [el('span', { class: 'stu-media', 'data-aspect': aspectName }, [el('img', { src: still.url, alt: '' })]), el('span', { class: 'stv-still-cap', text: caption })]);
  function draw() {
    drawFileButton();
    const checks = report?.checks || [], groups = SL.checkGroups(report);
    const ordered = [...groups.problems, ...groups.notes, ...groups.passes];
    const parts = [groups.problems.length ? `${groups.problems.length} ${groups.problems.length === 1 ? 'problem' : 'problems'}` : '', `${groups.passes.length} passed`, groups.notes.length ? `${groups.notes.length} ${groups.notes.length === 1 ? 'note' : 'notes'}` : ''].filter(Boolean);
    const label = statusOf(report);
    const aspectName = aspectOf(file);
    const pairs = SL.joinPairs(report), ends = (report?.stills || []).filter(s => !s.join), first = ends.find(s => s.what === 'first frame'), last = ends.find(s => s.what === 'last frame') || (ends.length > 1 ? ends.at(-1) : null);
    const workprint = resources?.renders.filter(f => /-w\d+\.mp4$/.test(f) && aspectOf(f) === aspectName).at(-1);
    const moment = Math.min(16, Math.max(0, (report?.expected?.seconds || 0) / 2));
    const same = (f, name) => el('figure', { class: 'stv-same' }, [el('span', { class: 'stu-media', 'data-aspect': aspectOf(f) }, [el('img', { src: `/api/videos/${ctx.videoId}/renders/${f}/frame?t=${moment.toFixed(2)}`, alt: `${name} at ${clock(moment)}` })]), el('figcaption', { text: name })]);
    if (cuts) drawLine();
    page.main.replaceChildren(
      ...(cuts ? [lineHost] : []),
      ...(C.filmedLine(entry(file)) ? [el('p', { class: 'stv-meta', 'data-filmed': '', text: C.filmedLine(entry(file)) })] : []),
      ...(!file ? [el('div', { class: 'stv-cmp-notes' }, [el('strong', { text: 'Nothing to check yet' }), el('p', { text: 'Make a workprint or a master in the Render tab. Every finished file is checked when it is made.' })])] : []),
      ...(problem ? [el('div', { class: 'stv-cmp-notes', 'data-tone': 'problem', role: 'alert' }, [el('strong', { text: 'The checks could not run' }), el('p', { text: problem })])] : []),
      ...(file && unchecked ? [el('div', { class: 'stv-not-checked', role: 'status' }, [el('div', {}, [el('strong', { text: 'Not checked' }), el('p', { text: report ? 'This file changed after it was checked.' : (resources.publish?.[file]) || 'Check it before you save or post it.' })]),
        el('button', { type: 'button', class: cuts && C.deliveryLine(cuts, file, jobs)?.action ? 'stv-btn' : 'stv-btn stv-gold', 'data-act': 'check', disabled: busy, text: busy ? 'Checking...' : 'Check this file', onclick: checkAgain })])] : []),
      ...(report ? [
        el('div', { class: 'stv-head-line' }, [el('h2', { class: 'stv-headline', 'data-tone': groups.problems.length ? 'problem' : '', text: parts.join(' · ') }),
          ...(label ? [V.chip(label.label, label.tone, { 'data-status': label.label })] : []),
          el('span', { class: 'stv-dim stv-checked-when', text: `Checked ${checkedWhen(report.checked_at)}` })]),
        ...(label?.reasons.length ? [el('ul', { class: 'stv-reasons', 'aria-label': 'Why' }, label.reasons.map(r => el('li', { text: r })))] : []),
        el('ul', { class: 'stv-checks', 'aria-label': 'Checks' }, ordered.map(checkRow)),
        ...(first || pairs.length || last ? [el('h2', { class: 'stv-cmp-h', text: 'Stills' }),
          el('div', { class: 'stv-stills' }, [...(first ? [tile(first, 'First frame', aspectName)] : []),
            ...pairs.map(p => el('div', { class: 'stv-still stv-join', 'data-join': p.join }, [
              el('span', { class: 'stv-join-pair' }, [p.before ? el('button', { type: 'button', 'aria-label': `Open join ${p.join}, before, full size`, onclick: () => showPicture(p.before.url, `Join ${p.join}, before`) }, [el('span', { class: 'stu-media', 'data-aspect': aspectName }, [el('img', { src: p.before.url, alt: '' })])]) : '',
                p.after ? el('button', { type: 'button', 'aria-label': `Open join ${p.join}, after, full size`, onclick: () => showPicture(p.after.url, `Join ${p.join}, after`) }, [el('span', { class: 'stu-media', 'data-aspect': aspectName }, [el('img', { src: p.after.url, alt: '' })])]) : '']),
              el('span', { class: 'stv-still-cap', text: `Join ${p.join} · ${clock(p.time ?? p.before?.time ?? 0)}` })])),
            ...(last ? [tile(last, 'Last frame', aspectName)] : [])])] : []),
        ...(report.sheets?.length ? [el('h2', { class: 'stv-cmp-h', text: 'Contact sheet' }), el('button', { type: 'button', class: 'stv-sheet', 'aria-label': 'Open the contact sheet full size', onclick: () => showPicture(report.sheets[0].url, `Contact sheet ${clock(report.sheets[0].from)} to ${clock(report.sheets[0].to)}`) },
          [el('img', { src: report.sheets[0].url, alt: '' })])] : []),
        ...(file && isMaster(file) && workprint && file.endsWith('.mp4') ? [el('h2', { class: 'stv-cmp-h', text: `Workprint and master at ${clock(moment)}` }), el('div', { class: 'stv-sames' }, [same(workprint, 'Workprint'), same(file, 'Master')])] : [])] : []));
    drawSide(aspectName);
  }
  function drawSide(aspectName) {
    const sideRow = (name, ...value) => el('div', { class: 'stv-row' }, [el('span', { class: 'stv-row-label', text: name }), el('span', { class: 'stv-row-value' }, value)]);
    const still = report?.stills?.[0]?.url, digest = report?.sha256;
    const pub = file ? SL.publishState(file, report, resources.publish && file in resources.publish ? resources.publish[file] : undefined) : null;
    const pubWords = { ok: 'Can be posted', blocked: 'Blocked', unchecked: 'Not checked', draft: 'A draft' }[pub?.state] || 'Not checked';
    const others = ['9:16', '1:1', '16:9'].filter(a => a !== aspectName).map(a => {
      const slug = a.replace(':', '-'), found = resources.renders.filter(f => f.startsWith(slug + '-v') && f.endsWith('.mp4')).at(-1);
      const shows = found && entry(found);
      if (shows) {
        const size = resources.delivery?.[found]?.bytes, words = [shows.cut ? `Cut ${shows.cut}` : 'Cut unknown', size ? megabytes(size) : ''].filter(Boolean).join(' · ');
        return sideRow(a, el('span', { class: 'stv-dim', text: words }), el('a', { class: 'stv-icon', href: `/api/videos/${ctx.videoId}/renders/${found}`, download: shows.name, 'aria-label': `Save ${a}, ${words}`, title: `Save ${a}` }, [V.icon('save')]));
      }
      return found ? sideRow(a, el('a', { class: 'stv-btn stv-small', href: `/api/videos/${ctx.videoId}/renders/${found}`, download: found, 'aria-label': `Download ${a}`, text: 'Download' }))
        : sideRow(a, el('button', { type: 'button', class: 'stv-btn stv-small', 'data-make': a, text: 'Make', onclick: async () => { try { await call(`/api/videos/${ctx.videoId}/render`, 'POST', { aspect: a, mode: 'master' }); toast(`Making the ${a} master. It shows in the Render tab.`); } catch (error) { toast(error.message, 'error'); } } }));
    });
    const soundtrack = resources.renders.includes('soundtrack.wav');
    const shown = entry(file), older = C.isOlder(shown), save = shown?.cut ? `Save cut ${shown.cut}` : 'Save a copy';
    page.drawSide({ title: 'File',
      body: [el('span', { class: 'stu-media stv-side-frame', 'data-aspect': aspectName || '16:9' }, still ? [el('img', { src: still, alt: '' })] : resources.thumbnail ? [el('img', { src: `/api/videos/${ctx.videoId}/renders/${resources.thumbnail}`, alt: '' })] : []),
        sideRow('File', el('span', { class: 'stv-ell', text: shown?.name || file || 'None yet', title: shown?.name || file || '' })),
        sideRow('Size', el('span', { text: report?.bytes ? megabytes(report.bytes) : 'Unknown' })),
        sideRow('Made', el('span', { text: report?.checked_at ? checkedWhen(report.checked_at) : 'Unknown' })),
        sideRow('Fingerprint', ...(digest ? [el('code', { class: 'stv-code', title: digest, text: `${digest.slice(0, 6)}…${digest.slice(-4)}` }),
          el('button', { type: 'button', class: 'stv-icon', 'aria-label': 'Copy fingerprint', title: 'Copy fingerprint', onclick: async () => { await navigator.clipboard.writeText(digest); toast('Fingerprint copied.'); } }, [V.icon('copy')])] : [el('span', { class: 'stv-dim', text: 'Not recorded' })])),
        sideRow('Publishing', V.chip(older && pub?.state === 'ok' ? 'Older cut' : pubWords, older && pub?.state === 'ok' ? 'note' : pub?.state === 'ok' ? 'ok' : pub?.state === 'blocked' ? 'problem' : 'quiet', { 'data-publish': pub?.state || 'unchecked', title: pub?.words || '' })),
        ...(file ? [el('h3', { class: 'stv-side-h', text: 'Other formats' }), ...others, ...(soundtrack ? [sideRow('Soundtrack', el('a', { class: 'stv-btn stv-small', href: `/api/videos/${ctx.videoId}/renders/soundtrack.wav`, download: 'soundtrack.wav', text: cuts ? 'WAV' : 'Download', ...(cuts ? { 'aria-label': 'Save the soundtrack as WAV' } : {}) }))] : [])] : [])],
      foot: file ? [el('button', { type: 'button', class: 'stv-wide', 'data-act': 'check-again', disabled: busy, text: 'Check again', onclick: checkAgain }),
        el('a', { class: older ? 'stv-wide' : 'stv-wide stv-gold', 'data-act': 'save-copy', href: `/api/videos/${ctx.videoId}/renders/${file}`, download: shown?.name || file, text: save })] : [] });
  }
  try { await load(); } catch (error) { if (!disposed) page.main.replaceChildren(el('p', { role: 'alert', text: error.message })); return () => { disposed = true; clearTimeout(timer); page.dispose(); }; }
  if (!disposed) draw();
  return () => { disposed = true; clearTimeout(timer); page.dispose(); };
}
