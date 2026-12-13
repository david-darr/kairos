"use strict"
// Kairos website: backdrop, scroll journey, walkthrough clips, interactive screens, launch film
// (home page only), the device lab (devices page only) and the in-place page flights between
// Personal, Business and Devices (each is still its own URL and server-rendered page). No outside requests; the only
// storage is one flag remembering that the film has played.

// ---- Release (one place to change the version and the asset names) -----------------------
const RELEASE = {
  version: "2.3.0",
  base: "https://github.com/david-darr/kairos/releases/download/v2.3.0/",
  win: "Kairos-Setup-2.3.0.exe",
  mac: "Kairos-2.3.0-arm64.dmg",
  winSize: "about 300 MB",
  macSize: "about 350 MB",
  all: "https://github.com/david-darr/kairos/releases/latest"
}

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)]
const BASE = ((document.currentScript && document.currentScript.src) || "").replace(/js\/orbit\.js.*$/, "")
const ROOT = BASE.replace(/assets\/$/, "")
let page = document.body.dataset.page
let main = $("main")
const reduced = matchMedia("(prefers-reduced-motion: reduce)"), tall = matchMedia("(max-width:760px),(orientation:portrait)")
let still = reduced.matches, active = -1, sections = $$("main section"), chapter = page === "business" ? 1 : page === "devices" ? 2 : 0
document.documentElement.classList.add("js")

// ---- Downloads -------------------------------------------------------------------------
function bindDownloads() {
  $$("[data-asset]").forEach(a => { a.href = RELEASE.base + RELEASE[a.dataset.asset] })
  $$("[data-file]").forEach(e => { e.textContent = RELEASE[e.dataset.file] })
  $$("[data-size]").forEach(e => { e.textContent = RELEASE[e.dataset.size] + " (approximate)" })
  $$("[data-version]").forEach(e => { e.textContent = RELEASE.version })
  $$("[data-all]").forEach(a => { a.href = RELEASE.all })
}

// ---- Walkthrough clips -----------------------------------------------------------------
const hasPointer = matchMedia("(hover:hover)").matches
function setupReels() {
  $$(".reel").forEach(box => {
    const clips = $$ === null ? [] : [...box.querySelectorAll("figure.clip")]
    const tray = box.querySelector(".tray"), practice = box.querySelector(".practice")
    clips.forEach((c, n) => { c.hidden = n > 0 })
    if (practice) practice.hidden = true
    const tabs = clips.map((c, n) => ({ label: c.dataset.label, n }))
    if (practice) tabs.push({ label: practice.dataset.label || "Try it yourself", n: -1 })
    tray.innerHTML = tabs.map((t, i) => '<button type="button" class="switch' + (i ? "" : " on") + '" aria-pressed="' + (i ? "false" : "true") + '" data-clip="' + t.n + '">' + t.label + "</button>").join("")
    tray.hidden = tabs.length < 2 && !practice
    tray.addEventListener("click", e => {
      const b = e.target.closest(".switch"); if (!b) return
      const i = +b.dataset.clip
      tray.querySelectorAll(".switch").forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", x === b) })
      box.querySelectorAll("video").forEach(v => v.pause())
      clips.forEach((c, n) => { c.hidden = n !== i })
      if (practice) practice.hidden = i >= 0
      autoplay()
    })
  })
}
function autoplay() {
  for (const v of $$(".reel video")) {
    const visible = !v.closest("[hidden]") && sections[active] && sections[active].contains(v)
    if (!visible || still || (typeof intro !== "undefined" && intro && intro.open) || document.hidden) v.pause()
    else v.play().catch(() => {})
  }
}

// ---- Interactive screens ("Try it yourself") --------------------------------------------
const SHOTS = {
  "0home": "Kairos Home on Windows: a prompt box, the week's calendar, model usage and the vault",
  kip: "A chat with Kip: you ask what needs attention and Kip offers a draft reply for you to review",
  model: "The model picker open inside a new chat, listing Claude, Codex and a local workspace",
  map: "The Library vault shown as a map of linked notes",
  project: "A Projects note in the vault, with its links and open threads",
  bots: "The Bots page with two example bots, Archivist and Scout",
  scout: "A chat with the example bot Scout, which found three matching job roles",
  forge2: "Forge with a coding session and its proposed changes to review",
  auto: "Automations with a scheduled market check and a button to schedule a task",
  schedule: "The schedule view for recurring tasks",
  tabs: "All tabs, the list of Kairos tabs including Studio",
  studio: "Studio with a launch video project",
  editor: "The Studio editing timeline with a video's title, scenes and timing"
}
const paths = [
  [["0home", 143, 209, "Open Kip"], ["kip", 0, 0, "Read the briefing"]],
  [["0home", 609, 300, "Choose model"], ["model", 0, 0, "Explore models"]],
  [["0home", 1236, 583, "Open map"], ["map", 429, 294, "Open Projects"], ["project", 0, 0, "Read the note"]],
  [["0home", 77, 251, "Open Bots"], ["bots", 405, 339, "Open Scout"], ["scout", 0, 0, "Read Scout's reply"]],
  [["0home", 128, 400, "Resume Forge"], ["forge2", 0, 0, "Review changes"]],
  [["0home", 181, 327, "Open Automations"], ["auto", 1498, 61, "Schedule a task"], ["schedule", 0, 0, "View the schedule"]],
  [["0home", 87, 796, "All tabs"], ["tabs", 317, 650, "Studio"], ["studio", 432, 646, "Open video"], ["editor", 0, 0, "View timeline"]]
]
const step = paths.map(() => 0)
function demo(i) {
  const host = $("#demo" + i); if (!host) return
  const [file, x, y, label] = paths[i][step[i]], last = !x
  host.innerHTML = '<div class="shot"><img alt="' + SHOTS[file] + '" width="1600" height="900" src="' + BASE + "img/s-" + file + '.webp">' +
    (last ? "" : '<button type="button" class="pin" data-do="hot" aria-label="' + label + '" style="left:' + x / 16 + "%;top:" + y / 9 + '%"></button>') +
    '</div><div class="bar"><small>Sample data · ' + (step[i] + 1) + " / " + paths[i].length + '</small><button type="button" class="ghost" data-do="hot">' + (last ? "Restart ↻" : label + " →") + "</button></div>"
}

// ---- Page chrome -----------------------------------------------------------------------
const goTo = i => sections[i] && sections[i].scrollIntoView({ behavior: still ? "instant" : "smooth" })
function buildSteps() {
  const box = $("#steps"); if (!box) return
  box.innerHTML = sections.map((s, i) => '<button type="button" aria-label="' + s.dataset.name + '" data-do="go' + i + '"></button>').join("")
  box.hidden = sections.length < 2
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-do]"); if (!b) return
  const cmd = b.dataset.do, n = Number(cmd.slice(-1)), host = b.closest("[id^=demo]")
  if (cmd === "hot" && host) { const i = Number(host.id.slice(4)); step[i] = (step[i] + 1) % paths[i].length; demo(i); if (!e.detail) host.querySelector("button") && host.querySelector("button").focus({ preventScroll: true }); return }
  if (cmd === "film") { launch(); return }
  if (cmd === "expand" || cmd === "prior" || cmd === "after") { expand(appTab + (cmd === "prior" ? -1 : cmd === "after" ? 1 : 0)); return }
  if (cmd === "dismiss") { detail.close(); return }
  if (cmd === "zoom") { halt(); b.textContent = scene && scene.zoom() ? "Fit device" : "Close-up"; return }
  if (cmd === "walk") { walk(); return }
  if (cmd === "next") { goTo(sections.indexOf(b.closest("section")) + 1); return }
  if (cmd.startsWith("go")) goTo(Number(cmd.slice(2)))
  else if (cmd.startsWith("device")) { device = n; model() }
  else if (cmd === "flat") { halt(); scene && scene.reset && scene.reset() }
  else if (cmd.startsWith("view")) { halt(); screenAt(n) }
  else if (cmd.startsWith("role")) { hand = n; team() }
})
let hand = 0
function team() {
  const t = $("#team"); if (!t) return
  const who = ["Alex · Sales lead (example)", "Sam · Intake specialist (example)", "Taylor · Operations (example)"][hand]
  t.innerHTML = '<div class="bar"><div class="row"><span class="kip"></span>Client onboarding</div><small>Example</small></div>' +
    '<div class="chips">' + ["Sales", "Intake", "Operations"].map((s, i) => '<button type="button" class="' + (i === hand ? "active" : "") + '" aria-pressed="' + (i === hand) + '" data-do="role' + i + '">' + s + "</button>").join("") + "</div>" +
    '<div class="answer"><small>' + who + "</small><p>" + ["The agreement is signed. Hand the account to Sam with the client's preferred start date.", "Alex shared the agreement. A bot drafted a welcome note and suggested Thursday for kickoff. You review it before it goes anywhere.", "Sam approved the draft. Review the proposed meeting and assign a project lead."][hand] + "</p></div>" +
    '<button type="button" class="cta" data-do="role' + (hand + 1) % 3 + '">' + ["Hand off to Sam", "Approve and hand off", "Restart example"][hand] + "</button>"
}

