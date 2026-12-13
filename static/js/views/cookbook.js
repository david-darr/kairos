import { api, el, toast } from "../api.js";
import { segmented, dotMatrix } from '../kairosParts.js';
import { workspaceConfirm as confirmDialog, workspaceEmpty as emptyState } from '../workspaceParts.js';
import { openModelSetup } from '../modelSetup.js';
import { createMascot } from '../mascot.js';
import { phoneDetails } from '../phoneRowDetails.js';
const phoneCookbook = () => window.matchMedia('(max-width: 768px)').matches;

function modelRow(card, model, primary, extras, running) {

  const row = card.firstElementChild;
  row.prepend(el('span', { class: 'workspace-phone-only cookbook-model-tile', text: model.name.charAt(0).toUpperCase(), 'aria-hidden': 'true' }));
  const actions = primary.parentElement;
  const advanced = extras.map(control => {
    const host = el('div', { class: 'cookbook-model-options' });
    control.before(host); host.append(control); return host;
  });
  const more = el('button', { type: 'button', class: 'workspace-phone-only cookbook-model-more', text: '…', 'aria-label': `${model.name} options`,
    onclick: () => phoneDetails(model.name, advanced, more) });
  actions.append(more);
  const name = card.querySelector('.title'), meta = card.querySelector('.meta');
  name.replaceChildren(el('span', { class: 'cookbook-desktop-meta', text: name.textContent }),
    el('span', { class: 'workspace-phone-only', text: model.name }));
  meta.replaceChildren(el('span', { class: 'cookbook-desktop-meta', text: meta.textContent }),
    el('span', { class: 'workspace-phone-only', text: [Number.isFinite(model.size) ? `${(model.size / 1e9).toFixed(1)} GB` : '', running ? 'running' : 'installed'].filter(Boolean).join(' · ') }));
}

function modelCount(section, models) {

  const known = models.every(m => Number.isFinite(m.size));
  section.querySelector('.title').append(el('small', { class: 'workspace-phone-only cookbook-model-count',
    text: `${models.length} model${models.length === 1 ? '' : 's'}${known ? ` · ${(models.reduce((sum, m) => sum + m.size, 0) / 1e9).toFixed(1)} GB` : ''}` }));
}

function browseCatalog(section, grid) {

  const browse = el('button', { type: 'button', class: 'workspace-phone-only phone-section-link', text: 'Browse all', onclick: () => {
    grid.classList.toggle('cookbook-show-all'); browse.textContent = grid.classList.contains('cookbook-show-all') ? 'Show less' : 'Browse all';
  } });
  section.querySelector('.title').append(browse);
}

// The progress line is made once and changed in place: the label's text, and only the dots that change colour. The dots are the
// phone's decoration (workspace-phone-only hides them elsewhere), so they are made only while the layout is a phone's.
function downloadProgress(host, pct, label) {
  const phone = phoneCookbook();
  let now = host._download;
  if (!now || !now.text.isConnected || now.text.parentNode !== host) {
    host.replaceChildren();
    now = host._download = { text: document.createTextNode(label), label, pct: undefined, phone: undefined, dots: null };
    host.append(now.text);
  }
  if (now.label !== label) { now.text.nodeValue = label; now.label = label; }
  if (now.pct === pct && now.phone === phone && (!now.dots || now.dots.isConnected)) return;
  now.pct = pct; now.phone = phone;
  if (pct == null || !phone) { now.dots?.remove(); now.dots = null; return; }
  const lit = Math.round(pct * 24 / 100);
  if (!now.dots || !now.dots.isConnected) {
    now.dots = dotMatrix({ rows: 1, cols: 24, cells: Array.from({ length: 24 }, (_, i) => i < lit ? 'b' : 'empty'), label: `Downloading, ${pct} percent` });
    now.dots.classList.add('workspace-phone-only', 'cookbook-progress');
    host.append(now.dots);
    return;
  }
  now.dots.setAttribute('aria-label', `Downloading, ${pct} percent`);
  [...now.dots.children].forEach((cell, i) => {
    const wanted = i < lit ? 'rd-dot rd-dot-b' : 'rd-dot rd-dot-empty';
    if (cell.className !== wanted) cell.className = wanted;
  });
}

