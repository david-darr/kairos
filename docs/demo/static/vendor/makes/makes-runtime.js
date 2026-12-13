// The Kairos makes runtime (Makes unit B, 2026-11-29). An app a chat makes runs offline in a sandboxed frame; this
// script lets it write React with JSX: every <script type="text/jsx"> (or text/babel, or text/tsx for TypeScript)
// is turned into plain JavaScript by Sucrase (sucrase.min.js, loaded first) and run in page order once the page has
// parsed. `import` of react, react-dom (and react-dom/client) and kairos-chart resolves to this folder's globals;
// nothing else can be imported, because an app cannot reach the network. A script that fails to compile or throws is
// reported like any other error (the frame's bridge shows it in the Makes pane, with Try fixing), and the next
// script still runs.
(function () {
  'use strict';
  var MODULES = {
    react: function () { return window.React; },
    'react-dom': function () { return window.ReactDOM; },
    'react-dom/client': function () { return window.ReactDOM; },
    'kairos-chart': function () { return window.KairosChart; },
  };
  function need(name) {
    var get = MODULES[name];
    var value = get && get();
    if (!value) throw new Error('"' + name + '" cannot be imported in a Kairos app. Available offline: react, react-dom, kairos-chart.');
    return value;
  }
  window.__kairosRequire = need;

  function report(error) {
    // Thrown on its own task, so the page's error listener (the bridge) hears it and the next script still runs.
    setTimeout(function () { throw error; }, 0);
  }

  function run(script, index) {
    var source = script.textContent || '';
    var type = kind(script);
    var modules = /^\s*(import|export)\b/m.test(source);
    var transforms = type === 'text/tsx' ? ['jsx', 'typescript'] : ['jsx'];
    if (modules) transforms.push('imports');
    var code;
    try {
      if (!window.Sucrase) throw new Error('The JSX transform did not load.');
      code = window.Sucrase.transform(source, { transforms: transforms, production: true, jsxRuntime: 'classic' }).code;
    } catch (error) {
      report(new SyntaxError('JSX in script ' + (index + 1) + ': ' + (error && error.message ? error.message : String(error))));
      return;
    }
    if (modules) code = '(function (require, exports, module) {\n' + code + '\n})(window.__kairosRequire, {}, { exports: {} });';
    var name = script.getAttribute('data-name') || ('app-' + (index + 1) + '.jsx');
    var element = document.createElement('script');
    element.textContent = code + '\n//# sourceURL=' + name.replace(/[^\w.-]/g, '_');
    script.parentNode.insertBefore(element, script.nextSibling);
  }

  // The script's type, matched as the server does (core/chat_makes.py JSX_SCRIPT): any case, parameters allowed.
  function kind(script) {
    var match = /^\s*(text\/(?:jsx|babel|tsx))\b/i.exec(script.getAttribute('type') || '');
    return match ? match[1].toLowerCase() : '';
  }

  function start() {
    var all = document.querySelectorAll('script[type]'), scripts = [];
    for (var j = 0; j < all.length; j++) if (kind(all[j])) scripts.push(all[j]);
    for (var i = 0; i < scripts.length; i++) run(scripts[i], i);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
