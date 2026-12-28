// Runs in the small page of Kairos's own that a connected app's page stands in (static/js/appFrame.js `mountAppFrame`). What Kairos
// says to the app's page is said from here, so that it comes from that page's own parent, as the public extension asks.
window.tell = message => { document.querySelector('iframe')?.contentWindow?.postMessage(message, '*'); };