// Cookbook (David's ask 2026-09-01: "can we develop the cookbook tab now")
// — browse/pull/manage local models. Two backends, toggled via a segmented
// tab pair (David's follow-up ask same day: "shouldn't we add something
// for users that dont want to download Ollama, why dont we do what
// Odysseus and other ai harnesses such as Hermes does"):
//   - Ollama (core/ollama_client.py) — the original build, needs Ollama
//     installed separately.
//   - Built-in Engine (core/llamacpp_engine.py) — a real `llama-cpp-python
//     [server]` subprocess over a directly-downloaded GGUF file, no
//     separate app install at all. Proven end-to-end live (real GGUF
//     download, real server spawn, real chat completion) before this UI
//     was written.
// Both register into the exact same Settings model-endpoint system, so
// either path ends up as a normal "local" model in the chat model picker.

let activeSection = "ollama";
let ollamaPollTimer = null;
let enginePollTimer = null;

// Onboarding hands its local choice to Cookbook's existing engine. The
// backend owns completion so leaving the guide never stops the download.
export async function mountModelRecommendation(host, { onReturn, signal } = {}) {
  const item = await api('/api/cookbook/engine/recommendation', { signal });
  if (signal?.aborted || !host.isConnected) return () => {};
  let disposed = false, timer;
  const progress = el('p', { class: 'meta', role: 'status' });
  const statusPath = `/api/cookbook/engine/setup/${encodeURIComponent(item.name)}/status`;
  async function poll() {
    if (disposed || signal?.aborted || !host.isConnected) return;
    try {
      const result = await api(statusPath, { signal });
      if (disposed || signal?.aborted) return;
      if (result.status === 'error') { progress.textContent = result.error; start.disabled = false; return; }
      if (result.status === 'connected') {
        progress.textContent = 'Your local model is connected. Pick it from the model menu above the chat box.';
        document.dispatchEvent(new CustomEvent('kairos:models-changed', { detail: result })); return;
      }
      progress.textContent = result.status === 'starting' ? 'Starting your local model...' :
        `Downloading in the background, you can start with it when it's done.${result.total ? ` ${Math.round(result.completed / result.total * 100)}%` : ''}`;
      timer = setTimeout(poll, 1500);
    } catch (error) { if (!signal?.aborted && !disposed) { progress.textContent = error.message; start.disabled = false; } }
  }
  const start = el('button', { class: 'btn', text: item.downloaded ? 'Use this model' : 'Download in the background', onclick: async () => {
    const approved = await confirmDialog({ title: item.downloaded ? 'Start the local model?' : 'Download this model?',
      message: item.downloaded ? 'Cookbook will start this model and connect it to Kairos.' : `Cookbook will download about ${(item.estimated_download_bytes / 1e9).toFixed(1)} GB from ${item.url}, then start it and connect it to Kairos.`,
      confirmLabel: item.downloaded ? 'Start model' : 'Download model', danger: false });
    if (!approved || disposed || signal?.aborted) return;
    start.disabled = true;
    try {
      await api(`/api/cookbook/engine/setup/${encodeURIComponent(item.name)}`, { method: 'POST', signal });
      progress.textContent = "Downloading in the background, you can start with it when it's done.";
      await poll();
    } catch (error) { if (!signal?.aborted && !disposed) { progress.textContent = error.message; start.disabled = false; } }
  } });
  host.replaceChildren(el('h4', { text: item.label }),
    el('p', { text: `${item.params}. About ${(item.estimated_download_bytes / 1e9).toFixed(1)} GB to download (estimate). ${(item.disk_free_bytes / 1e9).toFixed(1)} GB free on disk.` }),
    el('p', { text: 'Runs on this computer without an account. It is useful for simple conversations, but can struggle with long tasks and tools. Keep Kairos open while it downloads.' }),
    start, progress, el('button', { class: 'btn quiet', text: 'Return to setup', onclick: onReturn }));
  if (!item.downloaded && item.disk_free_bytes < item.estimated_download_bytes * 2) {
    start.disabled = true; progress.textContent = 'Free up at least 0.8 GB of disk space, then try again.';
  }
  return () => { disposed = true; clearTimeout(timer); };
}

