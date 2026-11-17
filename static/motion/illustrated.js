// The Illustrated Stories preset. A scene is composed in 1280x720 design units,
// then reframed for the output aspect. Motion is keyed to the cut, not a global loop.
import { blinkAt, drawCharacter, mouthAt, viewAt } from './rig.js';
import { clamp, seededRandom } from './kit.js';

const INK = '#29201c', IVORY = '#fffaf2', SHADE = '#bcb0aa';
const paths = new Map();
function path(g, d, fill, stroke = INK, width = 4) {
  if (!paths.has(d)) paths.set(d, new Path2D(d));
  shape(g, paths.get(d), fill, stroke, width);
}
function shape(g, geometry, fill, stroke, width) {
  if (fill) { g.fillStyle = fill; g.fill(geometry); }
  if (stroke) {
    g.strokeStyle = stroke; g.lineWidth = width;
    g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke(geometry);
  }
}
function oval(g, x, y, rx, ry, fill, stroke = INK, width = 4) {
  const geometry = new Path2D(); geometry.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  shape(g, geometry, fill, stroke, width);
}
function rect(g, x, y, w, h, fill, stroke = null, width = 3) {
  g.fillStyle = fill; g.fillRect(x, y, w, h);
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.strokeRect(x, y, w, h); }
}
function at(g, x, y, size, angle, draw) {
  g.save(); g.translate(x, y); g.scale(size, size); g.rotate(angle); draw(); g.restore();
}
function gradient(g, y, bottom, topColor, bottomColor) {
  const fill = g.createLinearGradient(0, y, 0, bottom);
  fill.addColorStop(0, topColor); fill.addColorStop(1, bottomColor);
  return fill;
}
const ease = t => { const v = clamp(t); return v * v * (3 - 2 * v); };

