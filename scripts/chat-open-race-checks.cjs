// Switching chats while one is still loading (2026-12-03). openSession (static/js/views/chat.js) waits for the chat's
// record, then the model choices, then the chat list; a switch to another chat, a tab change or a rebuilt Chat view in
// any of those waits must leave no renderer error, and the chat on screen must be the newest one asked for (its title,
// its messages and its project), never a late answer for the one left behind. Run alone: --chat-open-race-only.
const assert = require('node:assert/strict');

module.exports = async function checkChatOpenRace({ js, waitFor, delay, navigate, demoState, errors }) {
  const start = errors.length;
  const SLOW = 400;
  const open = id => js(`import('/static/js/views/chat.js').then(m => { m.openSessionById(${JSON.stringify(id)}); return true; })`);
  const state = () => js(`({ id: document.querySelector('#chat-messages')?.dataset.sessionId, title: document.querySelector('.chat-title')?.textContent,
    project: document.querySelector('#chat-main')?.dataset.projectId, messages: document.querySelectorAll('#chat-messages .msg').length })`);
  // What each chat looks like opened on its own, with no race: the reference for every case below.
  await navigate('chat', { sessionId: 's2' });
  const expected = {};
  for (const id of ['s1', 's2', 's3']) {
    await open(id);
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${JSON.stringify(id)} && !!document.querySelector('#chat-messages .msg')`);
    await delay(300);
    expected[id] = await state();
  }
  // The newest chat is on screen, and every slow answer (record, model choices, chat list) has landed after it.
  const onScreen = async (id, where) => {
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${JSON.stringify(id)} && document.querySelector('.chat-title')?.textContent === ${JSON.stringify(expected[id].title)}`);
    await delay(SLOW * 4);
    assert.deepEqual(await state(), expected[id], `the newest chat stays on screen, as it looks opened on its own (${where})`);
    assert.deepEqual(errors.slice(start), [], `no renderer error (${where})`);
  };
  demoState.sessionOpenDelay = SLOW;
  try {
    // While the first chat's record is loading.
    await open('s1'); await delay(50); await open('s3');
    await onScreen('s3', 'switched while the record loads');
    // After the record, while the model choices load.
    await open('s1'); await delay(SLOW + 150); await open('s2');
    await onScreen('s2', 'switched while the model choices load');
    // Leaving Chat while a chat loads, then coming back.
    await open('s1'); await delay(50); await navigate('home'); await delay(SLOW * 3);
    await navigate('chat', { sessionId: 's3' });
    await onScreen('s3', 'left Chat mid-load');
    // The Chat view rebuilt mid-load: the first load's message list is no longer in the page.
    await open('s1'); await delay(50); await navigate('chat', { sessionId: 's2' });
    await onScreen('s2', 'Chat view rebuilt mid-load');
  } finally {
    delete demoState.sessionOpenDelay;
  }
  console.log('PASS: switching chats mid-load (record, model choices, leaving Chat, a rebuilt view): no renderer error, the newest chat and its project on screen.');
};
