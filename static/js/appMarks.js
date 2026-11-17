// The marks of the apps behind the logo (desktop redesign round 2, 2026-11-17; the mock's forgeFace and
// browseFace, kairos-desktop-redesign/index.html). Each app has a character built from Kip's own parts (same
// 140 drawing space, same bite, same pill eyes, same shadow), so the family reads as one:
//   Kairos: Kip himself, from mascot.js as it is (never redrawn here).
//   Forge:  the Hex shape in forge gold with a living flame where Kip's gold point sits, and rising sparks.
//   Browse: a powder-blue globe with turning meridians, a gold moon orbiting on a dotted path, scanning eyes.
//   Bots:   two bot heads overlapping, a gold one in front of a mint one, each with its antenna ball, pill eyes and ear
//           pods; the balls take turns pulsing. Bots is a mode of Kairos, so its mark sits on the sidebar's Bots row.
// The iPhone frames every mascot in a 108 box, 10 down from the 140 box's centre, so marks sit centred:
// viewBox "16 26 108 108" (Mascot.swift). Colours are tokens (--k-forge-*, --k-browse-* in kairos-theme.css);
// the movement is css/app-marks.css and stops under reduced motion, the moon's SMIL path included.
import { createMascot } from './mascot.js';

export const MARK_FRAME = '16 26 108 108';
const SIZE_OF_FRAME = 108;
let uid = 0;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// What each app is, in the switcher and on the All tabs tiles.
export const APPS = {
  bots: { name: 'BOTS', label: 'Bots', purpose: 'Your team of bots' },
  kairos: { name: 'KAIROS', label: 'Kairos', purpose: 'Your chats and bots' },
  forge: { name: 'FORGE', label: 'Forge', purpose: 'Build, debug and ship' },
  browse: { name: 'BROWSE', label: 'Browse', purpose: 'The web, with your bots' },
};

const SHADOW = '<ellipse cx="70" cy="129" rx="36" ry="5" style="fill:rgba(var(--shade-rgb), .3)"/>';
const BITE = 'M-10 -10H150V150H-10Z M80 36a20 20 0 1 0 40 0a20 20 0 1 0 -40 0Z';
const ORBIT = 'M14 70 A56 20 -14 1 0 126 82 A56 20 -14 1 0 14 70';
const FLAME = 'M100 48 C86.25 48 83.75 34.25 91.25 24.25 C92.5 30.5 96.25 31.75 97.5 26.75 C97.5 19.25 101.25 14.25 106.25 10.5 C105 19.25 115 25.5 113.75 36.75 C113.75 43 107.5 48 100 48Z';
const EYES = '<rect class="k-mark-eye" x="49" y="62" width="12" height="26" rx="6"/><rect class="k-mark-eye" x="73" y="62" width="12" height="26" rx="6"/>';

/** The Forge mark as SVG markup. */
export function forgeMarkup(size = 44, { live = true, frame = MARK_FRAME } = {}) {
  const id = 'kmf' + (++uid);
  return `<svg class="k-mark-svg k-mark-forge${live ? ' is-live' : ''}" viewBox="${frame}" width="${size}" height="${size}" aria-hidden="true" focusable="false">
  <defs><linearGradient id="${id}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--k-forge-hi)"/><stop offset="1" style="stop-color:var(--k-forge-lo)"/></linearGradient>
  <linearGradient id="${id}f" x1="0" y1="1" x2="0" y2="0"><stop offset="0" style="stop-color:var(--k-forge-flame-lo)"/><stop offset=".55" style="stop-color:var(--k-forge-flame-mid)"/><stop offset="1" style="stop-color:var(--k-forge-flame-hi)"/></linearGradient>
  <clipPath id="${id}c"><path clip-rule="evenodd" d="${BITE}"/></clipPath></defs>
  ${SHADOW}
  <g class="k-mark-body"><g clip-path="url(#${id}c)"><path d="M70 39.5 L101.6 57.75 L101.6 94.25 L70 112.5 L38.4 94.25 L38.4 57.75Z" fill="url(#${id}b)" stroke="url(#${id}b)" stroke-width="20" stroke-linejoin="round"/><path d="M70 50 L92 62.7 L92 89.3 L70 102 L48 89.3 L48 62.7Z" fill="none" style="stroke:var(--k-forge-rim)" stroke-opacity=".22" stroke-width="2"/><rect x="41" y="47.5" width="22" height="9" rx="4.5" style="fill:var(--k-mark-glint)" opacity=".42" transform="rotate(-24 52 52)"/></g>
  <g style="fill:var(--k-mark-eye)">${EYES}</g></g>
  <g class="k-mark-flame"><path d="${FLAME}" fill="url(#${id}f)"/><path d="${FLAME}" style="fill:var(--k-forge-flame-core)" opacity=".85" transform="translate(100 47) scale(.45) translate(-100 -47)"/></g>
  <g style="fill:var(--k-forge-spark)"><circle class="k-mark-spark" cx="99" cy="14" r="2.6"/><circle class="k-mark-spark" cx="109" cy="12" r="2"/><circle class="k-mark-spark" cx="93" cy="20" r="1.8"/></g>
</svg>`;
}