function tree(g, x, feet, scale, palette) {
  at(g, x, feet, scale, 0, () => {
    path(g, 'M-29 0 Q-12 -65 -25 -143 Q-28 -173 -52 -196 L-31 -213 Q-11 -188 -1 -158 L8 -280 38 -275 Q22 -197 26 -159 Q54 -195 77 -207 L86 -186 Q30 -146 27 -102 Q25 -24 55 0 Q38 13 14 3 Q-2 15 -29 0Z', '#66513b', '#463927', 5);
    path(g, 'M-7 -6 Q5 -66 -3 -131 Q-3 -161 -28 -197 M20 -12 Q8 -76 14 -128 Q21 -163 28 -205', null, '#a17b51', 4);
    path(g, 'M-148 -195 Q-172 -207 -154 -240 Q-168 -267 -131 -273 Q-140 -306 -103 -309 Q-91 -338 -56 -330 Q-44 -365 -8 -353 Q17 -377 42 -348 Q81 -359 96 -328 Q143 -341 145 -300 Q170 -291 159 -261 Q185 -247 160 -218 Q163 -190 132 -186 Q117 -166 91 -177 Q67 -158 43 -181 Q23 -158 -8 -174 Q-41 -153 -67 -176 Q-104 -162 -115 -188 Q-139 -177 -148 -195Z', palette[0], '#3e452c', 5);
    path(g, 'M-142 -236 Q-112 -220 -89 -239 Q-72 -213 -49 -229 Q-19 -214 5 -235 Q31 -218 54 -231 Q80 -215 108 -234 Q134 -220 160 -243 Q158 -208 133 -200 Q115 -175 92 -187 Q69 -168 44 -188 Q18 -168 -7 -184 Q-45 -166 -68 -187 Q-98 -168 -118 -198 Q-149 -187 -142 -236Z', palette[1], null);
    path(g, 'M-125 -261 Q-123 -285 -99 -286 Q-88 -317 -54 -310 Q-42 -336 -11 -329 Q3 -350 30 -332 Q53 -342 78 -317 Q111 -321 123 -293 Q98 -307 79 -292 Q60 -316 29 -302 Q4 -316 -17 -299 Q-46 -309 -63 -282 Q-91 -294 -108 -265Z', palette[2], null);
    path(g, 'M-105 -247 Q-87 -228 -65 -241 M-6 -246 Q20 -227 42 -249 M89 -267 Q109 -244 134 -260', null, palette[2], 5);
  });
}
function landscape(g, ground, ocean, seed) {
  path(g, 'M0 354 Q179 211 351 300 Q458 230 582 312 Q799 180 1031 302 Q1172 231 1280 301 V720 H0Z', '#879b7c', '#6e835f');
  path(g, 'M0 415 Q142 309 299 389 Q431 316 594 394 Q857 281 1054 394 Q1178 350 1280 382 V720 H0Z', '#83874f', '#626d44');
  if (ocean) {
    path(g, 'M0 450 Q405 438 690 487 Q1070 520 1280 442 V720 H0Z', '#769a9f', '#536f73');
    path(g, 'M0 550 Q339 492 577 531 Q864 575 1280 560 V720 H0Z', '#d3b080', '#9f7b59');
    path(g, 'M50 491 Q307 466 502 492 M704 521 Q975 539 1180 497 M656 545 Q814 561 981 552', null, '#b3c2ac', 4);
    return;
  }
  path(g, 'M0 483 Q197 394 453 446 Q705 373 995 457 Q1183 413 1280 480 V720 H0Z', '#8b8850', '#676640');
  path(g, 'M815 435 Q563 464 700 509 Q797 526 1022 554 Q1188 582 1280 660 V720 H0 Q213 615 458 580 Q543 560 403 534 Q300 506 454 461 Q634 422 815 435Z', gradient(g, 430, 720, '#d5b783', '#917053'), '#69533c', 5);
  path(g, 'M744 443 Q535 474 638 510 Q700 551 468 590 Q247 627 99 720', null, '#dcba80', 4);
  const palettes = [['#52633b', '#414d32', '#79874d'], ['#748052', '#566746', '#979a60']];
  tree(g, 97, ground - 35, 1.13, palettes[0]);
  tree(g, 1188, ground - 11, 1.42, palettes[0]);
  tree(g, 298 + seed() * 60, ground - 106, .72, palettes[1]);
  tree(g, 978 - seed() * 60, ground - 115, .72, palettes[1]);
}
function street(g, ground, seed) {
  for (let i = 0; i < 9; i++) {
    const x = i * 153 - 40, y = 445, height = 105 + seed() * 127;
    const c = ['#bd936d', '#b98466', '#c8a982'][i % 3];
    rect(g, x, y - height, 147, height, c, '#6b4b39', 4);
    rect(g, x + 111, y - height + 5, 35, height - 5, '#a37d60');
    const roof = new Path2D(); roof.moveTo(x - 7, y - height); roof.lineTo(x + 28, y - height - 22);
    roof.lineTo(x + 147, y - height - 22); roof.lineTo(x + 159, y - height); roof.closePath();
    shape(g, roof, '#925d4d', '#5a4137', 4);
    for (let j = 0; j < Math.floor(height / 47) - 1; j++) {
      rect(g, x + 14, y - height + 15 + j * 42, 25, 22, '#725846', '#9c7554');
      rect(g, x + 58, y - height + 15 + j * 42, 25, 22, '#776652', '#9c7554');
    }
    rect(g, x + 60, y - 50, 30, 50, '#735040', '#625340');
  }
  path(g, 'M0 449 L503 426 L1280 445 V720 H0Z', gradient(g, 425, 720, '#c9ad86', '#8d694f'), '#785c45');
  path(g, 'M0 511 L1280 493 M0 581 L1280 572 M0 683 L1280 663 M390 437 L188 720 M625 437 L630 720 M846 441 L1086 720', null, '#9e7b56', 4);
  for (const x of [110, 1030]) {
    rect(g, x, ground - 242, 9, 182, '#654a37');
    rect(g, x + 134, ground - 242, 9, 182, '#654a37');
    rect(g, x - 5, ground - 242, 153, 24, '#496a62', '#433c2e', 4);
    for (let j = 0; j < 5; j++) rect(g, x + j * 31, ground - 242, 12, 20, '#e1b77e');
    rect(g, x - 8, ground - 106, 155, 18, '#a67b55', '#654936');
  }
}
function interior(g, lab, seed) {
  rect(g, 0, 0, 1280, 521, lab ? '#8caaa3' : '#c4a789');
  rect(g, 0, 487, 1280, 233, gradient(g, 487, 720, '#be9874', '#806049'));
  rect(g, 0, 479, 1280, 20, '#715446', '#503c31');
  path(g, 'M0 585 L1280 585 M0 667 L1280 667 M463 497 L297 720 M752 497 L930 720', null, '#9e795b', 3);
  rect(g, 887, 87, 243, 271, '#755646', '#48392d', 7);
  rect(g, 900, 100, 218, 245, gradient(g, 112, 345, '#7eb0b8', '#efddb1'));
  rect(g, 1004, 100, 10, 245, '#765c49'); rect(g, 900, 225, 218, 10, '#765c49');
  path(g, 'M1130 358 L778 550 L1070 604 L1225 358Z', 'rgba(255,229,175,.26)', null);
  for (const y of [157, 259, 365]) {
    rect(g, 92, y, 243, 15, '#7f5e46', '#583e30');
    for (let i = 0; i < 6; i++) {
      const height = 28 + seed() * 42;
      rect(g, 106 + 34 * i, y - height, 24, height, ['#98654e', '#6c8a79', '#b48558'][i % 3], '#59473a');
    }
  }
}
function backdrop(g, setting, ground, seed) {
  if (setting === 'space') {
    rect(g, 0, 0, 1280, 720, gradient(g, 0, 720, '#1b3449', '#49716f'));
    oval(g, 932, 201, 124, 117, '#8ba6a0', '#4f7370', 8);
    oval(g, 907, 196, 73, 68, '#adc2aa', null);
    for (let i = 0; i < 48; i++) oval(g, seed() * 1280, seed() * 540, 1 + seed() * 2, 1 + seed() * 2, '#e9deb6', null);
    path(g, 'M0 545 Q238 485 440 538 Q786 481 1280 532 V720 H0Z', '#708174', '#44574f');
    return;
  }
  rect(g, 0, 0, 1280, 720, gradient(g, 0, 450, '#78aeb6', '#e7dec0'));
  path(g, 'M65 158 Q88 129 123 130 Q150 100 187 114 Q228 78 267 112 Q310 116 334 147 Q271 166 65 158Z M878 175 Q916 143 947 154 Q987 111 1020 145 Q1070 141 1098 165 Q999 184 878 175Z', '#e8dfc3', null);
  if (setting === 'city') street(g, ground, seed);
  else if (setting === 'lab' || setting === 'room') interior(g, setting === 'lab', seed);
  else landscape(g, ground, setting === 'ocean', seed);
}

