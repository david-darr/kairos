// The preload of an app a chat made (a "make"), in its own <webview> (Makes unit B fix pass 2, review N1, 2026-11-30).
//
// electron/makesFrameGuard.js forces this file on every make guest, with sandbox and contextIsolation on, Node off, and
// nodeIntegrationInSubFrames on ONLY so that this file also runs in every frame the app creates (srcdoc, about:blank,
// data: and blob: documents, nested frames): no Node reaches any of them, and the page's own world never sees anything
// here but the two narrow things below.
//
//  1. In every frame, before the page's own code runs, WebRTC is removed from the page's world. The make's session
//     already sends every connection that is not its own page into a dead proxy and gives WebRTC no UDP, so a peer
//     connection could reach nothing; removing it also stops the DNS lookup of a TURN or STUN host name, which would
//     otherwise carry data out in the name itself.
//  2. In the make's own page only, the host bridge: window.__kairosHost.post(message) hands a bridge message to the pane
//     (ipcRenderer.sendToHost: the embedding page alone hears it, never the main process), and the pane's replies and
//     theme arrive as ordinary window messages. static/js/makesBridge.js's shim uses it in place of parent.postMessage.
//     A window that records the app for a film (electron/screenRecorder.js) has no pane: only there, by the argument that
//     window is made with, a message goes to that one window's own channel, which answers about storage and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

const WEBRTC = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceCandidate', 'RTCSessionDescription',
  'RTCRtpSender', 'RTCRtpReceiver', 'RTCRtpTransceiver', 'RTCDtlsTransport', 'RTCIceTransport', 'RTCSctpTransport',
  'RTCCertificate', 'RTCDTMFSender', 'RTCEncodedAudioFrame', 'RTCEncodedVideoFrame', 'RTCRtpScriptTransform'];

contextBridge.executeInMainWorld({
  func: (names) => {
    for (const name of names) {
      try { Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false, enumerable: false }); } catch { /* already gone */ }
    }
  },
  args: [WEBRTC],
});

if (process.isMainFrame) {
  const post = process.argv.includes('--kairos-recorded') ? 'send' : 'sendToHost';
  contextBridge.exposeInMainWorld('__kairosHost', {
    post: (message) => { try { ipcRenderer[post]('makes', message); } catch { /* not cloneable: dropped */ } },
  });
  ipcRenderer.on('makes', (_event, message) => window.postMessage(message, '*'));
}
