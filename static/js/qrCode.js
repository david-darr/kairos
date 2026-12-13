// A small, self-contained QR encoder: byte mode, error correction level M,
// versions 1 to 11 (up to 251 bytes). Nothing leaves the machine: the Settings
// two-factor setup draws its secret with this instead of an outside QR service.
// qrEncode(text) returns { version, size, mask, matrix }; matrix[y][x] is true
// for a dark module. qrSvg(matrix) draws it as an inline SVG.

// Per version 1..11 at level M: [EC codewords per block, blocks of the short
// size, data codewords in a short block, blocks of the long size (one more)].
const BLOCKS = [
  null,
  [10, 1, 16, 0], [16, 1, 28, 0], [26, 1, 44, 0], [18, 2, 32, 0], [24, 2, 43, 0], [16, 4, 27, 0],
  [18, 4, 31, 0], [22, 2, 38, 2], [22, 3, 36, 2], [26, 4, 43, 1], [30, 1, 50, 4],
];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54]];
export const QR_MAX_VERSION = 11;
const EC_M_BITS = 0; // the two format bits for level M

const dataCodewords = v => { const [, a, ad, b] = BLOCKS[v]; return a * ad + b * (ad + 1); };
const sizeOf = v => 17 + 4 * v;

// -- Reed-Solomon over GF(256), polynomial 0x11D ------------------------------
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11D; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; }
const gmul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function generator(degree) {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= gmul(g[j], EXP[i]); }
    g = next;
  }
  return g; // highest power first, leading 1
}
function remainder(data, degree) {
  const gen = generator(degree);
  const rem = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] ^= gmul(gen[i + 1], factor);
  }
  return rem;
}

// -- Data codewords ---------------------------------------------------------------
function utf8(text) { return Array.from(new TextEncoder().encode(text)); }

function pickVersion(length) {
  for (let v = 1; v <= QR_MAX_VERSION; v++) {
    const countBits = v < 10 ? 8 : 16;
    if (4 + countBits + 8 * length <= dataCodewords(v) * 8) return v;
  }
  throw new Error("That is too long for a QR code here.");
}

function buildData(bytes, version) {
  const bits = [];
  const push = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capacity = dataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xEC; out.length < dataCodewords(version); pad ^= 0xEC ^ 0x11) out.push(pad);
  return out;
}

function interleave(data, version) {
  const [ec, shortBlocks, shortLen, longBlocks] = BLOCKS[version];
  const blocks = [];
  let at = 0;
  for (let i = 0; i < shortBlocks + longBlocks; i++) {
    const len = i < shortBlocks ? shortLen : shortLen + 1;
    const chunk = data.slice(at, at + len);
    at += len;
    blocks.push({ data: chunk, ec: remainder(chunk, ec) });
  }
  const out = [];
  for (let i = 0; i < shortLen + 1; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
  for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.ec[i]);
  return out;
}

// -- The grid -----------------------------------------------------------------------
function blankGrid(size) {
  return { m: Array.from({ length: size }, () => new Array(size).fill(false)), fn: Array.from({ length: size }, () => new Array(size).fill(false)) };
}

function drawFunctions(g, version) {
  const size = g.m.length;
  const put = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) { g.m[y][x] = dark; g.fn[y][x] = true; } };
  for (let i = 0; i < size; i++) { put(6, i, i % 2 === 0); put(i, 6, i % 2 === 0); } // timing
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      put(cx + dx, cy + dy, d !== 2 && d !== 4); // d 4 is the light separator
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const pos = ALIGN[version];
  for (let i = 0; i < pos.length; i++) for (let j = 0; j < pos.length; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) put(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  drawFormat(g, 0); // reserves the format area; rewritten once the mask is chosen
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3), b = Math.floor(i / 3);
      put(a, b, dark); put(b, a, dark);
    }
  }
}