// Still, hand-inked sets with a little printed grain. All marks are seeded per location.
function crayonBackdrop(g, setting, seed) {
  const paper = setting === 'paper';
  const walls = { room: '#adb4ad', lab: '#8fa4ad', city: '#a7bac0', meadow: '#becac3', ocean: '#afcad1', space: '#30374d' };
  rect(g, 0, 0, 1280, 720, paper ? '#f9f5eb' : walls[setting]);
  if (setting === 'room' || setting === 'lab') {
    rect(g, 0, 472, 1280, 248, '#80786d');
    path(g, 'M0 477 H1280 M0 580 H1280 M270 720 L457 477 M996 720 L834 477', null, '#535454', 4);
    rect(g, 384, 83, 514, 310, '#d7dfd9', '#4c5657', 7);
    rect(g, 398, 97, 486, 280, '#5b747e');
    for (let i = 0; i < 10; i++) {
      const height = 34 + seed() * 112;
      rect(g, 403 + i * 48, 375 - height, 46, height, i % 2 ? '#455c64' : '#4e646a', '#354a53', 2);
    }
    path(g, 'M586 100 V376 M712 100 V376 M401 245 H882', null, '#cbd7d2', 6);
    for (const x of [43, 981]) {
      rect(g, x, 282, 224, 196, '#576a70', '#353c40', 5);
      for (let y = 309; y < 465; y += 35) {
        path(g, `M${x + 15} ${y} h194`, null, '#363f44', 3);
        rect(g, x + 24, y - 17, 15, 7, '#dfba6c');
      }
    }
  } else if (setting === 'city') {
    rect(g, 0, 466, 1280, 254, '#8d9691');
    for (let i = 0; i < 8; i++) {
      const x = i * 169 - 31, rise = 190 + seed() * 151;
      rect(g, x, 463 - rise, 165, rise, ['#7f969c', '#b9aaa0', '#9d9d8f'][i % 3], '#545b5b', 5);
      for (let y = 488 - rise; y < 417; y += 52) {
        for (const dx of [20, 66, 112]) rect(g, x + dx, y, 32, 30, '#cdd1c2', '#68797a');
      }
    }
    path(g, 'M0 514 H1280 M0 633 H1280', null, '#c9c5ad', 5);
  } else if (setting === 'space') {
    oval(g, 766, 249, 147, 146, '#8496a8', '#414f67', 5);
    for (let i = 0; i < 80; i++) rect(g, seed() * 1280, seed() * 560, 3, 3, '#d9dcce');
  } else if (!paper) {
    path(g, 'M0 424 Q185 270 379 398 Q536 285 735 394 Q1002 245 1280 380 V720 H0Z', '#7d9990', '#637e78', 4);
    path(g, 'M0 480 Q228 415 466 470 Q777 393 1280 459 V720 H0Z', setting === 'ocean' ? '#799da7' : '#969f78', '#627d78', 4);
    path(g, 'M0 582 Q340 487 710 576 Q967 557 1280 504 V720 H0Z', '#bca88c', '#887f69', 4);
  }
  g.save();
  g.globalAlpha = .10;
  const grain = new Path2D();
  for (let i = 0; i < 1400; i++) {
    const x = seed() * 1280, y = seed() * 720;
    grain.rect(x, y, 1 + 4 * seed(), 1);
  }
  shape(g, grain, '#3c3630', null);
  g.restore();
}

