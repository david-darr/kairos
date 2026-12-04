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
// Only `--top-blur` and one class are written, at most once a frame. Nothing animates; with reduced transparency the blur goes and
// the fade stays. No imports.
export function mountTopBlur({ scroller, host = scroller?.parentElement, layerHost = host, edge = false, range = 64 } = {}) {
  if (!scroller || !host || !layerHost) return { sync() {}, dispose() {} };
  const layer = document.createElement('div');
  layer.className = edge ? 'top-blur-layer is-edge' : 'top-blur-layer';
  layer.setAttribute('aria-hidden', 'true');
  layerHost.append(layer);
  scroller.classList.add('top-blur-scroll');
  let frame = 0, shown = -1, disposed = false;
  const paint = () => {
    frame = 0;
    if (disposed) return;
    const amount = Math.round(Math.min(1, Math.max(0, scroller.scrollTop / range)) * 20) / 20;
    if (amount === shown) return;
    shown = amount;
    host.style.setProperty('--top-blur', String(amount));
    host.classList.toggle('has-top-blur', amount > 0);
  };
  const onScroll = () => { if (!frame) frame = requestAnimationFrame(paint); };
  scroller.addEventListener('scroll', onScroll, { passive: true });
  return {
    layer,
    sync: paint,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', onScroll);
      scroller.classList.remove('top-blur-scroll');
      host.classList.remove('has-top-blur'); host.style.removeProperty('--top-blur');
      layer.remove();
    },
  };
}