export async function render(container) {
  container.innerHTML = "";
  clearPolls();

  const header = el("div", { class: "view-header" }, [
    el("div", {}, [
      el("h2", { text: "Cookbook" }),
      el("div", { class: "sub", text: phoneCookbook() ? 'Local models on this computer' : "Browse, download, and manage local models." }),
    ]),
  ]);
  const guide = el('button', { type: 'button', class: 'btn workspace-phone-only workspace-round', 'aria-label': 'Setup guide', onclick: () => openModelSetup() });
  guide.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5M12 16.5v.5"/></svg>';
  header.append(guide);

  const tabs = el("div", { class: "segmented-tabs" });
  const body = el("div", { class: 'cookbook-body' });

  function renderTabs() {
    tabs.innerHTML = "";
    tabs.append(segmented({ label: 'Local model backend', value: activeSection,
      options: [{ value: 'ollama', text: 'Ollama' }, { value: 'engine', text: 'Built-in Engine' }], onChange: switchSection }));
    return;

  }

  async function switchSection(id) {
    clearPolls();
    activeSection = id;
    renderTabs();
    body.innerHTML = "";
    if (id === "ollama") await renderOllamaSection(body);
    else await renderEngineSection(body);
  }

  const wrap = el("div", { class: "view-constrained" }, [header, tabs, body]);
  container.append(wrap);
  await switchSection(activeSection);

  return clearPolls;
}

function clearPolls() {
  ollamaWatch++; engineWatch++;
  if (ollamaPollTimer) { clearTimeout(ollamaPollTimer); ollamaPollTimer = null; }
  if (enginePollTimer) { clearTimeout(enginePollTimer); enginePollTimer = null; }
}

// -- Ollama backend -----------------------------------------------------

async function renderOllamaSection(container) {
  const status = await api("/api/cookbook/status");
  if (!status.reachable) {
    container.appendChild(
      el("div", { class: "coming-soon" }, [
        el("h3", { text: "Ollama not reachable" }),
        el("p", { text: "This backend manages models through a local Ollama server (http://localhost:11434), and it's either not installed or not running." }),
        el("p", { text: "Install it from ollama.com and make sure it's running, or switch to the Built-in Engine tab above — that one needs no separate install at all." }),
      ]),
    );
    return;
  }

  const installedSection = el("div", { style: "margin-top:18px;" });
  const catalogSection = el("div", { style: "margin-top:18px;" });
  installedSection.classList.add('cookbook-installed');
  catalogSection.classList.add('cookbook-catalog');
  container.append(installedSection, catalogSection);
  await refreshOllamaInstalled(installedSection, catalogSection);
  await renderOllamaCatalog(catalogSection, installedSection);
}

async function refreshOllamaInstalled(installedSection, catalogSection) {
  installedSection.innerHTML = "";
  installedSection.appendChild(el("div", { class: "title", style: "margin-bottom:8px;", text: "Installed" }));

  let installed, running;
  try {
    [installed, running] = await Promise.all([
      api("/api/cookbook/installed"),
      api("/api/cookbook/running"),
    ]);
  } catch (e) {
    installedSection.appendChild(el("div", { class: "empty-state", text: "Couldn't reach Ollama: " + e.message }));
    return;
  }

  const runningNames = new Set(running.map((r) => r.name));
  modelCount(installedSection, installed);
  const statusCard = el('section', { class: 'cookbook-status workspace-phone-only' }, [
    el('div', { class: 'cookbook-status-line' }, [el('span', { class: 'cookbook-status-dot', 'aria-hidden': 'true' }),
      el('strong', { text: 'Ollama is running' }), el('code', { text: 'localhost:11434' })]),
  ]);
  for (const model of running) statusCard.append(el('div', { class: 'cookbook-running' }, [
    document.documentElement.dataset.mascot !== 'off' ? createMascot({ state: 'working', size: 36, decorative: true }) : null,
    el('div', {}, [el('small', { text: 'Running now' }), el('strong', { text: model.name }),
      el('code', { text: model.size ? `${(model.size / 1e9).toFixed(1)} GB` : '' })]),
  ]));
  installedSection.prepend(statusCard);

  if (installed.length === 0) {
    installedSection.appendChild(emptyState({ title: 'No models installed yet', text: 'Choose a local model from the catalog.',
      action: { text: 'Browse catalog', onClick: () => catalogSection.scrollIntoView({ block: 'start' }) } }));
    return;
  }

  const installedList = el('div', { class: 'cookbook-installed-list' });
  installedSection.append(installedList);
  for (const m of installed) {
    const sizeGb = (m.size / 1e9).toFixed(1);
    const delBtn = el("button", { class: "btn danger", text: "Delete", onclick: async () => {
      const ok = await confirmDialog({
        title: "Delete this model?",
        message: `${m.name} (${sizeGb} GB) will be removed from disk. You'd need to re-download it to use it again.`,
        confirmLabel: "Delete model",
      });
      if (!ok) return;
      await api(`/api/cookbook/models/${encodeURIComponent(m.name)}`, { method: "DELETE" });
      await refreshOllamaInstalled(installedSection, catalogSection);
      toast(`${m.name} deleted`, "success");
    }});
    const registerBtn = el("button", { class: "btn", text: "Use in Chat", onclick: async () => {
      registerBtn.disabled = true; registerBtn.textContent = "Adding...";
      await api("/api/cookbook/register", { method: "POST", body: JSON.stringify({ name: m.name }) });
      registerBtn.textContent = "Added — see Settings";
    }});
    const card = el("div", { class: "glass bracket card", style: "margin-bottom:8px;", "data-mobile-row": "" }, [
      el("div", { class: "card-row" }, [
        el("div", {}, [
          el("div", { class: "title", style: "font-size:12.5px;", text: m.name + (runningNames.has(m.name) ? " · running" : "") }),
          el("div", { class: "meta", text: `${sizeGb} GB` }),
        ]),
        el("div", { class: "card-row", style: "gap:6px;" }, [registerBtn, delBtn]),
      ]),
    ]);
    installedList.appendChild(card);
    modelRow(card, m, registerBtn, [delBtn], runningNames.has(m.name));
  }
}

