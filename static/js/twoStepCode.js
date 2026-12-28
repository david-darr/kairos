// Two-step sign-in's six code boxes (Designs/Two-factor/spec.md): one labelled group, split 3 · 3. Typing moves on,
// Backspace goes back, pasting six digits fills them all. The digits live only in the boxes: never logged, never kept.
import { el, toast } from "./api.js";

export function codeBoxes({ label = "6-digit code", onChange = null, onComplete = null } = {}) {
  const boxes = Array.from({ length: 6 }, (_, i) => el("input", {
    class: "two-step-box", inputmode: "numeric", autocomplete: i === 0 ? "one-time-code" : "off",
    "aria-label": `Digit ${i + 1} of 6`, spellcheck: "false" }));
  const node = el("div", { class: "two-step-boxes", role: "group", "aria-label": label }, [
    ...boxes.slice(0, 3), el("span", { class: "two-step-box-gap", "aria-hidden": "true" }), ...boxes.slice(3)]);
  const value = () => boxes.map(b => b.value).join("");
  const changed = () => {
    node.classList.remove("is-wrong");
    onChange?.(value());
    if (/^\d{6}$/.test(value())) onComplete?.(value());
  };
  const fill = (digits, from = 0) => {
    digits.slice(0, 6 - from).split("").forEach((d, i) => { boxes[from + i].value = d; });
    boxes[Math.min(5, from + digits.length)].focus();
    changed();
  };
  boxes.forEach((box, i) => {
    box.addEventListener("input", () => {
      const digits = box.value.replace(/\D/g, "");
      box.value = "";
      if (digits) fill(digits, i); else changed();
    });
    box.addEventListener("keydown", event => {
      if (event.key === "Backspace" && !box.value && i > 0) { event.preventDefault(); boxes[i - 1].value = ""; boxes[i - 1].focus(); changed(); }
      else if (event.key === "ArrowLeft" && i > 0) { event.preventDefault(); boxes[i - 1].focus(); }
      else if (event.key === "ArrowRight" && i < 5) { event.preventDefault(); boxes[i + 1].focus(); }
    });
    box.addEventListener("paste", event => {
      const text = (event.clipboardData?.getData("text") || "");
      const digits = text.replace(/\D/g, "");
      if (!digits) return;
      event.preventDefault();
      fill(digits, digits.length >= 6 ? 0 : i);
    });
    box.addEventListener("focus", () => box.select());
  });
  return {
    node, value,
    focus: () => (boxes.find(b => !b.value) || boxes[5]).focus(),
    clear: () => { boxes.forEach(b => { b.value = ""; }); boxes[0].focus(); onChange?.(""); },
    wrong: () => { boxes.forEach(b => { b.value = ""; }); node.classList.add("is-wrong"); boxes[0].focus(); onChange?.(""); },
    disable: (off) => boxes.forEach(b => { b.disabled = off; }),
  };
}

// The red line under the boxes, announced once.
export function codeError() {
  const text = el("span");
  const node = el("div", { class: "two-step-error", role: "alert", hidden: true }, [
    el("span", { class: "two-step-error-dot", "aria-hidden": "true", text: "!" }), text]);
  return { node, show: (message) => { text.textContent = message; node.hidden = !message; } };
}

// "3 tries left": shown only when 3 or fewer are left (the server's try limits decide the number).
export function wrongCodeText(left, recovery = false) {
  const base = recovery ? "That recovery code didn't work. Check it against your saved list."
    : "That code didn't work. Use the newest code; if it still fails, check your phone's clock.";
  return Number.isFinite(left) && left <= 3 ? `${base} ${left} ${left === 1 ? "try" : "tries"} left.` : base;
}

// A recovery code as it is typed: letters and digits only, upper case, the dash added after four.
export function formatRecovery(raw) {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

// One field for a recovery code, the dash added as it is typed.
export function recoveryInput() {
  const input = el("input", { class: "two-step-recovery", autocomplete: "off", spellcheck: "false", autocapitalize: "characters",
    "aria-label": "Recovery code", placeholder: "XXXX-XXXX", maxlength: "9" });
  input.addEventListener("input", () => { input.value = formatRecovery(input.value); input.classList.remove("is-wrong"); });
  return input;
}

// Where a recovery code may stand in for the app's code (pairing the iPhone app, turning two-step off, a new app): the link that swaps the app's code
// for a recovery code and back, for whoever lost the phone. `app` and `recovery` are the two fields' nodes.
export function recoverySwitch({ app, recovery, focusApp, input }) {
  let using = false;
  const link = el("button", { type: "button", class: "two-step-link", text: "Use a recovery code", onclick: () => {
    using = !using;
    (using ? app : recovery).replaceWith(using ? recovery : app);
    link.textContent = using ? "Use my app instead" : "Use a recovery code";
    if (using) input.focus(); else { input.value = ""; focusApp(); }
  } });
  return { link, using: () => using };
}

// After a recovery code was taken (the server says how many are left).
export function sayRecoveryUsed(answer) {
  if (answer?.recovery_used) toast(`You used a recovery code. ${Number(answer.recovery_left) || 0} left.`, "warn");
}

export function countdown(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
