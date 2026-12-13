// A sample tab with NO CSS of its own: it should get the full iPhone look from the shared layer.
export async function render(container) {
  container.innerHTML = `
    <header class="view-header"><div><h2>Plain sample</h2><p class="meta">No stylesheet. Everything here comes from the shared tab layer.</p></div></header>
    <section class="card"><h3>A card</h3><p class="meta">Text in a card, a field and two buttons.</p>
      <input placeholder="A field"><select><option>One</option><option>Two</option></select>
      <div><button class="btn primary">Primary</button> <button class="btn">Plain</button></div></section>
    <section class="sample-panel"><h3>A panel</h3><table><thead><tr><th>Name</th><th>State</th></tr></thead><tbody><tr><td>First</td><td>Ready</td></tr><tr><td>Second</td><td>Waiting</td></tr></tbody></table></section>
    <div class="empty-state">Nothing else here.</div>`;
}
