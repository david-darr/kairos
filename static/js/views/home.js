// Home is the New chat screen (2026-11-17): the greeting, the composer and, under it, the cards
// (homeCards.js). On a desktop this view is the chat view's start screen, so the route `home` and every old
// link to it land there. The phone's Chats launch page (views/mobileLaunch.js) is the one place that still
// builds a Home surface of its own: the launch shell, its backdrop and the two reads it needs.
import { api } from "../api.js";
import { el } from "../api.js";
import { mountBackgroundEffect } from "../backgroundEffects.js";
import { halftonePalette, halftoneSource, halftoneFocus, halftoneVersion } from "../appearance.js";
import { mountMobileHome } from "../mobileShell.js";

export async function render(container, tabId, options = {}) {
  if (!options.mobileLaunchSurface) {
    const chat = await import("./chat.js");
    if (!container.isConnected) return undefined;   // left while the chat view was loading: drawing here now would take the open page's second chat and panels
    return chat.render(container, "chat", options);
  }
  return renderLaunch(container, options);
}

// The phone's launch surface: the shell draws everything; this feeds it the models and chats it lists.
function renderLaunch(container, options) {
  container.replaceChildren();
  container.classList.add("dashboard");
  let disposed = false;
  const content = el("div", { class: "dashboard-content" });
  const banner = el("div", { class: "dashboard-core", "aria-hidden": "true" });
  container.appendChild(content);
  const mobile = mountMobileHome({ container, content, banner, options });
  const bannerOptions = () => {
    const focus = halftoneFocus("home");
    return { cell: 4, fade: [0.86, 1.0], focusX: focus ? focus.x : 0.7, focusY: focus ? focus.y : 0.4,
      palette: halftonePalette(), version: halftoneVersion("home") };
  };
  const bannerKey = () => JSON.stringify({ src: halftoneSource("home"), focus: halftoneFocus("home"), palette: halftonePalette() });
  let bannerState = bannerKey();
  banner.dataset.halftoneSrc = halftoneSource("home");
  let disposeBanner = mountBackgroundEffect(banner, halftoneSource("home"), { ...bannerOptions(), onReady: options.transitionReady });
  const onAppearance = () => {
    const next = bannerKey();
    if (next === bannerState || disposed) return;
    bannerState = next;
    banner.dataset.halftoneSrc = halftoneSource("home");
    disposeBanner();
    disposeBanner = mountBackgroundEffect(banner, halftoneSource("home"), bannerOptions());
  };
  document.addEventListener("kairos:appearance", onAppearance);
  const read = async (key, path) => {
    const value = await api(path).catch(() => null);
    if (disposed) return;
    mobile.update(key, value);
    content.classList.add("is-filled");
  };
  const refresh = () => { read("sessions", "/api/sessions"); read("endpoints", "/api/models"); };
  refresh();
  document.addEventListener("kairos:models-changed", refresh);
  const timer = setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  return () => {
    disposed = true; mobile.dispose(); disposeBanner();
    document.removeEventListener("kairos:models-changed", refresh);
    document.removeEventListener("kairos:appearance", onAppearance);
    clearInterval(timer);
  };
}
