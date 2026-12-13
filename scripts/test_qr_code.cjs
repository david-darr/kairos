// The QR encoder behind the two-factor setup code (static/js/qrCode.js): plain-Node checks.
// Run: node scripts/test_qr_code.cjs
//   - finder patterns, timing lines, the always-dark module, the version size for a given length
//   - format bits for level M and the chosen mask, read back from both copies; version info for version 7+
//   - a 120-character and a 220-character otpauth:// URI both encode; too long is refused
//   - every mask encodes (forced masks agree with their format bits) and the chosen mask has the lowest penalty
//   - decode check: the matrices go to scripts/check_qr_decode.py (OpenCV); skipped cleanly when cv2 is missing
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const uri = (n) => {
  const base = `otpauth://totp/Kairos:david?secret=${secret}&issuer=Kairos&algorithm=SHA1&digits=6&period=30`;
  return n ? base + '&x=' + 'a'.repeat(Math.max(0, n - base.length - 3)) : base;
};

(async () => {
  const qr = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'qrCode.js')).href);
  let checks = 0;
  const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

  const finder = (m, cx, cy) => {
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      assert.equal(m[cy + dy][cx + dx], d !== 2, `finder at ${cx},${cy} module ${dx},${dy}`);
    }
    checks++;
  };
  const readFormat = (m, size) => {
    const a = [], b = [];
    for (let i = 0; i <= 5; i++) a[i] = m[i][8];
    a[6] = m[7][8]; a[7] = m[8][8]; a[8] = m[8][7];
    for (let i = 9; i < 15; i++) a[i] = m[8][14 - i];
    for (let i = 0; i < 8; i++) b[i] = m[8][size - 1 - i];
    for (let i = 8; i < 15; i++) b[i] = m[size - 15 + i][8];
    const num = (bits) => bits.reduce((n, v, i) => n | ((v ? 1 : 0) << i), 0);
    return [num(a), num(b)];
  };

  // Format words for level M, from the spec's table.
  ok(qr.formatBits(0) === 0b101010000010010, 'format bits, M with mask 0');
  ok(qr.formatBits(1) === 0b101000100100101, 'format bits, M with mask 1');
  ok(qr.formatBits(5) === 0b100000011001110, 'format bits, M with mask 5');
  ok(qr.formatBits(7) === 0b100101010100000, 'format bits, M with mask 7');

  // Version for a given length (byte mode, level M).
  const caps = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251];
  caps.forEach((cap, i) => {
    assert.equal(qr.qrEncode('x'.repeat(cap)).version, i + 1, `${cap} bytes is version ${i + 1}`);
    if (i < caps.length - 1) assert.equal(qr.qrEncode('x'.repeat(cap + 1)).version, i + 2, `${cap + 1} bytes is version ${i + 2}`);
  });
  checks++;
  assert.throws(() => qr.qrEncode('x'.repeat(252)), /too long/);
  checks++;

  // Structure of a few encodings.
  const samples = [uri(0), uri(120), uri(200), uri(220), 'hello', 'x'.repeat(100), 'café ✓ ' + 'z'.repeat(40)];
  assert.equal(uri(120).length, 120); assert.equal(uri(220).length, 220);
  for (const text of samples) {
    const r = qr.qrEncode(text);
    const { matrix: m, size, version, mask } = r;
    assert.equal(size, 17 + 4 * version);
    assert.equal(m.length, size);
    assert.ok(m.every((row) => row.length === size));
    finder(m, 3, 3); finder(m, size - 4, 3); finder(m, 3, size - 4);
    for (let i = 8; i < size - 8; i++) {
      assert.equal(m[6][i], i % 2 === 0, `horizontal timing at ${i}`);
      assert.equal(m[i][6], i % 2 === 0, `vertical timing at ${i}`);
    }
    assert.equal(m[size - 8][8], true, 'dark module');
    const [a, b] = readFormat(m, size);
    assert.equal(a, qr.formatBits(mask), 'first format copy');
    assert.equal(b, qr.formatBits(mask), 'second format copy');
    assert.equal(((a ^ 0x5412) >> 13) & 3, 0, 'level M bits');
    assert.equal(((a ^ 0x5412) >> 10) & 7, mask, 'mask bits');
    if (version >= 7) {
      let bits = 0;
      for (let i = 0; i < 18; i++) bits |= (m[Math.floor(i / 3)][size - 11 + (i % 3)] ? 1 : 0) << i;
      assert.equal(bits >> 12, version, 'version info');
      let bitsT = 0;
      for (let i = 0; i < 18; i++) bitsT |= (m[size - 11 + (i % 3)][Math.floor(i / 3)] ? 1 : 0) << i;
      assert.equal(bitsT, bits, 'version info, second copy');
    }
    // the chosen mask has the lowest penalty of the eight
    const scores = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => qr.penalty(qr.qrEncode(text, { mask: k }).matrix));
    assert.equal(scores[mask], Math.min(...scores), 'lowest penalty mask is chosen');
    checks++;
  }
  ok(qr.qrEncode(uri(120)).version === 7, '120-character URI encodes');
  ok(qr.qrEncode(uri(220)).version === 11, '220-character URI is version 11');
  ok(qr.qrMatrix('hi').length === 21, 'qrMatrix returns the boolean matrix');
  const masksSeen = new Set(), versionsSeen = new Set();

  // Decode check with OpenCV, when present.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-decode-'));
  const expected = {};
  const cases = [
    ['v1_hello', 'hello'], ['v2_short_uri', 'otpauth://totp/a?secret=ABC'],
    ['v3_x30', 'x'.repeat(40)], ['v5_x80', 'k'.repeat(80)], ['uri_base', uri(0)],
    ['uri_120', uri(120)], ['uri_160', uri(160)], ['uri_200', uri(200)], ['uri_220', uri(220)], ['uri_251', uri(251)],
    ['utf8', 'café ✓ ' + 'z'.repeat(40)],
  ];
  for (let k = 0; k < 8; k++) cases.push([`forced_mask_${k}`, uri(130 + k * 7), k]);
  for (const [name, text, forced] of cases) {
    const r = qr.qrEncode(text, forced === undefined ? {} : { mask: forced });
    masksSeen.add(r.mask); versionsSeen.add(r.version);
    const scale = 8, quiet = 4, side = (r.size + quiet * 2) * scale;
    const px = Buffer.alloc(side * side, 255);
    r.matrix.forEach((row, y) => row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) px[((y + quiet) * scale + dy) * side + (x + quiet) * scale + dx] = 0;
    }));
    fs.writeFileSync(path.join(dir, `${name}.pgm`), Buffer.concat([Buffer.from(`P5\n${side} ${side}\n255\n`), px]));
    expected[`${name}`] = text;
  }
  fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify(expected));
  const py = spawnSync('python', [path.join(__dirname, 'check_qr_decode.py'), dir], { encoding: 'utf8', timeout: 120000 });
  process.stdout.write(py.stdout || '');
  if (py.status === 77) console.log('decode check skipped (cv2 missing)');
  else if (py.error && py.error.code === 'ENOENT') console.log('decode check skipped (python missing)');
  else assert.equal(py.status, 0, 'decode check failed: ' + (py.stderr || ''));
  console.log(`versions seen ${[...versionsSeen].sort((a, b) => a - b)}, masks seen ${[...masksSeen].sort()}`);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`qr code checks passed (${checks} groups)`);
})().catch((e) => { console.error(e); process.exit(1); });
