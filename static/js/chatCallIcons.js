// The icons of a call in a chat: the call bar, its menus and the floating call (chatCall.js, chatCallDevices.js,
// chatCallFloat.js). Drawn as on the boards (Designs/Chats, "Chats: a call").
const svg = (body, size = 16, width = 1.8) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const SLASH = '<path d="M4 4l16 16"></path>';
export const CALL_ICONS = {
  // The call setup card (chatCallSetup.js).
  download: svg('<path d="M12 4v11"></path><path d="M7 11l5 5 5-5"></path><path d="M5 20h14"></path>', 18),
  warning: svg('<path d="M12 4l9 16H3z"></path><path d="M12 10v4"></path><path d="M12 17.5v.01"></path>', 18),
  info: svg('<circle cx="12" cy="12" r="9"></circle><path d="M12 11v6"></path><path d="M12 7.5v.01"></path>', 18),
  chip: svg('<rect x="7" y="7" width="10" height="10" rx="2"></rect><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"></path>', 14, 1.6),
  plus: svg('<path d="M12 5v14M5 12h14"></path>', 16, 1.7),
  send: svg('<path d="M12 19V5M6 11l6-6 6 6"></path>', 15, 1.7),
  screen: svg('<rect x="3" y="5" width="18" height="12" rx="2"></rect><path d="M9 20h6M12 17v3"></path>', 16, 1.7),
  stop: svg('<rect x="7" y="7" width="10" height="10" rx="2"></rect>', 14, 1.7),
  mic: svg('<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"></path><path d="M5 11a7 7 0 0 0 14 0"></path><path d="M12 18v3"></path>'),
  micOff: svg('<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"></path><path d="M5 11a7 7 0 0 0 14 0"></path><path d="M12 18v3"></path>' + SLASH),
  voice: svg('<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"></path><path d="M15.5 9a4 4 0 0 1 0 6"></path><path d="M18 6.5a7.5 7.5 0 0 1 0 11"></path>'),
  voiceOff: svg('<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"></path><path d="M15.5 9a4 4 0 0 1 0 6"></path><path d="M18 6.5a7.5 7.5 0 0 1 0 11"></path>' + SLASH),
  end: svg('<path d="M4 14c5-4.5 11-4.5 16 0l-2.2 2.6-3-1.4v-2.4a9 9 0 0 0-5.6 0v2.4l-3 1.4z"></path>', 15),
  copy: svg('<rect x="8" y="8" width="11" height="11" rx="2"></rect><path d="M5 15V6a1 1 0 0 1 1-1h9"></path>', 16, 1.7),
  close: svg('<path d="M6 6l12 12M18 6L6 18"></path>', 16, 1.7),
  up: svg('<path d="M6 14l6-6 6 6"></path>', 11),
  down: svg('<path d="M6 10l6 6 6-6"></path>', 11),
  type: svg('<rect x="3" y="6" width="18" height="12" rx="2"></rect><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8"></path>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"></path>', 13),
  // The browser's small window on top (callTopWindow.js; Designs\Call setup\Call on top in a browser): opens it, its Type and
  // Captions, and the tick of an answer.
  openTop: svg('<path d="M9 5H5v14h14v-4"></path><path d="M13 5h6v6"></path><path d="M19 5l-8 8"></path>'),
  typeTop: svg('<path d="M3 7h18v10H3z"></path><path d="M7 11h.01"></path><path d="M11 11h.01"></path><path d="M15 11h.01"></path><path d="M8 14h8"></path>'),
  captionsTop: svg('<path d="M3 6h18v12H3z"></path><path d="M10.5 10.5a2 2 0 1 0 0 3"></path><path d="M16.5 10.5a2 2 0 1 0 0 3"></path>'),
  tickTop: svg('<path d="M5 12.5l4.5 4.5L19 7.5"></path>'),
  // Call settings (the sliders, Designs\Call setup\Call settings boards).
  sliders: svg('<path d="M4 8h9M17 8h3M4 16h3M11 16h9"></path><circle cx="15" cy="8" r="2"></circle><circle cx="9" cy="16" r="2"></circle>', 16, 1.7),
};
