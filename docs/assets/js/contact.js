"use strict"
// "Talk to us" and "Book a demo" form. Posts JSON to the Kairos form service (a separate
// Cloudflare Worker). Cloudflare Turnstile is loaded from challenges.cloudflare.com only
// when the form is opened, never on page load.

// ===================================================================================
// The Cloudflare Turnstile site key for the kairos-forms widget (public; the secret key lives only in the Worker).
const TURNSTILE_SITE_KEY = "0x4AAAAAAGtFV2WTg54JGkiQ"
// ===================================================================================
const FORM_ENDPOINT = "https://forms.kairos-agents.com/v1/contact"
const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"

// init() binds the form on the page now showing. The site swaps pages in place, so orbit.js calls
// window.kairosContactInit() again after each swap; the previous form is torn down first.
let teardown = null
function init() {
  if (teardown) { teardown(); teardown = null }
  const dlg = document.getElementById("contact")
  if (!dlg) return
  const form = dlg.querySelector("form"), status = dlg.querySelector("[data-status]"), send = form.querySelector("[data-send]")
  const title = dlg.querySelector("[data-title]"), lead = dlg.querySelector("[data-lead]"), msgLabel = dlg.querySelector("[data-msglabel]")
  let widget = null, token = "", loading = null, busy = false
  const COPY = {
    contact: ["Talk to us", "Tell us about your team and what you would like Kairos to do. We will reply by email.", "How can we help?"],
    demo: ["Book a demo", "Tell us a little about your team and bring one task that slows it down. We will reply by email to find a time.", "What would you like to see?"]
  }
  const say = (text, kind) => { status.textContent = text; status.dataset.kind = kind || "" }

  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve()
    if (loading) return loading
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script")
      s.src = TURNSTILE_SRC; s.async = true; s.onload = resolve; s.onerror = () => { loading = null; reject(new Error("turnstile")) }
      document.head.append(s)
    })
    return loading
  }
  async function startCheck() {
    if (TURNSTILE_SITE_KEY === "REPLACE_ME") {
      send.disabled = true
      say("This form is not switched on yet. Please check back soon.", "error"); return
    }
    say("Loading the spam check...", "")
    try {
      await loadTurnstile()
      if (widget !== null) { window.turnstile.reset(widget); token = ""; say("", ""); return }
      widget = window.turnstile.render(form.querySelector("[data-turnstile]"), {
        sitekey: TURNSTILE_SITE_KEY, theme: "dark",
        callback: t => { token = t; say("", "") },
        "expired-callback": () => { token = "" },
        "error-callback": () => { token = ""; say("The spam check could not load. Check your connection and reload the page.", "error") }
      })
      say("", "")
    } catch (e) {
      say("The spam check could not load. Check your connection and try again.", "error")
    }
  }

  function open(kind) {
    kind = kind === "demo" ? "demo" : "contact"
    form.hidden = false; dlg.querySelector("[data-done]").hidden = true
    form.elements.kind.value = kind
    title.textContent = COPY[kind][0]; lead.textContent = COPY[kind][1]; msgLabel.textContent = COPY[kind][2]
    say("", "")
    if (!dlg.open) dlg.showModal()
    form.elements.name.focus()
    startCheck()
  }
  const openers = [...document.querySelectorAll("[data-contact]")], opens = openers.map(b => { const f = () => open(b.dataset.contact); b.addEventListener("click", f); return f })
  dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close())
  dlg.querySelector("[data-done] button").addEventListener("click", () => dlg.close())
  dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close() })

  form.addEventListener("submit", async e => {
    e.preventDefault()
    if (busy) return
    if (form.elements.website.value) return // honeypot: people never fill it in
    if (!form.reportValidity()) return
    if (navigator.onLine === false) { say("You appear to be offline. Reconnect and press Send again. Nothing was sent.", "error"); return }
    if (!token) { say("Please wait for the spam check to finish, then press Send again.", "error"); return }
    const f = form.elements
    const body = { kind: f.kind.value, name: f.name.value.trim(), email: f.email.value.trim(), message: f.message.value.trim(), turnstile_token: token, website: "" }
    if (f.company.value.trim()) body.company = f.company.value.trim()
    busy = true; send.disabled = true; say("Sending...", "")
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20000)
    let ok = false, data = null
    try {
      const res = await fetch(FORM_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal })
      try { data = await res.json() } catch (err) { data = null }
      ok = res.ok && data && data.ok === true
    } catch (err) {
      busy = false; send.disabled = false; clearTimeout(timer)
      say(ctl.signal.aborted ? "That took too long, so we stopped. Press Send to try again." : "We could not reach the form service. Check your connection and press Send to try again. Nothing was sent.", "error")
      resetCheck(); return
    }
    clearTimeout(timer); busy = false; send.disabled = false
    if (ok) {
      form.reset(); form.hidden = true; say("", "")
      dlg.querySelector("[data-done]").hidden = false; dlg.querySelector("[data-done] button").focus()
      token = ""; resetCheck()
    } else {
      const sentence = data && typeof data.error === "string" && data.error.trim() ? data.error.trim() : "Something went wrong on our side. Please try again in a moment."
      say(sentence, "error"); resetCheck()
    }
  })
  function resetCheck() { token = ""; if (widget !== null && window.turnstile) window.turnstile.reset(widget) }
  teardown = () => {
    openers.forEach((b, i) => b.removeEventListener("click", opens[i]))
    if (widget !== null && window.turnstile) { try { window.turnstile.remove(widget) } catch (e) {} }
    widget = null; token = ""
    if (dlg.open) dlg.close()
  }
}
window.kairosContactInit = init
window.kairosContactDestroy = () => { if (teardown) { teardown(); teardown = null } }
init()
