// OLOra Tap: meet in person. One screen (opened from Home), no new tab.
//  - Everyone can use the QR code (Android, iPhone, web). Android phones with NFC can also tap (native plugin OloraTap; see docs/OLORA_TAP.md).
//  - The code is a random, single-use, two-minute token. It holds no profile data. Receiving a profile never connects anyone: both people confirm.
//  - Camera and NFC run only while this screen is open and the person started it; both stop when it closes, completes, expires or the app goes to the background.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state;
  var TOKEN = /^[A-Za-z0-9_-]{32}$/, POLL_MS = 2000;
  var T = { phase: 'idle', session: null, token: '', card: null, cardFor: '', err: '', busy: false, timer: 0, tick: 0, stream: null, scanning: false, manual: false, nfc: null, nfcRun: 0, gen: 0, notice: '' };

  // ------------------------------------------------------------ helpers
  function plug() { var c = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() ? window.Capacitor.Plugins : null; return c && c.OloraTap || null; }
  function linkFor(token) { var base = O.cfg.publicUrl || (O.cap() ? 'https://olora.app/' : location.origin + location.pathname); return base.replace(/#.*$/, '') + '#/tap/' + token; }
  function tokenFrom(text) {
    var s = String(text || '').trim(), m = /(?:#\/tap\/|olora:\/\/tap\/|[?&]tap=)([A-Za-z0-9_-]{32})(?![A-Za-z0-9_-])/.exec(s);
    if (m) return m[1];
    return TOKEN.test(s) ? s : '';
  }
  function say(m) { T.notice = m; O.render(); }
  function button(label, d, cls, extra) { return '<button type="button" class="' + (cls || '') + '" data-do="' + d + '"' + (extra || '') + '>' + esc(label) + '</button>'; }
  function qrSvg(text) {
    if (typeof window.qrcode !== 'function') return '';
    var q = window.qrcode(0, 'M'); q.addData(text); q.make();
    var n = q.getModuleCount(), d = '', r, c;
    for (r = 0; r < n; r++) for (c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + c + ' ' + r + 'h1v1h-1z';
    return '<svg class="tap-qr" viewBox="-2 -2 ' + (n + 4) + ' ' + (n + 4) + '" role="img" aria-label="Your one-time Tap code. It expires in two minutes." shape-rendering="crispEdges"><rect x="-2" y="-2" width="' + (n + 4) + '" height="' + (n + 4) + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }
  function loadScript(src) { return new Promise(function (ok, bad) { var s = document.createElement('script'); s.src = src; s.async = true; s.onload = ok; s.onerror = function () { bad(new Error('load')); }; document.head.appendChild(s); }); }
  function libs() { return typeof window.qrcode === 'function' ? Promise.resolve() : loadScript('qr-gen.js'); }

  // ------------------------------------------------------------ lifecycle
  function reset(keepNotice) {
    T.gen++; clearTimeout(T.timer); clearInterval(T.tick); stopCamera(); stopNfc();
    T.phase = 'idle'; T.session = null; T.token = ''; T.card = null; T.cardFor = ''; T.err = ''; T.busy = false; T.manual = false; if (!keepNotice) T.notice = '';
  }
  function end(message) { // closes everything that was started; the session on the server is cancelled if it is still open
    var s = T.session; reset(true); if (message) T.notice = message;
    if (s && s.status !== 'completed' && s.status !== 'rejected' && s.status !== 'cancelled' && s.status !== 'expired') call('POST', '/v1/tap/sessions/' + s.id + '/cancel', {}).catch(function () { /* already ended */ });
  }
  function open() { reset(); state.sub = null; O.go('tap'); }
  function failMsg(e) {
    var c = e && e.code;
    if (c === 'EXPIRED') return 'That code has expired. Ask for a new one.';
    if (c === 'NOT_FOUND') return 'That code is not valid any more. It may have expired or already been used. Ask them to show a new one.';
    if (c === 'INVALID_INPUT') return 'That is your own code. Scan theirs.';
    if (c === 'RATE_LIMITED') return 'Too many tries. Wait a few minutes.';
    return O.explain(e);
  }

  // ------------------------------------------------------------ session
  function start(via) {
    var g = ++T.gen; T.busy = true; T.err = ''; T.notice = ''; O.render();
    return Promise.all([call('POST', '/v1/tap/sessions', { via: via || 'qr' }), libs().catch(function () { return null; })]).then(function (r) {
      if (g !== T.gen) return; var j = r[0].start;
      T.session = j.session; T.token = j.token; T.phase = 'showing'; T.busy = false; poll(g); nfcStart(g); O.render();
    }, function (e) { if (g !== T.gen) return; T.busy = false; T.err = failMsg(e); O.render(); });
  }
  function poll(g) {
    clearTimeout(T.timer);
    T.timer = setTimeout(function () {
      if (g !== T.gen || !T.session) return;
      call('GET', '/v1/tap/sessions/' + T.session.id).then(function (j) { if (g !== T.gen) return; adopt(j.tap); }, function () { /* try again next tick */ }).then(function () { if (g === T.gen && T.session && live(T.session)) poll(g); });
    }, POLL_MS);
  }
  function live(s) { return s.status === 'waiting_for_peer' || s.status === 'exchanged' || s.status === 'confirmed'; }
  function adopt(s) {
    var was = T.session && T.session.status; T.session = s;
    if (s.status === 'completed') { T.phase = 'done'; stopCamera(); stopNfc(); clearTimeout(T.timer); O.stale('connections'); O.refresh && O.refresh(); }
    else if (s.status === 'rejected') end('The exchange was declined. Nothing was shared.');
    else if (s.status === 'cancelled') end('The exchange was cancelled.');
    else if (s.status === 'expired') end('That code expired. Nothing was shared.');
    else if (s.peer) { T.phase = 'review'; stopCamera(); stopNfc(); if (T.cardFor !== s.peer.username) fetchCard(s.peer.username); }
    if (was !== s.status || T.phase) O.render();
  }
  function fetchCard(username) {
    T.cardFor = username; T.card = null;
    call('POST', '/v1/discovery/profile', { username: username }).then(function (j) { if (T.cardFor === username) { T.card = j.profile; O.render(); } }, function () { if (T.cardFor === username) { T.card = { error: true }; O.render(); } });
  }
  function redeem(token) {
    var g = ++T.gen; stopCamera(); stopNfc(); clearTimeout(T.timer); T.busy = true; T.err = ''; O.render();
    return call('POST', '/v1/tap/redeem', { token: token }).then(function (j) {
      if (g !== T.gen) return; T.busy = false; T.token = ''; T.session = j.tap; T.phase = 'review'; fetchCard(j.tap.peer.username); poll(g); O.render();
    }, function (e) { if (g !== T.gen) return; T.busy = false; T.phase = 'idle'; T.err = failMsg(e); O.render(); });
  }

  // ------------------------------------------------------------ camera (QR)
  function stopCamera() { T.scanning = false; if (T.stream) { T.stream.getTracks().forEach(function (t) { t.stop(); }); T.stream = null; } var v = document.getElementById('tapVideo'); if (v) v.srcObject = null; }
  function scan() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { T.manual = true; T.err = 'This device cannot open the camera here. Paste the link instead.'; return O.render(); }
    var g = T.gen; T.phase = 'scanning'; T.err = ''; O.render();
    var det = window.BarcodeDetector ? (function () { try { return new window.BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { return null; } }()) : null;
    (det ? Promise.resolve() : loadScript('qr-scan.js')).then(function () { return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); }).then(function (stream) {
      if (g !== T.gen || T.phase !== 'scanning') { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      T.stream = stream; T.scanning = true;
      var v = document.getElementById('tapVideo'); if (!v) { stopCamera(); return; }
      v.srcObject = stream; v.setAttribute('playsinline', ''); v.muted = true; v.play().catch(function () {});
      var cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
      (function frame() {
        if (!T.scanning || g !== T.gen) return;
        if (v.readyState >= 2 && v.videoWidth) {
          var p = det ? det.detect(v).then(function (r) { return r[0] ? r[0].rawValue : ''; }).catch(function () { return ''; }) : (function () {
            var w = Math.min(640, v.videoWidth), h = Math.round(v.videoHeight * w / v.videoWidth); cv.width = w; cv.height = h; cx.drawImage(v, 0, 0, w, h);
            var r = window.jsQR && window.jsQR(cx.getImageData(0, 0, w, h).data, w, h); return Promise.resolve(r ? r.data : '');
          }());
          p.then(function (text) { var t = tokenFrom(text); if (t && T.scanning) redeem(t); else if (T.scanning) setTimeout(frame, 200); });
        } else setTimeout(frame, 120);
      }());
    }).catch(function (e) { if (g !== T.gen) return; T.phase = 'idle'; T.manual = true; T.err = e && e.name === 'NotAllowedError' ? 'Camera access was declined. You can paste the link instead.' : 'The camera could not be opened. You can paste the link instead.'; O.render(); });
  }

  // ------------------------------------------------------------ NFC (Android, native plugin; never on while this screen is closed)
  function stopNfc() { T.nfcRun++; var P = plug(); if (P) { try { P.stop(); } catch (e) { /* ignore */ } } }
  function nfcStatus() {
    var P = plug(); if (!P) return Promise.resolve({ kind: 'none' });
    return P.status().then(function (s) { return { kind: !s.supported ? 'unsupported' : !s.enabled ? 'off' : !s.hce ? 'nohce' : 'ready' }; }, function () { return { kind: 'none' }; });
  }
  /** Alternate between showing our token (card emulation) and reading (reader mode) for short, jittered turns, so two phones that are tapped together
   *  end up with one reading the other. One reading is enough: the server pairs both people, and each then fetches the other's card. */
  function nfcStart(g) {
    var P = plug(); if (!P || !T.nfc || T.nfc.kind !== 'ready' || !T.token) return;
    var run = ++T.nfcRun;
    (function turn(share) {
      if (run !== T.nfcRun || g !== T.gen || T.phase !== 'showing') return;
      var ms = 900 + Math.floor(Math.random() * 700);
      var p = share ? P.share({ token: T.token, ms: ms }) : P.read({ ms: ms });
      p.then(function (r) { if (run !== T.nfcRun) return; var t = r && r.token && tokenFrom(r.token); if (t && t !== T.token) { redeem(t); } else turn(!share); }, function () { if (run === T.nfcRun) setTimeout(function () { turn(!share); }, 400); });
    }(Math.random() < 0.5));
  }

  // ------------------------------------------------------------ views
  function who(p) { return '<div class="who">' + O.avatar(p) + '<div><h2 tabindex="-1" data-heading>' + esc(p.displayName) + '</h2><p class="meta">' + (p.username ? '@' + esc(p.username) : '') + '</p></div></div>'; }
  function peerCard() {
    var s = T.session, c = T.card, p = s.peer;
    var body = !c ? '<p class="meta" role="status">Loading their card…</p>' : c.error ? '<p class="empty" role="alert">Their card could not be loaded. You can still decide.</p>' :
      (c.headline ? '<p class="pc-line">' + esc(c.headline) + '</p>' : '') +
      (c.evidence && c.evidence.length ? '<ul class="evidence">' + c.evidence.map(function (e) { return '<li class="ev ' + esc(e.kind) + '"><strong>' + esc(e.label) + (e.kind === 'affiliation' && e.detail ? ' · ' + esc(e.detail) : '') + '</strong></li>'; }).join('') + '</ul>' : '') +
      (c.locked ? '<p class="meta">More of their profile opens once you are connected.</p>' : '');
    var mine = s.youConfirmed, status = s.theyConfirmed && !mine ? '<p class="meta" role="status">' + esc(p.displayName) + ' would like to connect.</p>' : mine ? '<p class="meta" role="status">Waiting for ' + esc(p.displayName) + ' to confirm…</p>' : '';
    return '<article class="card tap-card" aria-label="' + esc(p.displayName) + '">' + who(p) + body + status +
      '<div class="actions">' + (mine ? '' : button('Connect', 'tapConfirm', '', T.busy ? ' disabled' : '')) + button(mine ? 'Cancel' : 'Not now', 'tapReject', 'sec', T.busy ? ' disabled' : '') + '</div></article>';
  }
  function nfcLine() {
    var k = T.nfc ? T.nfc.kind : 'none';
    if (k === 'ready') return '<p class="meta" role="status">NFC is on. Hold the backs of two phones together, or use the code.</p>';
    if (k === 'off') return '<p class="meta" role="status">NFC is turned off on this phone. Turn it on in Android settings to tap, or use the code.</p>';
    if (k === 'unsupported' || k === 'nohce') return '<p class="meta" role="status">This phone cannot tap to share. Use the code.</p>';
    return '<p class="meta" role="status">Tap to share works between Android phones with NFC in the app. Anyone can use the code.</p>';
  }
  O.views.tap = function () {
    var s = T.session, head = O.subHeader('', 'Tap to meet', 'Share your card with someone in front of you. Nothing connects until you both say yes.');
    var note = T.notice ? '<p class="notice" role="status">' + esc(T.notice) + '</p>' : '', err = T.err ? '<p class="notice" role="alert">' + esc(T.err) + '</p>' : '';
    if (T.phase === 'done' && s && s.peer) return head + '<div class="card tap-card" role="status">' + who(s.peer) + '<p><strong>You are connected.</strong></p><div class="actions">' + button('Done', 'tapClose') + '</div></div>';
    if (T.phase === 'review' && s && s.peer) return head + err + peerCard();
    if (T.phase === 'scanning') return head + err + '<div class="card tap-card"><video id="tapVideo" class="tap-video" aria-label="Camera view for scanning a code" playsinline muted></video><p class="meta" role="status">Point the camera at their code.</p><div class="actions">' + button('Cancel', 'tapStopScan', 'sec') + '</div></div>';
    var showing = T.phase === 'showing' && s;
    var orb = '<div class="tap-orb' + (showing ? ' live' : '') + '" aria-hidden="true"><span></span></div>';
    var code = showing ? '<div class="tap-code">' + qrSvg(linkFor(T.token)) + '</div><p class="meta" role="status">Ready to share. Your code works once and expires in two minutes.</p>' + nfcLine() +
      '<div class="actions">' + button('Scan their code', 'tapScan') + button('Stop sharing', 'tapClose', 'sec') + '</div>'
      : '<p class="meta" role="status">Ready to share</p>' + '<div class="actions">' + button(T.busy ? 'Starting…' : 'Show my code', 'tapStart', '', T.busy ? ' disabled' : '') + button('Scan their code', 'tapScan', 'sec') + '</div>';
    var manual = T.manual ? '<form class="inset" id="tapPasteForm" data-form="tapPaste"><label for="tapPaste">Paste their link</label><input id="tapPaste" autocomplete="off" autocapitalize="off" spellcheck="false"><button type="submit">Use link</button></form>' : button('Paste a link instead', 'tapManual', 'link');
    return head + note + err + '<section class="card tap-card" aria-label="Tap to meet">' + orb + code + '</section>' + '<div class="card tap-more">' + manual + '</div>';
  };

  // ------------------------------------------------------------ actions
  O.DO.tapOpen = open;
  O.DO.tapStart = function () { if (!T.busy) start('qr'); };
  O.DO.tapScan = function () { if (T.session && live(T.session) && T.phase === 'showing') { clearTimeout(T.timer); stopNfc(); } scan(); };
  O.DO.tapStopScan = function () { stopCamera(); T.phase = T.session && live(T.session) && !T.session.peer ? 'showing' : 'idle'; if (T.phase === 'showing') { poll(T.gen); } O.render(); };
  O.DO.tapManual = function () { T.manual = true; O.render(); setTimeout(function () { var e = document.getElementById('tapPaste'); if (e) e.focus(); }, 0); };
  O.DO.tapClose = function () { var done = T.phase === 'done'; end(''); if (done) { state.sub = null; state.tab = 'home'; O.render(); } else O.DO.back && O.DO.back(); };
  O.FORMS.tapPaste = function () {
    var t = tokenFrom((document.getElementById('tapPaste') || {}).value); if (!t) { T.err = 'That does not look like a Tap link.'; return O.render(); }
    redeem(t);
  };
  function decide(path) {
    var s = T.session; if (!s || T.busy) return; T.busy = true; O.render();
    call('POST', '/v1/tap/sessions/' + s.id + '/' + path, {}).then(function (j) { T.busy = false; adopt(j.tap); O.render(); }, function (e) { T.busy = false; if (e && (e.code === 'EXPIRED' || e.code === 'NOT_FOUND')) end('That exchange has ended. Nothing was shared.'); else T.err = O.explain(e); O.render(); });
  }
  O.DO.tapConfirm = function () { decide('confirm'); };
  O.DO.tapReject = function () { var s = T.session; if (s && s.youConfirmed) decide('cancel'); else decide('reject'); };

  // ------------------------------------------------------------ entry points and safety
  O.tapEntry = function () {
    return '<section class="card home-sec" role="region" aria-label="Tap to meet"><h2>Tap to meet</h2><p class="meta">Meeting someone now? Share your card in person.</p><div class="actions">' + button('Open', 'tapOpen', 'sec') + '</div></section>';
  };
  O.linkHooks.push(function (u) { // a Tap link (QR scanned with the phone camera, or tapped): open the screen and show who it is from. Nothing is connected.
    var m = /^#\/tap\/([A-Za-z0-9_-]{32})$/.exec(u.hash || ''), t = m ? m[1] : u.hostname === 'tap' ? u.pathname.replace(/^\/+/, '') : '';
    if (!t || !TOKEN.test(t)) return false;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* keep going */ }
    if (state.owner === null) { try { sessionStorage.setItem('olora.tap', t); } catch (e) { /* in memory only */ } return true; }
    reset(); state.sub = null; O.go('tap'); redeem(t); return true;
  });
  O.afterRender.push(function () { // leaving the screen by any route (back, tab, sign-out) turns the camera and NFC off
    if (T.phase !== 'idle' && !(state.sub && state.sub.name === 'tap')) end('');
  });
  document.addEventListener('visibilitychange', function () { if (document.hidden && (T.scanning || T.nfcRun > 0 || T.phase === 'showing')) { stopCamera(); stopNfc(); if (T.phase === 'scanning') T.phase = 'idle'; if (T.phase === 'showing') end('Sharing stopped because the app went to the background.'); } });
  O.resetHooks.push(function () { reset(); });
  function takePending() { // a Tap link opened while signed out is used once the person is signed in
    var t = ''; try { t = sessionStorage.getItem('olora.tap') || ''; if (t) sessionStorage.removeItem('olora.tap'); } catch (e) { t = ''; }
    if (!TOKEN.test(t)) return; reset(); state.sub = null; O.go('tap'); redeem(t);
  }
  O.afterRender.push(function () { if (state.owner !== null) { var pend = ''; try { pend = sessionStorage.getItem('olora.tap') || ''; } catch (e) { pend = ''; } if (pend) setTimeout(takePending, 0); } });
  var wasShown = false;
  O.afterRender.push(function () { // each time the screen opens, learn what this phone can do (a read only; nothing is switched on)
    var on = !!(state.sub && state.sub.name === 'tap');
    if (on && !wasShown) nfcStatus().then(function (s) { T.nfc = s; if (state.sub && state.sub.name === 'tap') O.render(); });
    wasShown = on;
  });
  O.tap = { state: T, tokenFrom: tokenFrom, linkFor: linkFor };
}(window.Olora));
