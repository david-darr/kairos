import { api, el, toast } from "./api.js";
import { mobileOn, phone } from "./mobileShared.js";
import { openMobileSheet } from "./mobileSheet.js";
import { createVaultStore } from "./vaultStore.js";
import { icon, renderVaultBody, breadcrumb, noteMeta, propertyPills, askKairos } from "./vaultReader.js";
import { mountVaultEditor } from "./vaultEditor.js";

// Library > Vault > Map. First built 2026-09-01 as a port of the original
// Kairos kiosk's force graph (same radial-tree start and light physics,
// restyled onto the app's tokens). Library Vault Polish (2026-10-22) made
// it draw ideas, not folders: link edges are clearly visible with a
// direction tick, folder spokes are faint or hidden, nodes grow with their
// backlinks and take their `project` colour, filters narrow it, focus mode
// shows the notes around one note, and the side panel is the shared reader.

const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const PALETTE = Array.from({ length: 8 }, (_, i) => `--chart-${i + 1}`);
const RING = 95;
const SETTLE_TICKS = 240;
const SETTLE_SLICE_MS = 8;   // reduced motion: how long one slice of the settling run may take
// Once settled, the map keeps breathing: every note drifts a few pixels around
// where it rests, so the map never looks frozen. Big maps update at half rate.
const DRIFT_AMPLITUDE = 4;
const DRIFT_SPEED = .0007;
const DRIFT_FULL_RATE_NODES = 400;
export const LINK_ALPHA = .45;

function topFolder(node) { return (node.folder || "").split("/")[0] || "Vault root"; }
function hashIndex(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return hash % PALETTE.length;
}

function radialLayout(nodes, edges, rootId) {
  const byId = {};
  nodes.forEach((n) => { byId[n.id] = n; });
  const childrenOf = {};
  edges.forEach((e) => {
    if (e.kind !== "contains" || !byId[e.source] || !byId[e.target]) return;
    (childrenOf[e.source] = childrenOf[e.source] || []).push(e.target);
  });
  const weightCache = {};
  function weight(id) {
    if (weightCache[id] !== undefined) return weightCache[id];
    const kids = childrenOf[id];
    const w = !kids || !kids.length ? 1 : kids.reduce((sum, c) => sum + weight(c), 0);
    weightCache[id] = w;
    return w;
  }
  function place(id, depth, a0, a1) {
    const node = byId[id];
    if (!node) return;
    const angle = (a0 + a1) / 2;
    node.x = Math.cos(angle) * depth * RING;
    node.y = Math.sin(angle) * depth * RING;
    node.vx = 0; node.vy = 0; node.fixed = false;
    const kids = (childrenOf[id] || []).slice().sort((p, q) => {
      const pn = byId[p], qn = byId[q];
      if (pn.type !== qn.type) return pn.type === "folder" ? -1 : 1;
      return pn.name.localeCompare(qn.name);
    });
    let total = 0;
    const weights = kids.map((c) => { const w = weight(c); total += w; return w; });
    let cursor = a0;
    kids.forEach((c, i) => { const slice = (a1 - a0) * (weights[i] / total); place(c, depth + 1, cursor, cursor + slice); cursor += slice; });
  }
  place(rootId, 0, 0, Math.PI * 2);
  return byId;
}

// Focus mode: rings by link distance from the focused note.
function focusLayout(nodes, hops) {
  const rings = new Map();
  for (const n of nodes) { const d = hops.get(n.id) ?? 0; if (!rings.has(d)) rings.set(d, []); rings.get(d).push(n); }
  for (const [d, ring] of rings) ring.forEach((n, i) => {
    const angle = (i / ring.length) * Math.PI * 2 + d * .5;
    n.x = Math.cos(angle) * d * 150; n.y = Math.sin(angle) * d * 150; n.vx = 0; n.vy = 0; n.fixed = false;
  });
  const byId = {};
  nodes.forEach((n) => { byId[n.id] = n; });
  return byId;
}

// The ring (Library Redesign 2.4, the Library's centre pane): the whole vault as one circle at any size. Notes sit on
// rings inside it, grouped by project or top folder into sectors; each group is a coloured arc around the edge. A
// picked or hovered note lights its links and dims every unrelated dot to 25%; a hover card names the dot.
const RING_R = 300;
const RING_DIM = .25;
function ringLayout(nodes, groupOf, order) {
  const notes = nodes.filter(n => n.type === "note");
  const groups = new Map(order.map(name => [name, []]));
  for (const n of notes) { const g = groupOf(n); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(n); }
  const used = [...groups].filter(([, list]) => list.length);
  const total = notes.length || 1;
  const rings = Math.max(3, Math.min(9, Math.ceil(Math.sqrt(total / 10))));
  const radii = Array.from({ length: rings }, (_, i) => RING_R * (.34 + .6 * (rings === 1 ? 1 : i / (rings - 1))));
  // Each group's share of the circle follows its size, with a floor so a small group still shows.
  const floor = Math.min(.04, 1 / Math.max(used.length, 1) / 2);
  const shares = used.map(([, list]) => Math.max(floor, list.length / total));
  const sum = shares.reduce((a, b) => a + b, 0) || 1;
  const arcs = [];
  let angle = -Math.PI / 2;
  used.forEach(([name, list], gi) => {
    const span = shares[gi] / sum * Math.PI * 2;
    arcs.push({ name, start: angle, end: angle + span });
    list.sort((a, b) => a.name.localeCompare(b.name));
    list.forEach((n, i) => {
      const a = angle + span * (i + .5) / list.length;
      const r = radii[(i * 11 + gi) % rings]; // 11 shares no factor with 3 to 9 rings, so a group spreads over all of them
      n.x = Math.cos(a) * r; n.y = Math.sin(a) * r; n.vx = 0; n.vy = 0; n.fixed = false;
      n.homeX = n.x; n.homeY = n.y;
    });
    angle += span;
  });
  for (const n of nodes) if (n.type !== "note") { n.x = 0; n.y = 0; n.vx = 0; n.vy = 0; }
  const byId = {};
  nodes.forEach((n) => { byId[n.id] = n; });
  return { byId, arcs, radii };
}