async function renderOllamaCatalog(catalogSection, installedSection) {
  catalogSection.innerHTML = "";
  catalogSection.appendChild(el("div", { class: "title", style: "margin-bottom:8px;", text: "Catalog" }));
  catalogSection.appendChild(el("div", { class: "meta", style: "margin-bottom:10px;", text: "A curated list, not a live search of every model Ollama offers." }));

  const catalog = await api("/api/cookbook/catalog");
  const grid = el("div", { style: "display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;" });
  grid.classList.add('cookbook-catalog-list');
  catalogSection.appendChild(grid);
  browseCatalog(catalogSection, grid);

  for (const item of catalog) {
    const statusEl = el("span", { class: "meta" });
    const pullBtn = el("button", { class: "btn", text: "Pull" });
    pullBtn.addEventListener("click", async () => {
      pullBtn.disabled = true;
      await api(`/api/cookbook/pull/${encodeURIComponent(item.name)}`, { method: "POST" });
      watchOllamaPull(item.name, statusEl, pullBtn, installedSection, catalogSection);
    });
    const card = el("div", { class: "glass bracket card rd-enter-rise", "data-mobile-row": "" }, [
      el("div", { class: "title", style: "font-size:12.5px;", text: `${item.label} (${item.params})` }),
      el("div", { class: "meta", style: "margin:4px 0 8px;", text: item.description }),
      el("div", { class: "card-row" }, [statusEl, pullBtn]),
    ]);
    grid.appendChild(card);
  }
}

// The next read is asked for a second after the last one has been answered (it was every second whatever the answer's wait, so a slow
// answer let reads pile up); a newer watch or leaving the page ends this one even while a read is out.
let ollamaWatch = 0, engineWatch = 0;
function watchOllamaPull(name, statusEl, pullBtn, installedSection, catalogSection) {
  if (ollamaPollTimer) clearTimeout(ollamaPollTimer);
  const mine = ++ollamaWatch;
  const tick = async () => {
    let progress;
    try { progress = await api(`/api/cookbook/pull/${encodeURIComponent(name)}/status`); }
    catch { if (mine === ollamaWatch) ollamaPollTimer = setTimeout(tick, 1000); return; }   // a failed read tries again, as the interval did
    if (mine !== ollamaWatch) return;
    if (progress.status === "error") {
      statusEl.textContent = "Failed: " + (progress.error || "unknown error");
      statusEl.style.color = "var(--danger)";
      pullBtn.disabled = false;
      ollamaPollTimer = null;
      return;
    }
    if (progress.done) {
      statusEl.textContent = "Done.";
      ollamaPollTimer = null;
      await refreshOllamaInstalled(installedSection, catalogSection);
      return;
    }
    const pct = progress.total ? Math.round((progress.completed / progress.total) * 100) : null;
    downloadProgress(statusEl, pct, pct != null ? `${progress.status} ${pct}%` : (progress.status || "pulling..."));
    ollamaPollTimer = setTimeout(tick, 1000);
  };
  ollamaPollTimer = setTimeout(tick, 1000);
}

// -- Built-in engine backend ---------------------------------------------

