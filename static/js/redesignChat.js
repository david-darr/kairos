// Redesign preview, Chats (step 5). views/chat.js calls mountRedesignChat()
// once, after the chat DOM exists, and calls dispose() on unmount. While the
// preview switch is on and the window is desktop width, this moves existing
// nodes (nothing is rebuilt, so every listener, id and state survives):
//  - the model picker goes from the header to the row under the prompt, on its right (2.4.0 prompt bar: the model
//    button there is modelEffortPopup.js; the old picker button hides and its full menu opens from the card's
//    All models row);
//  - the history button (it opens the chat history popout) gets an icon, a
//    "Chats" label and a count,
//    and the chat title it used to carry sits beside it as its own heading.
// Switching the preview off, or narrowing to a phone, puts everything back.
import { fitMenu } from "./menuFit.js";
import { mountChatParts } from './redesignChatParts.js';

// The Conversations button's icon (David, 2026-12-01: change it): a clock turning back, "your earlier chats", in the
// header's own 16 px, 1.7 line (the side-pane icons beside it). The speech bubble it replaced read as "comment".
const ICON_LIST = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 4v4.5H8"/><path d="M12 7.5V12l3 2"/></svg>';

export function mountRedesignChat(container, options = {}) {
  const disposeParts = mountChatParts(container, options);
  const desktop = matchMedia("(min-width: 769px)");
  const header = container.querySelector(".chat-mobile-header");
  const toggle = container.querySelector("#chat-history-toggle");
  const pill = container.querySelector(".chat-header-model");
  const left = container.querySelector(".chat-input-left");
  const menu = container.querySelector("#model-picker-menu");
  const list = container.querySelector("#sessions-list");
  const title = toggle?.querySelector(".chat-title");
  if (!header || !toggle || !pill || !left || !menu) return { dispose: disposeParts };

  let applied = false;
  let pillNext = null;
  let lead = null, leadPlace = null, toolsPlace = null;
  let extras = [];
  let observers = [];

  // The menu opens upward from the composer, or downward when that side has
  // more room. fitMenu() clamps it to the window and re-fits on resize.
  // Absolute, against the picker wrapper, so the composer's own backdrop
  // filter cannot become the fixed-position container.
  const place = () => {
    if (!applied || menu.classList.contains("hidden")) return;
    menu.style.left = "auto"; menu.style.right = "0";
    const main = container.querySelector("#chat-main");
    fitMenu(menu, pill, { prefer: main?.classList.contains("is-empty") ? "below" : "above", fixed: false, cap: 440, keepSide: true,
      clear: container.querySelector(".chat-input-bar") });
  };

  const syncCount = () => {
    const count = list ? list.querySelectorAll(".session-item").length : 0;
    const badge = extras.find((n) => n.classList?.contains("rd-conv-count"));
    if (badge) { badge.textContent = String(count); badge.hidden = !count; }
  };
  const syncTitle = () => {
    const mirror = extras.find((n) => n.classList?.contains("rd-chat-title"));
    if (mirror && title) { mirror.textContent = title.textContent; mirror.title = title.title || title.textContent; }
  };

  function apply() {
    if (applied) return;
    header.dispatchEvent(new Event('kairos:desktop-chat-layout'));
    applied = true;
    pillNext = pill.nextSibling;
    // The row under the bar is added by views/chat.js for desktop widths before this runs (its listener is first).
    (container.querySelector(".chat-under-end") || left).append(pill);
    pill.classList.add("rd-in-composer");

    const icon = document.createElement("span");
    icon.className = "rd-conv-icon"; icon.setAttribute("aria-hidden", "true"); icon.innerHTML = ICON_LIST;
    const label = document.createElement("span");
    label.className = "rd-conv-label"; label.textContent = "Chats";
    const count = document.createElement("span");
    count.className = "rd-conv-count"; count.hidden = true;
    toggle.prepend(icon, label, count);
    const heading = document.createElement("span");
    heading.className = "rd-chat-title";
    toggle.after(heading);
    extras = [icon, label, count, heading];
    // The bar's left area as one element (2026-12-09): the chat list, the name and the "..." (the Chat tools menu). In the desktop
    // app's top bar it is one flex region (redesign-chat.css .rd-bar-lead), the piece a tab strip can later replace; anywhere else it
    // is display: contents and the header lays out as before. The "..." goes back where it was when the desktop layout is undone.
    const tools = header.querySelector(':scope > .chat-phone-tools');
    leadPlace = toggle.nextSibling === heading ? heading.nextSibling : toggle.nextSibling;
    toolsPlace = tools ? tools.nextSibling : null;
    lead = document.createElement('div');
    lead.className = 'rd-bar-lead';
    toggle.before(lead);
    lead.append(toggle, heading, ...(tools ? [tools] : []));
    syncCount(); syncTitle();

    const watch = (target, options, fn) => { if (!target) return; const o = new MutationObserver(fn); o.observe(target, options); observers.push(o); };
    watch(list, { childList: true, subtree: true }, syncCount);
    watch(title, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["title"] }, syncTitle);
    watch(menu, { attributes: true, attributeFilter: ["class"] }, place);
    header.classList.add("rd-chat-header");
    // The window's tab strip (windowTabStrip.js) moves into this region while it is the top bar.
    document.dispatchEvent(new Event("kairos:top-bar-lead"));
  }

  function revert() {
    if (!applied) return;
    applied = false;
    observers.forEach((o) => o.disconnect()); observers = [];
    if (lead) {
      // The tab strip, if it is in here, goes back to its own bar first (it is not the chat's to keep).
      document.dispatchEvent(new CustomEvent('kairos:top-bar-lead', { detail: { leaving: lead } }));
      lead.querySelector(':scope > .wt-strip')?.remove();
      const tools = lead.querySelector(':scope > .chat-phone-tools');
      lead.replaceWith(toggle);
      if (tools) header.insertBefore(tools, toolsPlace && toolsPlace.parentNode === header ? toolsPlace : null);
      lead = null; leadPlace = toolsPlace = null;
    }
    extras.forEach((n) => n.remove()); extras = [];
    pill.classList.remove("rd-in-composer");
    header.insertBefore(pill, pillNext && pillNext.parentNode === header ? pillNext : null);
    header.classList.remove("rd-chat-header");
    menu.removeAttribute("style");
    menu.classList.add("hidden");
    document.dispatchEvent(new Event("kairos:top-bar-lead"));
  }

  const sync = () => (desktop.matches ? apply() : revert());
  desktop.addEventListener("change", sync);
  document.addEventListener("kairos:appearance", sync);
  sync();

  return {
    dispose() {
      disposeParts();
      desktop.removeEventListener("change", sync);
      document.removeEventListener("kairos:appearance", sync);
      revert();
    },
  };
}