export function formatBits(mask) {
  const data = (EC_M_BITS << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFormat(g, mask) {
  const size = g.m.length;
  const bits = formatBits(mask);
  const bit = i => ((bits >>> i) & 1) === 1;
  const put = (x, y, dark) => { g.m[y][x] = dark; g.fn[y][x] = true; };
  for (let i = 0; i <= 5; i++) put(8, i, bit(i));
  put(8, 7, bit(6)); put(8, 8, bit(7)); put(7, 8, bit(8));
  for (let i = 9; i < 15; i++) put(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) put(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) put(8, size - 15 + i, bit(i));
  put(8, size - 8, true); // the always-dark module
}

function placeCodewords(g, codewords) {
  const size = g.m.length;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j;
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - v : v;
      if (!g.fn[y][x] && i < codewords.length * 8) {
        g.m[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
  }
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(g, mask) {
  const size = g.m.length;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!g.fn[y][x] && MASKS[mask](x, y)) g.m[y][x] = !g.m[y][x];
}

export function penalty(m) {
  const size = m.length;
  let score = 0;
  const line = get => {
    let run = 1;
    for (let i = 1; i < size; i++) {
      if (get(i) === get(i - 1)) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; } else run = 1;
    }
    // finder-like 1011101 with four light modules on a side
    for (let i = 0; i + 7 <= size; i++) {
      if (get(i) && !get(i + 1) && get(i + 2) && get(i + 3) && get(i + 4) && !get(i + 5) && get(i + 6)) {
        const before = i >= 4 && [1, 2, 3, 4].every(k => !get(i - k));
        const after = i + 11 <= size && [7, 8, 9, 10].every(k => !get(i + k));
        if (before) score += 40;
        if (after) score += 40;
      }
    }
  };
  for (let y = 0; y < size; y++) line(i => m[y][i]);
  for (let x = 0; x < size; x++) line(i => m[i][x]);
  let dark = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (m[y][x]) dark++;
    if (x > 0 && y > 0 && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) score += 3;
  }
  const total = size * size;
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return score;
}

// options.mask forces one mask (0 to 7); otherwise the lowest-penalty mask wins.
export function qrEncode(text, options = {}) {
  const bytes = utf8(String(text));
  const version = pickVersion(bytes.length);
  const codewords = interleave(buildData(bytes, version), version);
  const size = sizeOf(version);
  const base = blankGrid(size);
  drawFunctions(base, version);
  placeCodewords(base, codewords);
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    if (options.mask !== undefined && options.mask !== mask) continue;
    const g = { m: base.m.map(r => r.slice()), fn: base.fn };
    applyMask(g, mask);
    drawFormat({ m: g.m, fn: g.fn.map(r => r.slice()) }, mask);
    const score = penalty(g.m);
    if (!best || score < best.score) best = { mask, score, matrix: g.m };
  }
  return { version, size, mask: best.mask, matrix: best.matrix };
}

export function qrMatrix(text) { return qrEncode(text).matrix; }

// Dark modules on a light card with a four-module quiet zone. The colours are
// the fixed brand ink and surface (they do not flip with the theme), so the
// code keeps its contrast in every appearance.
export function qrSvg(matrix, { pixels = 180, label = "QR code" } = {}) {
  const NS = "http://www.w3.org/2000/svg";
  const total = matrix.length + 8;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${total} ${total}`);
  svg.setAttribute("width", String(pixels));
  svg.setAttribute("height", String(pixels));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  svg.setAttribute("shape-rendering", "crispEdges");
  const back = document.createElementNS(NS, "rect");
  back.setAttribute("width", String(total));
  back.setAttribute("height", String(total));
  back.setAttribute("style", "fill:var(--k-surface)");
  const path = document.createElementNS(NS, "path");
  let d = "";
  matrix.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += `M${x + 4} ${y + 4}h1v1h-1z`; }));
  path.setAttribute("d", d);
  path.setAttribute("style", "fill:var(--k-ink)");
  svg.append(back, path);
  return svg;
}