// ---- Scroll journey (text stays readable: the floor is 0.6) ------------------------------
const drift = $("#drift"), ink = drift && drift.getContext("2d")
let passage = null, disperse = 0
const clamp01 = x => Math.max(0, Math.min(1, x))
const smooth = x => { x = clamp01(x); return x * x * (3 - 2 * x) }
const mix = (a, b, t) => a + (b - a) * t
function journey(rects) {
  const enabled = !still && page !== "devices" && page !== "privacy" && sections.length > 1
  main.classList.toggle("journey", enabled)
  passage = null; disperse = 0
  document.body.style.setProperty("--veil", "0")
  if (!enabled) { drift.hidden = true; return }
  const h = innerHeight, w = innerWidth
  let left = 0, u = 0
  for (let i = 1; i < rects.length; i++) {
    if (rects[i].top >= h) break
    left = i - 1; u = clamp01(1 - rects[i].top / h)
  }
  disperse = left ? 1 : smooth(u / .81)
  drift.hidden = disperse === 0
  document.body.style.setProperty("--veil", String(disperse * (.13 + .47 * 4 * u * (1 - u))))
  for (let i = 1; i < sections.length; i++) {
    const box = rects[i]
    if (box.bottom < 0 || box.top > h) continue
    // A short band at each edge only; the middle of every section is fully opaque and flat.
    const enter = smooth((box.top / h - .34) / .56), exit = smooth((.66 - box.bottom / h) / .56)
    const away = enter + exit, side = enter - exit
    const style = sections[i].style
    style.setProperty("--presence", String(1 - .4 * Math.min(1, away)))
    style.setProperty("--rise", -side * Math.min(64, h * .07) + "px")
    style.setProperty("--pitch", side * 5 + "deg")
    style.setProperty("--depth", String(1 - .05 * away))
  }
  if (drift.hidden || !ink) return
  function anchor(index) {
    if (!index) {
      const k = Math.min(1, w / h / 1.72)
      const radius = tall.matches ? Math.min(.145 * h, .33 * w) : .322 * h * k
      return { x: w * .5 + (tall.matches ? 0 : .39 * h * k), y: h * (tall.matches ? .30 : .485), a: radius * .89, b: radius * .89, round: 1 }
    }
    const panel = sections[index].querySelector(".reel,.grid,.panel")
    if (!panel) return { x: w / 2, y: h / 2, a: w * .3, b: h * .3, round: 0 }
    const rect = panel.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, a: rect.width / 2 + 12, b: rect.height / 2 + 12, round: 0 }
  }
  passage = { from: anchor(left), to: anchor(left + 1), u, left, w, h, business: page === "business" }
}
function paintPassage(){
 if(!passage||!ink||drift.hidden)return
 const {from,to,u,left,w,h,business}=passage
 const ratio=Math.min(devicePixelRatio,1.6)
 const width=Math.round(w*ratio),height=Math.round(h*ratio)
 if(drift.width!==width||drift.height!==height){drift.width=width;drift.height=height}
 ink.setTransform(ratio,0,0,ratio,0,0);ink.clearRect(0,0,w,h)
 const t=smooth(u),burst=4*t*(1-t),glow=left?1:smooth(u*3)
 const cx=mix(from.x,to.x,t),cy=mix(from.y,to.y,t)
 const rx=mix(from.a,to.a,t),ry=mix(from.b,to.b,t)
 const bend=Math.min(w*.11,115)*burst*(left%2?1:-1)
 const round=mix(from.round,to.round,t)
 const tau=Math.PI*2
 function point(angle,band,spread){
  const x=Math.cos(angle),y=Math.sin(angle)
  const radius=mix(1/Math.pow(x**8+y**8,.125),1,round)
  const swirl=burst*(band-1)*.25
  return [cx+bend*y+x*(rx*radius+spread)+swirl*rx*y,cy+y*(ry*radius+spread)-swirl*ry*x]
 }
 ink.globalCompositeOperation='lighter'
 const colors=['#ffbe6a','#fff1cc','#cfacff']
 // Draw the connecting stream only while two sections share the screen.
 if(burst>.01){
  const strength=burst*burst*glow
  const radius=Math.min(w*.43,h*.46)
  const arcY=mix(h*.50,cy,.14)
  for(let i=0;i<760;i++){
   const f=(i*.618034+left*.23+t*.23)%1
   const spin=tau*(f*.89+t*.32+left*.32)+Math.PI*(i%2)
   const width=Math.sin(Math.PI*f)
   const jitter=Math.sin(i*31.43+time*.55)
   const x=cx+radius*(2*f-1)*(.92+.14*jitter)
   const y=arcY+radius*(.32*Math.cos(spin)+.12*(f-.5)+.16*jitter*Math.sin(i*37))
   const alpha=width*strength*(.53+.44*Math.sin(34*i+time))
   ink.fillStyle=colors[i%3];ink.globalAlpha=alpha
   const s=.72+1.65*width
   ink.fillRect(x,y,s,s)
   if(i%17===0){
    ink.globalAlpha=alpha*.18
    ink.beginPath();ink.arc(x,y,5,0,tau);ink.fill()
   }
  }
 }
 const count=tall.matches?410:690
 for(let i=0;i<count;i++){
  const band=i%3,seed=(i*.61803399)%1
  const angle=tau*seed+time*.047+1.84*(left+t)
  const offset=Math.sin(41*i+time*.54)*(13+burst*49)+Math.cos(i*18.42)*(12+burst*30)
  const [x,y]=point(angle,band,offset)
  const pulse=.5+.5*Math.sin(i*53+time*1.42)
  ink.fillStyle=colors[band];ink.globalAlpha=glow*(.15+.54*pulse)*(.56+.44*burst)
  const size=.53+1.13*pulse+(i%11===0?1.3:0)
  ink.fillRect(x,y,size,size)
 }
 if(business){
  for(let i=0;i<3;i++){
   const a=tau*i/3+time*.14+1.84*(left+t)
   ink.strokeStyle=colors[i];ink.lineWidth=1.1
   for(let j=0;j<32;j++){
    const angle=a-j*.038
    ink.globalAlpha=glow*(1-j/32)*.64
    ink.beginPath();ink.moveTo(...point(angle,i,8));ink.lineTo(...point(angle-.038,i,8));ink.stroke()
   }
   const [x,y]=point(a,i,8)
   ink.fillStyle=colors[i]
   for(const [r,alpha] of [[23,.045],[13,.1],[7,.28],[4,.94]]){
    ink.globalAlpha=alpha*glow;ink.beginPath();ink.arc(x,y,r,0,tau);ink.fill()
   }
  }
 }
 ink.globalAlpha=1
}