const REST = [[-57,85,-82,129,-68,168],[57,85,83,131,68,168],[-39,207,-46,258,-56,307],[39,207,51,261,61,307]];
const POSES = {
  think: [[-57,85,-78,141,-32,155],[57,83,95,129,44,57],REST[2],REST[3]],
  point: [REST[0],[55,81,108,92,164,75],REST[2],REST[3]],
  shrug: [[-56,87,-91,129,-117,102],[55,82,97,121,122,95],REST[2],REST[3]],
  wave: [REST[0],[55,80,101,119,120,38],REST[2],REST[3]],
  jump: [[-57,83,-99,75,-126,44],[54,78,106,61,129,36],[-39,207,-75,256,-58,285],[39,207,78,257,65,285]],
};
function pose(action, t, seconds, index) {
  const local = t - .12 - index * .17;
  const accent = (start, length) => {
    const phase = (local - start) / length;
    return phase > 0 && phase < 1 ? Math.sin(Math.PI * ease(phase)) : 0;
  };
  const lift = action === 'jump' ? accent(Math.min(1.2, seconds * .28), .85) : 0;
  const wave = action === 'wave' ? ease((local - .2) / .45) * (1 - ease((local - 1.34) / .42)) : 0;
  const strength = { think: .91 * ease(local / .54), point: .9 * ease(local / .56),
    shrug: .67 * accent(.19, 1.32), wave: wave * .92, jump: lift * .8 }[action] || 0;
  const walk = action === 'walk' ? Math.sin(local * 6.9) : 0;
  const limbs = (POSES[action] || REST).map((target, i) => target.map((v, j) => REST[i][j] + (v - REST[i][j]) * strength));
  limbs[0][4] -= walk * 20; limbs[1][4] += walk * 19 + wave * accent(.64, .65) * 10;
  limbs[2][2] += walk * 15; limbs[3][2] -= walk * 15;
  limbs[2][4] += walk * 28; limbs[3][4] -= walk * 28;
  limbs[2][5] -= Math.max(0, walk) * 15; limbs[3][5] -= Math.max(0, -walk) * 15;
  return { limbs, lift: lift * 41 + Math.abs(walk) * 3, head: (.11 * accent(.54, .66)) * (action === 'nod' ? 1 : 0)
    + (action === 'think' ? strength * .13 : -strength * .075) };
}
function limb(g, [x, y, mx, my, ex, ey], leg) {
  const line = new Path2D(); line.moveTo(x, y); line.lineTo(mx, my); line.quadraticCurveTo((mx + ex) / 2, (my + ey) / 2, ex, ey);
  shape(g, line, null, INK, leg ? 43 : 36);
  shape(g, line, null, IVORY, leg ? 31 : 25);
  g.save(); g.translate(4, 3); shape(g, line, null, SHADE, leg ? 8 : 6); g.restore();
  if (leg) at(g, ex, ey, 1, 0, () => {
    path(g, 'M-20 -18 Q-3 -24 16 -13 L15 1 Q25 2 29 10 Q30 19 17 21 L-22 21 Q-31 16 -25 5Z', '#493831', INK, 7);
    path(g, 'M-18 -14 L13 5 M12 -12 L-19 7 M-24 11 Q4 15 24 11', null, '#b88f59', 4);
  });
  else {
    oval(g, ex, ey, 19, 16, IVORY, INK, 7);
    oval(g, ex + 6, ey + 5, 11, 7, SHADE, null);
  }
}

