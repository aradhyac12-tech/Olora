// Ordered, failure-safe script loader.
//  - The page paints from HTML and CSS first. Application scripts are fetched in parallel (as preloads) once the stylesheet has arrived, so on a slow
//    connection they cannot take bandwidth from the CSS that the first paint waits for.
//  - They are then EXECUTED strictly one after another, in dependency order. A script that failed to load stops the sequence: nothing after it runs, so no
//    file ever runs without the files it depends on.
//  - The application starts (the "olora:ready" event) once, only after every script has run. A failure shows a "Try again" message instead of a blank page.
//  - Try again fetches only what failed and continues from there: a script that already ran is never run again. If a script loaded but threw while running,
//    its half-finished setup cannot be safely repeated, so Try again reloads the page instead.
//  phone-lib.js is not listed: contacts.js loads it when phone numbers are first read.
(function () {
  if (window.__oloraLoader) return; // never start twice
  var ORDER = ['config.js', 'build.js', 'health.js', 'app.js', 'signin.js', 'contacts.js', 'network.js', 'discover.js', 'orb.js', 'thread.js', 'constellation.js', 'orb3d.js', 'tap.js', 'idv.js', 'university.js', 'trust.js', 'staff.js', 'webpush.js', 'update.js', 'feedback.js', 'gestures.js'];
  var TIMEOUT = 20000; // a stalled download counts as a failure instead of waiting for ever
  var status = {}, pre = {}, url = {}, tries = 0, next = 0, running = false, fired = false, failure = null, current = null, execError = null, errBox = null, started = false;
  ORDER.forEach(function (s) { status[s] = 'pending'; });
  var supportsPreload = (function () { try { var l = document.createElement('link'); return Boolean(l.relList && l.relList.supports && l.relList.supports('preload')); } catch (e) { return false; } }());
  var api = window.__oloraLoader = { order: ORDER.slice(), status: function () { var o = {}; ORDER.forEach(function (s) { o[s] = status[s]; }); return o; }, failure: function () { return failure; }, ready: function () { return fired; }, retry: retry };
  window.__oloraReady = false;

  window.addEventListener('error', function (e) { if (current && e && e.filename && String(e.filename).indexOf(current) >= 0) execError = e.error || new Error(e.message || 'script error'); });

  // Everything below is callback based on purpose. The next script is added in the very same task in which the previous one finished, so the browser never sees
  // a moment with nothing pending and cannot fire the window "load" event (which tests, WebViews and tools wait for) before the application has been set up.
  function timed(start, ok, bad) { // one asynchronous step with a time limit
    var done = false, t = setTimeout(function () { if (!done) { done = true; bad(new Error('timeout')); } }, TIMEOUT);
    start(function () { if (!done) { done = true; clearTimeout(t); ok(); } }, function (err) { if (!done) { done = true; clearTimeout(t); bad(err || new Error('failed')); } });
  }
  function preload(src) {
    var p = { state: supportsPreload ? 'wait' : 'ok', err: null, waiting: [] };
    function settle(state, err) { p.state = state; p.err = err || null; var w = p.waiting; p.waiting = []; w.forEach(function (fn) { fn(); }); }
    if (supportsPreload) timed(function (ok, bad) {
      var l = document.createElement('link'); l.rel = 'preload'; l.as = 'script'; l.href = url[src] || src;
      l.onload = ok; l.onerror = function () { if (l.remove) l.remove(); bad(new Error('failed')); };
      document.head.appendChild(l);
    }, function () { settle('ok'); }, function (err) { settle('failed', err); });
    return p;
  }
  function whenPreloaded(p, ok, bad) { var go = function () { if (p.state === 'ok') ok(); else bad(p.err); }; if (p.state === 'wait') p.waiting.push(go); else go(); }
  function exec(src, ok, bad) {
    timed(function (good, fail) {
      var s = document.createElement('script'); s.src = url[src] || src; s.async = false; execError = null; current = src;
      s.onload = function () { current = null; if (execError) { var e = execError; e.kind = 'exec'; fail(e); } else good(); };
      s.onerror = function () { current = null; fail(new Error('failed')); };
      document.head.appendChild(s);
    }, ok, bad);
  }
  function step() {
    if (next >= ORDER.length) return finish();
    var src = ORDER[next]; status[src] = 'loading'; running = true;
    function bad(err) { status[src] = 'failed'; fail(src, err); }
    whenPreloaded(pre[src], function () { exec(src, function () { status[src] = 'ok'; next++; step(); }, bad); }, bad);
  }
  function finish() {
    running = false; if (fired) return; fired = true; window.__oloraReady = true;
    document.dispatchEvent(new Event('olora:ready'));
  }
  function fail(src, err) {
    running = false; failure = { script: src, index: ORDER.indexOf(src), kind: err && err.kind === 'exec' ? 'exec' : 'load', message: String(err && err.message || err) };
    showError(); document.dispatchEvent(new CustomEvent('olora:loaderror', { detail: failure }));
  }
  function showError() {
    hideError(); var host = document.getElementById('app') || document.body; if (!host) return;
    errBox = document.createElement('div'); errBox.className = 'card load-error'; errBox.setAttribute('role', 'alert'); errBox.id = 'loadError';
    var h = document.createElement('h2'); h.textContent = 'Olora could not finish loading'; var p = document.createElement('p'); p.className = 'meta';
    p.textContent = 'Check your connection, then try again. Nothing you entered was lost.';
    var b = document.createElement('button'); b.type = 'button'; b.className = 'sec'; b.textContent = 'Try again'; b.onclick = retry;
    errBox.appendChild(h); errBox.appendChild(p); errBox.appendChild(b); host.appendChild(errBox);
  }
  function hideError() { if (errBox && errBox.parentNode) errBox.parentNode.removeChild(errBox); errBox = null; }
  function retry() {
    if (running || fired || !failure) return; // a second tap, or nothing to retry
    if (failure.kind === 'exec') { location.reload(); return; } // it already ran part of its setup; a reload is the only safe way to repeat it
    hideError(); failure = null;
    tries++;
    for (var i = next; i < ORDER.length; i++) {
      var f = ORDER[i]; if (status[f] === 'ok') continue;
      if (status[f] === 'failed') url[f] = f + '?r=' + tries; // the browser may remember a failed fetch of the same address, so the second attempt asks for a different one
      status[f] = 'pending'; pre[f] = preload(f); // fetch again only what has not run
    }
    step();
  }
  function go() {
    if (started) return; started = true;
    ORDER.forEach(function (s) { pre[s] = preload(s); }); // downloads run in parallel ...
    step(); // ... execution is one at a time, in order
  }
  var css = document.querySelector('link[rel="stylesheet"]');
  if (!css || css.sheet) go();
  else { css.addEventListener('load', go); css.addEventListener('error', go); setTimeout(go, 3000); } // a very slow stylesheet must not hold the application back for good
}());