function update() {
  if (!sections.length) return
  const rects = sections.map(s => s.getBoundingClientRect())
  let n = 0; rects.forEach((r, i) => { if (r.top <= innerHeight * .49) n = i })
  journey(rects)
  $("header").classList.toggle("solid", scrollY > 20)
  if (n !== active) {
    active = n
    sections.forEach((s, i) => s.classList.toggle("in", i === n))
    const steps = $("#steps"); if (steps) [...steps.children].forEach((b, i) => { b.classList.toggle("active", i === n); if (i === n) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current") })
    $("#where").textContent = sections.length > 1 ? String(n + 1).padStart(2, "0") + "  /  " + sections[n].dataset.name : ""
    if (page === "personal" && n > 0 && n < 8 && $("#demo" + (n - 1)) && !$("#demo" + (n - 1)).contains(document.activeElement)) demo(n - 1)
    autoplay()
  }
  chapter = page === "devices" ? 2 : n === 0 ? (page === "business" ? 1 : 0) : 2
  $("#wash").classList.toggle("dim", chapter === 2)
  backdrop()
}

// ---- Backdrop (WebGL sky, falls back to a still image) ------------------------------------
const canvas = $("canvas"), sky = $("#sky")
let gl, render, time = 1, last = 0, px = 0, py = 0, dirty = true, raf = 0, prevKey = "", ending = false
// ---- Flights between the three pages (ported from the Orbit concept) ---------------------------
// The ring morphs into the planet over 1180 ms; the devices trip runs 1080 ms with the old device
// shrinking out and the new stage scaling in. The pose is always interpolated from what is on screen,
// so a click during a flight starts from where the flight is.
let flight = null, stageEntrance = null, departing = null
function pose(now) {
  if (!flight) return [chapter === 1 ? 1 : 0, chapter === 2 ? 1 : 0]
  const u = Math.max(0, Math.min(1, (now - flight.start) / flight.duration))
  const t = u * u * (3 - 2 * u)
  const result = flight.from.map((x, i) => x + (flight.to[i] - x) * t)
  if (u === 1) flight = null
  return result
}
function stopFlight() {
  flight = null; if (stageEntrance) stageEntrance.cancel(); stageEntrance = null
  if (departing) departing.remove(); departing = null
}
function takeOff(target, atTop) {
  const now = performance.now(), from = pose(now)
  stopFlight()
  if (!page || still || (intro && intro.open) || !atTop || active !== 0) return
  const deviceTrip = target === "devices" || page === "devices"
  const to = [target === "devices" ? from[0] : Number(target === "business"), Number(target === "devices")]
  if (page === "devices" && from[1] > .99) from[0] = to[0]
  if (render) flight = { from, to, start: now, duration: deviceTrip ? 1080 : 1180 }
  if (page === "devices") {
    const unit = $("#unit")
    if (!unit || unit.hidden || !scene || !scene.snapshot) return
    const rect = unit.getBoundingClientRect()
    const copy = departing = scene.snapshot()
    copy.style.cssText = "position:fixed;pointer-events:none;z-index:2;left:" + rect.x + "px;top:" + rect.y + "px;width:" + rect.width + "px;height:" + rect.height + "px"
    document.body.append(copy)
    copy.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.56) translateY(6%)", filter: "blur(12px)" }], { duration: 410, easing: "ease-in", fill: "forwards" }).onfinish = () => { copy.remove(); if (departing === copy) departing = null }
  }
}
function arrive() {
  if (!flight) return
  if (page === "devices") {
    stageEntrance = $("#stage").animate([
      { opacity: 0, transform: "scale(.55) translateY(6%)", filter: "blur(10px)" },
      { opacity: 0, offset: .36 },
      { opacity: 1, transform: "scale(1)", filter: "blur(0)" }
    ], { duration: 1080, easing: "cubic-bezier(.4,0,.24,1)" })
  }
}
function backdrop() {
  const key = (tall.matches ? "tall" : "wide") + chapter
  if (prevKey !== key) { sky.style.backgroundImage = "url(" + BASE + "img/sky-" + key + ".webp)"; prevKey = key }
  dirty = true
  if (!raf && (render || passage)) raf = requestAnimationFrame(loop)
}
function loop(now) {
  raf = 0
  if (document.hidden || (intro && intro.open)) return
  if (dirty || flight || now - last > 33) {
    if (!still) time += Math.min(.05, (now - last) * .001)
    last = now; dirty = false; if (render) render(); paintPassage()
  }
  if (!still && (render || passage)) raf = requestAnimationFrame(loop)
}
function init(){
 gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,powerPreference:'low-power'})
 if(!gl)return
 const p=gl.createProgram()
 function attach(kind,src){const s=gl.createShader(kind);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));gl.attachShader(p,s)}
 attach(gl.VERTEX_SHADER,`#version 300 es
 out vec2 uv; void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0,1);}`)
 attach(gl.FRAGMENT_SHADER,`#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;out vec4 frag;
uniform sampler3D tex;uniform bool tall;
uniform float T,zoom,phase,planetMix,deviceMix,landing,aspect;
uniform vec2 pointer;uniform float pixel;
float hash(vec2 q){vec3 a=fract(q.xyx*.1031);a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);}
float N(vec3 p){return textureLod(tex,p/64.,0.).x;}
float f(vec3 p){return N(p)*.51+N(2.08*p)*.26+N(4.16*p)*.13+N(8.32*p)*.067+N(17.1*p)*.033+N(34.2*p)*.017;}
mat2 rot(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
vec3 warm=vec3(1,.69,.33);
vec3 sky(vec3 d){
 float h=abs(d.y+.13);
 return vec3(.034,.047,.09)+vec3(.23,.34,.53)*exp(-h*4.)+vec3(1,.53,.22)*exp(-h*11.)+warm*pow(max(0.,dot(d,normalize(vec3(.4,-.12,1)))),32.)*1.6;
}
float field(vec3 p){
 float a=clamp(atan(p.y,p.x),-3.142,3.142);
 // Close the gap, then grow the tube while its major radius shrinks.
 float openArc=1.-smoothstep(.05,.48,planetMix);
 float halfGap=.405*openArc;
 if(abs(a-.785)<halfGap)a=.785+(a<.785?-halfGap:halfGap);
 float fill=smoothstep(.06,.80,planetMix);
 float major=.86*(1.-fill);
 return length(p-vec3(cos(a),sin(a),0)*major)-mix(.096,.862,fill);
}
// Advect the same cloud field through the glass and the planet's atmosphere.
float dustCloud(vec3 p){
 vec3 drift=vec3(T*.09,-T*.067,T*.044);
 vec3 curl=vec3(f(p+drift),f(p.yzx+7.-drift),f(p.zxy-5.+drift))-.5;
 return f(p*2.4+curl*2.7-drift);
}
vec3 haze(float d){
 vec3 c=mix(vec3(.081,.049,.145),vec3(.35,.19,.32),smoothstep(.31,.53,d));
 c=mix(c,vec3(.96,.48,.17),smoothstep(.48,.65,d));
 return mix(c,vec3(1.4,1.08,.66),smoothstep(.61,.78,d));
}
vec3 ember(vec3 n){
 vec3 h=n; h.xz=rot(.19*T)*h.xz;
 float cells=dustCloud(h*3.5);
 float lava=f(h*22.+cells*3.+T*.08);
 float edge=1.-abs(n.z);
 vec3 c=mix(vec3(.96,.29,.038),vec3(1.24,.9,.34),smoothstep(.26,.71,cells*.72+lava*.28));
 return c+vec3(.44,.44,.32)*(pow(edge,3.)+smoothstep(.53,.77,lava)*.68);
}
vec3 shape(vec3 ro,vec3 rd,vec3 back){
 float r=.26*sin(T*.48)+.2+pointer.x*.39;
 ro.xz=rot(r)*ro.xz;rd.xz=rot(r)*rd.xz;
 ro.xy=rot(.065*cos(T*.7))*ro.xy;rd.xy=rot(.065*cos(T*.7))*rd.xy;
 vec3 pt=vec3(.608,.608,.072+.075*sin(T*1.25));
 // Fly in camera space so the bead stays inside the frame at every orbit angle.
 float lift=smoothstep(.0,.8,planetMix);
 float orbitAngle=T*.39;
 vec2 anchor=rot(-.35-pointer.x*.14)*(1.14*vec2(cos(orbitAngle),sin(orbitAngle)/2.9));
 vec3 start=pt;
 start.xy=rot(-.065*cos(T*.7))*start.xy;start.xz=rot(-r)*start.xz;
 float arc=sin(lift*3.14159);
 vec2 pos=mix(start.xy*3./(3.+start.z),anchor,lift)+vec2(.23,.28)*arc;
 pos/=max(1.,length(pos)/1.105);
 float z=mix(start.z,-1.02,lift)-.52*arc;
 pt=vec3(pos*(3.+z)/3.,z);
 pt.xz=rot(r)*pt.xz;pt.xy=rot(.065*cos(T*.7))*pt.xy;
 float beadSize=mix(.145,.031,lift);
 float sunDist=max(0.,length(cross(pt-ro,rd))-beadSize);
 float corona=(exp(-sunDist*16.)*.42+exp(-sunDist*5.)*.23)*(1.-smoothstep(.58,.85,zoom));
 back+=vec3(1.,.52,.12)*corona*(.55+.8*N(rd*42.+T*.19));
 float t=max(0.,length(ro)-1.12),nearest=1.;
 vec3 p;bool bead=false,hit=false;
 for(int j=0;j<58;j++){
  p=ro+t*rd;
  float v=field(p),w=length(p-pt)-beadSize;bead=w<v;
  nearest=min(nearest,v);
  float s=min(v,w);
  if(s<max(.00016,pixel*.15)){hit=true;break;}
  t+=s;if(t>5.)break;
 }
 if(!hit){
  if(zoom>.86)return back;
  float fog=(exp(-nearest*24.)*.21+exp(-nearest*7.)*.10)*(1.-smoothstep(.52,.86,zoom));
  return back+fog*vec3(.97,.52,.28)*(.15+1.3*f(rd*17.+T*.08));
 }
 if(bead)return ember(normalize(p-pt));
 vec2 e=vec2(.001,0);
 vec3 n=normalize(vec3(field(p+e.xyy)-field(p-e.xyy),field(p+e.yxy)-field(p-e.yxy),field(p+e.yyx)-field(p-e.yyx)));
 float depth=clamp(dot(-rd,n),0.,1.);
 float rim=pow(1.-depth,2.);
 vec3 through=refract(rd,n,.74);
 vec3 mid=p+through*.085*depth;
 vec3 gas=vec3(0.);
 float density=0.;
 for(int i=0;i<5;i++){
  vec3 h=mid+through*(float(i)-2.)*.038*depth;
  h.xy=rot(.09*T+.18*h.z)*h.xy;
  float d=dustCloud(h*4.3);
  gas+=haze(d)*.20;
  density+=d*.20;
 }
 float filament=f(mid*34.+density*4.+T*.07);
 float sparks=pow(max(0.,N(mid*145.+vec3(T*.27,0,0))),14.);
 float lit=smoothstep(-.7,.95,dot(n,normalize(vec3(.45,-.68,.53))));
 vec3 tint=mix(vec3(.69,.57,.88),vec3(1.,.8,.48),lit);
 vec3 col=mix(gas*(.77+.37*lit),back,.13+.2*(1.-depth));
 col+=tint*(.13+.41*rim+.39*pow(filament,3.));
 col+=vec3(1.,.85,.56)*(1.6*sparks+.46*smoothstep(.59,.78,filament));
 col+=warm*.4*exp(-sunDist*6.);
 return mix(col,back+warm*.21,1.-smoothstep(.0,.23,depth));
}
// A common foreground layer lets both objects disappear into the clouds.
vec3 atmosphere(vec3 col,vec2 b,float radius){
 float r=length(b);
 if(r>1.6)return col;
 vec2 drift=b+pointer*vec2(.14,.1);
 float mist=dustCloud(vec3(drift.x*1.9+T*.036,drift.y*3.3,T*.033));
 float plume=exp(-abs(r-radius)*6.)*smoothstep(.49,.73,mist);
 col=mix(col,haze(mist)*.83,plume*.45);
 for(int i=0;i<3;i++){
  float layer=float(i);
  vec2 st=rot(T*(.026+.014*layer))*drift*(15.+layer*13.);
  vec2 cell=floor(st);float seed=hash(cell+layer);
  vec2 offset=vec2(hash(cell+11.),hash(cell-23.))*.58+.21;
  float dist=length(fract(st)-offset)/(15.+layer*13.);
  float star=exp(-dist/max(.0022,pixel*.58))*(.54+.46*sin(51.*seed+T*1.7));
  col+=vec3(1.,.81,.55)*star*2.3*smoothstep(.80,.99,seed)*exp(-abs(r-radius)*5.);
 }
 return col;
}
vec3 globe(vec2 b,vec3 back){
 float r=length(b)/.90;
 float limb=abs(r-1.);
 vec3 col=back+vec3(1.,.54,.26)*(.32*exp(-limb*13.)+.16*exp(-limb*5.));
 if(r<1.){
  vec3 n=vec3(b/.90,sqrt(max(0.,1.-r*r)));
  vec3 p=n;p.xy=rot(.34+pointer.y*.19)*p.xy;p.xz=rot(T*.115+pointer.x*.43)*p.xz;
  float d=dustCloud(p*1.62);
  float fil=f(p*13.+d*3.+T*.05);
  float light=dot(n,normalize(vec3(.77,.53,-.1)));
  float terminator=smoothstep(-.55,.88,light);
  vec3 gas=haze(.73*d+.27*fil+.053);
  vec3 face=gas*(.24+.92*terminator)+vec3(.052,.033,.084);
  face+=vec3(1.,.73,.38)*smoothstep(.71,.92,N(p*88.))*smoothstep(.44,.68,d);
  face+=mix(vec3(.51,.35,.68),vec3(1.,.74,.38),terminator)*pow(1.-n.z,3.)*1.4;
  col=mix(col,face+.09*back,smoothstep(0.,pixel*1.6,1.-r));
 }
 // Depth-sort the satellite trails against the visible hemisphere.
 for(int j=0;j<3;j++){
  float k=float(j);vec2 s=rot(.35+1.04*k+pointer.x*.14)*b;
  vec2 path=s*vec2(1.,2.9);
  float a=T*(.39+.08*k)+k*2.1;
  vec2 orbit=vec2(cos(a),sin(a));
  vec2 delta=s-1.14*orbit*vec2(1.,1./2.9);
  float dist=length(delta);
  float visible=s.y>0.?smoothstep(.992,1.008,r):1.;
  float track=abs(length(path)-1.14);
  float tail=pow(max(0.,dot(path/max(length(path),.001),orbit)),6.);
  col+=visible*vec3(1.,.76,.48)*(.22+.62*tail)*exp(-track/max(pixel*1.65,.006));
  if(orbit.y<0.||r>1.){
   col+=vec3(1.,.57,.19)*.57*exp(-dist*17.);
   if(dist<.047)col=ember(vec3(delta/.047,sqrt(max(0.,1.-dist*dist/.002209))));
  }
 }
 return col;
}
void main(){
 vec2 q=(uv-.5)*vec2(aspect,1.);
 vec2 ctr=!tall?vec2(.39,.015)*min(1.,aspect/1.72):vec2(0,.20);
 if(tall)ctr.y*=landing;
 vec2 v=q-ctr*(1.-zoom);float tm=T*.04;
 vec3 rd=normalize(vec3(q+vec2(.07*sin(tm),-.03)+pointer*.04,1.));
 vec3 col=sky(rd)*vec3(.71,.59,.64);
 float mist=f(rd*5.+tm);
 col+=vec3(.25,.21,.28)*smoothstep(.42,.82,mist)*smoothstep(.08,.48,rd.y);
 for(int i=0;i<3;i++){
 vec2 p=rd.xy*(160.+80.*float(i))+vec2(tm*(1.+float(i)),0);float s=hash(floor(p));float a=length(fract(p)-.5);
 col+=smoothstep(.981,1.,s)*exp(-a*16.)*(.7+.3*cos(4.*T+s*5000.))*vec3(1,.9,.8)*2.;
 }
 vec2 sun=(!tall?vec2(.43,-.135):vec2(.06,.071))+vec2(-.07*phase,.04*sin(tm));
 float k=length(q-sun);col+=vec3(1,.65,.28)*(.021/(k+.004)+.43*exp(-k*9.));
 float cloudTop=(!tall?-.21:.006)+.043*sin(q.x*5.+tm)+.015*cos(11.*q.x-tm)+.042*phase+.27*sin(zoom*3.14159);
 if(q.y<cloudTop+.23){
 float trans=1.;vec3 vol=vec3(0);
 for(int i=0;i<32;i++){
 float z=.6+(float(i)+hash(gl_FragCoord.xy))*.086;
 vec3 h=vec3(q.x*z*5.6+tm*2.,(q.y-cloudTop)*3.7+.33*abs(z-2.),z*2.+tm*3.+zoom*2.);
 float a=f(h);float den=clamp((a-.52-h.y*.39)*2.9,0.,1.);
 if(den>.0){
 float light=clamp((a-f(h+vec3(.08,.15,.04))+.052)*5.,0.,1.);
 vec3 c=mix(vec3(.065,.067,.115),vec3(.98,.65,.43),light)*(.68+.47*phase)+vec3(.23,.28,.4)*(.5+h.y)+exp(-k*5.)*vec3(1,.62,.29)*1.15;
 vol+=trans*den*c;trans*=1.-den;if(trans<.01)break;}}
 col=col*trans+vol;}
 float R=!tall?.322*min(1.,aspect/1.72):min(.145,aspect*.33);
 vec2 B=v/R;
// The planet grows through the closing torus. The same pose runs in reverse.
 vec3 skyColor=col;
 if(deviceMix<1.){
  vec2 b=B/(1.+.32*deviceMix);
  if(planetMix<1.){
   vec3 ray=normalize(vec3(b,3.));vec3 eye=vec3(0,0,-3.+zoom*3.55);
   col=shape(eye,ray,col);
   if(zoom<.8)col=mix(atmosphere(col,b*(1.-zoom),.86),col,smoothstep(.42,.80,zoom));
  }
  if(planetMix>0.){
   vec2 planetB=b/(1.+zoom*4.);
   vec3 world=atmosphere(globe(planetB,skyColor),planetB,.93);
   float front=smoothstep(.31,.93,planetMix);
   col=mix(col,world,front);
  }
  if(deviceMix>0.){
   // Dissolve from the light source outward, leaving moving particulate trails.
   float u=deviceMix;
   vec2 spin=rot(u*(.55+length(b)*.31))*b;
   float noise=f(vec3(spin*5.,T*.16));
   float edge=1.65*u-.32-(.27*length(spin-vec2(.46,.52))+.62*noise);
   float burn=exp(-abs(edge)*17.);
   vec3 embers=vec3(0.);
   for(int i=0;i<3;i++){
    float density=28.+float(i)*21.;
    vec2 cell=spin*density;
    float seed=hash(floor(cell));
    float sparkle=length(fract(cell)-vec2(seed*.6+.2,fract(seed*30.)*.6+.2));
    embers+=vec3(1.,.68,.32)*smoothstep(.65,.99,seed)*exp(-sparkle*9.)*4.;
   }
   float cloud=1.-smoothstep(1.,1.53,length(b));
   col=mix(col,skyColor,smoothstep(-.11,.12,edge));
   col=mix(col,skyColor,smoothstep(.79,1.,u));
   col+=cloud*sin(u*3.14159)*(burn*(warm*.48+embers*2.)+embers*.75);
  }
 }
 col*=!tall?mix(.19,1.,smoothstep(-.19,.25,q.x)):mix(.095,1.,smoothstep(-.035,.14,q.y));
 col*=1.-.68*smoothstep(.345,.51,abs(q.y));
 col+=.010*(hash(gl_FragCoord.xy)-.5);
 frag=vec4(col,1.);
}`)
 gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));gl.useProgram(p)
 const loc=k=>gl.getUniformLocation(p,k),t=loc('T'),aspect=loc('aspect'),zoom=loc('zoom'),phase=loc('phase'),pointer=loc('pointer'),portrait=loc('tall')
 const tx=gl.TEXTURE_3D;gl.bindTexture(tx,gl.createTexture());gl.texParameteri(tx,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(tx,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
 let seed=25
 gl.texImage3D(tx,0,gl.R8,64,64,64,0,gl.RED,gl.UNSIGNED_BYTE,Uint8Array.from({length:64**3},()=>((seed=Math.imul(1664525,seed)+1013904223|0)>>>24)))
 let quality=1
 render=()=>{
 const scale=Math.min(devicePixelRatio*1.25,Math.sqrt(2300000/(innerWidth*innerHeight)))*quality
 const w=Math.floor(innerWidth*scale),h=Math.floor(innerHeight*scale)
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;gl.viewport(0,0,w,h)}
 gl.uniform1f(loc('pixel'),1/(h*(tall.matches?Math.min(.145,w/h*.33):.322*Math.min(1,w/h/1.72))))
 gl.uniform1f(t,time);gl.uniform1f(aspect,w/h);gl.uniform1i(portrait,+tall.matches)
 const scrolling=!still&&page!=='devices'&&disperse>0&&!flight
 const [planet,devices]=scrolling?[Number(page==='business'),disperse]:pose(performance.now())
 gl.uniform1f(loc('planetMix'),planet);gl.uniform1f(loc('deviceMix'),devices)
 const z=Math.max(0,Math.min(1,(time+1.88)/2.44))
 gl.uniform1f(loc('landing'),ending?z*z*(3-2*z):1)
 gl.uniform1f(phase,planet+(2-planet)*devices);gl.uniform2f(pointer,still?0:px,still?0:py)
 gl.uniform1f(zoom,0)
 gl.drawArrays(gl.TRIANGLES,0,3)
 }
 canvas.addEventListener('webglcontextlost',()=>{render=null;canvas.hidden=true})
 const info=gl.getExtension('WEBGL_debug_renderer_info')
 if(info&&/swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))){quality=still?1:.7}
}
function motion() {
  if (still) halt()
  document.documentElement.classList.toggle("still", still)
  const m = $("#motion"); m.textContent = still ? "▷  Play motion" : "Ⅱ  Pause motion"; m.setAttribute("aria-pressed", String(still))
  if (page === "personal" && active > 0 && active < 8) demo(active - 1)
  autoplay(); update()
}