function head(g, design, expression, mouth, blink, angle) {
  at(g, 0, 0, 1, angle, () => {
    const hair = design.outfit.hair, kind = design.outfit.hair_style;
    const long = ['long', 'bob', 'bun'].includes(kind);
    if (long) path(g, 'M-69 -55 Q-101 -7 -92 24 Q-102 53 -105 64 Q-77 72 -55 51 L49 54 Q81 79 102 64 Q82 29 92 -3 Q89 -62 52 -84 Q-18 -121 -69 -55Z', hair, INK, 8);
    if (kind === 'bun') oval(g, 44, -92, 38, 29, hair, INK, 8);
    path(g, 'M-67 -52 Q-96 -7 -74 35 Q-53 72 -3 75 Q49 75 72 36 Q96 -7 71 -54 Q55 -81 6 -84 Q-43 -87 -67 -52Z', IVORY, INK, 9);
    path(g, 'M34 -73 Q83 -51 81 2 Q77 56 28 69 Q-10 82 -48 59 Q11 66 39 38 Q62 16 49 -18 Q46 -48 34 -73Z', SHADE, null);
    if (kind === 'curly') path(g, 'M-76 -29 Q-85 -47 -78 -50 Q-91 -66 -75 -77 Q-75 -94 -57 -95 Q-53 -109 -33 -104 Q-20 -120 1 -108 Q21 -122 35 -105 Q54 -109 63 -92 Q83 -93 86 -72 Q101 -56 86 -43 L78 -27 Q67 -24 64 -47 Q53 -39 41 -57 Q27 -46 14 -58 Q-1 -42 -18 -57 Q-28 -38 -48 -49 Q-57 -32 -76 -29Z', hair, INK, 8);
    else path(g, kind === 'buzz' ? 'M-75 -39 Q-74 -80 -21 -87 Q35 -105 67 -65 L77 -40 Q33 -58 -8 -48 Q-40 -53 -75 -39Z' :
      'M-77 -37 Q-92 -76 -45 -94 Q-21 -112 -1 -94 Q28 -111 61 -86 Q85 -73 88 -40 Q72 -36 59 -53 Q39 -48 17 -66 Q3 -54 -14 -65 Q-33 -49 -48 -51 Q-56 -38 -77 -37Z', hair, INK, 8);
    g.save(); g.globalAlpha = .20;
    path(g, 'M-61 -66 Q-21 -99 16 -91 Q53 -93 69 -67 Q38 -81 9 -78 Q-31 -89 -61 -66Z', '#edc194', null);
    g.restore();
    if (blink || expression === 'happy') path(g, 'M-46 -1 Q-36 -13 -22 -4 M19 -4 Q34 -15 46 -1', null, INK, 6);
    else if (expression === 'surprised') {
      oval(g, -33, -2, 12, 8, IVORY, INK, 5); oval(g, 33, -4, 12, 8, IVORY, INK, 5);
    } else if (expression === 'thinking' || expression === 'worried') {
      path(g, 'M-45 -11 Q-35 -5 -23 -3 M20 -4 Q33 -7 44 -14', null, INK, 7);
    } else {
      oval(g, -33, -2, 9, 6, INK, null); oval(g, 33, -4, 9, 6, INK, null);
    }
    if (!['rest', 'MBP', 'X'].includes(mouth) || expression === 'surprised') {
      const open = ['A', 'O'].includes(mouth) || expression === 'surprised';
      oval(g, 0, open ? 27 : 23, open ? 17 : 14, open ? 15 : 7, '#482921', INK, 4);
      if (open) oval(g, 0, 32, 8, 4, '#c7776b', null);
    } else path(g, 'M-16 19 Q0 30 19 17', null, INK, 5);
  });
}
function person(g, design, member, x, feet, size, t, length, index, mouth, blink) {
  const action = member.action, motion = pose(action, t, length, index);
  const top = design.outfit.top, dark = design.outfit.detail;
  oval(g, x, feet + 3, size * 81, size * 12, 'rgba(47,35,27,.24)', null);
  g.save(); g.translate(x, feet - (326 + motion.lift) * size);
  g.scale(member.facing === 'left' ? -size : size, size);
  path(g, 'M-60 62 Q-99 92 -98 142 Q-111 173 -144 227 Q-112 249 -74 234 L-20 170 49 89Z', dark, INK, 8);
  limb(g, motion.limbs[2], true); limb(g, motion.limbs[3], true); limb(g, motion.limbs[0], false);
  path(g, 'M-60 64 Q-91 76 -84 118 L-73 151 Q-69 179 -87 219 Q-76 241 -23 242 Q29 250 77 234 L84 218 Q63 177 73 137 Q85 112 80 88 Q72 70 45 62 Q-1 81 -60 64Z', top, INK, 9);
  path(g, 'M-63 77 Q-53 95 -69 127 Q-58 161 -72 198 L-80 222 Q-61 239 -29 233 Q-43 211 -31 184 Q-6 141 -15 102 Q12 121 40 95 Q18 134 26 158 Q35 183 56 187 Q44 204 66 231 L83 219 Q63 176 73 137 L79 94 Q63 72 45 69 Q-4 85 -63 77Z', dark, null);
  g.save(); g.globalAlpha = .33;
  path(g, 'M-53 81 Q-57 131 -34 148 Q-9 157 17 144 Q-15 173 -47 162 Q-56 179 -60 192 Q-65 195 -68 208 Q-69 177 -62 161 Q-74 125 -53 81Z', '#ffe4b0', null);
  g.restore();
  path(g, 'M-68 154 Q-18 168 70 150 L68 162 Q14 181 -70 169Z', '#51392d', INK, 6);
  rect(g, 13, 154, 22, 15, '#c99856', INK, 4);
  path(g, 'M-50 183 Q-43 205 -59 222 M12 190 Q17 209 7 233 M42 190 Q46 209 56 219', null, dark, 4);
  limb(g, motion.limbs[1], false);
  head(g, design, member.expression, mouth, blink, motion.head);
  g.restore();
}

