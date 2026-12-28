// Two-step sign-in's second step (Designs/Two-factor/spec.md, host feature two_step_signin): Enter your code, a
// wrong code, too many tries, a recovery code. It asks the same sign-in route again with the password it was given
// and the code, under the same try limits: there is no second path. The password stays in this closure only.
import { el, toast } from "./api.js";
import { codeBoxes, codeError, countdown, recoveryInput, wrongCodeText } from "./twoStepCode.js";

// The server tells the page a sign-in needs its second step with this header on the 401 (routes/auth_routes.py).
export function needsSecondStep(response) {
  return response.status === 401 && response.headers.get("X-Kairos-Two-Step") === "code";
}

export async function signIn(body) {
  const response = await fetch("/api/auth/login", { method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  return { response, data };
}

function mark() {
  // The design's mark: Kip's round face (two eyes) beside the letter-spaced name.
  return el("div", { class: "two-step-mark", "aria-label": "Kairos", role: "img" }, [
    el("span", { class: "two-step-mark-face", "aria-hidden": "true" }, [el("i"), el("i")]),
    el("span", { class: "two-step-mark-name", "aria-hidden": "true", text: "KAIROS" }),
  ]);
}

function who(username, onNotYou) {
  return el("div", { class: "two-step-who" }, [
    el("span", { class: "two-step-who-initial", "aria-hidden": "true", text: (username || "?").slice(0, 1).toUpperCase() }),
    el("span", { class: "two-step-who-text" }, [
      el("span", { class: "two-step-who-name", text: username }),
      el("span", { class: "two-step-who-host", text: location.host }),
    ]),
    el("button", { type: "button", class: "two-step-link", text: "Not you?", onclick: onNotYou }),
  ]);
}

// Draw the second step in the sign-in overlay. `onDone(result)` after signing in; `onBack()` for Not you?.
export function renderSecondStep(overlay, { username, password, onDone, onBack, mode = "code" }) {
  let lockTimer = null;
  const stopLock = () => { clearInterval(lockTimer); lockTimer = null; };
  const page = (children, below = null) => {
    stopLock();
    overlay.replaceChildren(el("div", { class: "two-step-page" }, [
      el("div", { class: "two-step-card" }, [mark(), ...children]),
      below ? el("p", { class: "two-step-under", text: below }) : null,
    ]));
  };

  async function attempt(extra, remember, onWrong) {
    const { response, data } = await signIn({ username, password, remember_browser: !!remember, ...extra });
    if (response.ok) {
      stopLock();
      if (data?.last_code_reset > 0) return lastCodeStep(data);
      if (data?.recovery_used) {
        const left = data.recovery_left ?? 0;
        setTimeout(() => toast(`You used a recovery code. ${left} left.`, "warn"), 300);
      }
      onDone(data);
      return;
    }
    if (response.status === 429) return locked(Number(response.headers.get("Retry-After")) || 300);
    if (needsSecondStep(response)) return onWrong(Number(response.headers.get("X-Kairos-Tries-Left")));
    // The password itself was refused (changed meanwhile): back to the first step.
    onBack(String(data?.detail || "Sign-in failed."));
  }

  function codeStep() {
    const error = codeError();
    const remember = el("input", { type: "checkbox", id: "two-step-remember" });
    const submit = el("button", { type: "submit", class: "btn primary two-step-primary", text: "Sign in", disabled: true });
    let busy = false;
    const send = async () => {
      if (busy || !/^\d{6}$/.test(boxes.value())) return;
      busy = true; submit.disabled = true;
      try {
        await attempt({ totp_code: boxes.value() }, remember.checked, (left) => { boxes.wrong(); error.show(wrongCodeText(left)); });
      } catch { error.show("Kairos didn't answer. Check the connection and try again."); }
      finally { busy = false; submit.disabled = !/^\d{6}$/.test(boxes.value()); }
    };
    const boxes = codeBoxes({ onChange: (v) => { submit.disabled = v.length !== 6; if (v) error.show(""); }, onComplete: send });
    const form = el("form", { class: "two-step-form" }, [
      boxes.node, error.node,
      el("label", { class: "two-step-check", for: "two-step-remember" }, [remember, el("span", { text: "Don't ask again on this browser for 30 days" })]),
      el("div", { class: "two-step-actions" }, [
        el("button", { type: "button", class: "two-step-link", text: "Use a recovery code", onclick: recoveryStep }), submit]),
    ]);
    form.addEventListener("submit", (event) => { event.preventDefault(); send(); });
    page([el("h2", { class: "two-step-title", text: "Enter your code" }),
      el("p", { class: "two-step-line", text: "Open your authenticator app and type the 6-digit code for Kairos." }),
      who(username, () => onBack("")), form], "Kairos asks for a code because two-step sign-in is on.");
    boxes.focus();
  }

  function recoveryStep() {
    const error = codeError();
    const input = recoveryInput();
    const submit = el("button", { type: "submit", class: "btn primary two-step-primary", text: "Sign in", disabled: true });
    input.addEventListener("input", () => { submit.disabled = input.value.length !== 9; error.show(""); });
    const form = el("form", { class: "two-step-form" }, [input, error.node,
      el("p", { class: "two-step-hint", text: "Lost your phone? After signing in, change the app in Settings → Remote access. It takes one more of these codes; after your last one, your password is enough to start for five minutes." }),
      el("div", { class: "two-step-actions" }, [
        el("button", { type: "button", class: "two-step-link", text: "Use my app instead", onclick: codeStep }), submit])]);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await attempt({ recovery_code: input.value }, false, (left) => {
          input.value = ""; input.classList.add("is-wrong"); input.focus(); error.show(wrongCodeText(left, true));
        });
      } catch { error.show("Kairos didn't answer. Check the connection and try again."); }
      finally { submit.disabled = input.value.length !== 9; }
    });
    page([el("h2", { class: "two-step-title", text: "Use a recovery code" }),
      el("p", { class: "two-step-line", text: "Type one of the codes you saved when you set up two-step sign-in." }),
      who(username, () => onBack("")), form]);
    input.focus();
  }

  // Signed in with the very last recovery code (F108, David, 2026-12-23): said here, with the way to a new app while the
  // server still takes the password alone for it. The same three steps as in Settings, in this card.
  function lastCodeStep(data) {
    const connect = el("button", { type: "button", class: "btn primary two-step-primary", text: "Connect a new app", onclick: async () => {
      connect.disabled = true;
      const { setUpSteps } = await import("./twoStepSettings.js");
      const body = el("div", { class: "two-step-sheet" });
      page([el("h2", { class: "two-step-title", text: "Connect a new app" }), body]);
      setUpSteps(body, { on: true, lastCode: true, cancelText: "Not now", onCancel: () => onDone(data), onDone: () => onDone(data) });
    } });
    page([el("h2", { class: "two-step-title", text: "That was your last recovery code" }),
      el("p", { class: "two-step-line", text: "You're signed in. If you lost your authenticator app, connect a new one now: for five minutes your password is enough to start. After that it takes a code from the app you have now." }),
      el("div", { class: "two-step-actions" }, [
        el("button", { type: "button", class: "two-step-link", text: "Not now", onclick: () => onDone(data) }), connect])]);
    connect.focus();
  }

  function locked(seconds) {
    const until = Date.now() + seconds * 1000;
    const clock = el("div", { class: "two-step-clock", "aria-live": "off", text: countdown(seconds) });
    const again = el("button", { type: "button", class: "btn primary two-step-primary", text: "Try again", disabled: true, onclick: codeStep });
    page([
      el("div", { class: "two-step-lock" }, [el("span", { class: "two-step-lock-tile", "aria-hidden": "true" }),
        el("h2", { class: "two-step-title", text: "Too many tries" })]),
      el("p", { class: "two-step-line", text: "Sign-in to this account is paused for a few minutes, to keep guessers out." }),
      el("div", { class: "two-step-wait" }, [clock, el("span", { class: "two-step-line", text: "until you can try again" })]),
      el("p", { class: "two-step-hint", text: "Lost your phone? After the pause, use a recovery code." }),
      el("div", { class: "two-step-actions" }, [el("span"), again]),
    ]);
    stopLock();
    lockTimer = setInterval(() => {
      if (!clock.isConnected) return stopLock();
      const left = (until - Date.now()) / 1000;
      clock.textContent = countdown(left);
      if (left <= 0) { stopLock(); again.disabled = false; again.focus(); }
    }, 250);
  }

  if (mode === "recovery") recoveryStep(); else codeStep();
}
