// Two-step sign-in as people meet it (Designs/Two-factor; host feature two_step_signin): Settings > Remote access (off with
// its notice, on, few codes left), set-up's three steps, a recovery code in the authenticator app's place when pairing the
// iPhone app, turning two-step off or setting up a new app and nowhere else the password is asked again, and the sign-in page (code, recovery code, wrong,
// locked, and after the very last recovery code a new app with the password alone). The server is pretended in the page and every code is made up. ui-smoke --two-step-only, and the full run.
const assert = require('node:assert/strict');
const goldText = require('./gold-text.cjs');

module.exports = async ({ js, win, waitFor, delay, capture }) => {
  const q = JSON.stringify;
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const size = async (width, height) => { win.setContentSize(width, height); await delay(250); };
  await js(`(async () => {
    const S = window.__two = { on: false, left: 0, spent: [], reauth: [], offs: [], logins: [], pairs: 0, locked: false, proof: null, purpose: null, last: 0 };
    const codes = ['ABCD-2345', 'EFGH-6789'];
    const real = window.__twoFetch = window.fetch;
    const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
    const spend = code => { if (!codes.includes(code) || S.spent.includes(code)) return false; S.spent.push(code); S.left -= 1; return true; };
    window.fetch = async (input, init = {}) => {
      const url = new URL(String(input?.url || input), location.origin), body = init.body ? JSON.parse(init.body) : null;
      const proved = want => { const ok = !!S.proof && init.headers?.['X-Kairos-Reauth'] === S.proof && [null, want].includes(S.purpose); S.proof = null; return ok; };
      switch (url.pathname) {
        case '/api/auth/status': return json({ auth_enabled: true, username: 'Alex', is_admin: true, totp_enabled: S.on, recovery_codes_left: S.on ? S.left : 0, min_password_length: 12 });
        case '/api/auth/two-step': return json({ on: S.on, since: S.on ? 1790200000 : null, recovery_left: S.left, recovery_total: 10, last_code_reset: S.last, admin_should_keep_it: true });
        case '/api/remote/tunnel/status': return json({ enabled: true });
        case '/api/remote/status': return json({ enabled: false });
        case '/api/auth/reauth': {
          S.reauth.push(body);
          if (body.purpose === 'reset' && !body.recovery_code && !body.totp_code && !S.last) return json({ detail: 'The five minutes after your sign-in are over. Use a code from your authenticator app.' }, 403);
          const alone = S.last > 0 && body.purpose === 'reset' && !body.recovery_code && !body.totp_code;
          const second = !S.on || alone || body.totp_code === '123456' || (body.recovery_code && body.password === 'right' && (body.purpose === 'pairing' ? spend(body.recovery_code) : body.purpose === 'reset' && codes.includes(body.recovery_code) && !S.spent.includes(body.recovery_code)));
          if (body.password !== 'right' || !second) return json({ detail: body.recovery_code ? 'Check your password and recovery code. Each recovery code works once.' : 'Check your password and authenticator code.' }, 403);
          S.proof = 'proof-' + S.reauth.length;
          S.purpose = body.recovery_code || alone ? body.purpose : null;
          return json({ proof: S.proof, ...(body.recovery_code && body.purpose === 'pairing' ? { recovery_used: true, recovery_left: S.left } : {}) });
        }
        case '/api/auth/totp/enroll': return proved('reset') ? json({ provisioning_uri: 'otpauth://totp/Kairos:Alex?secret=MADEUPMADEUPMADE&issuer=Kairos' }) : json({ detail: 'Confirm first.' }, 403);
        case '/api/auth/totp/confirm': if (body.code !== '123456') return json({ detail: 'invalid code' }, 400);
          S.on = true; S.left = 10; S.last = 0; return json({ ok: true, recovery_codes: Array.from({ length: 10 }, (_, i) => 'MADE-UP0' + i) });
        case '/api/auth/two-step/disable':
          S.offs.push(body);
          if (body.password !== 'right' || !(body.code === '123456' || (body.recovery_code && spend(body.recovery_code)))) return json({ detail: 'Check your password and code.' }, 403);
          S.on = false; S.left = 0; return json({ ok: true });
        case '/api/phone/devices': return json({ devices: [] });
        case '/api/phone/push/relay': return json({ url: '', mode: 'default', default_available: true });
        case '/api/phone/pair/start': if (!proved('pairing')) return json({ detail: 'Confirm first.' }, 403);
          S.pairs += 1; return json({ code: '482913', pairing_id: 'p', expires_at: new Date(Date.now() + 600000).toISOString(), address: 'https://kairos-home.example.net', addresses: [], identity: null });
        case '/api/auth/login': {
          S.logins.push(body);
          if (S.locked) return json({ detail: 'Too many tries.' }, 429, { 'Retry-After': '292' });
          if (body.totp_code === '123456') return json({ username: 'Alex' });
          if (body.recovery_code && spend(body.recovery_code)) { if (!S.left) S.last = 300; return json({ username: 'Alex', recovery_used: true, recovery_left: S.left, ...(S.last ? { last_code_reset: S.last } : {}) }); }
          return json({ detail: 'invalid or missing 2FA code' }, 401, { 'X-Kairos-Two-Step': 'code', 'X-Kairos-Tries-Left': '3' });
        }
      }
      return real(input, init);
    };
    const host = document.createElement('div'); host.id = 'two-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:50;overflow:auto;padding:20px;background:var(--bg)';
    document.body.appendChild(host);
    const { renderTwoStepGroup } = await import('/static/js/twoStepSettings.js');
    window.__group = async () => { const note = document.createElement('div'), body = document.createElement('div'); host.replaceChildren(note, body); await renderTwoStepGroup(body, note); };
    window.__pairPage = async () => { const { iphonePairing } = await import('/static/js/iphonePairing.js'); host.replaceChildren(...iphonePairing({ ready: true, address: 'https://kairos-home.example.net' })); };
  })()`);
  const text = "document.getElementById('two-host').textContent.replace(/\\s+/g, ' ')";
  const dialog = "[...document.querySelectorAll('.panel-dialog')].at(-1)";
  const press = async (words, root = 'document') => { await waitFor(`[...(${root} || document).querySelectorAll('button')].some(b => b.textContent.trim() === ${q(words)} && b.getClientRects().length)`);
    await js(`[...(${root} || document).querySelectorAll('button')].find(b => b.textContent.trim() === ${q(words)} && b.getClientRects().length).click(); true`); };
  const type = (selector, value, root = 'document') => js(`(() => { const n = ${root}.querySelector(${q(selector)}); n.focus(); n.value = ${q(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const fits = (root, label) => js(`[${root}, ...${root}.querySelectorAll('*')].filter(n => n.getClientRects().length && !n.closest('svg')).filter(n => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible' && getComputedStyle(n).textOverflow !== 'ellipsis').map(n => n.className || n.tagName)`)
    .then(wide => assert.deepEqual(wide, [], label + ' fits'));
  // A colour of the look, as the page draws it, to hold a border or a word against.
  const drawn = colour => js(`(() => { const n = document.createElement('i'); n.style.color = ${q(colour)}; document.body.append(n); const c = getComputedStyle(n).color; n.remove(); return c; })()`);
  const style = (selector, name) => js(`[...document.querySelectorAll(${q(selector)})].map(n => getComputedStyle(n)[${q(name)}])`);
  const closed = () => waitFor("!document.querySelector('.panel-dialog')");
  const toastSays = words => waitFor(`document.body.textContent.includes(${q(words)})`);
  try {
    for (const [mode, name] of [['night', 'night'], ['default', 'parchment']]) {
      await setTheme(mode);
      await js("Object.assign(__two, { on: false, left: 0, spent: [], reauth: [], offs: [], logins: [], pairs: 0, locked: false }); __group()");
      // Settings, off while remote access is on: the notice and Set up.
      await waitFor(`/Add a second step to sign-in/.test(${text}) && /needs only your password/.test(${text})`);
      assert.equal(await js(`/never asks|this computer itself|another device/i.test(${text})`), false, 'no exception is promised');
      await fits("document.getElementById('two-host')", name + ' off');
      await capture(`two-step-off-${name}`);
      // Set-up: password, the app's code, the recovery codes.
      await press('Set up', "document.getElementById('two-host')");
      await waitFor(`!!${dialog}?.querySelector('input[type=password]')`);
      assert.equal(await js(`/recovery code/i.test(${dialog}.textContent)`), false, 'nothing to recover before it is on');
      await type('input[type=password]', 'right', dialog); await press('Continue', dialog);
      await waitFor(`!!${dialog}?.querySelector('.two-step-qr svg')`);
      await capture(`two-step-scan-${name}`);
      await type('.two-step-box', '123456', dialog); await press('Check code', dialog);
      await waitFor(`${dialog}?.querySelectorAll('.two-step-codes li').length === 10`);
      await js(`${dialog}.querySelector('#two-step-saved').click(); true`); await press('Done', dialog); await closed();
      await waitFor(`/10 of 10 left/.test(${text}) && !/Add a second step/.test(${text})`);
      assert.ok(await js(`/Every sign-in asks for a code/.test(${text}) && !/never asks|this computer itself/i.test(${text})`), 'on, it asks everywhere');
      assert.deepEqual(await style('#two-host .two-step-off', 'color'), [await drawn('var(--danger)')], 'Turn off is red');
      await capture(`two-step-on-${name}`);

      // Pairing the iPhone app without the authenticator: the same dialog takes a recovery code.
      await js('__two.reauth = []; __pairPage()');
      await press('Make a code', "document.getElementById('two-host')");
      await waitFor(`!!${dialog}?.querySelector('input[autocomplete="one-time-code"]')`);
      await capture(`pair-app-code-${name}`);
      await press('Use a recovery code', dialog);
      assert.ok(await js("document.activeElement?.getAttribute('aria-label') === 'Recovery code'"), 'the recovery field takes the keyboard');
      assert.equal(await js(`!!${dialog}.querySelector('input[autocomplete="one-time-code"]')`), false, 'one field at a time');
      await type('input[type=password]', 'wrong', dialog); await type('.two-step-recovery', 'abcd2345', dialog);
      assert.equal(await js(`${dialog}.querySelector('.two-step-recovery').value`), 'ABCD-2345', 'the dash and the case are added');
      await fits(dialog, name + ' pair dialog');
      await capture(`pair-recovery-${name}`);
      await press('Continue', dialog);
      await waitFor(`/Check your password and recovery code/.test(${dialog}?.textContent || '')`);
      assert.deepEqual(await js('[__two.pairs, __two.left]'), [0, 10], 'a wrong password pairs nothing and spends nothing');
      await type('input[type=password]', 'right', dialog); await type('.two-step-recovery', 'ABCD-2345', dialog); await press('Continue', dialog);
      await closed(); await waitFor(`/482 913/.test(${text})`);
      await toastSays('You used a recovery code. 9 left.');
      assert.equal(await js("getComputedStyle([...document.querySelectorAll('.toast')].at(-1), '::before').backgroundColor"), await drawn('var(--accent)'), 'its toast is gold');
      assert.deepEqual(await js('__two.reauth'), [{ password: 'wrong', recovery_code: 'ABCD-2345', purpose: 'pairing' }, { password: 'right', recovery_code: 'ABCD-2345', purpose: 'pairing' }]);
      await capture(`pair-made-${name}`);
      // The app's code still works, back from the recovery field, and what was typed there is dropped.
      await js('__pairPage()'); await press('Make a code', "document.getElementById('two-host')");
      await press('Use a recovery code', dialog); await type('.two-step-recovery', 'ABCD-2345', dialog); await press('Use my app instead', dialog);
      await type('input[type=password]', 'right', dialog); await type('input[autocomplete="one-time-code"]', '123456', dialog); await press('Continue', dialog); await closed();
      assert.deepEqual(await js('__two.reauth.at(-1)'), { password: 'right', totp_code: '123456' });
      // No codes left: the dialog does not offer one.
      await js('__two.left = 0; __pairPage()'); await press('Make a code', "document.getElementById('two-host')");
      await waitFor(`!!${dialog}?.querySelector('input[autocomplete="one-time-code"]')`);
      assert.equal(await js(`/recovery code/i.test(${dialog}.textContent)`), false);
      await press('Cancel', dialog); await closed();

      // The low-codes row; the questions that take the app's code only; then the two resets, which take a recovery code.
      await js('__two.left = 2; __group()'); await waitFor(`/Only 2 left\\. Make new codes\\./.test(${text})`);
      await goldText(js, name + ', few codes left', ['.two-step-low .set-row-description']); await capture(`two-step-low-${name}`);
      await press('Make new codes', "document.getElementById('two-host')");
      await waitFor(`!!${dialog}?.querySelector('.two-step-boxes')`);
      assert.equal(await js(`/use a recovery code/i.test(${dialog}.textContent)`), false, 'Make new codes offers no recovery code');
      await capture(`new-codes-${name}`);
      await press('Cancel', dialog); await closed();
      await js("import('/static/js/recentAuth.js').then(m => { m.requestRecentAuth('Remove iPhone'); }); true");
      await waitFor(`!!${dialog}?.querySelector('input[autocomplete="one-time-code"]')`);
      assert.equal(await js(`/recovery code/i.test(${dialog}.textContent)`), false, 'removing a device offers none');
      await press('Cancel', dialog); await closed();
      await press('Change', "document.getElementById('two-host')");
      await press('Use a recovery code', dialog);
      await waitFor(`/the old app and your old codes stop working/.test(${dialog}.textContent)`);
      await type('input[type=password]', 'wrong', dialog); await type('.two-step-recovery', 'EFGH-6789', dialog); await press('Continue', dialog);
      await waitFor(`/Check your password and recovery code/.test(${dialog}.textContent)`);
      await type('input[type=password]', 'right', dialog); await type('.two-step-recovery', 'EFGH-6789', dialog);
      await fits(dialog, name + ' change the app');
      await capture(`change-app-recovery-${name}`);
      await press('Continue', dialog); await waitFor(`!!${dialog}?.querySelector('.two-step-qr svg')`);
      assert.deepEqual(await js('[__two.reauth.at(-1).purpose, __two.left, __two.spent.includes("EFGH-6789")]'), ['reset', 2, false], 'nothing is spent before the new app is connected');
      await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true"); await closed();
      // Turning it off: the app's six boxes, or a recovery code in their place.
      await press('Turn off', "document.getElementById('two-host')");
      await waitFor(`!!${dialog}?.querySelector('.two-step-boxes')`);
      await capture(`turn-off-${name}`);
      await press('Use a recovery code', dialog);
      await type('input[type=password]', 'right', dialog); await type('.two-step-recovery', 'zzzz2222', dialog); await press('Turn off', dialog);
      await waitFor(`/Check your password and recovery code/.test(${dialog}.textContent)`);
      await delay(300);
      assert.deepEqual(await style('.panel-dialog .two-step-recovery', 'borderTopColor'), [await drawn('var(--danger)')], 'a wrong one turns red');
      await fits(dialog, name + ' turn off');
      await capture(`turn-off-recovery-${name}`);
      await type('.two-step-recovery', 'efgh6789', dialog); await press('Turn off', dialog); await closed();
      await waitFor(`/needs only your password/.test(${text})`);
      assert.deepEqual(await js('__two.offs'), [{ password: 'right', recovery_code: 'ZZZZ-2222' }, { password: 'right', recovery_code: 'EFGH-6789' }]);

      // Signing in from another device, on a phone: the code, a wrong one, a recovery code, the lock.
      await size(390, 844);
      await js(`(async () => { __two.spent = []; __two.left = 5; __two.logins = []; const { renderSecondStep } = await import('/static/js/twoStepSignIn.js');
        window.__signedIn = null; renderSecondStep(document.getElementById('two-host'), { username: 'Alex', password: 'right', onDone: data => { window.__signedIn = data; }, onBack: () => {} }); })()`);
      await waitFor("!!document.querySelector('#two-host .two-step-boxes')");
      await capture(`signin-code-phone-${name}`);
      await type('#two-host .two-step-box', '000000');
      await waitFor("/That code didn't work/.test(document.querySelector('#two-host .two-step-error')?.textContent || '')");
      assert.match(await js("document.querySelector('#two-host .two-step-error').textContent"), /3 tries left/);
      await delay(300);
      assert.deepEqual(await style('#two-host .two-step-box', 'borderTopColor'), Array(6).fill(await drawn('var(--danger)')), 'the six boxes turn red');
      await capture(`signin-wrong-phone-${name}`);
      await press('Use a recovery code', "document.getElementById('two-host')");
      await type('#two-host .two-step-recovery', 'zzzz2222');
      await press('Sign in', "document.getElementById('two-host')");
      await waitFor("/That recovery code didn't work/.test(document.querySelector('#two-host .two-step-error')?.textContent || '')");
      await delay(300);
      assert.deepEqual(await style('#two-host .two-step-recovery', 'borderTopColor'), [await drawn('var(--danger)')], 'and so does the recovery field');
      await fits("document.getElementById('two-host')", name + ' sign-in, phone');
      await capture(`signin-recovery-phone-${name}`);
      await type('#two-host .two-step-recovery', 'abcd-2345'); await press('Sign in', "document.getElementById('two-host')");
      await waitFor('window.__signedIn?.recovery_used === true');
      assert.equal(await js(`/last recovery code/i.test(${text})`), false, 'codes are left: nothing to say of a last one');

      // The very last code (F108): the page says so and connects a new app with the password alone, in the same card.
      const host = "document.getElementById('two-host')";
      const lastSignIn = async () => { await js("document.querySelectorAll('.toast').forEach(n => n.remove()); true");   // earlier steps' notices, over the buttons
        await js(`(async () => { Object.assign(__two, { on: true, spent: [], left: 1, last: 0, reauth: [], locked: false }); const { renderSecondStep } = await import('/static/js/twoStepSignIn.js');
        window.__signedIn = null; renderSecondStep(document.getElementById('two-host'), { username: 'Alex', password: 'right', mode: 'recovery', onDone: data => { window.__signedIn = data; }, onBack: () => {} }); })()`);
        await type('#two-host .two-step-recovery', 'efgh-6789'); await press('Sign in', host); await waitFor(`/That was your last recovery code/.test(${text})`); };
      await lastSignIn();
      assert.ok(await js(`/for five minutes your password is enough to start/.test(${text}) && window.__signedIn === null`), 'said before Kairos opens');
      assert.equal(await js("document.activeElement?.textContent"), 'Connect a new app', 'the keyboard is on the offer');
      await fits(host, name + ' the last code, phone');
      await capture(`signin-last-code-phone-${name}`);
      await press('Not now', host); await waitFor('window.__signedIn?.recovery_left === 0');
      await lastSignIn(); await press('Connect a new app', host);
      await waitFor(`!!${host}.querySelector('input[type=password]')`);
      assert.equal(await js(`${host}.querySelectorAll('.two-step-boxes, .two-step-recovery').length`), 0, 'no second code is asked');
      await fits(host, name + ' a new app after the last code, phone');
      await capture(`signin-last-code-password-phone-${name}`);
      await type('#two-host input[type=password]', 'wrong'); await press('Continue', host);
      await waitFor(`/Check your password/.test(${host}.querySelector('.two-step-error')?.textContent || '')`);
      await type('#two-host input[type=password]', 'right'); await press('Continue', host);
      await waitFor(`!!${host}.querySelector('.two-step-qr svg')`);
      assert.deepEqual(await js('__two.reauth'), [{ password: 'wrong', purpose: 'reset' }, { password: 'right', purpose: 'reset' }]);
      await fits(host, name + ' the new key, phone');
      await goldText(js, name + ', the new key on a phone', ['.two-step-applink']); await capture(`signin-last-code-scan-phone-${name}`);
      // Back inside the minutes: the password again. After them: it says so, and the key stays until a second press.
      const key = `${host}.querySelector('.two-step-key-text')?.textContent || ''`;
      await press('Back', host); await waitFor(`!!${host}.querySelector('input[type=password]')`);
      await type('#two-host input[type=password]', 'right'); await press('Continue', host); await waitFor(`!!${host}.querySelector('.two-step-qr svg')`);
      await js('__two.last = 0'); await press('Back', host);
      await waitFor(`/once you leave, you can't start again/.test(${host}.querySelector('.two-step-error')?.textContent || '')`);
      assert.match(await js(key), /^MADE UPMA/, 'the key is still there'); assert.equal(await js('window.__signedIn'), null);
      await fits(host, name + ' Back after the minutes, phone'); await capture(`signin-last-code-back-phone-${name}`);
      await type('#two-host .two-step-box', '123456'); await press('Check code', host);
      await waitFor(`${host}.querySelectorAll('.two-step-codes li').length === 10`);
      await capture(`signin-last-code-new-codes-phone-${name}`);
      assert.equal(await js('window.__signedIn'), null, 'the new codes stay until they are saved');
      await js("document.querySelector('#two-host #two-step-saved').click(); true"); await press('Done', host);
      await waitFor('window.__signedIn?.recovery_used === true');
      // The minutes over meanwhile: the server says so, in its own words.
      await lastSignIn(); await press('Connect a new app', host); await waitFor(`!!${host}.querySelector('input[type=password]')`); await type('#two-host input[type=password]', 'right'); await press('Continue', host);
      await waitFor(`!!${host}.querySelector('.two-step-qr svg')`); await js('__two.last = 0'); await press('Back', host); await press('Leave', host);
      await waitFor('window.__signedIn?.recovery_left === 0');
      await lastSignIn(); await press('Connect a new app', host); await waitFor(`!!${host}.querySelector('input[type=password]')`); await js('__two.last = 0');
      await type('#two-host input[type=password]', 'right'); await press('Continue', host);
      await waitFor(`/five minutes after your sign-in are over/.test(${text})`);
      await capture(`signin-last-code-over-phone-${name}`);
      // Settings in those minutes: Change asks for the password alone, Turn off for the app's code as ever; after them, both do.
      await size(1440, 900);
      await js('Object.assign(__two, { on: true, left: 0, last: 200, offs: [] }); __group()'); await waitFor(`/for a few minutes your password is enough/.test(${text})`);
      await capture(`two-step-last-code-${name}`);
      for (const button of ['Change', 'Turn off']) {
        await press(button, host); await waitFor(`!!${dialog}?.querySelector('input[type=password]')`);
        assert.equal(await js(`${dialog}.querySelectorAll('.two-step-boxes, .two-step-recovery').length`), button === 'Change' ? 0 : 1, button);
        await fits(dialog, `${name} ${button} after the last code`); await capture(`last-code-${button === 'Change' ? 'change' : 'turn-off'}-${name}`);
        if (button === 'Change') { await press('Cancel', dialog); await closed(); }
      }
      await type('input[type=password]', 'right', dialog); await press('Turn off', dialog);
      await waitFor(`/Check your password and code/.test(${dialog}.textContent)`);
      assert.deepEqual(await js('[__two.offs, __two.on]'), [[{ password: 'right', code: '' }], true], 'the password alone turns nothing off');
      await press('Keep it on', dialog); await closed();
      await js('Object.assign(__two, { on: true, left: 0, last: 0 }); __group()'); await waitFor(`/Every sign-in asks for a code/.test(${text}) && !/your password is enough/.test(${text})`);
      await press('Change', host); await waitFor(`!!${dialog}?.querySelector('.two-step-boxes')`); await press('Cancel', dialog); await closed();
      await size(390, 844);
      await js(`(async () => { __two.locked = true; const { renderSecondStep } = await import('/static/js/twoStepSignIn.js');
        renderSecondStep(document.getElementById('two-host'), { username: 'Alex', password: 'right', onDone: () => {}, onBack: () => {} }); })()`);
      await type('#two-host .two-step-box', '000000');
      await waitFor(`/Too many tries/.test(${text}) && /4:5\\d/.test(${text})`);
      assert.equal(await js(`/without a code/i.test(${text})`), false, 'no way round the code is promised');
      await capture(`signin-locked-phone-${name}`);
      await size(1440, 900);
    }
  } finally {
    await js("window.fetch = window.__twoFetch; document.getElementById('two-host')?.remove(); true");
    await setTheme(startTheme);
    await size(1440, 900);
  }
};