// ---- Launch film (home page): plays once per visitor, never on a deep link --------------------
let intro = $("#intro"), film = $("#filmv"), sound = $("#sound")
let filmFrame = 0, launchId = 0
const SEEN = "kairos-film-seen"
function seen() { try { return localStorage.getItem(SEEN) === "1" } catch (e) { return true } }
function markSeen() { try { localStorage.setItem(SEEN, "1") } catch (e) {} }
// At the wordmark's fade to black the live canvas takes over; the movie stays the audio clock.
function syncEnding() {
  if (!intro.open) return
  const remaining = film.duration - film.currentTime
  const show = film.readyState >= 2 && Number.isFinite(remaining) && remaining <= 2.91 && page === "personal" && active === 0 && !still && !!render
  if (ending !== show) { ending = show; document.body.classList.toggle("liveEnding", ending); if (!show) canvas.style.opacity = sky.style.opacity = "" }
  if (!show) return
  px = py = 0; time = 1 - remaining
  const opacity = Math.max(0, Math.min(1, (2.9 - remaining) / .77))
  canvas.style.opacity = String(opacity); sky.style.opacity = "0"
  render()
}
function filmTick() { if (!intro.open) return; syncEnding(); filmFrame = requestAnimationFrame(filmTick) }
function leave(fade) {
  if (!intro || !intro.open) return
  launchId++; cancelAnimationFrame(filmFrame)
  ending = false; time = 1; last = performance.now(); px = py = 0
  film.pause(); intro.close()
  document.body.classList.remove("liveEnding"); canvas.style.opacity = sky.style.opacity = ""
  if (render) render()
  backdrop(); autoplay()
  if (fade && !still) for (const el of [$("header"), main, $("#dock"), $("#wash")]) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 650, easing: "ease-out" })
  $("#watch") && $("#watch").focus({ preventScroll: true })
}
function soundLabel() { sound.setAttribute("aria-pressed", String(!film.muted)); sound.lastElementChild.textContent = film.muted ? "off" : "on" }
async function playIntro() {
  const id = launchId
  try {
    await film.play()
    if (id !== launchId || !intro.open) return
    $("#soundGate").hidden = true
    if (document.activeElement && document.activeElement.closest("#soundGate")) $("#pause").focus()
  } catch (error) {
    if (id !== launchId || !intro.open || error.name === "AbortError") return
    if (error.name !== "NotAllowedError") { leave(); return }
    $("#soundGate").hidden = false; $("#playMuted").focus({ preventScroll: true })
  }
}
async function launch() {
  if (!intro || intro.open) return
  markSeen(); launchId++; $("#soundGate").hidden = true
  halt(); $$("main video").forEach(v => v.pause())
  const portrait = innerWidth < innerHeight
  const av1 = film.canPlayType('video/webm; codecs="av01.0.08M.10, opus"')
  film.src = BASE + "film/" + (portrait ? "portrait" : "opening") + (av1 ? ".webm" : ".mp4")
  film.defaultMuted = true; film.muted = true; soundLabel()
  $("#soundGate").style.setProperty("--opening", sky.style.backgroundImage)
  intro.showModal(); filmTick()
  await playIntro()
}
function bindFilm() {
  if (!intro) return
  $("#playMuted").onclick = () => { film.muted = true; soundLabel(); playIntro() }
  $("#startFilm").onclick = () => { film.muted = false; soundLabel(); playIntro() }
  film.onseeked = syncEnding
  film.onended = () => leave(true); film.onerror = () => leave()
  film.onpause = () => { $("#pause").textContent = "Play" }; film.onplay = () => { $("#pause").textContent = "Pause" }
  sound.onclick = () => { film.muted = !film.muted; soundLabel(); if (film.paused) playIntro() }
  $("#pause").onclick = () => film.paused ? playIntro() : film.pause()
  $("#skip").onclick = () => leave(); intro.oncancel = e => { e.preventDefault(); leave() }
}

