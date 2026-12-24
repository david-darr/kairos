const { contextBridge, ipcRenderer } = require("electron");

// The floating call's only reach into the main process (electron/call-float.js). The page has no call of its own: it
// shows the state the app's window publishes and asks that window to act; main checks every message again.
const ASKS = ["toggleMic", "toggleVoice", "send", "hangup", "back", "mics", "chooseMic", "speakers", "chooseSpeaker", "volume", "setVolume"];
const on = (channel, handler) => { const wrapped = (_event, value) => handler(value); ipcRenderer.on(channel, wrapped); return () => ipcRenderer.removeListener(channel, wrapped); };
contextBridge.exposeInMainWorld("callFloatWindow", {
  // The row's measured size goes up; the call's state, which way things open and whether the app is minimised come back.
  hello: (size) => ipcRenderer.invoke("call-float:hello", { width: Number(size?.width), height: Number(size?.height) }),
  onState: (handler) => on("call-float:state", handler),
  onSides: (handler) => on("call-float:sides", handler),
  onConfig: (handler) => on("call-float:config", handler),
  onBubble: (handler) => on("call-float:bubble", handler),
  // Whether the pointer is over a piece: the window takes clicks only then.
  setPieces: (value) => ipcRenderer.send("call-float:pieces", value),
  // The keyboard, only while the typing piece is open.
  setFocus: (value) => ipcRenderer.send("call-float:focus", !!value),
  drag: (dx, dy) => ipcRenderer.send("call-float:drag", Number(dx), Number(dy)),
  drop: () => ipcRenderer.send("call-float:drop"),
  ask: (name, value) => (ASKS.includes(name) ? ipcRenderer.invoke("call-float:ask", name, value) : Promise.resolve(null)),
});