// ring: the Library's circle (above), drawn in the Vault's centre pane. onOpenNote(id): a dot was chosen there.
export function createVaultGraph(container, { store = createVaultStore(), focus = null, depth = 1, select = null, onBrowse, ring = false, onOpenNote } = {}) {
  let sim = null; // { nodes, edges, byId } currently laid out
  let raf = null, disposed = false, onScreen = true, lastFrame = 0, frameSkip = false, settledTicks = 0, autoFit = true, drag = null, pointerDown = null;
  let selectedId = null, hoveredId = null, viewportWidth = 0, viewportHeight = 0, editor = null, peek = null, panelNote = null;
  const transform = { x: 0, y: 0, scale: 1 };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const filters = { orphans: false, hideFolders: false, hideDaily: false, projects: new Set() };
  let focusId = focus, focusDepth = Math.max(1, Math.min(3, depth || 1));
  let colorGroups = new Map();
  let ringShape = null;   // { arcs, radii } of the ring layout

  const canvas = el("canvas", { id: "vault-graph-canvas", "aria-label": "Vault map. Use search or the note list to open notes." });
  const panelBody = el("div", { class: "vault-panel-body" });
  const closeBtn = el("button", { class: "btn quiet", type: "button", text: "Close" });
  const resizeHandle = el("div", { class: "vault-panel-resize-handle" });
  const panel = el("div", { class: "vault-panel", role: "region", "aria-label": "Note" }, [resizeHandle, el("div", { class: "vault-panel-top" }, [closeBtn]), panelBody]);
  const search = el("input", { class: "vault-search", type: "search", placeholder: "Find a note or folder", "aria-label": "Search vault", autocomplete: "off" });
  search.dataset.pageSearch = "true";
  const searchResults = el("div", { class: "vault-search-results" });
  const counts = el("span", { class: "vault-counts", text: "Loading your map..." });
  const browseBtn = el("button", { class: "vault-mode-pill", type: "button", title: "Back to the note list" }, [icon("home"), el("span", { text: "Browse" })]);
  const fitBtn = el("button", { class: "btn quiet", type: "button", text: "Fit view" });
  const filterRow = el("div", { class: "vault-map-filters", role: "group", "aria-label": "Map filters" });
  const legend = el("div", { class: "vault-map-legend", role: "group", "aria-label": "Colour by project" });
  const focusBar = el("div", { class: "vault-focus-bar", hidden: true });
  const foldersBtn = el("button", { class: "btn quiet", type: "button", text: "All folders", title: "Open the vault's folders in the panel" });
  const toolbar = el("div", { class: "vault-toolbar" }, [browseBtn, search, fitBtn, foldersBtn]);
  const wrap = el("div", { class: "vault-graph-wrap" }, [canvas, toolbar, el("div", { class: "vault-map-controls" }, [focusBar, filterRow, legend]), searchResults, panel,
    el("div", { class: "vault-caption" }, [counts, el("span", { class: "vault-caption-hint", text: "Drag to explore · Scroll to zoom · Select to read" })])]);
  const card = el("div", { class: "vault-map-card", "aria-hidden": "true", hidden: true }, [el("strong"), el("small")]);
  if (ring) {
    wrap.classList.add("vault-map-ring");
    wrap.append(card);
    browseBtn.hidden = true; foldersBtn.hidden = true;
    wrap.querySelector(".vault-caption-hint").textContent = "Hover a dot to see its note · Click a dot or a search result to open it";
    canvas.setAttribute("aria-label", "Vault map, a circle of your notes. Use the map search or the note list to open a note.");
  }
  container.replaceChildren(wrap);
  // Read by the renderer checks (scripts/vault-checks.cjs).
  canvas._vaultMap = { visible: () => visibleNodes().map(n => n.id), links: () => drawnLinks, linkAlpha: LINK_ALPHA, focus: () => focusId, depth: () => focusDepth,
    positions: () => (sim?.nodes || []).slice(0, 40).map(n => [Math.round(n.x * 10) / 10, Math.round(n.y * 10) / 10]), settled: () => settledTicks >= SETTLE_TICKS,
    ring, selected: () => selectedId, scale: () => transform.scale,
    // Where a note's dot is on screen (client pixels), or null.
    at: id => { const n = sim?.byId[id]; if (!n) return null; const r = canvas.getBoundingClientRect();
      return [r.left + viewportWidth / 2 + transform.x + n.x * transform.scale, r.top + viewportHeight / 2 + transform.y + n.y * transform.scale]; } };
  let drawnLinks = 0;

  // -- toolbar ---------------------------------------------------------------
  browseBtn.addEventListener("click", async () => { if (await canLeave()) onBrowse?.(selectedId && store.note(selectedId) ? selectedId : null); });
  fitBtn.addEventListener("click", () => { autoFit = true; fitToView(); redraw(); });
  foldersBtn.addEventListener("click", () => { if (store.byId.has("")) selectNode(""); });
  search.addEventListener("input", () => {
    searchResults.replaceChildren();
    const query = search.value.trim().toLowerCase();
    if (!query || !store.graph) return;
    const matches = store.graph.nodes.filter((node) => node.id && node.name.toLowerCase().includes(query)).slice(0, 20);
    if (!matches.length) searchResults.append(el("div", { class: "dashboard-empty", text: "No matching notes or folders" }));
    for (const node of matches) searchResults.append(el("button", {
      type: "button", class: "vault-search-result", text: node.name,
      onclick: () => {
        searchResults.replaceChildren();
        const target = sim.byId[node.id];
        if (!target) { setFocus(node.type === "note" ? node.id : null); }
        const shown = sim.byId[node.id];
        if (shown) { autoFit = false; transform.x = -shown.x * transform.scale; transform.y = -shown.y * transform.scale; }
        // On the desktop ring a note picked from search opens, as a dot click does (the keyboard's way in).
        if (ring && !mobileOn() && node.type === "note" && onOpenNote) { onOpenNote(node.id); return; }
        selectNode(node.id);
      },
    }));
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { search.value = ""; searchResults.replaceChildren(); }
    if (event.key === "Enter") searchResults.querySelector("button")?.click();
  });

  function pill(label, active, onclick, extra = {}) {
    return el("button", { type: "button", class: "vault-map-pill" + (active ? " active" : ""), "aria-pressed": String(!!active), onclick, ...extra }, [label]);
  }
  function drawFilters() {
    filterRow.replaceChildren(
      pill("Orphans", filters.orphans, () => { filters.orphans = !filters.orphans; refilter(); }),
      pill("Hide folders", filters.hideFolders, () => { filters.hideFolders = !filters.hideFolders; refilter(); }),
      pill("Hide daily notes", filters.hideDaily, () => { filters.hideDaily = !filters.hideDaily; refilter(); }),
    );
    legend.replaceChildren(...[...colorGroups].slice(0, 10).map(([name, info]) => {
      const button = pill(name, filters.projects.has(name), () => { filters.projects.has(name) ? filters.projects.delete(name) : filters.projects.add(name); refilter(); },
        { title: info.kind === "project" ? `Project: ${name}` : `Folder: ${name}` });
      button.prepend(el("i", { class: "vault-swatch", style: `background: var(${PALETTE[info.color]})`, "aria-hidden": "true" }));
      return button;
    }));
    focusBar.hidden = !focusId;
    if (focusId) {
      const node = store.note(focusId);
      focusBar.replaceChildren(
        el("span", { class: "vault-focus-label" }, [el("small", { text: "Around" }), el("strong", { text: node?.name || focusId })]),
        el("div", { class: "vault-depth", role: "group", "aria-label": "Link depth" }, [1, 2, 3].map(d => pill(String(d), d === focusDepth, () => { focusDepth = d; relayout(); }, { "aria-label": `Depth ${d}` }))),
        el("button", { type: "button", class: "btn quiet", text: "Whole vault", onclick: () => setFocus(null) }),
      );
    }
  }
  function refilter() { drawFilters(); updateCounts(); redraw(); }

  // -- data ---------------------------------------------------------------------
  const backlinkCount = id => store.backlinks.get(id)?.length || 0;
  function groupFor(node) {
    if (node.type !== "note") return null;
    const project = node.frontmatter?.project;
    return typeof project === "string" && project ? project : topFolder(node);
  }
  function buildColorGroups() {
    const counts = new Map();
    for (const node of store.notes) { const g = groupFor(node); counts.set(g, (counts.get(g) || 0) + 1); }
    colorGroups = new Map([...counts].sort((a, b) => b[1] - a[1]).map(([name, n]) => [name, {
      count: n, color: hashIndex(name), kind: store.notes.some(x => x.frontmatter?.project === name) ? "project" : "folder" }]));
  }
  function nodeRadius(node) {
    if (node.type === "folder") return node.id === "" ? 9 : 5.5;
    return Math.min(16, 3.5 + 2.2 * Math.sqrt(backlinkCount(node.id)));
  }
  function nodeColor(node) {
    if (node.type === "folder") return token("--text-faint");
    return token(PALETTE[colorGroups.get(groupFor(node))?.color ?? hashIndex(groupFor(node))]);
  }
  function isVisible(node) {
    if (node.type === "folder") return !ring && !filters.hideFolders && !focusId && !filters.orphans && !filters.projects.size;
    if (filters.hideDaily && node.daily) return false;
    if (filters.projects.size && !filters.projects.has(groupFor(node))) return false;
    if (filters.orphans && (backlinkCount(node.id) || store.outlinks.get(node.id)?.length)) return false;
    return true;
  }
  const visibleNodes = () => sim ? sim.nodes.filter(isVisible) : [];

  function relayout() {
    if (!store.graph) return;
    const graph = store.graph;
    if (ring) {
      // The circle keeps every note where it sits; focus mode shows only the notes around one note, in place.
      const nodes = graph.nodes.map(n => ({ ...n }));
      const laid = ringLayout(nodes, groupFor, [...colorGroups.keys()]);
      ringShape = laid;
      let shown = nodes, edges = graph.edges;
      if (focusId && store.note(focusId)) {
        const hops = store.neighbourhood(focusId, focusDepth);
        shown = nodes.filter(n => hops.has(n.id));
        const keep = new Set(shown.map(n => n.id));
        edges = graph.edges.filter(e => e.kind === "link" && keep.has(e.source) && keep.has(e.target));
      } else focusId = null;
      sim = { nodes: shown, edges, byId: laid.byId };
      settledTicks = SETTLE_TICKS; autoFit = true;
      drawFilters(); updateCounts(); fitToView(); redraw();
      return;
    }
    if (focusId && store.note(focusId)) {
      const hops = store.neighbourhood(focusId, focusDepth);
      const nodes = graph.nodes.filter(n => hops.has(n.id)).map(n => ({ ...n }));
      const keep = new Set(nodes.map(n => n.id));
      const edges = graph.edges.filter(e => e.kind === "link" && keep.has(e.source) && keep.has(e.target));
      sim = { nodes, edges, byId: focusLayout(nodes, hops) };
    } else {
      focusId = null;
      const nodes = graph.nodes.map(n => ({ ...n }));
      sim = { nodes, edges: graph.edges, byId: radialLayout(nodes, graph.edges, "") };
    }
    settledTicks = 0; autoFit = true;
    if (reducedMotion.matches) settleNow();
    drawFilters(); updateCounts(); fitToView(); redraw();
  }

  // On a phone the peek sheet that asked for this closes; the note is just highlighted.
  function setFocus(id) { focusId = id; relayout(); if (id && !mobileOn()) selectNode(id); else if (id) { selectedId = id; redraw(); } }

  function updateCounts() {
    const shown = visibleNodes().filter(n => n.type === "note");
    const ids = new Set(shown.map(n => n.id));
    const links = sim.edges.filter(e => e.kind === "link" && ids.has(e.source) && ids.has(e.target)).length;
    counts.textContent = `${shown.length} notes · ${links} connections` + (focusId ? ` · depth ${focusDepth}` : "");
  }

  // -- physics ---------------------------------------------------------------------
  function fitToView() {
    if (ring) {
      // Always the whole circle, as large as the pane allows: a circle at any width.
      if (!viewportWidth || !viewportHeight) return;
      transform.scale = Math.max(.1, Math.min(viewportWidth - 24, viewportHeight - 96) / (2 * (RING_R + 34)));
      transform.x = 0; transform.y = -8;
      return;
    }
    const nodes = visibleNodes();
    if (!nodes.length || !viewportWidth || !viewportHeight) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) { minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x); minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y); }
    const w = Math.max(maxX - minX, 1), h = Math.max(maxY - minY, 1);
    // The open reader panel covers the right of the canvas; fit to what is left.
    const covered = panel.classList.contains("open") && !mobileOn() ? Math.min(panel.offsetWidth + 24, viewportWidth * .6) : 0;
    const scale = Math.min((viewportWidth - covered) / (w + 160), viewportHeight / (h + 220));
    transform.scale = Math.min(1.4, Math.max(0.2, scale));
    transform.x = -((minX + maxX) / 2) * transform.scale - covered / 2;
    transform.y = -((minY + maxY) / 2) * transform.scale;
  }

  function tick() {
    if (ring) return;
    const nodes = sim.nodes, byId = sim.byId;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dx = a.x - b.x, dy = a.y - b.y;
        const distSq = Math.max(dx * dx + dy * dy, 25);
        const dist = Math.sqrt(distSq);
        const force = 700 / distSq;
        const fx = (dx / dist) * force, fy = (dy / dist) * force;
        if (!a.fixed) { a.vx += fx; a.vy += fy; }
        if (!b.fixed) { b.vx -= fx; b.vy -= fy; }
      }
    }
    for (const e of sim.edges) {
      const a = byId[e.source], b = byId[e.target];
      if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
      const target = e.kind === "contains" ? RING : focusId ? 140 : 170;
      const k = e.kind === "contains" ? 0.03 : focusId ? 0.02 : 0.004;
      const force = (dist - target) * k;
      const fx = (dx / dist) * force, fy = (dy / dist) * force;
      if (!a.fixed) { a.vx += fx; a.vy += fy; }
      if (!b.fixed) { b.vx -= fx; b.vy -= fy; }
    }
    // A light pull to the centre keeps unlinked notes in focus mode on screen.
    const gravity = focusId ? 0.004 : 0;
    for (const n of nodes) {
      if (n.fixed) continue;
      n.vx = (n.vx - n.x * gravity) * 0.8; n.vy = (n.vy - n.y * gravity) * 0.8;
      n.x += n.vx; n.y += n.vy;
    }
  }

  // -- drawing ------------------------------------------------------------------------
  // With reduced motion the layout is settled at once, not animated. The same ticks run in the same order, but in slices of a few
  // milliseconds (the first one before this returns, so a small graph is settled when its caller continues, as it always was), so a
  // large graph no longer holds the page for the whole run. Until it is settled the canvas keeps what it showed rather than
  // drawing positions that are about to move.
  let settleToken = 0, settleHeld = false;
  function settleNow() {
    const token = ++settleToken;
    const run = first => {
      if (token !== settleToken || disposed || !sim) return;
      const started = performance.now();
      let ticks = 0;
      while (settledTicks < SETTLE_TICKS && (ticks < 2 || performance.now() - started < SETTLE_SLICE_MS)) { tick(); settledTicks++; ticks++; }
      if (settledTicks < SETTLE_TICKS) { settleHeld = true; requestAnimationFrame(() => run(false)); return; }
      settleHeld = false;
      if (!first) { fitToView(); redraw(); }
    };
    run(true);
  }

  function draw() {
    if (!sim || disposed || settleHeld) return;
    if (ring) { drawRing(); return; }
    const ctx = canvas.getContext("2d");
    const w = viewportWidth, h = viewportHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2 + transform.x, h / 2 + transform.y);
    ctx.scale(transform.scale, transform.scale);
    const visible = new Set(visibleNodes().map(n => n.id));
    const ink = token("--ink-rgb"), accent = token("--accent-rgb");
    drawnLinks = 0;
    // Folder spokes first, faint, so the links read over them.
    for (const e of sim.edges) {
      if (e.kind !== "contains" || !visible.has(e.source) || !visible.has(e.target)) continue;
      const a = sim.byId[e.source], b = sim.byId[e.target];
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = `rgba(${ink}, .07)`; ctx.lineWidth = 0.6 / transform.scale; ctx.stroke();
    }
    for (const e of sim.edges) {
      if (e.kind !== "link" || !visible.has(e.source) || !visible.has(e.target)) continue;
      const a = sim.byId[e.source], b = sim.byId[e.target];
      const connected = selectedId !== null && (e.source === selectedId || e.target === selectedId);
      const color = connected ? `rgba(${accent}, .85)` : `rgba(${ink}, ${LINK_ALPHA})`;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = color; ctx.lineWidth = (connected ? 1.6 : 1.1) / transform.scale; ctx.stroke();
      // Direction tick: a small arrowhead just short of the target node.
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      if (len > 24) {
        const ux = dx / len, uy = dy / len, r = nodeRadius(b) + 3 / transform.scale;
        const tipX = b.x - ux * r, tipY = b.y - uy * r, size = 5 / transform.scale;
        ctx.beginPath(); ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * size - uy * size * .6, tipY - uy * size + ux * size * .6);
        ctx.lineTo(tipX - ux * size + uy * size * .6, tipY - uy * size - ux * size * .6);
        ctx.closePath(); ctx.fillStyle = color; ctx.fill();
      }
      drawnLinks++;
    }
    for (const n of sim.nodes) {
      if (!visible.has(n.id)) continue;
      const r = nodeRadius(n);
      // Folders are circles, notes triangles (as the kiosk drew them).
      ctx.beginPath();
      if (n.type === "folder") ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      else { const t = r * 1.25; ctx.moveTo(n.x, n.y - t); ctx.lineTo(n.x + t * .866, n.y + t * .5); ctx.lineTo(n.x - t * .866, n.y + t * .5); ctx.closePath(); }
      const dim = selectedId !== null && n.id !== selectedId && n.id !== hoveredId && !(store.outlinks.get(selectedId) || []).includes(n.id) && !(store.backlinks.get(selectedId) || []).includes(n.id);
      ctx.globalAlpha = dim ? .35 : n.type === "folder" ? .5 : .92;
      ctx.fillStyle = nodeColor(n); ctx.fill();
      ctx.globalAlpha = 1;
      if (n.id === selectedId || n.id === hoveredId || n.id === focusId) {
        ctx.lineWidth = 2 / transform.scale; ctx.strokeStyle = token("--text"); ctx.stroke();
      }
      const showLabel = n.id === selectedId || n.id === hoveredId || n.id === focusId
        || (n.type === "folder" ? transform.scale > 0.5 : transform.scale > 1.25 || (backlinkCount(n.id) >= 3 && transform.scale > 0.45) || (focusId && sim.nodes.length < 40));
      if (showLabel) {
        ctx.font = (n.type === "folder" ? 11 : 11) / transform.scale + "px Jost, Segoe UI, sans-serif";
        ctx.fillStyle = token(n.id === selectedId ? "--text" : "--text-dim");
        ctx.fillText(n.name, n.x + r + 3 / transform.scale, n.y + 3 / transform.scale);
      }
    }
    ctx.restore();
  }

  // The ring: orbits, ticks, a coloured arc per group, links bent toward the centre, and the dots.
  function drawRing() {
    const ctx = canvas.getContext("2d");
    const w = viewportWidth, h = viewportHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2 + transform.x, h / 2 + transform.y);
    ctx.scale(transform.scale, transform.scale);
    const px = 1 / transform.scale;
    const ink = token("--ink-rgb"), accent = token("--accent-rgb");
    const visible = new Set(visibleNodes().map(n => n.id));
    const picked = hoveredId ?? selectedId;
    const related = picked === null ? null : new Set([picked, ...(store.outlinks.get(picked) || []), ...(store.backlinks.get(picked) || [])]);
    // Orbits and the outer edge, dotted; ticks every 5 degrees, longer every 30.
    ctx.setLineDash([2 * px, 4 * px]);
    ctx.strokeStyle = `rgba(${ink}, .13)`; ctx.lineWidth = px;
    for (const r of [...(ringShape?.radii || []), RING_R + 10]) { ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke(); }
    ctx.setLineDash([]);
    ctx.strokeStyle = `rgba(${ink}, .3)`;
    for (let i = 0; i < 72; i++) {
      const a = i * Math.PI / 36, r0 = RING_R + (i % 6 === 0 ? 14 : 18), r1 = RING_R + 22;
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1); ctx.stroke();
    }
    ctx.lineWidth = 2.4 * px; ctx.lineCap = "round";
    for (const arc of ringShape?.arcs || []) {
      const gap = Math.min(.05, (arc.end - arc.start) / 6);
      ctx.beginPath(); ctx.arc(0, 0, RING_R + 4, arc.start + gap, arc.end - gap);
      ctx.strokeStyle = token(PALETTE[colorGroups.get(arc.name)?.color ?? hashIndex(arc.name)]);
      ctx.globalAlpha = filters.projects.size && !filters.projects.has(arc.name) ? .25 : .86;
      ctx.stroke();
    }
    ctx.globalAlpha = 1; ctx.lineCap = "butt";
    drawnLinks = 0;
    for (const e of sim.edges) {
      if (e.kind !== "link" || !visible.has(e.source) || !visible.has(e.target)) continue;
      const a = sim.byId[e.source], b = sim.byId[e.target];
      const lit = picked !== null && (e.source === picked || e.target === picked);
      ctx.beginPath(); ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo((a.x + b.x) * .13, (a.y + b.y) * .13, b.x, b.y);
      ctx.strokeStyle = lit ? `rgba(${accent}, .85)` : `rgba(${ink}, ${picked === null ? LINK_ALPHA * .4 : LINK_ALPHA * .22})`;
      ctx.lineWidth = (lit ? 1.4 : .7) * px; ctx.stroke();
      drawnLinks++;
    }
    for (const n of sim.nodes) {
      if (!visible.has(n.id) || n.type !== "note") continue;
      const lit = !related || related.has(n.id);
      const on = n.id === selectedId || n.id === hoveredId;
      const r = (on ? 5 : lit && related ? 4.2 : 3.2 + Math.min(2.4, Math.sqrt(backlinkCount(n.id)) * .7)) * Math.max(px, .8);
      ctx.globalAlpha = lit ? 1 : RING_DIM;
      ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, Math.PI * 2); ctx.fillStyle = nodeColor(n); ctx.fill();
      ctx.globalAlpha = 1;
      if (on || n.id === focusId) { ctx.beginPath(); ctx.arc(n.x, n.y, r + 4 * px, 0, Math.PI * 2); ctx.lineWidth = 1.5 * px; ctx.strokeStyle = `rgb(${accent})`; ctx.stroke(); }
    }
    // The picked note's name, on a halo so it reads over the links.
    const named = selectedId !== null && sim.byId[selectedId] && visible.has(selectedId) ? sim.byId[selectedId] : null;
    if (named && hoveredId === null) {
      ctx.font = `500 ${12 * px}px Jost, Segoe UI, sans-serif`;
      const right = named.x > 0;
      ctx.textAlign = right ? "right" : "left";
      const tx = named.x + (right ? -12 : 12) * px, ty = named.y + 4 * px;
      ctx.lineJoin = "round"; ctx.lineWidth = 4 * px; ctx.strokeStyle = token("--rd-surface-solid") || token("--bg-panel-solid");
      ctx.strokeText(named.name, tx, ty); ctx.fillStyle = token("--rd-ink") || token("--text"); ctx.fillText(named.name, tx, ty);
      ctx.textAlign = "start";
    }
    ctx.restore();
  }

  // The hover card: the dot's note, its folder and how many links it has, beside the dot.
  function showCard(node) {
    if (!ring) return;
    if (!node || node.type !== "note") { card.hidden = true; return; }
    const links = (store.outlinks.get(node.id)?.length || 0) + backlinkCount(node.id);
    card.querySelector("strong").textContent = node.name;
    card.querySelector("small").textContent = `${node.folder || "Vault root"} · ${links} ${links === 1 ? "link" : "links"}`;
    card.hidden = false;
    const sx = viewportWidth / 2 + transform.x + node.x * transform.scale, sy = viewportHeight / 2 + transform.y + node.y * transform.scale;
    const left = Math.max(8, Math.min(sx + 14, viewportWidth - card.offsetWidth - 8));
    const top = Math.max(8, Math.min(sy - card.offsetHeight - 10, viewportHeight - card.offsetHeight - 8));
    card.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  // Ambient drift: a zero-mean sine per node (own phase and speed), applied as a
  // velocity so each note stays within DRIFT_AMPLITUDE of where it settled.
  function drift(now) {
    const dt = Math.min(now - lastFrame, 50);
    const nodes = sim.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.fixed) continue;
      const w = DRIFT_SPEED * (1 + (i % 5) * .15), phase = i * 2.399;
      n.x += DRIFT_AMPLITUDE * w * Math.cos(now * w + phase) * dt;
      n.y += DRIFT_AMPLITUDE * w * Math.cos(now * w * 1.3 + phase * 1.7) * dt;
    }
  }
  const ambient = () => !reducedMotion.matches && !document.hidden && onScreen && !!sim && !disposed;

  function animate(now = performance.now()) {
    raf = null;
    if (!sim || disposed || document.hidden) return;
    const settling = settledTicks < SETTLE_TICKS && !reducedMotion.matches;
    if (settling) { tick(); settledTicks++; }
    else if (ambient()) {
      const skip = sim.nodes.length > DRIFT_FULL_RATE_NODES && (frameSkip = !frameSkip);
      if (skip) { raf = requestAnimationFrame(animate); return; }
      drift(now);
    }
    lastFrame = now;
    if (autoFit && settling) fitToView();
    draw();
    if (drag || settling || ambient()) raf = requestAnimationFrame(animate);
  }
  function redraw() { if (!disposed && sim && raf === null && !document.hidden && onScreen) { lastFrame = performance.now(); raf = requestAnimationFrame(animate); } }

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    viewportWidth = rect.width; viewportHeight = rect.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    if (autoFit) fitToView();
    redraw();
  }

  function screenToWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return { x: (clientX - rect.left - viewportWidth / 2 - transform.x) / transform.scale, y: (clientY - rect.top - viewportHeight / 2 - transform.y) / transform.scale };
  }
  function hitTest(clientX, clientY) {
    const p = screenToWorld(clientX, clientY);
    let best = null, bestDist = Infinity;
    for (const n of visibleNodes()) {
      const r = Math.max(nodeRadius(n) + 4, (mobileOn() ? 20 : 12) / transform.scale);
      const dist = Math.hypot(n.x - p.x, n.y - p.y);
      if (dist <= r && dist < bestDist) { best = n; bestDist = dist; }
    }
    return best;
  }

  // -- the reader panel / phone peek -------------------------------------------------------
  async function selectNode(id) {
    if (ring && !mobileOn()) { selectedId = store.byId.has(id) ? id : null; redraw(); return; }
    if (!await canLeave()) return;
    editor?.destroy(); editor = null;
    selectedId = id; redraw();
    const node = store.byId.get(id);
    if (!node) return;
    if (mobileOn()) { openPeek(node); return; }
    const wasOpen = panel.classList.contains("open");
    panel.classList.add("open");
    if (!wasOpen && autoFit) { fitToView(); redraw(); }
    if (node.type === "folder") { showFolder(node); return; }
    panelBody.replaceChildren(el("div", { class: "meta", text: "Loading..." }));
    try {
      const note = await api(`/api/vault/note?path=${encodeURIComponent(node.id)}`);
      if (selectedId !== id || disposed) return;
      panelNote = note;
      showPanelNote(node, note);
    } catch {
      if (selectedId === id) panelBody.replaceChildren(el("div", { class: "meta", text: "Couldn't load this note." }));
    }
  }

  function showFolder(node) {
    const kids = store.sortedChildren(node.id);
    const index = store.folderIndex(node.id);
    panelBody.replaceChildren(el("article", { class: "vault-note vault-panel-folder" }, [
      el("header", { class: "library-vault-reader-head" }, [
        breadcrumb({ ...node, folder: node.id.split("/").slice(0, -1).join("/") }, store, { onOpen: selectNode, onFolder: id => selectNode(id) }),
        el("h2", { class: "vault-note-title", text: node.id === "" ? "Vault" : node.name }),
        el("div", { class: "vault-note-meta meta", text: `${store.countNotes(node.id)} notes` }),
      ]),
      el("div", { class: "vault-panel-children" }, kids.length ? kids.map(child => el("button", { type: "button", class: "vault-child-row", onclick: () => selectNode(child.id) }, [
        icon(child.type === "folder" ? "folder" : "note"), el("span", { text: child.name }), child.id === index?.id ? el("span", { class: "vault-row-tag", text: "Index" }) : null,
      ])) : [el("div", { class: "meta", text: "Empty folder." })]),
    ]));
  }

  function showPanelNote(node, note) {
    const actions = el("div", { class: "library-vault-reader-actions" });
    if (note.can_edit) actions.append(el("button", { type: "button", class: "btn", text: "Edit", onclick: () => editInPanel(node, note) }));
    actions.append(
      el("button", { type: "button", class: "btn quiet", text: "Open in Browse", onclick: () => onBrowse?.(node.id) }),
      el("button", { type: "button", class: "btn quiet", text: "Show around", title: "Focus the map on this note", onclick: () => setFocus(node.id) }),
      el("button", { type: "button", class: "btn quiet", text: "Ask Kairos", onclick: () => askKairos(node) }),
    );
    const body = el("div", { class: "vault-note-content library-vault-reading artifact-document vault-note-body" });
    renderVaultBody(body, note.content, { name: node.name, links: note.links, store, onOpen: id => { focusOrSelect(id); } });
    panelBody.replaceChildren(el("article", { class: "vault-note" }, [
      el("header", { class: "library-vault-reader-head" }, [
        breadcrumb(node, store, { onOpen: id => focusOrSelect(id), onFolder: id => selectNode(id) }),
        el("h2", { class: "vault-note-title" }, [el("span", { text: node.name }), el("span", { class: "vault-dirty-dot", "aria-hidden": "true" })]),
        el("div", { class: "vault-note-meta meta", text: noteMeta(node, note) }),
        propertyPills(node, { compact: true }),
        actions,
      ]),
      body,
    ]));
  }

  function focusOrSelect(id) { if (sim.byId[id]) selectNode(id); else setFocus(id); }

  function editInPanel(node, note) {
    const head = panelBody.querySelector(".library-vault-reader-head");
    head.querySelector(".library-vault-reader-actions")?.remove();
    const host = el("div", { class: "vault-editor-host" });
    panelBody.querySelector(".vault-note-body").replaceWith(host);
    editor = mountVaultEditor(host, { store, node, note, split: false,
      onDirty: dirty => panelBody.querySelector(".vault-note-title")?.classList.toggle("dirty", dirty),
      onSaved: saved => { panelNote = { ...note, ...saved }; store.load().catch(() => {}); },
      onCancel: () => { editor?.destroy(); editor = null; const id = selectedId; selectedId = null; selectNode(id); } });
  }

  function openPeek(node) {
    peek?.close();
    if (node.type === "folder") {
      const kids = store.sortedChildren(node.id).slice(0, 30);
      const body = el("div", { class: "vault-peek" }, kids.map(child => el("button", { type: "button", class: "vault-child-row", onclick: () => { peek?.close(); selectNode(child.id); } }, [icon(child.type === "folder" ? "folder" : "note"), el("span", { text: child.name })])));
      peek = openMobileSheet({ title: node.id === "" ? "Vault" : node.name, content: body, onClose: () => { peek = null; } });
      return;
    }
    const body = el("div", { class: "vault-peek" }, [
      el("div", { class: "vault-note-meta meta", text: [node.folder || "Vault root", noteMeta(node, null)].filter(Boolean).join(" · ") }),
      propertyPills(node),
      el("div", { class: "vault-peek-actions" }, [
        el("button", { type: "button", class: "btn primary", text: "Open", onclick: () => { peek?.close(); onBrowse?.(node.id); } }),
        el("button", { type: "button", class: "btn", text: "Show around", onclick: () => { peek?.close(); setFocus(node.id); } }),
      ]),
    ]);
    peek = openMobileSheet({ title: node.name, content: body, onClose: () => { peek = null; } });
  }

  closeBtn.addEventListener("click", async () => {
    if (!await canLeave()) return;
    editor?.destroy(); editor = null;
    panel.classList.remove("open"); selectedId = null; redraw();
  });

  let resizeDrag = null;
  resizeHandle.addEventListener("pointerdown", (e) => { resizeHandle.setPointerCapture(e.pointerId); resizeHandle.classList.add("dragging"); resizeDrag = { startX: e.clientX, startWidth: panel.getBoundingClientRect().width }; });
  resizeHandle.addEventListener("pointermove", (e) => { if (resizeDrag) panel.style.width = (resizeDrag.startWidth + resizeDrag.startX - e.clientX) + "px"; });
  resizeHandle.addEventListener("pointerup", () => { resizeDrag = null; resizeHandle.classList.remove("dragging"); });

  // -- pointer ------------------------------------------------------------------------------
  canvas.addEventListener("pointerdown", (e) => {
    if (!sim) return;
    autoFit = false;
    canvas.setPointerCapture(e.pointerId);
    if (!reducedMotion.matches) settledTicks = Math.min(settledTicks, 180);
    redraw();
    pointerDown = { x: e.clientX, y: e.clientY, moved: false };
    const hit = hitTest(e.clientX, e.clientY);
    if (hit && !ring) { hit.fixed = true; drag = { node: hit }; }
    else { drag = { pan: true, startX: e.clientX, startY: e.clientY, startTX: transform.x, startTY: transform.y }; canvas.classList.add("dragging"); }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!sim) return;
    if (!drag) {
      const hit = hitTest(e.clientX, e.clientY);
      if ((hit?.id ?? null) !== hoveredId) { hoveredId = hit?.id ?? null; showCard(hit); redraw(); }
      canvas.style.cursor = hit ? "pointer" : "grab";
      return;
    }
    if (pointerDown && (Math.abs(e.clientX - pointerDown.x) > 3 || Math.abs(e.clientY - pointerDown.y) > 3)) pointerDown.moved = true;
    if (drag.node) { const p = screenToWorld(e.clientX, e.clientY); Object.assign(drag.node, { x: p.x, y: p.y, vx: 0, vy: 0 }); if (reducedMotion.matches) draw(); }
    else if (drag.pan) { transform.x = drag.startTX + (e.clientX - drag.startX); transform.y = drag.startTY + (e.clientY - drag.startY); if (reducedMotion.matches) draw(); }
  });
  canvas.addEventListener("pointerup", () => {
    if (drag?.node) drag.node.fixed = false;
    if (pointerDown && !pointerDown.moved) {
      const hit = hitTest(pointerDown.x, pointerDown.y);
      // On the ring a dot opens its note in the centre pane (a Library tab); a phone still peeks first.
      if (hit && ring && hit.type === "note" && onOpenNote && !mobileOn()) { card.hidden = true; onOpenNote(hit.id); }
      else if (hit) selectNode(hit.id);
    }
    drag = null; pointerDown = null; canvas.classList.remove("dragging"); redraw();
  });
  canvas.addEventListener("pointerleave", () => { if (hoveredId !== null && !drag) { hoveredId = null; showCard(null); redraw(); } });
  canvas.addEventListener("pointercancel", () => { if (drag?.node) drag.node.fixed = false; drag = null; pointerDown = null; canvas.classList.remove("dragging"); redraw(); });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault(); autoFit = false;
    transform.scale = Math.min(3, Math.max(0.15, transform.scale * (e.deltaY < 0 ? 1.1 : 0.9)));
    redraw();
  }, { passive: false });

  const observer = new ResizeObserver(resizeCanvas);
  observer.observe(wrap);
  document.addEventListener("visibilitychange", redraw);
  // Off-screen (another Library section, scrolled away) the loop stops; back in view it resumes.
  const visibility = new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; if (onScreen) redraw(); });
  visibility.observe(wrap);
  const motionChange = () => { if (reducedMotion.matches && sim) settleNow(); else { settleToken++; settleHeld = false; } redraw(); };
  reducedMotion.addEventListener("change", motionChange);
  const phoneChange = () => { if (!mobileOn()) peek?.close(); else if (panel.classList.contains("open")) { panel.classList.remove("open"); } };
  phone.addEventListener("change", phoneChange);

  async function load() {
    if (!store.graph) await store.load();
    if (disposed) return;
    buildColorGroups();
    resizeCanvas();
    relayout();
    if (focusId && store.note(focusId)) { if (!mobileOn()) selectNode(focusId); else { selectedId = focusId; redraw(); } }
    else if (select && store.note(select) && !mobileOn()) selectNode(select);
  }
  load().catch(() => { if (!disposed) counts.textContent = "Couldn't load the vault. Reopen this view to retry."; });

  async function canLeave() { return editor ? editor.canLeave() : true; }

  return {
    canLeave, store, focus: setFocus, focusId: () => focusId,
    destroy() {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      editor?.destroy(); peek?.close();
      observer.disconnect(); visibility.disconnect();
      document.removeEventListener("visibilitychange", redraw);
      reducedMotion.removeEventListener("change", motionChange);
      phone.removeEventListener("change", phoneChange);
    },
  };
}