async function renderEngineSection(container) {
  container.appendChild(el("div", { class: "meta", style: "margin:0 0 14px;", text: "No separate app to install — models download directly and run through a bundled local server (llama.cpp)." }));

  const statusRow = el("div", {});
  statusRow.classList.add('cookbook-engine-status');
  const downloadedSection = el("div", { style: "margin-top:18px;" });
  const catalogSection = el("div", { style: "margin-top:18px;" });
  downloadedSection.classList.add('cookbook-installed');
  catalogSection.classList.add('cookbook-catalog');
  container.append(statusRow, downloadedSection, catalogSection);

  await refreshEngineStatus(statusRow, downloadedSection);
  await refreshEngineDownloaded(downloadedSection, catalogSection, statusRow);
  await renderEngineCatalog(catalogSection, downloadedSection, statusRow);
}

async function refreshEngineStatus(statusRow, downloadedSection) {
  statusRow.innerHTML = "";
  const st = await api("/api/cookbook/engine/status");
  if (st.running) {
    const stopBtn = el("button", { class: "btn danger", text: "Stop", onclick: async () => {
      await api("/api/cookbook/engine/stop", { method: "POST" });
      await refreshEngineStatus(statusRow, downloadedSection);
      await refreshEngineDownloaded(downloadedSection, null, statusRow);
    }});
    statusRow.appendChild(
      el("div", { class: "glass bracket card" }, [
        el("div", { class: "card-row" }, [
          el("div", {}, [
            el("div", { class: "cookbook-running-label workspace-phone-only", text: 'Running now' }),
            el("div", { class: "title", style: "font-size:12.5px;", text: `Running: ${st.model}` }),
            el("div", { class: "meta", text: st.base_url }),
          ]),
          stopBtn,
        ]),
      ]),
    );
    statusRow.append(el('section', { class: 'cookbook-status workspace-phone-only' }, [
      el('div', { class: 'cookbook-status-line' }, [el('span', { class: 'cookbook-status-dot', 'aria-hidden': 'true' }),
        el('strong', { text: 'Built-in engine is running' }), el('code', { text: st.base_url })]),
      el('div', { class: 'cookbook-running' }, [
        document.documentElement.dataset.mascot !== 'off' ? createMascot({ state: 'working', size: 36, decorative: true }) : null,
        el('div', {}, [el('small', { text: 'Running now' }), el('strong', { text: st.model })]),
        el('button', { type: 'button', class: 'btn', text: 'Stop', onclick: () => stopBtn.click() }),
      ]),
    ]));
  } else {
    statusRow.appendChild(el("div", { class: "meta", text: "No model currently running." }));
  }
}

async function refreshEngineDownloaded(downloadedSection, catalogSection, statusRow) {
  downloadedSection.innerHTML = "";
  downloadedSection.appendChild(el("div", { class: "title", style: "margin-bottom:8px;", text: phoneCookbook() ? 'Installed' : "Downloaded" }));

  const downloaded = await api("/api/cookbook/engine/downloaded");
  modelCount(downloadedSection, downloaded);
  const st = await api("/api/cookbook/engine/status");
  if (downloaded.length === 0) {
    downloadedSection.appendChild(emptyState({ title: 'No models downloaded yet', text: 'Choose a model to run on this computer.',
      action: { text: 'Browse catalog', onClick: () => catalogSection?.scrollIntoView({ block: 'start' }) } }));
    return;
  }

  const installedList = el('div', { class: 'cookbook-installed-list' });
  downloadedSection.append(installedList);
  for (const m of downloaded) {
    const sizeGb = (m.size / 1e9).toFixed(1);
    const isRunning = st.running && st.model === m.name;
    const startBtn = el("button", { class: "btn", text: isRunning ? "Running" : "Start", disabled: isRunning, onclick: async () => {
      startBtn.disabled = true; startBtn.textContent = "Starting...";
      try {
        await api(`/api/cookbook/engine/start/${encodeURIComponent(m.name)}`, { method: "POST" });
        toast(`${m.name} started`, "success");
      } catch (e) {
        toast(`Couldn't start ${m.name}: ${e.message}`, "error");
      }
      await refreshEngineStatus(statusRow, downloadedSection);
      await refreshEngineDownloaded(downloadedSection, catalogSection, statusRow);
    }});
    const registerBtn = el("button", { class: "btn", text: "Use in Chat", disabled: !isRunning, onclick: async () => {
      registerBtn.disabled = true; registerBtn.textContent = "Adding...";
      await api("/api/cookbook/engine/register", { method: "POST", body: JSON.stringify({ name: m.name }) });
      registerBtn.textContent = "Added — see Settings";
    }});
    const delBtn = el("button", { class: "btn danger", text: "Delete", onclick: async () => {
      const ok = await confirmDialog({
        title: "Delete this model?",
        message: `${m.name} (${sizeGb} GB) will be removed from disk${isRunning ? " and stopped" : ""}. You'd need to re-download it to use it again.`,
        confirmLabel: "Delete model",
      });
      if (!ok) return;
      await api(`/api/cookbook/engine/models/${encodeURIComponent(m.name)}`, { method: "DELETE" });
      await refreshEngineStatus(statusRow, downloadedSection);
      await refreshEngineDownloaded(downloadedSection, catalogSection, statusRow);
      toast(`${m.name} deleted`, "success");
    }});
    const card = el("div", { class: "glass bracket card", style: "margin-bottom:8px;", "data-mobile-row": "" }, [
      el("div", { class: "card-row" }, [
        el("div", {}, [
          el("div", { class: "title", style: "font-size:12.5px;", text: m.name + (isRunning ? " · running" : "") }),
          el("div", { class: "meta", text: `${sizeGb} GB` }),
        ]),
        el("div", { class: "card-row", style: "gap:6px;" }, [startBtn, registerBtn, delBtn]),
      ]),
    ]);
    installedList.appendChild(card);
    modelRow(card, m, registerBtn, [startBtn, delBtn], isRunning);
  }
}

