// A sample tab that opts out with "style": "own": the shared layer must not touch it, only the tab's own CSS applies.
export async function render(container) {
  container.innerHTML = `
    <div class="own-view"><header class="view-header"><div><h2>Own-style sample</h2><p class="meta">The shared tab layer is off for this tab.</p></div></header>
    <section class="card own-card"><h3>Own card</h3><p class="meta">Drawn only by this tab's CSS.</p><button class="btn primary">Own button</button></section></div>`;
}
