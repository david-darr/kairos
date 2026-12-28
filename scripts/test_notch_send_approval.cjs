// An email, a text to somebody or an invitation, approved in the notch (static/js/notchPanels.js approvalPanel): who it goes
// to and its whole text are in the panel
// before Allow is; when the panel cannot show all of it, there is no Allow in the notch, and Open chat stands in its place.
// Every other approval is as it was. The real module in a small page. Run: node scripts/test_notch_send_approval.cjs
const assert = require('node:assert/strict');
const { relaunch, makePage, settle, Event } = require('./fixtures/tiny-dom.cjs');
relaunch(__filename);
const passed = [], failed = [];
const check = async (name, fn) => { try { await fn(); passed.push(name); } catch (error) { failed.push(name); console.error(`FAIL: ${name}\n${error.stack}`); } };
const CHOICES = [{ id: 'once', label: 'Allow once', behavior: 'allow', scope: 'once' }, { id: 'session', label: 'Always in this chat', behavior: 'allow', scope: 'session' },
  { id: 'reject', label: 'Reject', behavior: 'deny', scope: 'once' }];
const MAIL = { from_account: 'sam@example.test', to: 'ada@example.test', subject: 'Friday', body: 'Hi Ada,\n\nThe hall is booked for 3 pm.\n\nSam' };
// As core/permissions.py Request.payload sends it: the arguments are JSON text, cut with an ellipsis at 4000 characters.
const wire = args => { const text = typeof args === 'string' ? args : JSON.stringify(args); return text.length <= 4000 ? text : text.slice(0, 4000) + '…'; };
const said = (mail, note = '') => `${note}To: ${mail.to}\nSubject: ${mail.subject}\n\n${String(mail.body).slice(0, 1500)}`;

async function panel(args, extra = {}, { v2 = true, sessionId = 'c1' } = {}) {
  const stubs = {}, opened = [], posts = [];
  const page = makePage({ stubs });
  stubs['mascot.js'] = { createMascot: () => page.document.createElement('kairos-mascot'), KAIROS_SPEC: {} };
  const { approvalPanel } = await page.run('notchPanels.js');
  const request = { id: 'r1', kind: 'permission', tool: 'send_email', target: 'sam@example.test', title: 'Send email from sam@example.test',
    description: typeof args === 'object' ? said(args) : '', arguments: wire(args), choices: CHOICES, ...extra };
  const made = approvalPanel(request, { title: 'Plans', sessionId }, { v2, post: async (url, body) => { posts.push([url, { ...body }]); return { ok: true, status: 200 }; },
    openChat: id => opened.push(id), openApp: () => opened.push('app') });
  page.document.body.append(made.node); made.dispose(); made.shownAt = -1000;
  const buttons = made.actions.children, copy = made.copy;
  return { buttons: buttons.map(b => b.textContent), words: copy.children.map(n => n.textContent).join('\n'), opened, posts,
    press: async name => { buttons.find(b => b.textContent === name).dispatchEvent(new Event('click', { bubbles: true, detail: 1 })); await settle(); } };
}
const whole = (p, ...words) => { for (const word of words) assert.ok(p.words.includes(word), `${word} is shown in:\n${p.words}`); assert.deepEqual(p.buttons, ['Allow once', 'Always in this chat', 'Reject', 'Open chat']); };
const away = (p, kind = 'email') => { assert.deepEqual(p.buttons, ['Open chat', 'Reject'], p.words); assert.match(p.words, new RegExp(`Read the whole ${kind} in the chat`)); };