function crayonPerson(g, design, member, x, feet, size, t, length, index, mouth, blink) {
  const outfit = design.outfit;
  const motion = pose(member.action, t, length, index);
  oval(g, x, feet + 2, size * 66, size * 9, 'rgba(35,41,43,.18)', null);
  g.save();
  g.translate(x, feet - (326 + motion.lift) * size);
  g.scale(member.facing === 'left' ? -size : size, size);
  const drawLimb = ([ax, ay, bx, by, ex, ey], leg = false) => {
    const line = new Path2D();
    line.moveTo(ax, ay);
    line.quadraticCurveTo(bx, by, ex, ey);
    shape(g, line, null, INK, leg ? 8 : 9);
    if (leg) oval(g, ex + 7, ey + 4, 16, 6, INK, null);
    else oval(g, ex, ey, 9, 8, outfit.skin, INK, 4);
  };
  drawLimb(motion.limbs[2], true);
  drawLimb(motion.limbs[3], true);
  drawLimb(motion.limbs[0]);
  path(g, 'M-42 76 Q-62 85 -63 126 L-56 204 Q-2 229 54 205 L58 122 Q56 83 42 75Z', outfit.top, INK, 6);
  path(g, 'M32 84 Q53 98 51 143 L48 198 Q10 216 -19 210 Q15 199 25 177Z', outfit.detail, null);
  path(g, 'M-28 76 L0 139 27 76 M0 139 L-2 213', null, INK, 4);
  path(g, 'M-19 78 L0 115 17 78Z', '#eee7d7', INK, 3);
  drawLimb(motion.limbs[1]);
  at(g, 0, 0, 1, motion.head, () => {
    const hair = outfit.hair, long = ['long', 'bob', 'bun'].includes(outfit.hair_style);
    if (long) oval(g, 0, 5, 92, 96, hair, INK, 6);
    if (outfit.hair_style === 'bun') oval(g, 43, -85, 26, 21, hair, INK, 5);
    oval(g, 0, 0, 84, 83, outfit.skin, INK, 6);
    const curly = outfit.hair_style === 'curly';
    if (curly) {
      path(g, 'M-82 -9 Q-97 -34 -78 -55 Q-78 -78 -56 -82 Q-45 -101 -23 -91 Q-4 -108 13 -94 Q39 -102 52 -84 Q77 -89 81 -62 Q101 -47 83 -18 Q66 -15 56 -37 Q36 -34 22 -52 Q0 -36 -15 -55 Q-35 -38 -50 -51 Q-58 -22 -82 -9Z', hair, INK, 5);
    } else {
      path(g, 'M-82 -11 Q-89 -56 -52 -74 Q-13 -102 40 -78 Q85 -65 84 -11 Q58 -11 21 -52 Q-20 -25 -82 -11Z', hair, INK, 5);
    }
    const concerned = ['worried', 'thinking'].includes(member.expression);
    path(g, concerned ? 'M-42 -8 L-21 -18 M21 -17 L43 -7' : 'M-42 -14 Q-31 -20 -23 -14 M21 -14 Q34 -20 43 -13', null, INK, 3);
    if (blink) path(g, 'M-39 3 H-25 M25 3 H39', null, INK, 4);
    else {
      oval(g, -31, 4, 5, 9, INK, null);
      oval(g, 32, 4, 5, 9, INK, null);
    }
    if (member.expression === 'surprised' || !['rest', 'MBP', 'X'].includes(mouth)) {
      oval(g, 0, 32, 13, mouth === 'O' || member.expression === 'surprised' ? 12 : 7, '#543b38', INK, 3);
    } else {
      path(g, concerned ? 'M-14 36 Q0 26 14 35' : 'M-15 29 Q0 43 15 29', null, INK, 4);
    }
  });
  g.restore();
}

