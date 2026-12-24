// Minimal hand-written stroke icons (no icon-font/CDN dependency, matching
// Odysseus's own "no build step, no external asset pipeline" frontend
// posture). One per nav item from David's wireframe. Deliberately simple
// geometric shapes, not pixel-perfect iconography — good enough for now,
// worth revisiting once real visual design (not just wireframe structure)
// happens.

const S = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';

export const ICONS = {
  agents: `<svg viewBox="0 0 24 24" ${S}><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M17.5 4.5l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z"/><path d="M16 12.5c2 .3 3.6 1.9 4.2 4.5"/></svg>`,
  swarm: `<svg viewBox="0 0 24 24" ${S}><path d="M3 16c4 1 7 0 9-3L6 6l7 3 3-4 3 1 1 3 2 1-3 1c-1 6-5 9-11 8l-5 1 2-3z"/><path d="m12 13 4-1"/><circle cx="17.5" cy="7.5" r=".5" fill="currentColor" stroke="none"/></svg>`,
  home: `<svg viewBox="0 0 24 24" ${S}><path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/></svg>`,
  newChat: `<svg viewBox="0 0 24 24" ${S}><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>`,
  search: `<svg viewBox="0 0 24 24" ${S}><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>`,
  chats: `<svg viewBox="0 0 24 24" ${S}><path d="M4 5h16v11H8l-4 4V5z"/></svg>`,
  computer: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>`,
  camera: `<svg viewBox="0 0 24 24" ${S}><path d="M8 5l1.5-2h5L16 5h3a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z"/><circle cx="12" cy="12.5" r="4"/></svg>`,
  notes: `<svg viewBox="0 0 24 24" ${S}><path d="M6 3h9l5 5v13H6V3z"/><path d="M9 12h6M9 16h6M9 8h3"/></svg>`,
  library: `<svg viewBox="0 0 24 24" ${S}><path d="M5 4v16M9 4v16M14 4l4 16"/></svg>`,
  // The Design canvas (2026-10-22): two boards on a canvas.
  design: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="5" width="8" height="14" rx="1.5"/><rect x="14" y="8" width="7" height="8" rx="1.2"/><path d="M11 12h3"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="5" width="18" height="16" rx="1.5"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`,
  email: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M4 6l8 7 8-7"/></svg>`,
  tasks: `<svg viewBox="0 0 24 24" ${S}><path d="M5 7h14M5 12h14M5 17h14"/><circle cx="5" cy="7" r="0.8" fill="currentColor"/><circle cx="5" cy="12" r="0.8" fill="currentColor"/><circle cx="5" cy="17" r="0.8" fill="currentColor"/></svg>`,
  brain: `<svg viewBox="0 0 24 24" ${S}><circle cx="12" cy="12" r="8"/><path d="M12 4v16M6 8l12 8M18 8L6 16"/></svg>`,
  store: `<svg viewBox="0 0 24 24" ${S}><path d="M3 10h18l-2-6H5l-2 6zM5 10v10h14V10M9 20v-7h6v7"/><path d="M3 10c0 2 3 3 4.5 0 1.5 3 3.5 3 4.5 0 1.5 3 3.5 3 4.5 0 1.5 3 4.5 2 4.5 0"/></svg>`,
  cookbook: `<svg viewBox="0 0 24 24" ${S}><path d="M4 4h13a3 3 0 013 3v13H7a3 3 0 01-3-3V4z"/><path d="M4 17a3 3 0 013-3h13"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" ${S}><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 00-.3-2l2-1.5-2-3.4-2.3.9a7 7 0 00-1.7-1L14 2h-4l-.7 2.6a7 7 0 00-1.7 1l-2.3-.9-2 3.4L5.3 10a7 7 0 000 4l-2 1.5 2 3.4 2.3-.9a7 7 0 001.7 1L10 22h4l.7-2.6a7 7 0 001.7-1l2.3.9 2-3.4-2-1.5c.2-.6.3-1.3.3-2z"/></svg>`,
  // Mobile drawer toggle (David's ask 2026-09-01) — hamburger / close.
  // More (an ellipsis in a circle, as iOS draws it).
  bell: `<svg viewBox="0 0 24 24" ${S}><path d="M6 14.5v-5a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 18.5a2 2 0 0 0 4 0"/></svg>`,
  more: `<svg viewBox="0 0 24 24" ${S}><circle cx="12" cy="12" r="9"/><circle cx="8" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="16" cy="12" r="1.1" fill="currentColor" stroke="none"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" ${S}><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  close: `<svg viewBox="0 0 24 24" ${S}><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" ${S}><path d="M12 5v14M5 12h14"/></svg>`,
  // Chevrons and the three-dot menu replace the text glyphs (‹ › …) that sat off-centre in round buttons; each is drawn symmetric about the 24px box.
  back: `<svg viewBox="0 0 24 24" ${S}><path d="M15.5 5l-7 7 7 7"/></svg>`,
  forward: `<svg viewBox="0 0 24 24" ${S}><path d="M8.5 5l7 7-7 7"/></svg>`,
  dots: `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/></svg>`,
  // Row-action + empty-state icons (David's ask 2026-09-03, professional
  // polish pass) — destructive row actions became hover-revealed icon
  // buttons instead of repeated text buttons, and empty states got a real
  // illustration mark instead of a bare sentence.
  trash: `<svg viewBox="0 0 24 24" ${S}><path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" ${S}><path d="M4 20h4L20 8l-4-4L4 16v4z"/><path d="M14 6l4 4"/></svg>`,
  play: `<svg viewBox="0 0 24 24" ${S}><path d="M7 4l12 8-12 8V4z"/></svg>`,
  check: `<svg viewBox="0 0 24 24" ${S}><path d="M20 6L9 17l-5-5"/></svg>`,
  warning: `<svg viewBox="0 0 24 24" ${S}><path d="M12 3l9 17H3l9-17z"/><path d="M12 9v5M12 17v.5"/></svg>`,
  code: `<svg viewBox="0 0 24 24" ${S}><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/></svg>`,
  tabGeneric: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 4v5"/></svg>`,
  inbox: `<svg viewBox="0 0 24 24" ${S}><path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M4 13l2-8h12l2 8v6H4v-6z"/></svg>`,
  // Library components (Library Redesign, phase 1, 2026-12-10): the number field's minus, a disclosure's chevron.
  minus: `<svg viewBox="0 0 24 24" ${S}><path d="M5 12h14"/></svg>`,
  chevronDown: `<svg viewBox="0 0 24 24" ${S}><path d="M6 9l6 6 6-6"/></svg>`,
  // Library frame (Library Redesign, phase 2, 2026-12-10): tab kinds, make types, sources and the view switch.
  file: `<svg viewBox="0 0 24 24" ${S}><path d="M7 3h7l4 4v14H7V3z"/><path d="M14 3v4h4"/></svg>`,
  image: `<svg viewBox="0 0 24 24" ${S}><rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/></svg>`,
  slides: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="4.5" width="18" height="12" rx="1.5"/><path d="M12 16.5V20M8.5 20h7"/></svg>`,
  site: `<svg viewBox="0 0 24 24" ${S}><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5S14.4 18.1 12 20.5C9.6 18.1 8.5 15.3 8.5 12S9.6 5.9 12 3.5z"/></svg>`,
  video: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M10 9.5v5l4.5-2.5z"/></svg>`,
  app: `<svg viewBox="0 0 24 24" ${S}><path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/></svg>`,
  diagram: `<svg viewBox="0 0 24 24" ${S}><rect x="3.5" y="4" width="7" height="5" rx="1"/><rect x="13.5" y="15" width="7" height="5" rx="1"/><path d="M7 9v4.5h10V15"/></svg>`,
  drive: `<svg viewBox="0 0 24 24" ${S}><path d="M8.5 4h7l5.5 9.5-3.5 6h-11L3 13.5z"/><path d="M8.5 4 14 13.5h7M3 13.5h11l-3.5 6"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" ${S}><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="m4 7 8 6 8-6"/></svg>`,
  folder: `<svg viewBox="0 0 24 24" ${S}><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>`,
  grid: `<svg viewBox="0 0 24 24" ${S}><rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/></svg>`,
  list: `<svg viewBox="0 0 24 24" ${S}><path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.8" cy="6.5" r=".9" fill="currentColor" stroke="none"/><circle cx="4.8" cy="12" r=".9" fill="currentColor" stroke="none"/><circle cx="4.8" cy="17.5" r=".9" fill="currentColor" stroke="none"/></svg>`,
  ring: `<svg viewBox="0 0 24 24" ${S}><circle cx="12" cy="12" r="8"/><circle cx="12" cy="4" r="1.6" fill="currentColor" stroke="none"/><circle cx="6.5" cy="15.5" r="1.3"/><circle cx="16" cy="14" r="1.3"/><path d="M12 5.6 7.3 14.4M12 5.6l3.4 7.1"/></svg>`,
  arrowRight: `<svg viewBox="0 0 24 24" ${S}><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  chevronLeft: `<svg viewBox="0 0 24 24" ${S}><path d="M15 6l-6 6 6 6"/></svg>`,
  chevronRight: `<svg viewBox="0 0 24 24" ${S}><path d="M9 6l6 6-6 6"/></svg>`,
  download: `<svg viewBox="0 0 24 24" ${S}><path d="M12 4v12M7 11l5 5 5-5M5 20h14"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" ${S}><path d="M12 16V4M7 9l5-5 5 5M5 20h14"/></svg>`,
  external: `<svg viewBox="0 0 24 24" ${S}><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`,
  make: `<svg viewBox="0 0 24 24" ${S}><path d="M12 3.5 20 8v8l-8 4.5L4 16V8z"/><path d="M4 8l8 4.5L20 8M12 12.5v8"/></svg>`,
  // A make's Library tab (Library phase 4): Share, link access, Versions, Compare, Comments, Tweak, Ask Kairos.
  share: `<svg viewBox="0 0 24 24" ${S}><path d="M12 15V4"/><path d="m7.5 8 4.5-4.5L16.5 8"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/></svg>`,
  link: `<svg viewBox="0 0 24 24" ${S}><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>`,
  history: `<svg viewBox="0 0 24 24" ${S}><path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M12 8v4.5l3 2"/></svg>`,
  compare: `<svg viewBox="0 0 24 24" ${S}><rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M12 5v14"/></svg>`,
  comment: `<svg viewBox="0 0 24 24" ${S}><path d="M12 4.5c4.4 0 8 3.1 8 7s-3.6 7-8 7H5.5a1.5 1.5 0 0 1-1.5-1.5v-5.5c0-3.9 3.6-7 8-7z"/></svg>`,
  tweak: `<svg viewBox="0 0 24 24" ${S}><path d="M5 6h9M18 6h1M5 12h3M12 12h7M5 18h11M20 18h-1"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>`,
  ask: `<svg viewBox="0 0 24 24" ${S}><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>`,
  pin: `<svg viewBox="0 0 24 24" ${S}><path d="M12 21s6-5.3 6-11a6 6 0 0 0-12 0c0 5.7 6 11 6 11z"/><circle cx="12" cy="10" r="2.2"/></svg>`,
};