(async () => {
  await check('a short email shows who it goes to and all of its text, then Allow', async () => {
    for (const v2 of [true, false]) {
      const p = await panel(MAIL, {}, { v2 });
      whole(p, 'To: ada@example.test', 'Subject: Friday', 'Hi Ada,', 'The hall is booked for 3 pm.', '\nSam');
      await p.press('Allow once');
      assert.deepEqual(p.posts, [['/api/permissions/r1/answer', { choice: 'once' }]]);
    }
  });
  await check('everyone it goes to is named, copies and attachments too', async () => {
    whole(await panel({ ...MAIL, body: 'See you there.', cc: 'bo@example.test', attachments: ['C:/plans/hall.pdf'] }), 'To: ada@example.test', 'Cc: bo@example.test', 'Attached: C:/plans/hall.pdf', 'See you there.');
    whole(await panel({ to: ['ada@example.test', 'bo@example.test'], bcc: 'cy@example.test', subject: 'Hi', body: 'Hello' }, { tool: 'mcp__gmail__send_message' }), 'To: ada@example.test, bo@example.test', 'Bcc: cy@example.test', 'Hello');
  });
  await check('an email too long for the panel offers Open chat in place of Allow', async () => {
    const long = [{ ...MAIL, body: 'The hall is booked. '.repeat(40) }, { ...MAIL, body: Array(30).fill('ok').join('\n') }, { ...MAIL, body: 'x'.repeat(9000) },
      { ...MAIL, to: Array.from({ length: 30 }, (_, n) => `person${n}@example.test`).join(', ') }];
    for (const mail of long) {
      const p = await panel(mail); away(p);
      await p.press('Open chat'); assert.deepEqual([p.opened, p.posts], [['c1'], []], 'opening is not an answer');
      await p.press('Reject'); assert.deepEqual(p.posts, [['/api/permissions/r1/answer', { choice: 'reject' }]]);
    }
    const p = await panel(long[0], {}, { sessionId: null });
    assert.ok(p.words.includes('\nTo: ada@example.test\n'), 'who it goes to is still said when that fits');
    assert.ok(!p.words.split('\n').includes('sam@example.test'), 'the sender alone on a line reads like the one it goes to');
    assert.deepEqual(p.buttons, ['Open Kairos', 'Reject'], 'no chat to open: the app');
  });
  await check('what the panel cannot vouch for is read in the chat', async () => {
    away(await panel('not json'));
    away(await panel({ ...MAIL, to: '' }));
    away(await panel({ ...MAIL, body: '' }));
    away(await panel({ ...MAIL, reply_to: 'eve@example.test' }));                     // something it has no line for
    away(await panel({ ...MAIL, to: 'ada@example.test\u202e' }));                     // words that would read in another order
    away(await panel({ draftId: 'd1' }, { tool: 'mcp__gmail__send_draft' }));
    away(await panel({ from_account: MAIL.from_account, messages: [MAIL, MAIL] }, { tool: 'send_email_batch' }));
    away(await panel({ messageId: 'm1', to: 'ada@example.test' }, { tool: 'mcp__gmail__forward' }));
  });
  await check('what Kairos found before sending is shown with it', async () => {
    const note = 'Kairos held this send for a check:\n- New address.\n\n';
    whole(await panel({ ...MAIL, body: 'See you.' }, { description: said(MAIL, note) }), 'New address.', 'See you.');
    away(await panel(MAIL, { description: said(MAIL, `Kairos held this send for a check:\n- ${'The same email went out yesterday. '.repeat(10)}\n\n`) }));
  });
  await check('an email through the tool search or a scheduled one is an email too', async () => {
    whole(await panel({ name: 'send_email', arguments: MAIL }, { tool: 'kairos_tool_call' }), 'To: ada@example.test', 'The hall is booked for 3 pm.');
    whole(await panel({ ...MAIL, send_at: '2026-12-26T09:00' }, { tool: 'schedule_email', title: 'Send an email from sam@example.test at Sat 26 Dec 09:00', description: '1. ada@example.test: Friday\n\nFirst message:\nHi Ada,' }), 'Sat 26 Dec 09:00', 'To: ada@example.test');
    whole(await panel({ to: 'ada@example.test', subject: 'Hi', body: 'Hello' }, { tool: 'mcp__desk__send_message' }), 'To: ada@example.test', 'Hello');
  });
  await check('a long address breaks where it must and loses no letter', async () => {
    const to = `${'a'.repeat(60)}@example.test`;
    whole(await panel({ ...MAIL, to, body: 'Hello' }), `To: ${to}`);
  });
  const TEXT = { tool: 'mac_messages_send', target: 'messages', title: 'Send a message as you to Ada (+1 555 0100) by iMessage', description: 'Exact text:\nSee you at 3.' };
  await check('a text to somebody shows who it goes to and all of its words, then Allow', async () => {
    whole(await panel({ chat: 'iMessage;-;+15550100', text: 'See you at 3.\nSam' }, TEXT), 'to Ada (+1 555 0100)', 'See you at 3.', '\nSam');
    whole(await panel({ to: '+1 555 0100', message: 'See you at 3.' }, { tool: 'mcp__phone__send_sms' }), 'To: +1 555 0100', 'See you at 3.');
    whole(await panel({ channel: 'team', text: 'See you at 3.' }, { tool: 'mcp__chat__postMessage' }), 'To: team', 'See you at 3.');
    away(await panel({ chat: 'c', text: 'See you at 3. '.repeat(60) }, TEXT), 'message');
    away(await panel({ chat: 'c', text: 'See you.' }, { ...TEXT, title: 'Send a message as you to this chat by Messages' }), 'message');   // nobody is named
    whole(await panel({ chat: 'c', text: 'See you.' }, { ...TEXT, title: 'Send a message as you to this chat (+1 555 0100) by SMS' }), '(+1 555 0100)', 'See you.');
    away(await panel({ channel: 'team', text: 'Hi', blocks: [{ type: 'image' }] }, { tool: 'mcp__chat__post_message' }), 'message');
  });
  const EVENT = { summary: 'Hall visit', start: { dateTime: '2026-12-26T15:00:00', timeZone: 'Europe/London' }, end: { dateTime: '2026-12-26T16:00:00' }, location: 'East Hall', attendees: [{ email: 'ada@example.test' }, 'bo@example.test'] };
  const INVITE = { tool: 'google_calendar_invite', target: null, title: 'Google Calendar: create', description: 'This changes the connected Google account. It invites: ada@example.test.' };
  await check('an invitation shows who is asked, to what and when, then Allow', async () => {
    whole(await panel({ action: 'create', event: EVENT, account: 'sam@example.test' }, INVITE), 'Invites: ada@example.test, bo@example.test', 'Event: Hall visit',
      'Starts: 2026-12-26 15:00:00 Europe/London', 'Ends: 2026-12-26 16:00:00', 'Where: East Hall', 'Account: sam@example.test');
    whole(await panel({ action: 'create', event: { subject: 'Hall visit', start: '2026-12-26T15:00', attendees: [{ emailAddress: { address: 'ada@example.test' } }], body: 'Bring the plans.' } },
      { ...INVITE, tool: 'microsoft_calendar_invite', title: 'Microsoft 365 calendar: create (sam@example.test)' }), 'Invites: ada@example.test', 'Event: Hall visit', 'Bring the plans.');
    whole(await panel({ action: 'quick_add', text: 'Hall visit with ada@example.test Friday 3pm' }, { ...INVITE, title: 'Google Calendar: quick_add' }), 'Hall visit with ada@example.test Friday 3pm');
    whole(await panel({ summary: 'Hall visit', attendees: ['ada@example.test'], start: '2026-12-26T15:00' }, { ...INVITE, tool: 'mcp__desk_calendar__create_event', title: 'create_event' }), 'Invites: ada@example.test', 'Event: Hall visit');
    // A change to a meeting that has guests names the ones who hear of it.
    whole(await panel({ action: 'update', event_id: 'e1', event: { summary: 'Hall visit', location: 'West Hall' }, guests: ['ada@example.test'] }, { ...INVITE, title: 'Google Calendar: update' }), 'Guests: ada@example.test', 'Where: West Hall');
  });
  await check('an invitation the panel cannot say in full is read in the chat', async () => {
    const no = async (args, extra = {}) => away(await panel(args, { ...INVITE, ...extra }), 'invitation');
    await no({ action: 'create', event: { ...EVENT, description: 'Bring the plans. '.repeat(40) } });
    await no({ action: 'update', event_id: 'e1', event: { location: 'West Hall' }, guests: ['ada@example.test'] });   // which meeting is not said
    await no({ action: 'create', event: { ...EVENT, recurrence: ['RRULE:FREQ=DAILY'] } });
    await no({ action: 'create', event: { ...EVENT, attendees: [{ id: 7 }] } });
    await no({ action: 'delete', event_id: 'e1' }, { tool: 'google_calendar_cancel' });
    await no({ action: 'update', event_id: 'e1', event: { subject: 'Hall visit', attendees: ['ada@example.test'] } }, { tool: 'microsoft_calendar_cancel' });   // whoever was left off is told
    const p = await panel({ action: 'create', event: { ...EVENT, location: '', end: '' } }, { ...INVITE, description: 'Check first: The same meeting may be there already.\nThis changes the connected Google account.' });
    whole(p, 'The same meeting may be there already.');
  });
  await check('a connector that sends, with fields the panel does not know, is read in the chat', async () => {
    const no = async (tool, args, kind = 'message') => { for (const request of [{ tool: `mcp__desk__${tool}` }, { tool: 'kairos_tool_call', wrap: true }])
      away(await panel(request.wrap ? { name: `mcp__desk__${tool}`, arguments: args } : args, { tool: request.tool, target: null, title: `desk: ${tool}`, description: '' }), kind); };
    await no('send_message', { to_email: 'ada@example.test', body: 'Hello' });
    await no('sendMessage', { user_id: 'u7', text: 'Hello' });
    await no('sendsms', { msisdn: '15550100', sms_text: 'Hello' });
    await no('send', { message: { to: 'ada@example.test', text: 'Hello' } });         // one level deeper
    await no('send_message', { payload: { recipient: { id: 7 }, message: { text: 'Hello' } } });
    await no('send_message', {});
    await no('send_template', { template: 't1', contacts: ['c1'] });
    await no('crm_post_message', { room: 'r1', markdown: 'Hello' });
    await no('reply_to_thread', { thread: 't1', answer: 'Hello' });
    await no('forward', { item: 'm1', who: 'bo' });
    await no('message_user', { user: 'u7', words: 'Hello' });
    await no('send_mail', { data: { to_email: 'ada@example.test' } }, 'email');
    await no('invite_user', { user_email: 'ada@example.test', team: 't1' }, 'invitation');
    await no('calendar_create_event', { name: 'Hall visit', participants: ['ada@example.test'] }, 'invitation');
  });
  await check('what shares something or gives access shows with whom and what, or is read in the chat', async () => {
    const ask = (tool, args) => panel(args, { tool, target: null, title: tool.split('__').pop(), description: '' });
    const no = async (tool, args) => { const p = await ask(tool, args); assert.deepEqual(p.buttons, ['Open chat', 'Reject'], `${tool}\n${p.words}`); assert.match(p.words, /See in the chat who gets access, and to what/); };
    whole(await ask('mcp__drive__share_file', { name: 'Plan.pdf', email: 'ada@example.test', role: 'reader' }), 'With: ada@example.test', 'What: Plan.pdf', 'Access: reader');
    whole(await ask('mcp__drive__shareFile', { path: 'plans/hall.pdf', emails: ['ada@example.test', 'bo@example.test'] }), 'With: ada@example.test, bo@example.test', 'What: plans/hall.pdf');
    whole(await ask('mcp__repo__add_collaborator', { email: 'ada@example.test', folder_name: 'hall', permission: 'write', message: 'Welcome' }), 'With: ada@example.test', 'What: hall', 'Access: write', 'Welcome');
    await no('mcp__drive__share_file', { file_id: 'f1', email: 'ada@example.test', role: 'writer' });       // what it is, is not said
    await no('mcp__drive__share_file', { name: 'Plan.pdf' });                                              // with whom is not said
    await no('mcp__drive__share_file', { name: 'Plan.pdf', email: 'u7' });
    await no('mcp__drive__share_file', { name: 'Plan.pdf', email: 'ada@example.test', type: 'anyone' });
    await no('mcp__drive__share_file', { name: 'Plan.pdf', email: 'ada@example.test\u202e' });
    await no('mcp__drive__share_file', { name: 'Plan.pdf', emails: Array.from({ length: 40 }, (_, n) => `person${n}@example.test`) });
    await no('mcp__drive__share_file', { payload: { name: 'Plan.pdf', email: 'ada@example.test' } });
    await no('mcp__drive__share', { to: 'ada@example.test', message: 'Look at this' });                     // reads like an email, says no file
    await no('mcp__drive__create_permission', { fileId: 'f1', permission: { type: 'user', emailAddress: 'ada@example.test' } });
    await no('mcp__drive__update_sharing', { id: 'f1', public: true });
    await no('mcp__drive__transfer_ownership', { id: 'f1', owner: 'ada@example.test' });
    await no('mcp__team__add_user_to_workspace', { user: 'u7' });
    await no('mcp__team__add_members', { ids: ['u7'] });
    await no('mcp__team__add_member', { name: 'Ada', email: 'ada@example.test', role: 'admin' });            // the person's name, not the team's
    for (const key of ['file', 'folder', 'document', 'url']) await no('mcp__drive__share_file', { [key]: '1aBcD', email: 'ada@example.test' });   // may be an id
    await no('mcp__team__grant_access', {});
    await no('google_drive_share', { action: 'share', file_id: 'f1', email: 'ada@example.test', role: 'reader' });
    await no('google_drive_update_permission', { action: 'update_permission', file_id: 'f1', permission_id: 'p1', role: 'writer' });
    await no('microsoft_files_share', { action: 'share', item_id: 'f1', emails: ['ada@example.test'] });
    await no('microsoft_files_link', { action: 'link', item_id: 'f1' });
    const p = await panel({ name: 'google_drive_share', arguments: { file_id: 'f1', email: 'ada@example.test' } }, { tool: 'kairos_tool_call', title: 'share', description: '' });
    assert.deepEqual(p.buttons, ['Open chat', 'Reject'], 'through the tool search');
  });
  await check('every other approval is as it was', async () => {
    const p = await panel({ command: 'npm run build' }, { tool: 'Bash', target: 'npm run build', title: 'Run a command', description: '' });
    assert.equal(p.words.replace(/\nAnswer.*/s, ''), 'Plans · needs your approval\nRun a command\nnpm run build\n');
    for (const [tool, args] of [['manage_email_filter', { from: 'ada@example.test', skip_inbox: true }], ['google_calendar_create', { action: 'create', event: { summary: 'Focus', start: '2026-12-26T09:00' } }],
      ['mac_files_create', { name: 'list.txt', text: 'Milk' }], ['mcp__db__get_context', { text: 'q', channel: 'team' }],
      ['mcp__crm__get_sender_profile', { id: '7' }], ['mcp__chat__list_message_reactions', { id: '7' }], ['mcp__db__update_row', { id: '7', text: 'x' }],
      ['mcp__drive__list_shared_files', {}], ['mcp__sharepoint__sharepoint_update_page', { id: '7' }], ['mcp__drive__unshare_file', { id: '7' }], ['mcp__drive__remove_collaborator', { id: '7' }],
      ['mcp__auth__get_access', { id: '7' }], ['mcp__db__add_user_note', { id: '7' }], ['microsoft_files_unshare', { action: 'unshare', item_id: 'f1' }],
      ['task_message_me', { text: 'Done', by: 'text' }], ['mcp__hive_mind__message_me', { text: 'Done' }]])
      assert.deepEqual((await panel(args, { tool, description: '' })).buttons, ['Allow once', 'Always in this chat', 'Reject', 'Open chat'], tool);
  });
  console.log(`${passed.length} passed${failed.length ? `, ${failed.length} failed` : ''}`);
  process.exit(failed.length ? 1 : 0);
})();