function placements(beat, project, w, h, ground, seconds) {
  const drawWidth = Math.min(w, h * 1.6), unit = Math.min(w, h);
  const shotSize = { wide: .51, medium: .68, close: .93 }[beat.scene.shot];
  const portraitLimit = w < h ? [1, 1, .57, .44][beat.scene.cast.length] : 1;
  const size = unit * Math.min(shotSize, portraitLimit) / 425;
  const length = beat.end - beat.start;
  return beat.scene.cast.flatMap((member, i) => {
    const actor = project.characters[member.character];
    if (!actor?.spec) return [];
    const walking = member.action === 'walk';
    const direction = member.facing === 'left' ? -1 : 1;
    const travel = walking ? direction * (clamp(seconds / length) - .5) * drawWidth * .125 : 0;
    const x = w / 2 + drawWidth * (.1 + .8 * member.x - .5) + travel;
    const y = ground + (beat.scene.shot === 'close' ? size * 142 : 0);
    const mouth = member.speaking ? mouthAt(beat.mouth, seconds) : 'rest';
    const blink = blinkAt(member.character + beat.id, seconds);
    return [{ actor, member, x, y, size, length, mouth, blink, i }];
  });
}

// A mascot pin uses the approved rig to keep its established silhouette and colors.
export function drawIllustrated(g, beat, project, w, h, ground, seconds, drawProp) {
  const setting = beat.scene.setting;
  const seed = seededRandom(project.id + ':' + setting);
  const sceneScale = Math.max(w / 1280, h / 720);
  g.save(); g.translate((w - sceneScale * 1280) / 2, (h - sceneScale * 720) / 2); g.scale(sceneScale, sceneScale);
  if (project.crayon) crayonBackdrop(g, setting, seed);
  else if (setting === 'paper') rect(g, 0, 0, 1280, 720, '#f9f5eb');
  else backdrop(g, setting, 620, seed);
  g.restore();
  for (const prop of beat.scene.props) drawProp(prop);
  for (const { actor, member, x, y, size, length, mouth, blink, i } of placements(beat, project, w, h, ground, seconds)) {
    if (actor.project_local) {
      const draw = project.crayon ? crayonPerson : person;
      draw(g, actor.spec, member, x, y, size, seconds, length, i, mouth, blink);
    }
    else drawCharacter(g, actor.spec, x, y, size * 425, {
      view: viewAt(member.view, undefined, seconds, length), expression: member.expression, mouth, blink, facing: member.facing,
    });
  }
}

export function illustratedBoxes(beat, project, w, h, ground, t) {
  return placements(beat, project, w, h, ground, t).map(({ member, x, y, size }) => {
    const top = (y - 438 * size);
    return { kind: 'illustration', beat: beat.id, character: member.character,
      x: x - 147 * size, y: top, w: 294 * size, h: Math.min(y, h) - top };
  });
}