// ---- Device lab (devices page) -------------------------------------------------------------
let detail = $("#detail"), stage = $("#stage")
const hardware = [], keys = ["windows", "mac", "iphone", "ipad"]
const devices = ["Windows", "Mac", "iPhone", "iPad"], soon = [false, false, true, true]
const views = [["Prompt", "Chat", "Brief", "Kip", "Makes"], ["Chat", "Brief", "Design", "Kip", "Forge"], ["Home", "Kip", "Chat", "Design", "Make"], ["Home", "Chat", "Kip", "Make", "Vault"]]
const SCREEN = (j, i) => BASE + "dev/" + keys[j] + "-" + i + ".webp"
let device = 0, appTab = 0, scene, walkTimer, walking = false
const chips = (names, n, cmd, labels) => '<div class="chips">' + names.map((s, i) => '<button type="button" class="' + (i === n ? "active" : "") + '" aria-pressed="' + (i === n) + '" data-do="' + cmd + i + '">' + (labels ? labels[i] : s) + "</button>").join("") + "</div>"
function rig(c,g,j){
 const bytes=hardware[j],len=new DataView(bytes.buffer).getUint32(12,true),doc=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+len)))
 const read=k=>{const a=doc.accessors[k];return new ({5126:Float32Array,5125:Uint32Array,5123:Uint16Array,5121:Uint8Array}[a.componentType])(bytes.buffer,28+len+(doc.bufferViews[a.bufferView].byteOffset||0)+(a.byteOffset||0),a.count*({VEC2:2,VEC3:3,SCALAR:1}[a.type]))}
 const v=[],idx=[],height=[354,202,158,190][j]
 for(const mesh of doc.meshes)for(const m of mesh.primitives){
 const a=m.attributes,x=read(a.POSITION),n=read(a.NORMAL),u=a.TEXCOORD_0==null?null:read(a.TEXCOORD_0),{min,max}=doc.accessors[a.POSITION]
 const id='Titanium Band Frost Black Glass Lens Sapphire Mirror Flash Keys Antenna Bottom Display'.split(' ').indexOf(doc.materials[m.material].name)
 const base=v.length/9
 for(const i of read(m.indices))idx.push(i+base)
 for(let i=0,k=0;i<x.length;i+=3,k+=2)v.push(x[i]/height,x[i+1]/height,x[i+2]/height,n[i],n[i+1],n[i+2],u?u[k]:(x[i]-min[0])/(max[0]-min[0]||1),u?u[k+1]:(x[i+1]-min[1])/(max[1]-min[1]||1),id)
 }
 // Keep projection in model space so the zoom cannot move a corner outside the frame.
 const positions=new Float32Array(v.length/3)
 for(let i=0,k=0;i<v.length;i+=9){positions[k++]=v[i];positions[k++]=v[i+1];positions[k++]=v[i+2]}
 function bounds(p,a,b,r){
  const cp=Math.cos(p),sp=Math.sin(p),ca=Math.cos(a),sa=Math.sin(a),cb=Math.cos(b),sb=Math.sin(b)
  let left=Infinity,right=-Infinity,top=-Infinity,bottom=Infinity
  for(let i=0;i<positions.length;i+=3){
   const x=positions[i],y=positions[i+1],z=positions[i+2]
   const X=x*ca-z*sa,Z=x*sa+z*ca,Y=y*cp-Z*sp,w=1-(y*sp+Z*cp)/6
   const u=(X*cb-Y*sb)/w,v=(X*sb+Y*cb)/w
   left=Math.min(left,u);right=Math.max(right,u);top=Math.max(top,v);bottom=Math.min(bottom,v)
  }
  return {x:(left+right)/2,y:(bottom+top)/2,fit:Math.min(r/(right-left),1/(top-bottom))}
 }
 const prog=g.createProgram()
 function shader(type,source){let s=g.createShader(type);g.shaderSource(s,source);g.compileShader(s);if(!g.getShaderParameter(s,g.COMPILE_STATUS))throw Error(g.getShaderInfoLog(s));g.attachShader(prog,s);g.deleteShader(s)}
 shader(g.VERTEX_SHADER,`#version 300 es
precision highp float;
precision highp int;
in vec3 pos,nor;in vec2 uv;in float id;
out vec3 P,N,L;out vec2 U;flat out int I;
uniform vec3 angles;uniform vec3 center;uniform float scale,ratio;
mat2 rot(float r){return mat2(cos(r),sin(r),-sin(r),cos(r));}
vec3 spin(vec3 p){
p.xz=rot(angles.y)*p.xz;p.yz=rot(angles.x)*p.yz;p.xy=rot(angles.z)*p.xy;return p;
}
void main(){
L=pos;P=spin(pos)*scale;N=spin(nor);U=uv;I=int(id+.5);
float w=1.-P.z/(6.*scale);
gl_Position=vec4((P.xy/w+center.xy)*vec2(2./ratio,2.)*w,-.15*P.z+center.z*w,w);
}`)
 shader(g.FRAGMENT_SHADER,`#version 300 es
precision highp float;
precision highp int;
in vec3 P,N,L;in vec2 U;flat in int I;
out vec4 frag;uniform vec3 tint;uniform float clock;
uniform sampler2D screen;
float sq(float a){return a*a;}
float soft(float a,float b,float w){return exp(-sq((a-b)/w));}
float hash(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711,.005837))));}
void main(){
vec3 n=normalize(N),v=normalize(vec3(0.,0.,4.5)-P),R=reflect(-v,n);
float F=pow(1.-clamp(dot(n,v),0.,1.),4.);
float x=R.x+.37*R.y+.14*sin(clock*1.44)+P.x*.43,y=R.y+.18*P.y;
vec3 warm=vec3(1.,.79,.59),cool=vec3(.64,.79,1.);
float grain=hash(gl_FragCoord.xy)-.5;
float rough=I==2?.42:I==7?.065:I==0?.255:I==1?.205:.13;
float b=rough*rough;
vec3 strips=warm*(4.4*soft(x,-.39,.025+b)*soft(y,.04,.86)+1.85*soft(y,.81,.064+b));
strips+=cool*(3.8*soft(x,.79,.04+b)+.95*soft(y,-.66,.13+b));
strips+=vec3(1.,.96,.91)*(.88*soft(x,.32,.18+b)*soft(y,.28,.45)+2.7*soft(x,-.79,.01+b));
strips*=.82*(1.-rough);
vec3 light=vec3(.03,.023,.032)+strips+mix(vec3(.022,.021,.031),vec3(.29,.255,.22),.5+.5*n.y);
float NoV=clamp(dot(n,v),.001,1.);
vec3 metal=light*mix(tint*tint,vec3(1.),pow(1.-NoV,5.));
vec3 l=normalize(vec3(-.72,.68,.42)),h=normalize(v+l);
float NoL=max(dot(n,l),0.),NoH=max(dot(n,h),0.),a2=b*b,k=sq(rough+1.)*.125;
float D=a2/(3.14159*sq(NoH*NoH*(a2-1.)+1.));
float G=NoV/(NoV*(1.-k)+k)*NoL/(NoL*(1.-k)+k);
metal+=warm*D*G*mix(tint*tint,vec3(1.),pow(1.-clamp(dot(h,v),0.,1.),5.))*.035/NoV;
metal=pow(metal/(metal+vec3(.69)),vec3(.54))+.009*grain;
vec3 c=metal;
if(I==1)c=metal*.8;
if(I==2)c=metal*.62+.10*tint+.008*grain;
if(I==3)c=.012+.009*light+.075*F;
if(I==4)c=.008+strips*.035+.23*F+vec3(.024,.042,.093)*soft(length(U-.5),.44,.04);
if(I==5||I==6){
 float q=length(U-.5);
 c=vec3(.012,.026,.052)+vec3(.073,.112,.159)*soft(q,.40,.073)+strips*.07+vec3(.35,.48,.69)*soft(length(U-vec2(.33,.61)),.0,.08);
 c+=vec3(.44,.21,.08)*soft(length(U-vec2(.65,.4)),.0,.054);
 if(I==6)c+=vec3(.012,.029,.059);
 vec2 a=U-.5;
 float m=sin(clock*2.4)*.18;
 c+=vec3(.4,.49,.65)*soft(length(a-vec2(m,.16)),0.,.055)+vec3(.19,.09,.24)*soft(length(a+vec2(.15,m)),0.,.085);
 c+=vec3(.5,.57,.8)*soft(q,.435,.019)*smoothstep(.08,.3,a.y);
 c+=.09*soft(a.x+a.y*.54,m,.19);

}
if(I==7)c=metal*1.14;
if(I==8)c=vec3(.85,.79,.69)*(.88+.09*cos(130.*length(U-.5)))+.22*strips;
if(I==9)c=vec3(.036,.037,.041)+.10*light+.08*(1.-abs(n.y));
if(I==10)c=.22*metal;
if(I==11)c=.72*metal;
if(I==12)c=texture(screen,U).rgb+.004*min(strips,vec3(1.))+.085*F+.013*soft(x,.54,.12)*soft(y,.28,.38);
frag=vec4(c,1.);
}`)
 g.linkProgram(prog);if(!g.getProgramParameter(prog,g.LINK_STATUS))throw Error(g.getProgramInfoLog(prog))
 g.useProgram(prog);g.enable(g.DEPTH_TEST)
 const buffers=[]
 function bind(type,data){const b=g.createBuffer();buffers.push(b);g.bindBuffer(type,b);g.bufferData(type,data,g.STATIC_DRAW)}
 bind(g.ARRAY_BUFFER,new Float32Array(v));bind(g.ELEMENT_ARRAY_BUFFER,new Uint32Array(idx))
 ;['pos','nor','uv','id'].forEach((name,i)=>{let a=g.getAttribLocation(prog,name);g.enableVertexAttribArray(a);g.vertexAttribPointer(a,[3,3,2,1][i],g.FLOAT,false,36,[0,12,24,32][i])})
 const loc=k=>g.getUniformLocation(prog,k),tex=g.createTexture(),T=g.TEXTURE_2D
 g.bindTexture(T,tex);g.texParameteri(T,g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE);g.texParameteri(T,g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE)
 const aniso=g.getExtension('EXT_texture_filter_anisotropic')
 if(aniso)g.texParameterf(T,aniso.TEXTURE_MAX_ANISOTROPY_EXT,Math.min(8,g.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)))
 g.uniform3fv(loc('tint'),j===2?[.93,.76,.51]:j===3?[.41,.56,.72]:[.85,.83,.81])
 let yaw=still?0:-.84,pitch=j===1?.31:.08,target=still?0:-.22,frame,drag,im,ready=false,disposed=false
 let origin=yaw,transition=performance.now(),duration=1250,close=false,zoom=1,previous=0
 const ease=x=>x*x*x*(10+x*(-15+6*x))
 function move(to,ms=1050){origin=yaw;target=to;transition=performance.now();duration=ms;refresh()}
 function draw(t){
 cancelAnimationFrame(frame)
 if(!ready||disposed||!c.clientWidth||!c.clientHeight||g.isContextLost())return
 let w=Math.round(c.clientWidth*Math.min(2.5,devicePixelRatio+1)),h=Math.round(c.clientHeight*w/c.clientWidth),r=w/h
 if(c.width!==w||c.height!==h){c.width=w;c.height=h;g.viewport(0,0,w,h)}
 const u=still?1:Math.min(1,Math.max(0,(t-transition)/duration)),dt=Math.min(60,t-previous);previous=t
 yaw=origin+(target-origin)*ease(u)
 const desired=close?1.12:1
 zoom+=(desired-zoom)*(still?1:1-Math.exp(-dt/140))
 const float=walking&&!still&&!drag?Math.sin(t*.00081)*.036:0
 const angle=yaw+float
 const tilt=pitch+float*.39,roll=float*.36
 const box=bounds(tilt,angle,roll,r)
 // Limit magnification at edge-on angles, while keeping the entire silhouette in view.
 const s=Math.min(box.fit,[.85,.93,1,1.02][j])*.84*zoom
 g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT)
 g.uniform3f(loc('angles'),tilt,angle,roll)
 g.uniform3f(loc('center'),-box.x*s,-box.y*s,0)
 g.uniform1f(loc('ratio'),r);g.uniform1f(loc('scale'),s);g.uniform1f(loc('clock'),still?0:t/1850)
 g.drawElements(g.TRIANGLES,idx.length,g.UNSIGNED_INT,0)
 if(u<1||Math.abs(zoom-desired)>.001||walking&&!still&&!document.hidden)frame=requestAnimationFrame(draw)
 }
 const refresh=()=>draw(performance.now()),obs=new ResizeObserver(refresh);obs.observe(c)
 c.onpointerdown=e=>{halt();origin=target=yaw;drag=[e.clientX,e.clientY,yaw,pitch];c.setPointerCapture(e.pointerId)}
 c.onpointermove=e=>{if(drag){origin=target=yaw=drag[2]+(e.clientX-drag[0])*5/c.clientWidth;pitch=Math.max(-.55,Math.min(.75,drag[3]+(e.clientY-drag[1])*1.8/c.clientHeight));refresh()}}
 c.onlostpointercapture=()=>drag=null
 c.onkeydown=e=>{
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return
  e.preventDefault();halt()
  if(e.key==='ArrowLeft'||e.key==='ArrowRight')move(target+(e.key==='ArrowRight'?1:-1)*.25,220)
  else{pitch=Math.max(-.55,Math.min(.75,pitch+(e.key==='ArrowDown'?.1:-.1)));refresh()}
 }
 return {snapshot(){
  draw(performance.now())
  const copy=document.createElement('canvas');copy.width=c.width;copy.height=c.height
  copy.getContext('2d').drawImage(c,0,0);return copy
 },show(i){const img=im=new Image();img.onload=()=>{if(disposed||img!==im)return
 g.bindTexture(T,tex);g.texImage2D(T,0,g.RGBA,g.RGBA,g.UNSIGNED_BYTE,img);g.generateMipmap(T);ready=true
 if(walking&&!still)move([-.19,.13,-.12,.18,-.07][i],1800);else refresh()};img.src=SCREEN(j,i)},
 zoom(){close=!close;move(close?0:-.19,650);return close},
 reset(){pitch=j===1?.18:0;move(0,720)},
 dispose(){disposed=true;obs.disconnect();cancelAnimationFrame(frame);buffers.forEach(b=>g.deleteBuffer(b));g.deleteProgram(prog);g.deleteTexture(tex)}}
}
function expand(i) {
  halt(); screenAt((i + 5) % 5)
  const img = detail.querySelector("img")
  img.src = SCREEN(device, appTab); img.alt = "Kairos on " + devices[device] + ": the " + views[device][appTab] + " screen (sample data)"; detail.querySelector("span").textContent = views[device][appTab]
  if (!detail.open) detail.showModal()
}
function bindDetail() { if (detail) detail.onkeydown = e => { if (e.key === "ArrowLeft") expand(appTab - 1); if (e.key === "ArrowRight") expand(appTab + 1) } }
function halt() { clearInterval(walkTimer); walking = false; const b = $("[data-do=walk]"); if (b) b.textContent = "Play tour" }
function walk() {
  if (walking) { halt(); return }
  walking = true; $("[data-do=walk]").textContent = "Pause tour"
  screenAt(appTab); walkTimer = setInterval(() => screenAt((appTab + 1) % 5), 4700)
}
function screenAt(i) {
  const label = ($("[data-do=zoom]") || {}).textContent || "Close-up"; appTab = i; scene && scene.show(i)
  $("#views").innerHTML = chips(views[device], i, "view") + (scene && scene.zoom ? '<button type="button" class="ghost" data-do="zoom">' + label + "</button>" : "") + '<button type="button" class="ghost" data-do="expand">Expand screen ↗</button>'
}
let modelId = 0
async function model() {
  halt(); scene && scene.dispose(); scene = null
  const j = device, c = $("#unit"), mine = ++modelId
  c.onwebglcontextlost = null; c.onkeydown = null; c.onpointerdown = null; c.onpointermove = null; c.width = c.width
  $("#picker").innerHTML = chips(devices, j, "device", devices.map((d, i) => d + (soon[i] ? " · soon" : "")))
  $("#views").innerHTML = ""; c.hidden = false; stage.querySelectorAll(".flatScreen").forEach(x => x.remove())
  const flat = $("[data-do=flat]"); flat.hidden = false
  $("#status").textContent = soon[j] ? devices[j] + " is coming soon. This is a preview of the responsive web layout, not a store app." : devices[j] === "Mac" ? "Kairos for Mac runs on Apple Silicon." : "Kairos for Windows 10 and 11."
  function fallback() {
    if (mine !== modelId || !stage.isConnected || device !== j || stage.querySelector(".flatScreen")) return
    scene && scene.dispose(); c.hidden = flat.hidden = true
    const img = new Image(); img.className = "flatScreen"; stage.prepend(img)
    scene = { show(i) { img.src = SCREEN(j, i); img.alt = "Kairos on " + devices[j] + ": the " + views[j][i] + " screen (sample data)" }, dispose() { img.remove() } }
    screenAt(0)
  }
  async function start() {
    if (mine !== modelId || !stage.isConnected || device !== j) return
    try {
      const g = c.getContext("webgl2", { alpha: true, antialias: true }); if (!g || g.isContextLost()) return fallback()
      if (!hardware[j]) { const r = await fetch(BASE + "dev/" + keys[j] + ".glb"); if (!r.ok) throw Error("model " + r.status); hardware[j] = new Uint8Array(await r.arrayBuffer()) }
      if (mine !== modelId || device !== j) return
      scene && scene.dispose(); scene = rig(c, g, j); c.onwebglcontextlost = event => { event.preventDefault(); fallback() }; screenAt(0); if (!still) walk()
    } catch (e) { console.warn(e); fallback() }
  }
  start()
}