async function renderEngineCatalog(catalogSection, downloadedSection, statusRow) {
  catalogSection.innerHTML = "";
  catalogSection.appendChild(el("div", { class: "title", style: "margin-bottom:8px;", text: "Catalog" }));
  catalogSection.appendChild(el("div", { class: "meta", style: "margin-bottom:10px;", text: "A curated list of GGUF models, each verified reachable before being listed." }));

  const catalog = await api("/api/cookbook/engine/catalog");
  const grid = el("div", { style: "display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;" });
  grid.classList.add('cookbook-catalog-list');
  catalogSection.appendChild(grid);
  browseCatalog(catalogSection, grid);

  for (const item of catalog) {
    const statusEl = el("span", { class: "meta" });
    const downloadBtn = el("button", { class: "btn", text: phoneCookbook() ? 'Pull' : "Download" });
    downloadBtn.addEventListener("click", async () => {
      downloadBtn.disabled = true;
      await api(`/api/cookbook/engine/download/${encodeURIComponent(item.name)}`, { method: "POST" });
      watchEngineDownload(item.name, statusEl, downloadBtn, downloadedSection, catalogSection, statusRow);
    });
    const card = el("div", { class: "glass bracket card rd-enter-rise", "data-mobile-row": "" }, [
      el("div", { class: "title", style: "font-size:12.5px;", text: `${item.label} (${item.params})` }),
      el("div", { class: "meta", style: "margin:4px 0 8px;", text: item.description }),
      el("div", { class: "card-row" }, [statusEl, downloadBtn]),
    ]);
    grid.appendChild(card);
  }
}

function watchEngineDownload(name, statusEl, downloadBtn, downloadedSection, catalogSection, statusRow) {
  if (enginePollTimer) clearTimeout(enginePollTimer);
  const mine = ++engineWatch;
  const tick = async () => {
    let progress;
    try { progress = await api(`/api/cookbook/engine/download/${encodeURIComponent(name)}/status`); }
    catch { if (mine === engineWatch) enginePollTimer = setTimeout(tick, 1000); return; }   // a failed read tries again, as the interval did
    if (mine !== engineWatch) return;
    if (progress.status === "error") {
      statusEl.textContent = "Failed: " + (progress.error || "unknown error");
      statusEl.style.color = "var(--danger)";
      downloadBtn.disabled = false;
      enginePollTimer = null;
      return;
    }
    if (progress.done) {
      statusEl.textContent = "Done.";
      enginePollTimer = null;
      await refreshEngineDownloaded(downloadedSection, catalogSection, statusRow);
      return;
    }
    const pct = progress.total ? Math.round((progress.completed / progress.total) * 100) : null;
    downloadProgress(statusEl, pct, pct != null ? `Downloading ${pct}%` : "Downloading...");
    enginePollTimer = setTimeout(tick, 1000);
  };
  enginePollTimer = setTimeout(tick, 1000);
}
