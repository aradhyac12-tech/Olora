// Over-the-air updates, in the Android app only (the website is always current).
//  1. Ask the website what is newest. Download it quietly if it is newer than what is running.
//  2. Switch to it when the person taps Restart, or at the next fresh start. Never in the middle of what they are doing.
//  3. A version that fails to start is rolled back by the native plugin, remembered here and not tried again.
(function (O) {
  'use strict';
  var c = window.Capacitor, plugin = c && c.isNativePlatform && c.isNativePlatform() && c.Plugins && c.Plugins.CapacitorUpdater;
  if (!plugin) return;
  var STAGED_FILES = 'olora.update.stagedFiles', STAGED = 'olora.update.staged', TRYING = 'olora.update.trying', BAD = 'olora.update.bad', CHECKED = 'olora.update.checked';
  var EVERY = 30 * 60 * 1000;
  var build = window.APP_BUILD || { version: '', builtAt: '' };
  var source = (window.APP_CONFIG || {}).otaUrl || '';
  var FILES = 'olora.update.files';
  // ---- the installed app itself (the APK): its version and build number, read from the phone. Web updates can never change these.
  var apk = { version: '', build: 0 };
  try { var A = c.Plugins && c.Plugins.App; if (A && A.getInfo) A.getInfo().then(function (i) { apk.version = String(i.version || ''); apk.build = parseInt(i.build, 10) || 0; show(); }, function () {}); } catch (e) { /* unknown: treated as not requiring a newer app */ }
  var AREAS = { 'orb.js': 'Connections', 'thread.js': 'Home', 'feedback.js': 'Stars and bug reports', 'health.js': 'Problem reports', 'checks.js': 'Verification', 'tap.js': 'Tap to meet', 'idv.js': 'Verification', 'discover.js': 'Recommendations and Home', 'network.js': 'Finding people', 'trust.js': 'Trust and verification', 'signin.js': 'Sign-in', 'update.js': 'App updates', 'styles.css': 'Design polish', 'app.js': 'Screens and flows', 'gestures.js': 'Touch and gestures', 'staff.js': 'Admin tools', 'index.html': 'Design polish' };
  /** Plain-language "what's new", worked out by comparing the new files with the ones this app last recorded. Empty when there is no baseline. */
  function describe(next) {
    var before = read(FILES); if (!before || !next) return '';
    var areas = []; Object.keys(next).forEach(function (f) { if (before[f] !== next[f] && AREAS[f] && areas.indexOf(AREAS[f]) < 0) areas.push(AREAS[f]); });
    return areas.length ? 'Updated: ' + areas.slice(0, 4).join(', ') + (areas.length > 4 ? ' and more' : '') + '.' : '';
  }
  var status = { state: 'idle', apkUrl: '', percent: 0, notes: '', size: 0, asked: false };
  var LATER = 'olora.update.later', DONE = 'olora.update.done', HOURS12 = 12 * 3600 * 1000; // idle | checking | downloading | ready | current | native | failed
  function read(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function write(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  function bad() { return read(BAD) || []; }
  /** Newer than what is running, and not one that failed here before. An app installed from a newer APK is never taken back. */
  function wanted(m) { return !!m && m.version !== build.version && Date.parse(m.builtAt) > (Date.parse(build.builtAt) || 0) && bad().indexOf(m.version) < 0; }
  function show() { if (O && O.render) O.render(); }

  // ---- what happened to the last switch ----
  var trying = read(TRYING);
  if (trying) { if (trying !== build.version) write(BAD, bad().concat(trying).slice(-10)); else { write(DONE, build.version); var st = read(STAGED_FILES); if (st) write(FILES, st); } write(STAGED_FILES, null); write(TRYING, null); }
  var staged = read(STAGED);
  if (staged && !wanted(staged)) { write(STAGED, null); staged = null; }
  if (staged) { status.notes = staged.notes || ''; }
  // a download in progress reports its share, so the person sees it moving
  try { if (plugin.addListener) plugin.addListener('download', function (e) { if (e && typeof e.percent === 'number') { status.percent = Math.max(0, Math.min(100, Math.round(e.percent))); if (status.state === 'downloading' && status.asked) show(); } }); } catch (e) { /* progress is a nicety */ }

  function apply() {
    var next = read(STAGED); if (!next) return Promise.resolve();
    write(STAGED, null); write(TRYING, next.version); // written first: if it never starts, it is not tried again
    return plugin.set({ id: next.id }).catch(function () { write(TRYING, null); status.state = 'failed'; show(); });
  }
  // A fresh start is the moment to switch, unless the app was opened to finish a sign-in.
  if (staged && !localStorage.getItem('wcim.pkce')) { status.state = 'ready'; apply(); }
  else if (staged) status.state = 'ready';

  function manifest() {
    return fetch(source, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (m) {
      if (!m || m.schema !== 1 || !/^[0-9a-f]{16}$/.test(m.version) || !/^[0-9a-f]{64}$/.test(m.sha256) || typeof m.url !== 'string') throw new Error('unreadable manifest');
      return m;
    });
  }
  // ---- the app file itself: the newest one an administrator uploaded (served by the API, independent of the web-file updates above) ----
  var APKCHK = 'olora.update.apkchecked', apiBase = ((window.APP_CONFIG || {}).apiBase || '').replace(/\/+$/, '');
  function checkApk(asked) {
    if (!/^https:\/\//.test(apiBase) || !(apk.build > 0)) return Promise.resolve();
    if (!asked && Date.now() - (read(APKCHK) || 0) < EVERY) return Promise.resolve();
    return fetch(apiBase + '/v1/app/release', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      write(APKCHK, Date.now()); var rel = j && j.result && j.result.release;
      // Builds made by APKForge end in a code for the native part (scripts/app-version.mjs). Same code = only web files changed, and those arrive by themselves: no need to install anything.
      var part = function (v) { var m = /-([0-9a-f]{8})$/.exec(String(v || '')); return m ? m[1] : ''; }, sameApp = !!rel && !!part(rel.version) && part(rel.version) === part(apk.version);
      if (rel && !sameApp && Number(rel.build) > apk.build && /^https:\/\//.test(rel.url || '')) { status.newerApk = true; status.apkUrl = apiBase + '/v1/app/download'; status.apkDirect = rel.url; status.apkVersion = String(rel.version || ''); status.apkSize = Number(rel.sizeBytes) || 0; status.apkNotes = String(rel.notes || '').slice(0, 140); }
      else if (rel) status.newerApk = false;
      show();
    }).catch(function () { /* offline or not published: nothing to offer */ });
  }
  var running = false;
  /** `asked` = the person pressed the button: check now, and report problems. */
  function check(asked) {
    if (running || !/^https:\/\//.test(source)) return Promise.resolve();
    if (!asked && Date.now() - (read(CHECKED) || 0) < EVERY) return Promise.resolve();
    running = true; var before = status.state;
    status.asked = !!asked;
    if (asked) { status.state = 'checking'; show(); }
    return manifest().then(function (m) {
      write(CHECKED, Date.now());
      var waiting = read(STAGED);
      if (waiting && waiting.version === m.version) { status.state = 'ready'; return null; }
      if (m.version === build.version && m.files && typeof m.files === 'object') write(FILES, m.files); // this is what the running app consists of: the baseline for the next comparison
      if (!wanted(m)) { status.state = waiting ? 'ready' : 'current'; return null; }
      var missing = (m.needs || []).filter(function (n) { return !c.isPluginAvailable(n); });
      var tooOld = Number(m.minApkBuild) > 0 && apk.build > 0 && apk.build < Number(m.minApkBuild); // the installed app is older than this update supports
      status.newerApk = Number(m.latestApkBuild) > 0 && apk.build > 0 && apk.build < Number(m.latestApkBuild);
      status.apkUrl = /^https:\/\//.test(m.apkUrl || '') ? m.apkUrl : '';
      if (missing.length || tooOld) { status.state = 'native'; status.apkUrl = /^https:\/\//.test(m.apkUrl || '') ? m.apkUrl : ''; return null; }
      var url = new URL(m.url, source); if (url.protocol !== 'https:') throw new Error('insecure bundle address');
      status.notes = (typeof m.notes === 'string' && m.notes.trim() ? m.notes.slice(0, 140) : describe(m.files)) || 'Fixes and improvements.'; status.size = Number(m.size) || 0; status.percent = 0; status.state = 'downloading'; show();
      return plugin.download({ url: url.href, version: m.version, checksum: m.sha256 }).then(function (b) {
        write(STAGED_FILES, m.files || null); write(STAGED, { id: b.id, version: m.version, builtAt: m.builtAt, notes: status.notes, files: m.files || null }); status.notes = status.notes; status.percent = 100; status.state = 'ready';
        if (O && O.haptic) O.haptic('tick');
      });
    }).catch(function () { status.state = asked ? (navigator.onLine === false ? 'offline' : 'failed') : before; }).then(function () { running = false; show(); });
  }

  // ---- tell the native side this version started. Without this call it rolls back to the previous one. ----
  (function (go) { if (window.__oloraLoader) { if (window.__oloraReady) go(); else document.addEventListener('olora:ready', go, { once: true }); } else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go(); }(function () { // starts after the loader has run every script
    setTimeout(function () {
      var app = document.getElementById('app');
      if (!window.Olora || !app || !app.firstElementChild) return;
      Promise.resolve(plugin.notifyAppReady()).catch(function () {});
      setTimeout(check, 2500); setTimeout(checkApk, 3500);
    }, 0);
  }));
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { check(); checkApk(); } });
  window.addEventListener('online', function () { if (status.state === 'offline' || status.state === 'failed') check(true); });
  var deferred = function () { var t = read(LATER); return !!t && Date.now() - t < HOURS12; };

  if (!O) return;
  var TEXT = { idle: 'Updates arrive by themselves.', checking: 'Checking for a new version…', downloading: 'Downloading the new version…', ready: 'A new version is ready.', current: 'You have the latest version.',
    native: 'This update needs the newest app. Install it over this one; you stay signed in.', failed: 'We could not update just now. Try again in a moment.', offline: 'You are offline. Olora will check again when you are back.' };
  function mb(n) { return n > 0 ? (n / 1048576 < 0.1 ? '<0.1' : (n / 1048576).toFixed(1)) + ' MB' : ''; }
  /** A calm card above the screen, only when there is something worth deciding. "Later" hides it for 12 hours; the update still installs at the next fresh start. */
  O.updateNote = function () {
    if (status.state === 'ready' && !deferred()) return '<section class="update-card" role="status" aria-label="Update ready"><div><strong>A new version of Olora is ready</strong><p class="meta">' + O.esc(status.notes || 'Restart to finish updating. Your place and sign-in are kept.') + '</p></div><div class="update-acts"><button type="button" data-do="applyUpdate">Restart to update</button><button type="button" class="link" data-do="updateLater">Later</button></div></section>';
    if (status.state === 'downloading' && status.asked) return '<section class="update-card" role="status" aria-label="Updating"><div><strong>Updating Olora</strong><p class="meta">' + (status.percent > 0 ? status.percent + '%' : 'Starting…') + (status.size ? ' · ' + mb(status.size) : '') + '</p><progress max="100" value="' + status.percent + '" aria-label="Download progress"></progress></div></section>';
    if (status.state === 'native' && status.apkUrl && !deferred()) return '<section class="update-card" role="status" aria-label="New app available"><div><strong>A newer app is available</strong><p class="meta">This update changes the app itself. Install it over this one; you stay signed in.</p></div><div class="update-acts"><button type="button" data-do="installApk">' + (installing ? 'Downloading…' : 'Update the app') + '</button><button type="button" class="link" data-do="updateLater">Later</button></div></section>';
    if (status.newerApk && status.apkUrl && status.state !== 'native' && !deferred()) return '<section class="update-card" role="status" aria-label="New app available"><div><strong>A newer version of the app is available</strong><p class="meta">' + O.esc(status.apkVersion ? 'Version ' + status.apkVersion + (status.apkSize ? ' · ' + mb(status.apkSize) : '') + '. ' : '') + O.esc(status.apkNotes || 'It may add things an automatic update cannot.') + ' You stay signed in.</p></div><div class="update-acts"><button type="button" data-do="installApk">' + (installing ? 'Downloading…' : 'Update the app') + '</button><button type="button" class="link" data-do="updateLater">Later</button></div></section>';
    return '';
  };
  O.addHub('settings', function () { return '<button type="button" class="rowlink" data-do="go" data-to="updates">App updates' + (status.state === 'ready' ? ' <span class="pill info">New</span>' : '') + '</button>'; });
  O.views.updates = function () {
    var busy = status.state === 'checking' || status.state === 'downloading', last = read(CHECKED);
    return O.subHeader('', 'App updates', 'Olora updates itself in the background. Nothing changes while you are in the middle of something.') + '<div class="card"><p role="status"><strong>' + TEXT[status.state] + '</strong></p>' +
      (status.notes && status.state === 'ready' ? '<p class="meta">' + O.esc(status.notes) + '</p>' : '') +
      (status.state === 'downloading' ? '<progress max="100" value="' + status.percent + '" aria-label="Download progress"></progress>' : '') +
      '<p class="meta">Installed app ' + O.esc(apk.version ? apk.version + (apk.build ? ' (build ' + apk.build + ')' : '') : 'unknown') + '</p><p class="meta">Content version ' + O.esc(build.version.slice(0, 7) || 'unknown') + (build.builtAt ? ' · ' + O.esc(O.when(build.builtAt)) : '') + (last ? ' · Checked ' + O.esc(O.when(new Date(last).toISOString())) : '') + '</p>' +
      '<div class="actions">' + (status.state === 'ready' ? '<button type="button" data-do="applyUpdate">Restart now</button>' : '<button type="button" class="sec" data-do="checkUpdate"' + (busy ? ' disabled' : '') + '>' + O.spin(busy, 'Check for updates') + '</button>') +
      ((status.state === 'native' || status.newerApk) && status.apkUrl ? '<button type="button" data-do="installApk">' + (installing ? 'Downloading…' : 'Update the app') + '</button>' : '') + '</div></div>';
  };
  var installing = false, inst = c.Plugins && c.Plugins.OloraInstaller;
  /** Download the newest app file and hand it to Android's installer. Android always asks the person to confirm; an app cannot install itself silently. */
  O.DO.installApk = function () {
    if (installing || !status.apkUrl) return;
    if (!inst || !inst.install) { window.open(status.apkUrl, '_blank', 'noopener'); return; } // an older app file without the installer: the browser downloads it
    installing = true; show();
    inst.install({ url: status.apkDirect || status.apkUrl, size: status.apkSize || 0 }).then(function () { installing = false; show(); }, function (e) {
      installing = false; show();
      if (e && /permission/i.test(String(e.message || e))) O.toast && O.toast('Allow Olora to install apps, then tap Update again.'); else window.open(status.apkUrl, '_blank', 'noopener');
    });
  };
  O.DO.updateLater = function () { write(LATER, Date.now()); show(); };
  // the first start after an update says so once, quietly
  if (read(DONE) === build.version) { write(DONE, null); setTimeout(function () { if (O.toast) O.toast('Olora is up to date', true); }, 1800); }
  O.DO.checkUpdate = function () { check(true); checkApk(true); };
  O.DO.applyUpdate = function () { apply(); };
}(window.Olora));