// ---- Page lifecycle: mount what the page in view needs, unmount it before a swap --------------------
function mount(swapped) {
  main = $("main"); sections = $$("main section"); active = -1
  chapter = page === "business" ? 1 : page === "devices" ? 2 : 0
  intro = $("#intro"); film = $("#filmv"); sound = $("#sound"); detail = $("#detail"); stage = $("#stage")
  hand = 0
  bindDownloads(); setupReels(); buildSteps(); $$("[id^=demo]").forEach((h, i) => demo(i))
  bindFilm(); bindDetail()
  if (page === "devices") { if (tall.matches && device === 0) device = 2; model() }
  if (swapped && window.kairosContactInit) window.kairosContactInit()
}
function unmount() {
  halt(); modelId++
  if (scene) { scene.dispose(); scene = null }
  const unit = $("#unit")
  if (unit) { try { const g = unit.getContext("webgl2"), x = g && g.getExtension("WEBGL_lose_context"); if (x) x.loseContext() } catch (e) {} }
  if (window.kairosContactDestroy) window.kairosContactDestroy()
  $$("main video").forEach(v => v.pause())
  if (detail && detail.open) detail.close()
  passage = null
}

// ---- Navigation between Personal, Business and Devices: swap in place, fly the backdrop --------------
// Every page stays a real URL with server-rendered HTML. Same-origin clicks between the three are
// fetched, swapped in with history.pushState and flown; anything unexpected is a normal page load.
const ROUTES = { personal: ROOT, business: ROOT + "business/", devices: ROOT + "devices/" }
const routeOf = u => Object.keys(ROUTES).find(k => ROUTES[k] === u.origin + u.pathname)
const pages = new Map(), scrollAt = new Map()
let navId = 0
function fetchPage(href) {
  if (!pages.has(href)) {
    pages.set(href, fetch(href, { credentials: "same-origin" }).then(r => {
      if (!r.ok || !/html/.test(r.headers.get("content-type") || "")) throw Error("page " + r.status)
      return r.text()
    }).then(t => new DOMParser().parseFromString(t, "text/html")).catch(e => { pages.delete(href); throw e }))
  }
  return pages.get(href)
}
// Icons are written relative to their own page; resolve them against the page being shown so they never
// 404 under the new URL.
function headIcons(doc, url) {
  const mine = $$('head link[rel~="icon"]'), theirs = [...doc.head.querySelectorAll('link[rel~="icon"]')]
  mine.forEach((el, i) => { if (theirs[i]) el.setAttribute("href", new URL(theirs[i].getAttribute("href"), url).href) })
}
function updateHead(doc, url) {
  document.title = doc.title
  const set = (sel, attr, val) => { const el = document.head.querySelector(sel); if (el && val != null) el.setAttribute(attr, val) }
  const from = (sel, attr) => { const el = doc.head.querySelector(sel); return el ? el.getAttribute(attr) : null }
  set('link[rel="canonical"]', "href", from('link[rel="canonical"]', "href"))
  set('meta[name="description"]', "content", from('meta[name="description"]', "content"))
  for (const el of $$('head meta[property^="og:"], head meta[name^="twitter:"]')) {
    const key = el.hasAttribute("property") ? '[property="' + el.getAttribute("property") + '"]' : '[name="' + el.getAttribute("name") + '"]'
    const v = from("meta" + key, "content"); if (v != null) el.setAttribute("content", v)
  }
  $$('head script[type="application/ld+json"]').forEach(x => x.remove())
  doc.head.querySelectorAll('script[type="application/ld+json"]').forEach(x => { const n = document.createElement("script"); n.type = x.type; n.textContent = x.textContent; document.head.append(n) })
}
function swapChrome(doc) {
  const take = n => document.importNode(n, true)
  $("header").replaceWith(take(doc.querySelector("header")))
  main.replaceWith(take(doc.querySelector("main")))
  $$("body > dialog").forEach(d => d.remove())
  const footer = $("footer.legal")
  footer.before(...[...doc.querySelectorAll("body > dialog")].map(take))
  footer.replaceWith(take(doc.querySelector("footer.legal")))
}
function swapTo(doc, url, target, pop) {
  const hash = url.hash.slice(1)
  scrollAt.set(curKey, scrollY)
  takeOff(target, !hash)
  unmount()
  headIcons(doc, url)
  if (!pop) history.pushState(null, "", url.href)
  page = target; document.body.dataset.page = target; curKey = url.origin + url.pathname
  swapChrome(doc); updateHead(doc, url); mount(true)
  const anchor = hash && document.getElementById(hash)
  if (anchor) anchor.scrollIntoView({ behavior: "instant" })
  else scrollTo({ top: pop ? scrollAt.get(curKey) || 0 : 0, behavior: "instant" })
  update(); arrive(); dirty = true
  const h1 = $("main h1"); if (h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }) }
}
async function goPage(url, pop) {
  const id = ++navId, target = routeOf(url)
  let doc
  try { doc = await fetchPage(url.origin + url.pathname) } catch (e) { return pop ? location.reload() : location.assign(url.href) }
  if (id !== navId) return
  if (!doc.body || doc.body.dataset.page !== target || !doc.querySelector("main") || !doc.querySelector("header") || !doc.querySelector("footer.legal")) return pop ? location.reload() : location.assign(url.href)
  try { swapTo(doc, url, target, pop) } catch (e) { console.warn(e); location.reload() }
}
let curKey = location.origin + location.pathname
document.addEventListener("click", e => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const a = e.target.closest && e.target.closest("a[href]")
  if (!a || a.target || a.hasAttribute("download") || still) return
  const url = new URL(a.href, location.href), target = routeOf(url)
  if (url.origin !== location.origin || !target) return
  if (target === page) { if (url.hash) return; e.preventDefault(); scrollTo({ top: 0, behavior: "smooth" }); return }
  e.preventDefault(); goPage(url, false)
})
// Warm the next page as soon as a link is pointed at, so the flight starts without waiting.
function warm(e) {
  const a = e.target.closest && e.target.closest("a[href]"); if (!a || still) return
  const url = new URL(a.href, location.href), target = routeOf(url)
  if (url.origin === location.origin && target && target !== page) fetchPage(url.origin + url.pathname).catch(() => {})
}
document.addEventListener("pointerover", warm); document.addEventListener("focusin", warm)
addEventListener("popstate", () => {
  const url = new URL(location.href), target = routeOf(url)
  if (!target) return
  if (target === page) { curKey = url.origin + url.pathname; return }
  if (still) return location.reload()
  goPage(url, true)
})

// ---- Boot -----------------------------------------------------------------------------------
$("#motion").onclick = () => { still = !still; motion() }
addEventListener("pointermove", e => { px = e.clientX / innerWidth - .5; py = e.clientY / innerHeight - .5 })
addEventListener("resize", update); addEventListener("scroll", () => { scrollAt.set(curKey, scrollY); update() }, { passive: true })
document.addEventListener("visibilitychange", () => { backdrop(); autoplay() })
history.scrollRestoration = "auto"
try { init() } catch (e) { console.warn(e); canvas.hidden = true }
mount(false)
motion()
reduced.onchange = e => { still = e.matches; if (still) leave(); motion() }
// The film plays once, on the home page, and never on a deep link such as /#download.
if (intro && page === "personal" && !location.hash && !still && !seen()) launch()
