// A sample tab WITH its own plain CSS (no !important): its card, button and heading rules must win over the shared layer.
export async function render(container) {
  container.innerHTML = `
    <div class="sty-view"><header class="view-header"><div><h2>Styled sample</h2><p class="meta">Its own stylesheet, written without !important.</p></div></header>
    <section class="card sty-card"><h3>Own card</h3><p class="meta">Square corners and an accent edge are this tab's own choice.</p>
      <input class="sty-input" placeholder="Own field"><div><button class="btn primary sty-go">Own primary</button> <button class="btn">Shared plain</button></div></section></div>`;
}