/** The Browse mark as SVG markup. Not live, or under reduced motion, the moon rests on its path. */
export function browseMarkup(size = 44, { live = true, frame = MARK_FRAME } = {}) {
  const id = 'kmb' + (++uid);
  const moves = live && !reduced();
  return `<svg class="k-mark-svg k-mark-browse${live ? ' is-live' : ''}" viewBox="${frame}" width="${size}" height="${size}" aria-hidden="true" focusable="false">
  <defs><radialGradient id="${id}g" cx=".38" cy=".32" r=".8"><stop offset="0" style="stop-color:var(--k-browse-hi)"/><stop offset=".55" style="stop-color:var(--k-browse-mid)"/><stop offset="1" style="stop-color:var(--k-browse-lo)"/></radialGradient>
  <clipPath id="${id}c"><circle cx="70" cy="76" r="44"/></clipPath></defs>
  ${SHADOW}
  <path d="${ORBIT}" fill="none" style="stroke:var(--point)" stroke-width="1.5" opacity=".35" stroke-dasharray="3 5"/>
  <g class="k-mark-body"><circle cx="70" cy="76" r="44" fill="url(#${id}g)"/>
   <g clip-path="url(#${id}c)" fill="none" style="stroke:var(--k-browse-line)" stroke-opacity=".32" stroke-width="2.6">
    <ellipse class="k-mark-mer m1" cx="70" cy="76" rx="44" ry="44"/><ellipse class="k-mark-mer m2" cx="70" cy="76" rx="44" ry="44"/>
    <path d="M26 76 H114"/><ellipse cx="70" cy="76" rx="44" ry="15" stroke-opacity=".2"/></g>
   <g class="k-mark-gaze" style="fill:var(--k-mark-eye)">${EYES}</g></g>
  <circle class="k-mark-moon" r="8.5" style="fill:var(--point);stroke:var(--bg)" stroke-width="2.5" cx="${moves ? 0 : 112}" cy="${moves ? 0 : 44}">${moves ? `<animateMotion dur="6s" repeatCount="indefinite" path="${ORBIT}"/>` : ''}</circle>
</svg>`;
}

