"""The app's scrollbar for pages the server builds for a frame (a make, a design board, a shared page), where the app's
stylesheets do not reach. The same rules as static/js/frameScrollbars.js (scripts/test_kairos_theme.py keeps them alike);
put them first in a page's styles, so a page's own scrollbar still wins."""

FRAME_SCROLLBARS = (
    '*::-webkit-scrollbar{width:12px;height:12px}'
    '*::-webkit-scrollbar-track,*::-webkit-scrollbar-corner{background:transparent}'
    '*::-webkit-scrollbar-button{display:none;width:0;height:0}'
    '*::-webkit-scrollbar-thumb{min-height:40px;border-radius:999px;border:4px solid transparent;background-clip:padding-box;background-color:color-mix(in srgb,currentColor 18%,transparent)}'
    '*:hover::-webkit-scrollbar-thumb{background-color:color-mix(in srgb,currentColor 30%,transparent)}'
    '*::-webkit-scrollbar-thumb:hover,*::-webkit-scrollbar-thumb:active{border-width:3px;background-color:var(--k-accent,color-mix(in srgb,currentColor 55%,transparent))}'
)
