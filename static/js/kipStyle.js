// The Kip style setting (David, 2026-10-25): one choice for Kairos's own Kip.
// flat, halftone and pixel are the three drawings (mascot.js finishes);
// hidden is the old Show Kip switch turned off. Pure data and rules, no DOM,
// so appearance.js, the notch and scripts/test_mascot.cjs share them.
export const KIP_STYLES = ['flat', 'halftone', 'pixel', 'hidden'];
export const KIP_STYLE_NAMES = { flat: 'Soft light', halftone: 'Halftone', pixel: 'Pixel', hidden: 'Hidden' };
// Home's Kip was halftone from the mascot's launch until David picked Soft light (the flat finish, lit) for every Kip
// on 2026-12-12; that is the default now. A saved halftone or pixel choice is kept.
export const DEFAULT_KIP_STYLE = 'flat';

// A stored appearance record in, its Kip style out. Records from before this
// setting carry only the on/off `mascot`: on keeps the default look, off is hidden.
export function kipStyleOf(raw) {
  if (KIP_STYLES.includes(raw?.kip)) return raw.kip;
  return raw?.mascot === false ? 'hidden' : DEFAULT_KIP_STYLE;
}
