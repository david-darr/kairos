import { api } from "./api.js";
import { initAppearance } from "./appearance.js";
import { WORDMARK } from "./brand.js";
import { render } from "./views/browse.js";

const host = document.getElementById("browse-window");
async function start() {
  if (!window.jarvis?.browse) throw new Error("Browse opens in the Kairos desktop app.");
  const root = document.documentElement;
  root.classList.add("electron-shell");
  root.classList.toggle("platform-mac", window.jarvis.platform === "darwin");
  const brand = document.getElementById("browse-wordmark");
  brand.innerHTML = WORDMARK;
  brand.firstElementChild.classList.add("brand-wordmark");
  brand.firstElementChild.setAttribute("aria-hidden", "true");
  const identity = await api("/api/auth/status", { toast: false });
  if (identity.auth_enabled && !identity.username) throw new Error("Sign in to Kairos to use Browse.");
  await initAppearance(identity.username);
  const cleanup = await render(host, { detached: true });
  window.addEventListener("pagehide", () => cleanup?.(), { once: true });
}

start().catch((error) => { host.textContent = error.message || "The Browse window could not load."; });
