// The Kip style setting (David, 2026-10-25): one choice for Kairos's own Kip.
// hidden is the old Show Kip switch turned off. Pure data and rules, no DOM,
// so appearance.js, the notch and scripts/test_mascot.cjs share them.
export const KIP_STYLES = ['flat', 'pixel', 'soft3d', 'fluffy', 'clay', 'glass', 'sketch', 'plush', 'neon', 'paper', 'retro', 'mono', 'hidden'];
export const KIP_STYLE_NAMES = { flat: 'Soft light', pixel: 'Pixel', soft3d: 'Soft 3D', fluffy: 'Fluffy 3D', clay: 'Clay', glass: 'Glass', sketch: 'Sketch', plush: 'Plush', neon: 'Neon', paper: 'Paper', retro: 'Retro 2D', mono: 'Mono', hidden: 'Hidden' };
export const DEFAULT_KIP_STYLE = 'flat';

// A stored appearance record in, its Kip style out. Records from before this
// setting carry only the on/off `mascot`: on keeps the default look, off is hidden.
export function kipStyleOf(raw) {
  if (KIP_STYLES.includes(raw?.kip)) return raw.kip;
  return raw?.mascot === false ? 'hidden' : DEFAULT_KIP_STYLE;
}