/** The Bots mark as SVG markup: two bot heads, the gold one in front. Drawn in the same 140 space as Kip. */
export function botsMarkup(size = 44, { live = true, frame = MARK_FRAME } = {}) {
  const id = 'kmo' + (++uid);
  return `<svg class="k-mark-svg k-mark-bots${live ? ' is-live' : ''}" viewBox="${frame}" width="${size}" height="${size}" aria-hidden="true" focusable="false">
  <defs><linearGradient id="${id}f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--k-bots-front-hi)"/><stop offset="1" style="stop-color:var(--k-bots-front-lo)"/></linearGradient>
  <linearGradient id="${id}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--k-bots-back-hi)"/><stop offset="1" style="stop-color:var(--k-bots-back-lo)"/></linearGradient></defs>
  <ellipse cx="55" cy="130" rx="34" ry="5" style="fill:rgba(var(--shade-rgb), .3)"/>
  <g class="k-mark-body k-mark-back"><path d="M92 40 V32" fill="none" style="stroke:var(--k-bots-back-lo)" stroke-width="3.5" stroke-linecap="round"/><circle class="k-mark-ball b2" cx="92" cy="28" r="5" style="fill:var(--k-bots-ball)"/>
   <rect x="64" y="40" width="56" height="48" rx="16" fill="url(#${id}b)"/><rect x="59" y="56" width="7" height="16" rx="3.5" style="fill:var(--k-bots-back-lo)"/><rect x="118" y="56" width="7" height="16" rx="3.5" style="fill:var(--k-bots-back-lo)"/>
   <g style="fill:var(--k-mark-eye)"><rect class="k-mark-eye" x="79" y="54" width="8" height="18" rx="4"/><rect class="k-mark-eye" x="97" y="54" width="8" height="18" rx="4"/></g></g>
  <g class="k-mark-body k-mark-front"><path d="M50 70 V58" fill="none" style="stroke:var(--k-bots-front-lo)" stroke-width="4" stroke-linecap="round"/><circle class="k-mark-ball b1" cx="50" cy="53" r="6" style="fill:var(--k-bots-ball)"/>
   <rect x="20" y="70" width="60" height="54" rx="19" fill="url(#${id}f)" style="stroke:var(--bg)" stroke-width="4" paint-order="stroke"/><rect x="14" y="88" width="8" height="18" rx="4" style="fill:var(--k-bots-front-lo)"/><rect x="78" y="88" width="8" height="18" rx="4" style="fill:var(--k-bots-front-lo)"/>
   <rect x="26" y="76" width="24" height="9" rx="4.5" style="fill:var(--k-mark-glint)" opacity=".38" transform="rotate(-18 38 80)"/>
   <g style="fill:var(--k-mark-eye)"><rect class="k-mark-eye" x="36" y="86" width="11" height="24" rx="5.5"/><rect class="k-mark-eye" x="55" y="86" width="11" height="24" rx="5.5"/></g></g>
</svg>`;
}

const html = markup => { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstElementChild; };

// Kip in the iPhone framing. mascot.js draws him in the 140 box; the box is scaled up and shifted so the
// 108 frame fills the mark, with the mark's overflow visible so his bite and point are never clipped.
// With Kip hidden (Settings > Appearance) the plain ring-and-point glyph stands in.
function kipMark(size, live) {
  const scale = size / SIZE_OF_FRAME;
  const wrap = document.createElement('span');
  wrap.className = 'k-mark-svg k-mark-kip';
  wrap.style.width = wrap.style.height = `${size}px`;
  // Flat, like the mock: the app marks are brand glyphs, so Kip's own style (halftone, pixel) stays in the chat.
  const kip = createMascot({ state: 'idle', size: Math.round(140 * scale * 100) / 100, decorative: true, finish: 'flat' });
  kip.style.position = 'absolute';
  kip.style.left = `${-16 * scale}px`; kip.style.top = `${-26 * scale}px`;
  if (!live) kip.setAttribute('data-still', '');
  const flat = html('<svg class="k-mark-flat" viewBox="16 26 108 108" aria-hidden="true" focusable="false"><circle cx="70" cy="76" r="44" fill="currentColor"/><circle cx="100" cy="36" r="13" fill="currentColor"/></svg>');
  wrap.append(kip, flat);
  return wrap;
}

/**
 * A mark as an element, centred in its own square.
 * @param {'kairos'|'forge'|'browse'|'bots'} mode
 * @param {number} size   pixels
 * @param {{live?: boolean}} options  live marks move (never under reduced motion); a watermark does not
 */
export function appMark(mode, size = 44, { live = true } = {}) {
  if (mode === 'forge') return html(forgeMarkup(size, { live }));
  if (mode === 'browse') return html(browseMarkup(size, { live }));
  if (mode === 'bots') return html(botsMarkup(size, { live }));
  return kipMark(size, live);
}

// Reduced motion turns on while a mark is on screen: the moon stops where it is.
if (typeof matchMedia === 'function') {
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', event => {
    for (const svg of document.querySelectorAll('svg.k-mark-browse')) { if (event.matches) svg.pauseAnimations?.(); else svg.unpauseAnimations?.(); }
  });
}
