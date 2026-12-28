// What the notch may ask the main window to do. The notch page is Kairos's own
// but it shows calendar titles, so everything it sends is checked again here:
// a known target, for a chat only a session id or a draft to review (the
// draft is placed in the composer and never sent), and for the Inbox only the
// id of one waiting item (it is shown there, never answered from here).
const TARGETS = ["home", "chat", "settings", "notes", "talk", "attach", "kip", "inbox"];
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ITEM_ID = /^(permission|parked|step|expired):[A-Za-z0-9_-]{1,64}$/;
const DRAFT_MAX = 600;

function navigation(target, detail) {
  if (!TARGETS.includes(target)) return null;
  const clean = {};
  if (target === "chat" && detail && typeof detail === "object") {
    if (typeof detail.sessionId === "string" && SESSION_ID.test(detail.sessionId)) clean.sessionId = detail.sessionId;
    else if (typeof detail.draft === "string" && detail.draft.trim()) clean.draft = detail.draft.slice(0, DRAFT_MAX);
  }
  if (target === "inbox" && typeof detail?.itemId === "string" && ITEM_ID.test(detail.itemId)) clean.itemId = detail.itemId;
  return { target, detail: clean };
}
module.exports = { TARGETS, navigation };
