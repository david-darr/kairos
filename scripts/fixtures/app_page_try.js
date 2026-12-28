// The plain test page of scripts/app_page_try.py: the record as it is, its files, and the app's page through appFrame.js.
import { mountAppFrame, callThroughKairos } from '/static/js/appFrame.js';

const at = id => document.getElementById(id);
const { session, record } = await (await fetch('/try')).json();
const base = `/api/app-results/${session}/${record.id}`;
at('record').textContent = JSON.stringify(record, null, 1).slice(0, 3000);
for (const file of record.media) {
  const address = `/api/chat/artifacts/content?session_id=${session}&url=${encodeURIComponent(file.url)}`;
  const node = document.createElement({ image: 'img', video: 'video', audio: 'audio' }[file.kind] || 'a');
  if (node.tagName === 'A') { node.href = address; node.textContent = file.name; } else { node.src = address; node.controls = true; }
  at('files').append(node);
}

// A press in Kairos's own page, never in the app's.
function press(words, choices) {
  return new Promise(done => {
    const box = at('ask');
    box.hidden = false;
    box.textContent = words + ' ';
    for (const [id, label] of choices) {
      const button = document.createElement('button');
      button.textContent = label;
      button.id = `choice-${id}`;
      button.onclick = () => { box.hidden = true; done(id); };
      box.append(button);
    }
  });
}

const opening = await (await fetch(`${base}/view`)).json();
window.tried = mountAppFrame(at('page'), opening, {
  title: record.app.name, theme: 'light',
  onSize: ({ height }) => { window.tried.frame.style.height = `${height}px`; },
  onLink: async url => (await press(`Open ${url}?`, [['yes', 'Open'], ['no', 'Not now']])) === 'yes',
  onGone: () => { at('log').textContent = 'The page went somewhere else and was taken down.'; },
  onEscape: () => { at('log').textContent = 'Escape'; },
  onPulse: () => { at('log').textContent = 'It runs'; },
  onMoved: () => { at('log').textContent = 'Kairos moved it'; },
  callTool: (name, args, { press: number }) => callThroughKairos(session, record.id, name, args, {
    press: number,
    onPermission: async request => {
      if (!request) { at('ask').hidden = true; return; }
      const choice = await press(`${request.title}. ${request.description}`, request.choices.map(one => [one.id, one.label]));
      await fetch(`/api/permissions/${request.id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choice }) });
    },
  }),
});
