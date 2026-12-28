// The top blur of a chat, as one piece (2026-12-04; David: "every chat needs the top blur"). Messages run to the top of their pane and
// dissolve there: a blur that starts at nothing at the header's lower edge and grows toward the top, like the material under an iOS
// navigation bar. Chats (views/chat.js), a bot's conversation and Kip's (botsTranscript.js) all mount this one; the look is
// static/css/top-blur.css and nothing else styles it.
//
//   const blur = mountTopBlur({ scroller, host, layerHost, edge });
//   blur.sync();      // read the scroll position again (after the content was replaced)
//   blur.dispose();
//
//   scroller    the element that scrolls. It gets the class `top-blur-scroll` (its mask is the fade).
//   host        an ancestor of the scroller and of the layer. It carries `--top-blur` (0 to 1, growing over the first `range` px scrolled)
//               and the class `has-top-blur` while that is above 0. Default: the scroller's parent.
//   layerHost   where the one blur layer (`.top-blur-layer`, aria-hidden, takes no pointer) is appended. With a header that floats over
//               the transcript, pass the header: the layer fills it and reaches 40 px below it, under the header's own content. The
//               header must be positioned with a z-index, and the host's CSS sets `--top-blur-h` to the header's height.
//   edge        true when there is no floating header: the layer sits on the top edge of layerHost (default: the host, which must be
//               positioned) and the fade is a short one at that edge.
//   range       px of scrolling over which the effect arrives (64).
//
// Only `--top-blur` and one class are written, at most once a frame. `--top-blur` is registered as not inherited
// (top-blur.css) and written on each element that reads it (host, layerHost, scroller, layer): inherited, a write on
// the host made the browser work out every style in the chat again, 340 to 450 elements, as a chat opened (2026-12-11). Nothing animates; with reduced transparency the blur goes and
// the fade stays. No imports.
export function mountTopBlur({ scroller, host = scroller?.parentElement, layerHost = host, edge = false, range = 64 } = {}) {
  if (!scroller || !host || !layerHost) return { sync() {}, amount: () => 0, expect() {}, dispose() {} };
  const layer = document.createElement('div');
  layer.className = edge ? 'top-blur-layer is-edge' : 'top-blur-layer';
  layer.setAttribute('aria-hidden', 'true');
  layerHost.append(layer);
  scroller.classList.add('top-blur-scroll');
  const readers = [...new Set([host, layerHost, scroller, layer])];
  // Unset, --top-blur reads as 0 everywhere (top-blur.css), so a page at its top writes nothing: writing 0 on the host
  // made the browser work out every style in the chat again in the middle of a tab opening (2026-12-11, round 5).
  let frame = 0, shown = host.style.getPropertyValue('--top-blur') === '' ? 0 : -1, disposed = false;
  const paint = () => {
    frame = 0;
    if (disposed) return;
    put(Math.round(Math.min(1, Math.max(0, scroller.scrollTop / range)) * 20) / 20);
  };
  const put = amount => {
    if (amount === shown) return;
    shown = amount;
    for (const node of readers) node.style.setProperty('--top-blur', String(amount));
    host.classList.toggle('has-top-blur', amount > 0);
  };
  // The scroll position is read in the task after the frame is drawn, when it costs nothing (round 5): read in the frame,
  // it made the browser lay a chat out again on every scroll as it opened. The blur follows one frame later.
  const onScroll = () => { if (!frame) frame = requestAnimationFrame(() => setTimeout(paint, 0)); };
  scroller.addEventListener('scroll', onScroll, { passive: true });
  return {
    layer,
    sync: paint,
    amount: () => Math.max(0, shown),
    // What it will be once the page stands (as it was here before): said with the rest of the page, it costs no styling of its own. `sync` puts it right.
    expect: put,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', onScroll);
      scroller.classList.remove('top-blur-scroll');
      host.classList.remove('has-top-blur');
      for (const node of readers) node.style.removeProperty('--top-blur');
      layer.remove();
    },
  };
}
