// Notices when Olora fails on this device and tells the administrators, without anyone having to write anything.
//  - Runs before the application, so that an app that cannot start is reported too. It uses nothing from app.js and must never cause a failure itself: everything is caught.
//  - What is sent: which part of our own code failed, the names of the last screens and buttons, and facts about the phone and version. Never what was typed, read or shown:
//    texts, names, numbers, addresses and ids are taken out here, and again on the server (admin/problems.ts).
//  - Reports wait on the device while there is no connection, and are sent quietly later. Settings has a switch.
(function () {
  'use strict';
  if (window.OloraHealth) return;
  var KEY = 'olora.problems', OFF = 'olora.problems.off', DAY = 86400000, MAX = 10, trail = [], seen = {}, sending = false, timer = null, wait = 5000, started = Date.now(), early = null;
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function on() { return get(OFF) !== '1'; }
  function list() { try { var a = JSON.parse(get(KEY) || '[]'); return Array.isArray(a) ? a.filter(function (r) { return r && r.kind && Date.now() - r.t < 14 * DAY; }) : []; } catch (e) { return []; } }
  /** The same rules as clean() on the server. */
  function clean(s, max) {
    return String(s === undefined || s === null ? '' : s).slice(0, max * 3).replace(/[^\s@"'<>()]{1,200}@[^\s@"'<>()]{1,200}/g, '[email]').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
      .replace(/([?#])[^\s)]*?(?=:\d+:\d+|[\s)]|$)/g, '').replace(/(\b(?:reading|setting|property|properties|attribute|method|variable|key) )?(["'`])((?:(?!\2)[^\n]){1,300})\2/g, function (all, code, mark, inner) { return code && /^[\w$.-]{1,40}$/.test(inner) ? all : (code || '') + mark + '…' + mark; }).replace(/“[^”\n]{1,300}”/g, '“…”').replace(/[A-Za-z0-9_+/=-]{32,}/g, '[code]').replace(/\+?\d(?:[\s().-]?\d){6,}/g, '[number]').slice(0, max);
  }
  function step(s) { s = clean(s, 80); if (s && trail[trail.length - 1] !== s) { trail.push(s); if (trail.length > 20) trail.shift(); } }
  function place() { try { var s = window.Olora && window.Olora.state; return s ? String(s.sub && s.sub.name || s.tab || '') : 'start'; } catch (e) { return ''; } }
  function phone() {
    var u = navigator.userAgent, a = /Android ([\d.]+); ([^;)]+?)(?: Build|\)|;)/.exec(u), w = /Chrome\/([\d]+)/.exec(u), b = window.APP_BUILD || {}, c = window.Capacitor, app = !!(c && c.isNativePlatform && c.isNativePlatform()), o = {};
    o.where = app ? 'App' : 'Website'; o.web = String(b.version || ''); if (window.OloraHealth.app) { o.app = window.OloraHealth.app; o.appBuild = window.OloraHealth.appBuild; }
    o.system = a ? 'Android ' + a[1] : (/\((?:iPhone|iPad|Macintosh|Windows|X11)[^;)]*/.exec(u) || ['Unknown'])[0].replace('(', ''); if (a) o.model = a[2]; if (w) o.chrome = +w[1];
    o.screen = window.innerWidth + 'x' + window.innerHeight; o.online = navigator.onLine !== false; if (navigator.deviceMemory) o.memoryGb = navigator.deviceMemory; var n = navigator.connection; if (n && n.effectiveType) o.network = n.effectiveType;
    var m = window.performance && performance.memory; if (m) o.usedMb = Math.round(m.usedJSHeapSize / 1048576); o.openMin = Math.round((Date.now() - started) / 60000); if (window.OloraHealth.startMs) o.startMs = window.OloraHealth.startMs; try { o.push = window.Notification ? Notification.permission : 'none'; } catch (e) { /* not known */ }
    return o;
  }
  function add(kind, name, message, stack, more) {
    try {
      if (!on()) return; more = more || {}; name = clean(name || 'Problem', 80); message = clean(message, 300); var key = kind + '|' + name + '|' + message.replace(/\d+/g, '#').slice(0, 160), q = list(), old = q.filter(function (r) { return r.key === key; })[0];
      if (old) { old.times = Math.min(1000, (old.times || 1) + 1); set(KEY, JSON.stringify(q)); return; }                       // still waiting to be sent: counted, not repeated
      if (seen[key] >= 3) return; seen[key] = (seen[key] || 0) + 1;                                                             // a problem that repeats all the time is told three times per opening
      q.push({ key: key, t: Date.now(), kind: kind, name: name, message: message, stack: clean(stack, 4000), place: clean(more.place === undefined ? place() : more.place, 40), trail: more.trail || trail.slice(), at: new Date(more.at || Date.now()).toISOString(), times: 1, phone: phone() });
      set(KEY, JSON.stringify(q.slice(-MAX))); plan(wait);
    } catch (e) { /* the watcher never fails the app */ }
  }
  /** Something thrown. Ordinary refusals of the server ({code: ...}) and stopped requests are not failures of the app. */
  function thrown(e, how) {
    if (!e || typeof e !== 'object' || e.oloraSeen || e.name === 'AbortError' || e.name === 'NotAllowedError' || !(e instanceof Error || e.stack)) return; try { e.oloraSeen = true; } catch (x) { /* frozen */ }
    add('error', e.name || 'Error', (how ? how + ': ' : '') + (e.message || ''), e.stack);
  }
  function send() {
    timer = null; if (sending || !on() || navigator.onLine === false) return; var q = list(); if (!q.length) return; var some = q.slice(0, 5), cfg = window.APP_CONFIG || {}, O = window.Olora, body = { reports: some.map(function (r) { var c = {}; ['kind', 'name', 'message', 'stack', 'place', 'trail', 'at', 'times', 'phone'].forEach(function (k) { if (r[k] !== undefined && r[k] !== '') c[k] = r[k]; }); if (c.message === undefined) c.message = ''; return c; }) };
    sending = true; var p, ready = window.__oloraReady === true && O && O.call;
    try {
      p = ready ? O.call('POST', '/v1/app/problems', body, { once: true, keep: true })
        : fetch(String(cfg.apiBase || (window.Capacitor ? '' : location.origin)).replace(/\/+$/, '') + '/v1/app/problems', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit' }).then(function (r) { if (!r.ok) throw { status: r.status }; });
    } catch (e) { p = Promise.reject(e); }
    p.then(function () { return true; }, function (e) { return !!e && e.status === 400; }).then(function (gone) { // refused as unreadable: sending it again would not help
      sending = false; if (gone) { var ids = some.map(function (r) { return r.key + r.t; }); set(KEY, JSON.stringify(list().filter(function (r) { return ids.indexOf(r.key + r.t) < 0; }))); wait = 5000; if (list().length) plan(wait); } else { wait = Math.min(30 * 60000, wait * 4); plan(wait); }
    });
  }
  function plan(ms) { if (!timer) timer = setTimeout(send, ms); }

  window.OloraHealth = {
    step: step, thrown: thrown, add: add, clean: clean, waiting: function () { return list().length; }, on: on, flush: function () { clearTimeout(timer); send(); },
    turn: function (yes) { try { if (yes) localStorage.removeItem(OFF); else { localStorage.setItem(OFF, '1'); localStorage.removeItem(KEY); } } catch (e) { /* storage is off: nothing is kept either */ } },
    /** The server answered with an error of its own. Waking up (502 to 504) is not one. */
    server: function (method, path, status) { if (status >= 500 && (status < 502 || status > 504)) add('server', 'Server error ' + status, method + ' ' + path.split('?')[0].replace(/\/[0-9a-f-]{36}/gi, '/:id').replace(/\/[A-Za-z0-9_-]{20,}/g, '/:id')); }
  };

  window.addEventListener('error', function (e) {
    var el = e && e.target; if (el && el !== window && el.tagName) { if (el.tagName === 'SCRIPT' && !window.__oloraLoader) add('load', 'File did not load', String(el.src || '').split('/').pop()); return; }
    if (!e || /ResizeObserver loop/.test(e.message || '')) return; if (e.error && !window.__oloraReady && window.__oloraLoader) { early = e.error; setTimeout(function () { var x = early; early = null; thrown(x); }, 200); } else if (e.error) thrown(e.error); else if (e.filename && e.filename.indexOf(location.origin) === 0) add('error', 'Error', e.message, e.filename + ':' + e.lineno + ':' + e.colno);
  }, true);
  window.addEventListener('unhandledrejection', function (e) { thrown(e && e.reason); });
  document.addEventListener('olora:loaderror', function (e) { var d = e.detail || {}; if (d.kind === 'exec' || navigator.onLine !== false) add('load', d.kind === 'exec' ? 'Olora could not start' : 'File did not load', d.script + ': ' + d.message, early && early.stack, { place: 'start' }); early = null; /* one failure, one report */ });
  document.addEventListener('click', function (e) { var b = e.target && e.target.closest && e.target.closest('[data-do]'); if (b) step(place() + ' > ' + b.getAttribute('data-do')); }, true);
  document.addEventListener('submit', function (e) { if (e.target && e.target.id) step(place() + ' > form ' + e.target.id); }, true);
  window.addEventListener('online', function () { wait = 5000; plan(3000); });
  try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (x) { if (x.duration >= 5000 && x.duration < 120000 && document.visibilityState === 'visible') add('freeze', 'The screen stood still', 'for ' + Math.round(x.duration / 1000) + ' seconds'); }); }).observe({ entryTypes: ['longtask'] }); } catch (e) { /* this browser does not measure it */ }

  // ---- once the app is up: what Android wrote down about earlier crashes, then once a day a quiet check of what this device can do
  function native() {
    var c = window.Capacitor, P = c && c.Plugins || {}; if (P.App && P.App.getInfo) P.App.getInfo().then(function (i) { window.OloraHealth.app = String(i.version || ''); window.OloraHealth.appBuild = String(i.build || ''); }).catch(function () {});
    if (!P.OloraHealth || !P.OloraHealth.last) return; var NAME = { crash: 'The app crashed', native: 'The app crashed (system part)', stuck: 'The app did not answer', memory: 'Android closed the app: too little memory', start: 'The app could not start' };
    P.OloraHealth.last().then(function (r) { (r.exits || []).slice(0, 5).forEach(function (x) { add(x.kind === 'stuck' ? 'freeze' : 'crash', NAME[x.kind] || 'The app closed', x.text || '', x.trace || '', { at: x.at, place: 'closed', trail: [] }); }); }).catch(function () {});
  }
  function daily() {
    var last = +get('olora.checked') || 0; if (Date.now() - last < DAY || document.visibilityState !== 'visible' || !on()) return;
    if (!set('olora.checked', String(Date.now()))) add('check', 'This device keeps nothing', 'Storage cannot be written');
    try { var g = document.createElement('canvas'), gl = g.getContext('webgl2') || g.getContext('webgl'); if (!gl) add('check', 'No 3D graphics', 'The orb and the constellation use the simple drawing'); else { var x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } } catch (e) { /* the drawing itself reports real failures */ }
    if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(function (s) { if (s.quota && s.quota - s.usage < 20 * 1048576) add('check', 'Almost no space left', 'less than 20 MB free for Olora'); }).catch(function () {});
    if (window.OloraHealth.startMs > 15000) add('check', 'Slow start', 'over ' + Math.floor(window.OloraHealth.startMs / 15000) * 15 + ' seconds');
  }
  document.addEventListener('olora:ready', function () { try { window.OloraHealth.startMs = Math.round(performance.now()); } catch (e) { /* not measured */ } step('opened'); setTimeout(function () { try { native(); } catch (e) { /* ignore */ } }, 2500); plan(8000); setTimeout(function () { try { daily(); } catch (e) { /* ignore */ } }, 30000); });
}());
