(function () {
  'use strict';
  var cfg = window.APP_CONFIG || {};
  var THEME_KEY = 'olora.theme';
  function applyTheme() {
    var t = localStorage.getItem(THEME_KEY) || 'system';
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
    else document.documentElement.removeAttribute('data-theme');
    if (localStorage.getItem('olora.motion') === 'reduce') document.documentElement.setAttribute('data-motion', 'reduce'); else document.documentElement.removeAttribute('data-motion');
  }
  var KEY = 'wcim.session';
  var root = document.getElementById('app');
  var state = { draft: {}, mode: 'login', error: '', pending: Object.create(null), intro: null, list: null, loading: false, search: null, compose: null,
    tab: 'home', sub: null, conns: null, connFilter: 'all', connOpen: null, profile: null, blocks: null, load: {}, loadVersion: Object.create(null), found: null, unameCheck: null, unameVersion: 0,
    data: Object.create(null), checks: Object.create(null), owner: null, results: null,
    policy: null, consentManage: false, inbox: null, fresh: Object.create(null), allUpdates: false,
    changed: Object.create(null) }; // resources changed by an action and not yet reloaded: never saved to the device
  // Everything that belongs to one signed-in person. Wiped whenever the session's user changes (sign-out, expiry, another account).
  var marking = null; // the newest notification a "mark as read" is in flight for
  var resetHooks = [], afterRender = []; // afterRender runs right after the screen is redrawn, before scroll and focus are restored
  function wipe() {
    state.intro = state.list = state.search = state.compose = state.found = state.unameCheck = state.results = state.sub = null;
    state.conns = state.profile = state.blocks = null; state.load = {}; state.data = Object.create(null); state.draft = {}; state.checks = Object.create(null);
    csrfSet(''); state.pending = Object.create(null); state.connFilter = 'all'; state.changed = Object.create(null); forget();
    state.policy = state.inbox = null; state.consentManage = state.allUpdates = state.checkAccount = false; state.moderation = null; state.fresh = Object.create(null); marking = null;
    stopTelegram(); state.setupInfo = null; state.secSent = null; try { localStorage.removeItem('olora.setupOk'); localStorage.removeItem('olora.access'); localStorage.removeItem('olora.staff'); } catch (e) { /* ignore */ }
    state.step = null; state.country = null; state.setupView = null; state.inboxFilter = null; state.orbMin = false; state.orbMode = 'all'; state.orbListOpen = false; state.moreOpen = false;
    Object.keys(state.loadVersion).forEach(function (k) { state.loadVersion[k] += 1; delete quiet[k]; }); // late answers for the previous person are ignored
    resetHooks.forEach(function (f) { f(); });
  }

  function load(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  // ---- saved data: the last answers for this person, kept on this device so the next launch shows them at once ----
  var CACHE = 'olora.cache', CACHE_MS = 14 * 24 * 60 * 60 * 1000; // two weeks: an older copy is still better than an empty screen while the server wakes; it is refreshed on every answer
  var FIELD = { profile: 'profile', conns: 'conns', intros: 'list', inbox: 'inbox', blocks: 'blocks', policy: 'policy' };
  var KEPT = ['profile', 'conns']; // only these two are written to the device; introduction messages and updates are never stored here
  // More saved answers for the same person (people on Home, insights), so a cold server never leaves the Home empty. Same rules as above: this person only, two weeks, wiped on sign-out.
  var appRan = false, awake = { ok: false, at: 0, busy: false, waiters: [] }, WARM = 'olora.warm', WARM_KEYS = ['week', 'trust', 'finding', 'notifprefs', 'uniMine', 'mydisc']; // own settings and status, so that these screens open with their buttons; never documents, messages or sessions
  function warmGet(name) { var c = load(WARM), s = load(KEY); if (!c || !s || c.userId !== s.userId || !c.data || !(Date.now() - c.at < CACHE_MS)) return null; if (s.expiresAt && new Date(s.expiresAt).getTime() <= Date.now()) return null; return c.data[name] || null; }
  function warmSet(name, v) { var s = load(KEY); if (!s || !s.userId || v === undefined || v === null) return; var c = load(WARM); if (!c || c.userId !== s.userId) c = { userId: s.userId, at: Date.now(), data: {} }; c.data[name] = v; c.at = Date.now(); save(WARM, c); }
  function forget() { try { localStorage.removeItem(WARM); localStorage.removeItem(CACHE); } catch (e) { /* storage unavailable */ } }
  function hydrate(userId) {
    var c = load(CACHE); if (!c) return;
    var s = load(KEY), over = !!(s && s.expiresAt && new Date(s.expiresAt).getTime() <= Date.now()); // an expired sign-in shows nothing saved
    if (over || c.userId !== userId || !c.data || !(Date.now() - c.at < CACHE_MS)) { forget(); return; }
    KEPT.forEach(function (k) { if (c.data[k]) state[FIELD[k]] = c.data[k]; });
  }
  /** Called only after the server has answered. Anything an action has just changed stays out until it is loaded again. */
  function persist() {
    var s = load(KEY); if (!s || !s.userId || s.userId !== state.owner) return;
    var data = {}; KEPT.forEach(function (k) { if (!state.changed[k] && state[FIELD[k]]) data[k] = state[FIELD[k]]; });
    save(CACHE, { userId: s.userId, at: Date.now(), data: data });
  }
  var ACCESS_KEY = 'olora.staff'; // its own name: "olora.access" belongs to the permission step (network.js), which used to overwrite this and make the Admin button come late
  function rememberAccess() { try { var t = state.data.trust, s = load(KEY); if (t && t.access && s && s.userId) localStorage.setItem(ACCESS_KEY, JSON.stringify({ who: s.userId, roles: t.access.staffRoles || [], inst: !!t.access.institutionAdmin })); } catch (e) { /* a hint only */ } }
  /** What this device last learned about staff access, so the profile does not grow new cards after it first paints. Never used to allow anything. */
  function accessHint() { try { var h = JSON.parse(localStorage.getItem(ACCESS_KEY) || 'null'), s = load(KEY); return h && s && h.who === s.userId ? { staffRoles: h.roles || [], institutionAdmin: !!h.inst } : null; } catch (e) { return null; } }
  function held(k) { return FIELD[k] ? !!state[FIELD[k]] : state.data[k] !== undefined; }

  // ---- haptics ----
  // The Android app plays the phone's own predefined effects (OloraTouch). An app installed before that existed uses the
  // Capacitor effects; a browser that can vibrate gets a very short pulse. The phone's own touch settings are respected.
  var PULSE = { tick: 8, detent: 4, grab: 6, threshold: 14, thresholdOff: 6, select: 12, toggleOn: 12, toggleOff: 8, impact: 18, success: [10, 60, 14], warning: [24, 60, 24] };
  function haptic(kind) {
    try {
      var c = cap(), own = c && c.OloraTouch, h = c && c.Haptics, p;
      if (own) p = own.play({ kind: kind });
      else if (h) {
        if (kind === 'detent' || kind === 'thresholdOff') return; // the older effects are too long to repeat while moving: none is better than a buzz
        p = kind === 'success' || kind === 'warning' ? h.notification({ type: kind.toUpperCase() }) : h.impact({ style: kind === 'impact' ? 'MEDIUM' : 'LIGHT' });
      } else if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(PULSE[kind] || PULSE.tick);
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* no haptics on this device */ }
  }
  /** A question before something that cannot easily be undone. `yes` runs only if the person presses the button named `action`. */
  var closeSheet = null;
  function sure(question, action, yes) {
    if (closeSheet) closeSheet();
    var owner = state.owner, opener = document.activeElement;
    // The screen may be redrawn while the question is open, so remember the button by what it does, not only as an element.
    var again = opener && opener.getAttribute && opener.getAttribute('data-do') ? ['data-do', 'data-id', 'data-k', 'data-arg'].map(function (a) {
      var v = opener.getAttribute(a); return v === null ? '' : '[' + a + '="' + String(v).replace(/["\\]/g, '') + '"]'; }).join('') : '';
    var d = document.createElement('dialog'); d.className = 'sheet'; d.setAttribute('aria-labelledby', 'sheetQ');
    d.innerHTML = '<p id="sheetQ">' + esc(question) + '</p><button type="button" class="danger" data-sheet="yes">' + esc(action) + '</button><button type="button" class="sec" data-sheet="no">Cancel</button>';
    function close() {
      if (closeSheet !== close) return;
      closeSheet = null; if (d.open) d.close(); d.remove();
      var back = opener && opener.isConnected ? opener : again ? root.querySelector(again) : null;
      if (back && back.focus) back.focus({ preventScroll: true });
      syncBack();
    }
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    d.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sheet]');
      if (!b) { var r = d.getBoundingClientRect(); if (e.target === d && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) close(); return; } // a tap outside
      var go_ = b.getAttribute('data-sheet') === 'yes'; close();
      if (go_ && state.owner === owner) yes();
    });
    document.body.appendChild(d); closeSheet = close; haptic('impact');
    d.showModal(); d.querySelector('[data-sheet=no]').focus();
    syncBack();
  }

  // ---- Back: Android's button and the browser's move within Olora before they leave it ----
  /** How many steps "Back" can take from what is on screen now. */
  function depth() {
    if (state.owner === null) return (closeSheet ? 1 : 0) + (window.Olora && window.Olora.signedOut ? window.Olora.signedOut.depth() : 0);
    var n = (closeSheet ? 1 : 0) + (closeCrop ? 1 : 0);
    if (state.consentManage) return n + 1;
    if (!root.querySelector('.tabs')) return n;
    for (var s = state.sub; s; s = s.from) n++;
    if (!state.sub && state.tab === 'introductions') n += (state.compose ? 1 : 0) + (looking() ? 1 : 0);
    return n + (state.tab !== 'home' ? 1 : 0);
  }
  /** A person or a search result is open on the Introduction page, in place of the network and the requests. */
  function looking() { return !!(state.found || state.results || state.search); }
  function clearFind() { state.search = state.compose = state.found = state.results = null; delete state.draft.un; }
  function goBack() {
    if (closeSheet) closeSheet();
    else if (closeCrop) closeCrop(true);
    else if (state.owner === null) return window.Olora.signedOut.back();
    else if (state.consentManage || (state.sub && root.querySelector('.tabs'))) DO.back();
    else if (!root.querySelector('.tabs')) return false;
    else if (state.tab === 'introductions' && state.compose) DO.cancelCompose();
    else if (state.tab === 'introductions' && looking()) { clearFind(); render(); focusHeading(); }
    else if (state.tab !== 'home') { state.tab = 'home'; render(); enter(); focusHeading(); }
    else return false;
    return true;
  }
  var moving = false, movingT = null; // true while this code itself is moving through the browser's history
  function mark() { return (window.history.state && window.history.state.olora) || 0; }
  /** Keeps one browser history entry for each step Back can take. The Android app has its own button instead. */
  function syncBack() {
    if (cap() || moving) return;
    var d = depth(), at = mark();
    if (d > at) { for (var i = at + 1; i <= d; i++) window.history.pushState({ olora: i }, ''); }
    else if (d < at) { moving = true; movingT = setTimeout(function () { moving = false; }, 1000); window.history.go(d - at); }
  }
  window.addEventListener('popstate', function () {
    if (cap() || location.hash) return; // a fragment (an invitation link) is not a step back
    if (moving) { moving = false; clearTimeout(movingT); syncBack(); return; }
    var target = mark(), steps = 12;
    moving = true;
    while (depth() > target && steps-- > 0) { var before = depth(); if (!goBack() || depth() >= before) break; }
    moving = false; syncBack();
  });
  if (mark()) window.history.replaceState(null, ''); // left over from before a reload
  function apiBase() { return (cfg.apiBase || '').replace(/\/+$/, ''); } // fixed at build time; no user-editable server address
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  var MSG = { INVALID_CREDENTIALS: 'Wrong email or password.', EMAIL_TAKEN: 'That email is already registered.', RATE_LIMITED: 'Too many attempts. Wait a minute.',
    OAUTH_DISABLED: 'Google sign-in is not enabled on the server.', UNAUTHENTICATED: 'Session expired. Please sign in again.', INVALID_INPUT: 'Check the fields and try again.', NOT_FOUND: 'Not found.', FORBIDDEN: 'Not allowed.',
    INVALID_STATE: 'That action is not available right now.', DUPLICATE_OPEN: 'An open request for this already exists.', EXPIRED: 'This request has expired.',
    NOT_ELIGIBLE: 'No eligible introduction path.', IDEMPOTENCY_CONFLICT: 'Conflicting retry. Try again.', TOO_MANY_OPEN: 'Too many open requests.', INTERNAL: 'Server error.', UNAVAILABLE: 'Could not sign you out on the server. You are still signed in. Try again.',
    ALREADY_CONNECTED: 'You already have a connection or pending request with this person.', USERNAME_TAKEN: 'That username is taken.', USERNAME_COOLDOWN: 'You changed your username recently. Try again later.',
    PROFILE_PRIVATE: 'Turn on "Let people find me" in Privacy first.', QUOTA_EXCEEDED: 'You reached a limit. Try again later.',
    SIGNUP_DISABLED: 'New email accounts are not open. Use Google to create an account.', CODE_REQUIRED: 'Confirm your email with a code to create the account. Reload and try again.',
    PASSKEY_FAILED: 'That passkey did not work. Try again, or sign in another way.', PASSKEYS_OFF: 'Passkeys are not switched on for this server.', REAUTH_REQUIRED: 'Sign in again to do this.', PASSWORD_SAME: 'Choose a password different from the current one.', TERMS_REQUIRED: 'Accept the current terms to continue.',
    ACCOUNT_RESTRICTED: 'Your account is restricted. See Profile → Verification → Help.', CONTACT_NOT_VERIFIED: 'Confirm your email first (Profile → Verification).',
    DELIVERY_UNAVAILABLE: 'The email could not be sent. No code was created; try again later.', CODE_INVALID: 'That code is wrong, used or expired.',
    REVIEW_UNAVAILABLE: 'Identity checks are not available on this server.', CONFLICT_OF_INTEREST: 'You cannot decide a case that involves you or your own earlier decision.',
    NOT_APPOINTABLE: 'This member cannot be made an administrator.', ALREADY_EXISTS: 'This already exists.', COOLDOWN: 'Please wait before trying this again. A recently declined request cannot be repeated yet.', LAST_ADMIN: 'You are the only administrator, or you were removed. This cannot be done.' };

  // fetch with a hard timeout so a sleeping/cold Render server can never leave the spinner on forever.
  function fetchT(url, opts, ms) {
    var ctl = window.AbortController ? new AbortController() : null, t = null;
    if (ctl) { opts = Object.assign({}, opts, { signal: ctl.signal }); t = setTimeout(function () { ctl.abort(); }, ms || 40000); }
    return fetch(url, opts).then(function (r) { clearTimeout(t); return r; },
      function (e) { clearTimeout(t); throw e; });
  }
  function csrfGet() { try { return sessionStorage.getItem('olora.csrf') || ''; } catch (e) { return ''; } }
  function csrfSet(v) { try { if (v) sessionStorage.setItem('olora.csrf', v); else sessionStorage.removeItem('olora.csrf'); } catch (e) { /* the next change fetches it again */ } }
  /** The free server sleeps. While it starts, requests fail with no answer, time out, or get a 502/503/504 page from the host. */
  function wakingCode(c) { return c === 'NETWORK' || c === 'TIMEOUT' || c === 'HTTP_502' || c === 'HTTP_503' || c === 'HTTP_504'; }
  /** A read that failed because the server was asleep waits for it to wake, then asks once more, so a cold start looks like a slow load and not an error. */
  function call(method, path, body, extra) {
    return callOnce(method, path, body, extra).catch(function (e) {
      if (method !== 'GET' || (extra && extra.once) || !e || !wakingCode(e.code) || navigator.onLine === false) throw e;
      return wakeWait(90000).then(function () { return callOnce(method, path, body, extra); }, function () { throw e; });
    });
  }
  function callOnce(method, path, body, extra) {
    var base = apiBase();
    if (!base) return Promise.reject({ code: 'NO_API' });
    var s = load(KEY), h = {}, viaCookie = !!(s && s.cookie && !(extra && extra.anon));
    if (body !== undefined && body !== null) h['Content-Type'] = 'application/json';
    if (s && s.token && !(extra && extra.anon)) h.Authorization = 'Bearer ' + s.token;
    if (extra && extra.idem) h['Idempotency-Key'] = extra.idem;
    // Cookie session: the browser sends the cookie itself; changes also carry the CSRF value, fetched once for a tab that does not have it yet.
    var ready = !viaCookie || method === 'GET' || csrfGet() ? Promise.resolve() : fetchT(base + path.replace(/\/v1\/.*/, '/v1/auth/csrf'), { credentials: 'include' }, 15000).then(function (r) { return r.json(); }).then(function (j) { if (j && j.csrf) csrfSet(j.csrf); }, function () {});
    if (viaCookie) h['X-CSRF'] = csrfGet() || '';
    return ready.then(function () { if (viaCookie && !h['X-CSRF']) h['X-CSRF'] = csrfGet() || ''; return fetchT(base + path, { method: method, headers: h, credentials: cfg.cookieSession === true && !cap() ? 'include' : 'same-origin', body: body !== undefined && body !== null ? JSON.stringify(body) : undefined }, (extra && extra.ms) || 40000); })
      .catch(function (e) { throw { code: e && e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK' }; })
      .then(function (r) {
        if (r.status === 204) return {};
        // An answer cut off part-way is a failed request, never an empty success.
        return r.json().catch(function () { if (r.ok) throw { code: 'NETWORK' }; return {}; }).then(function (j) {
          if (!r.ok) {
            if (window.OloraHealth) window.OloraHealth.server(method, path, r.status);
            if (r.status === 401 && !(extra && (extra.anon || extra.keep)) && j && j.error && j.error.code === 'UNAUTHENTICATED') { localStorage.removeItem(KEY); setTimeout(function () { try { render(); } catch (e) { /* the watchdog repaints */ } }, 0); }
            if (j && j.error && j.error.code === 'TERMS_REQUIRED') termsChanged();
            if (j && j.error && j.error.code === 'ACCOUNT_RESTRICTED') restricted();
            throw { code: (j && j.error && j.error.code) || 'HTTP_' + r.status, status: r.status, detail: j && j.error && j.error.detail };
          }
          return j;
        });
      });
  }
  function explain(e) {
    var m; if (window.OloraHealth) window.OloraHealth.thrown(e); // a mistake in our own code ends here as "Something went wrong"
    if (e && e.code === 'NO_API') m = 'This build has no server configured.';
    else if (e && e.code === 'OAUTH_STATE') m = 'Google sign-in did not complete. Please try again.';
    else if (e && e.code === 'OAUTH_EXCHANGE') m = 'Google sign-in did not complete. Please try again.';
    else if (e && e.code === 'OAUTH_NETWORK') m = 'Could not reach Google sign-in. Check your connection and try again.';
    else if (e && e.code === 'NETWORK') m = navigator.onLine === false ? 'You are offline. Check your connection.' : 'Cannot reach the server.';
    else if (e && wakingCode(e.code)) m = 'Olora is taking a while to answer. Try again in a moment.';
    else m = MSG[e && e.code] || 'Something went wrong.';
    return m;
  }
  function isBusy(key) { return !!state.pending[key]; }
  function run(fn, key) {
    key = key || 'action';
    if (isBusy(key)) return Promise.resolve();
    state.pending[key] = true; state.error = ''; render();
    var slow = setTimeout(function () { if (isBusy(key)) toast('This is taking longer than expected. The server may be waking up.', true, true); }, 8000);
    return Promise.resolve().then(fn).then(function () {
      // Whatever the action marked as out of date must not be written back to the device as it was.
      KEPT.forEach(function (k) { if (k in state.load && state.load[k] === undefined) state.changed[k] = true; });
      persist();
    }).catch(function (e) { if (e && e.said) return; state.error = explain(e); toast(state.error); state.error = ''; }).then(function () {
      clearTimeout(slow); delete state.pending[key]; render();
    });
  }


  // ---- Google sign-in through Supabase (PKCE, no SDK) ----
  var PKCE = 'wcim.pkce';
  function b64url(buf) { var s = ''; new Uint8Array(buf).forEach(function (b) { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function randomVerifier() { var a = new Uint8Array(48); crypto.getRandomValues(a); return b64url(a); }
  // The camera was refused. Three different reasons, three different ways out: an app from before the camera was declared can never open it, so sending someone to a switch that does not exist would be wrong.
  function cameraOff() { var c = window.Olora.cap(); return !c ? { text: 'The camera is blocked for this website. Tap the icon beside the address, allow the camera, then try again.' } : c.OloraGallery && typeof c.OloraGallery.openSettings === 'function' ? { text: 'The camera is off for Olora. Turn on Camera in your phone’s settings, then try again.', settings: true } : { text: 'This version of the app cannot open the camera. Get the newest Olora app, or open heyolora.com in Chrome and sign in with the same account. Everything you sent is kept for an hour.' }; }
  function cap() { return window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() ? window.Capacitor.Plugins : null; }
  function redirectUri() { return cap() ? (cfg.appScheme || 'olora') + '://auth/callback' : location.origin + location.pathname; }
  function oauthEnabled() { return !!(cfg.supabaseUrl && cfg.supabaseAnonKey && window.crypto && crypto.subtle); }
  /** Returns the access token of a Google sign-in made only to prove who is here (see google.confirm): nobody is signed in, out or switched by it. */
  var googleConfirmed = null;
  function startGoogle(purpose) {
    var verifier = randomVerifier(), stateVal = randomVerifier().slice(0, 24);
    try { if (apiBase()) fetchT(apiBase() + '/healthz', { method: 'GET' }, 60000).catch(function () {}); } catch (e) { /* the API wakes while Google asks */ }
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function (d) {
      localStorage.setItem(PKCE, JSON.stringify({ v: verifier, s: stateVal, t: Date.now(), p: purpose || '', u: purpose ? (load(KEY) || {}).userId : '' }));
      var u = cfg.supabaseUrl.replace(/\/+$/, '') + '/auth/v1/authorize?provider=google&flow_type=pkce&code_challenge=' + b64url(d) +
        '&code_challenge_method=s256&redirect_to=' + encodeURIComponent(redirectUri() + '?wcim_state=' + encodeURIComponent(stateVal));
      var c = cap();
      
      if (c && c.Browser) return c.Browser.open({ url: u });
      location.href = u;
    });
  }
  function finishGoogle(code, stateVal) {
    var saved = null; try { saved = JSON.parse(localStorage.getItem(PKCE) || 'null'); } catch (e) { /* none */ }
    localStorage.removeItem(PKCE);
    if (!saved || !stateVal || Date.now() - saved.t > 10 * 60 * 1000 || saved.s !== stateVal) { return Promise.reject({ code: 'OAUTH_STATE' }); }
    
    return fetchT(cfg.supabaseUrl.replace(/\/+$/, '') + '/auth/v1/token?grant_type=pkce', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseAnonKey },
      body: JSON.stringify({ auth_code: code, code_verifier: saved.v }) }, 20000)
      .catch(function () { throw { code: 'OAUTH_NETWORK' }; })
      .then(function (r) { if (!r.ok) { throw { code: 'OAUTH_EXCHANGE', status: r.status }; } return r.json(); })
      .then(function (j) {
        if (saved.p) { if (!googleConfirmed || (load(KEY) || {}).userId !== saved.u) throw { code: 'OAUTH_STATE' }; googleConfirmed(saved.p, j.access_token); return null; }
        var go = function () { return call('POST', '/v1/auth/oauth/supabase', { accessToken: j.access_token }, { anon: true }); }; var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); }; var again = function (e) { return e && (e.code === 'NETWORK' || e.code === 'TIMEOUT'); }; return go().catch(function (e) { if (!again(e)) throw e; return wait(1500).then(go).catch(function (e2) { if (!again(e2)) throw e2; return wait(4000).then(go); }); }); })
      .then(function (j) { if (j) signedIn(j); });
  }
  // Deep links: olora://introduction/<id> (also ?intro=<id> on the web) opens that introduction once signed in.
  function ss(fn) { try { return fn(window.sessionStorage); } catch (e) { return null; } }
  var UUID = /^[0-9a-fA-F-]{8,64}$/;
  function introFromUrl(u) {
    var id = u.hostname === 'introduction' ? u.pathname.replace(/^\/+/, '') : (u.searchParams.get('intro') || '');
    return UUID.test(id) ? id : '';
  }
  function handleDeepLink(href) {
    var u; try { u = new URL(href); } catch (e) { return false; }
    if (u.protocol !== (cfg.appScheme || 'olora') + ':' && !/^https?:$/.test(u.protocol)) return false;
    if (linkHooks.some(function (f) { return f(u); })) { render(); return true; }
    var id = introFromUrl(u);
    if (!id) return false;
    save('wcim.pending', id);
    state.intro = null; render();
    return true;
  }
  var linkHooks = [], authHooks = [];
  var lastCode = '';
  function handleCallbackUrl(href) {
    var u; try { u = new URL(href); } catch (e) { return false; }
    var code = u.searchParams.get('code'), st = u.searchParams.get('wcim_state');
    if (!code) return false;
    
    if (code === lastCode) return true;
    lastCode = code;
    run(function () { return finishGoogle(code, st); }, 'auth');
    return true;
  }

  var STATUS = { pending_connector: ['Waiting for connector', ''], pending_target: ['Waiting for target', ''], accepted: ['Accepted', 'ok'], declined: ['Declined', 'bad'], cancelled: ['Cancelled', 'mute'], expired: ['Expired', 'mute'] };
  var GLOGO = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
  var toastT = null;
  function toast(msg, ok, quiet) {
    if (!quiet) haptic(ok ? 'success' : 'warning');
    var old = document.getElementById('toast'); if (old) old.remove();
    var t = document.createElement('div'); t.id = 'toast'; t.className = 'toast' + (ok ? ' ok' : ''); t.setAttribute('role', ok ? 'status' : 'alert'); t.setAttribute('aria-live', ok ? 'polite' : 'assertive'); t.textContent = msg;
    document.body.appendChild(t); clearTimeout(toastT); toastT = setTimeout(function () { t.remove(); }, 4200);
  }
  function spin(on, label) { return on ? '<span class="spin" aria-hidden="true"></span>' : label; }

  // Replace the view without losing keyboard focus, text selection or page position.
  // The app remains intentionally framework-free; this removes a common full-render UX regression.
  var lastMarkup = null;
  function setView(markup) {
    if (markup === lastMarkup && root.firstChild) return; // nothing changed: leave the screen alone, so nothing blinks or restarts
    lastMarkup = markup;
    var active = document.activeElement;
    var activeId = active && root.contains(active) ? active.id : '';
    var activeDo = '';
    if (!activeId && active && root.contains(active) && active.getAttribute('data-do')) {
      activeDo = '[data-do="' + active.getAttribute('data-do') + '"]' + ['data-id', 'data-k', 'data-to', 'data-arg'].map(function (a) {
        var v = active.getAttribute(a); return v === null ? '' : '[' + a + '="' + String(v).replace(/["\\]/g, '') + '"]'; }).join('');
    }
    var onHeading = !!(active && root.contains(active) && active.hasAttribute('data-heading')); // keep it there when late data redraws the screen
    var onIntro = active && root.contains(active) ? active.getAttribute('data-intro') : null; // an opened introduction card keeps focus
    var selection = null;
    if (activeId && typeof active.selectionStart === 'number') {
      selection = { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection };
    }
    var scrollY = window.scrollY || 0;
    var held = active && root.contains(active) ? active : null;
    root.innerHTML = markup;
    if (onHeading) { var head = root.querySelector('[data-heading]'); if (head) head.focus({ preventScroll: true }); }
    if (onIntro) { var cardAgain = root.querySelector('[data-intro="' + onIntro.replace(/["\\]/g, '') + '"]'); if (cardAgain) cardAgain.focus({ preventScroll: true }); }
    afterRender.forEach(function (f) { f(root); });
    if (held && held.isConnected) held.focus({ preventScroll: true }); // an element that was moved back in, such as the orb
    if (activeId) {
      var next = document.getElementById(activeId);
      if (next && !next.disabled) {
        next.focus({ preventScroll: true });
        if (selection && typeof next.setSelectionRange === 'function') {
          try { next.setSelectionRange(selection.start, selection.end, selection.direction); } catch (e) {}
        }
      }
    }
    if (activeDo) { var again = root.querySelector(activeDo); if (again && !again.disabled) again.focus({ preventScroll: true }); }
    if (Math.abs((window.scrollY || 0) - scrollY) > 2) window.scrollTo(0, scrollY);
  }

  function flush() { if (state.error) { toast(state.error); state.error = ''; } }

  /** A new session from any way of signing in (web/signin.js, or Google above). */
  function signedIn(j) {
    arriving = true;
    // Website with cookie sessions switched on and a server that sets the cookie: no token is kept where a page script could read it.
    if (cfg.cookieSession === true && !cap() && j.csrf) { csrfSet(j.csrf); save(KEY, { userId: j.userId, expiresAt: j.expiresAt, cookie: true }); }
    else save(KEY, { token: j.token, userId: j.userId, expiresAt: j.expiresAt });
    clearDraft('em', 'pw', 'dn');
  }

  // ================================================================ helpers
  function when(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); }
  var TYPES = { acquaintance: 'Acquaintance', colleague: 'Colleague', classmate: 'Classmate', family: 'Family', community_member: 'Community member' };
  function typeOpts() { return Object.keys(TYPES).map(function (k) { return '<option value="' + k + '">' + esc(TYPES[k]) + '</option>'; }).join(''); }
  function safeAvatarUrl(value) {
    if (typeof value !== 'string' || value.length > 500) return '';
    if (/^\/v1\/avatars\/[A-Za-z0-9_-]{43}$/.test(value)) return apiBase() + value; // an uploaded photo, served by the API
    try {
      var u = new URL(value), host = u.hostname.toLowerCase();
      if (u.protocol !== 'https:' || u.username || u.password || !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return '';
      // Avatar URLs must use a public DNS hostname; reject IP literals and local/private address forms.
      if (host.charAt(0) === '[' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.indexOf(':') >= 0) return '';
      return u.href;
    } catch (e) { return ''; }
  }
  function avatar(p) {
    var u = safeAvatarUrl(p && p.avatarUrl), first = esc(String((p && p.displayName) || '?').trim().charAt(0).toUpperCase() || '?');
    if (u) return '<img class="av" src="' + esc(u) + '" alt="" referrerpolicy="no-referrer" loading="lazy" data-in="' + first + '" data-ph="av ph">';
    return '<span class="av ph" aria-hidden="true">' + first + '</span>';
  }
  /** A photo that cannot be loaded is never shown as a broken picture: the letter takes its place, and the photo is tried once more a little later. */
  document.addEventListener('error', function (ev) {
    var im = ev.target; if (!im || im.tagName !== 'IMG' || !im.getAttribute('data-ph') || !im.parentNode) return;
    var s = document.createElement('span'); s.className = im.getAttribute('data-ph'); s.setAttribute('aria-hidden', 'true'); s.textContent = im.getAttribute('data-in') || '?'; im.parentNode.replaceChild(s, im);
    if (im.getAttribute('data-again')) return;
    setTimeout(function () { if (!s.isConnected) return; var n = im.cloneNode(), t = new Image(); n.setAttribute('data-again', '1'); t.referrerPolicy = 'no-referrer'; t.onload = function () { if (s.isConnected) s.parentNode.replaceChild(n, s); }; t.src = im.src; }, 6000);
  }, true);
  function cleanUsername(v) { return String(v || '').trim().replace(/^@/, '').toLowerCase(); }
  function handleOf(p) { return p && p.username ? '<span class="handle">@' + esc(p.username) + '</span>' : ''; }
  function copy(text, okMsg) {
    var ok = function () { toast(okMsg || 'Copied', true); }, bad = function () { toast('Copy failed. Select the text and copy it manually.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, bad);
    else { var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); ok(); } catch (e) { bad(); } ta.remove(); }
  }
  function status(code) { return code === 'permission' ? 'You do not have access to this.' : explain({ code: code }); }

  // One loader per resource: loading / error (with retry) / loaded. Data stays visible while it reloads.
  var RES = { conns: ['/v1/connections', function (j) { state.conns = j.connections || []; }],
    profile: ['/v1/profile', function (j) { state.profile = j.profile; }], blocks: ['/v1/blocks', function (j) { state.blocks = j.blocks || []; }],
    intros: ['/v1/introductions?limit=50', function (j) { state.list = j.introductions || []; }],
    setupInfo: ['/v1/account/setup', function (j) { state.setupInfo = j.setup; }], policy: ['/v1/policy', function (j) { setPolicy(j); }], phone: ['/v1/contact/phone', function (j) { state.data.phone = j.contact; if (j.contact.phone) rememberPhone(); }], mine: ['/v1/moderation/me', function (j) { state.moderation = j.moderation; }], inbox: ['/v1/notifications', function (j) { state.inbox = j; }] };
  var quiet = Object.create(null); // asked for ahead of time: nothing is drawn again for an answer unless a screen asked for it as well
  function need(key) {
    if (state.load[key]) { if (state.load[key] === 'loading') delete quiet[key]; return; }
    var version = (state.loadVersion[key] || 0) + 1; state.loadVersion[key] = version;
    state.load[key] = 'loading';
    call('GET', RES[key][0]).then(function (j) {
      if (state.loadVersion[key] !== version) return;
      RES[key][1](j); state.load[key] = 'ok'; delete state.changed[key]; persist(); if (key === 'trust') rememberAccess();
    }, function (e) {
      if (state.loadVersion[key] !== version) return;
      var code = e && e.status === 403 && e.code !== 'TERMS_REQUIRED' && e.code !== 'ACCOUNT_RESTRICTED' ? 'permission' : (e && e.code) || 'NETWORK';
      var passing = !e || !e.status || e.status >= 500 || e.status === 429; // no answer, or "not now": what is already shown stays
      if (passing && held(key)) { state.load[key] = 'old:' + code; return; }
      state.load[key] = 'err:' + code;
      if (e && e.status === 403 && KEPT.indexOf(key) >= 0) { state[FIELD[key]] = null; state.changed[key] = true; forget(); }
    }).then(function () { if (state.loadVersion[key] !== version) return; var q = quiet[key]; delete quiet[key]; if (!q) render(); });
  }
  /** Moving between tabs reuses what was loaded in the last 15 seconds. Anything changed by an action is marked stale directly, so it is never skipped. */
  function stale() { for (var i = 0; i < arguments.length; i++) { var key = arguments[i]; state.loadVersion[key] = (state.loadVersion[key] || 0) + 1; state.load[key] = undefined; delete quiet[key]; } } // the next answer is a new one, and it is drawn
  // ---------------------------------------------------------------- placeholders shaped like what is coming
  function bar(cls) { return '<span class="sk ' + (cls || '') + '"></span>'; }
  function times(n, f) { var out = ''; for (var i = 0; i < n; i++) out += f(i); return out; }
  var SHAPE = {
    people: function (n) { return '<div class="card sk-card">' + times(n || 3, function () { return '<span class="sk-row">' + bar('sk-av') + '<span class="sk-lines">' + bar('w55') + bar('w35') + '</span>' + bar('sk-pill') + '</span>'; }) + '</div>'; },
    list: function (n) { return '<div class="card sk-card">' + times(n || 4, function (i) { return '<span class="sk-item">' + bar(i % 2 ? 'w35' : 'w55') + '</span>'; }) + '</div>'; },
    intros: function (n) { return times(n || 2, function () { return '<div class="card sk-card"><span class="sk-row">' + '<span class="sk-lines">' + bar('w55') + bar('w80') + '</span>' + bar('sk-pill') + '</span>' + bar('sk-block') + '<span class="sk-pair">' + bar('sk-btn') + bar('sk-btn') + '</span></div>'; }); },
    form: function () { return '<div class="card sk-card">' + bar('w35') + bar('sk-field') + bar('w80') + bar('sk-btn') + '</div>'; },
  };
  /** Said aloud as loading; the shapes themselves are hidden from screen readers. */
  function waiting(inner) { return '<div class="skeleton" role="status"><span class="sr">Loading…</span><div aria-hidden="true">' + inner + '</div></div>'; }
  /** Inside a screen: `title` is the heading of the section being loaded, if it has one. */
  function skeleton(title, shape) { return (title ? '<h2 class="sect">' + esc(title) + '</h2>' : '') + waiting(SHAPE[shape || 'people']()); }
  /** A whole tab, for a launch with nothing saved on the device yet. */
  function skeletonPage(tab) {
    // The thread, the orb and the introduction picture stay on screen while the server wakes: only what has to come from it is a placeholder.
    var say = '<p class="lead" role="status">Connecting to Olora…</p>';
    if (tab === 'home') return { top: '<header class="page"><h1 tabindex="-1" data-heading>' + esc(greeting()) + '</h1></header><section class="card home-moment" data-mood="loading" aria-label="Your network">' + thread(0) + say + '</section>', rest: SHAPE.list(2) };
    if (tab === 'connections' && window.Olora.orbWaiting) return { top: pageHead('Connections', 'People you know. Both of you confirm.') + window.Olora.orbWaiting(), rest: SHAPE.people(3) };
    if (tab === 'introductions') return { top: pageHead('Introduction', 'Nobody is introduced until each person agrees.') + '<div class="constel-slot"></div>', rest: SHAPE.intros(1) };
    return { top: '', rest: placeholders(tab) };
  }
  function placeholders(tab) {
    var title = '<span class="sk-title">' + bar('sk-h1') + '</span>';
    if (tab === 'home') return '<span class="sk-title">' + bar('sk-h1') + '</span>' + bar('w55') + SHAPE.list(2);
    if (tab === 'connections') return title + '<span class="sk-seg">' + times(4, function () { return bar(); }) + '</span>' + SHAPE.people(3);
    if (tab === 'introductions') return title + SHAPE.intros(2);
    if (tab === 'profile') return '<span class="sk-me">' + bar('sk-face') + '<span class="sk-lines">' + bar('w55') + bar('w35') + bar('w80') + '</span></span><span class="sk-pair">' + bar('sk-btn') + bar('sk-btn') + '</span>' + SHAPE.list(4);
    return title + '<span class="sk-stage">' + bar('sk-orb') + '</span>' + SHAPE.form() + SHAPE.list(2);
  }
  /** The header and tabs, as they will be, around placeholders for the chosen tab. */
  var waitingSince = 0; // so that a redraw part-way through does not start the "still connecting" delay again
  function loadingView() {
    if (!waitingSince) waitingSince = Date.now(); var pg = skeletonPage(state.sub ? 'sub' : state.tab);
    return chrome('<div class="view-shell" data-loading>' + pg.top + waiting(pg.rest) +
      '<p class="meta center sk-slow' + (Date.now() - waitingSince >= 6000 ? ' now' : '') + '">Still connecting. The server may be waking up, which can take a minute.</p></div>', false);
  }
  /** Shown when the server could not be reached and saved or earlier data is on screen. */
  function offlineNote() {
    var old = Object.keys(state.load).filter(function (k) { return String(state.load[k]).indexOf('old:') === 0; });
    if (!old.length) return '';
    var why = state.load[old[0]].slice(4);
    return '<div class="offline" role="status"><span>' + esc(why === 'NETWORK' ? 'Cannot reach the server.' : status(why)) + ' Showing what was last loaded.</span><button type="button" class="sec small" data-do="refresh">Try again</button></div>';
  }
  /** Once the first screen stands and the server is awake, the screens behind it are asked for quietly, one after another, so they open with all their buttons. Once per launch. */
  var AHEAD = [['trust', '/v1/trust', 'trust'], ['checks', '/v1/checks', 'checks'], ['finding', '/v1/finding', 'finding'], ['phone', '/v1/contact/phone', 'contact'], ['security', '/v1/account/security', 'security'], ['notifprefs', '/v1/notifications/preferences', 'preferences'], ['uniMine', '/v1/me/universities', 'universities'], ['mydisc', '/v1/profile/discovery', 'discovery']], aheadFor = null;
  function ahead() {
    if (aheadFor === state.owner || state.load.profile !== 'ok') return; var who = aheadFor = state.owner, i = 0;
    (function next() { setTimeout(function () { if (state.owner !== who || i >= AHEAD.length) return; var a = AHEAD[i]; if (document.hidden || awake.busy) return next(); i++; if (!state.load[a[0]]) { quiet[a[0]] = true; res(a[0], a[1], a[2]); } next(); }, i ? 350 : 1500); }());
  }
  /** Ask again for everything that could not be refreshed. */
  function retryOld() {
    var any = false;
    Object.keys(state.load).forEach(function (k) { if (String(state.load[k]).indexOf('old:') === 0) { stale(k); any = true; } });
    if (any) render();
  }
  function panel(key, title, body, emptyMsg, isEmpty) {
    var st = state.load[key] || 'loading';
    if (st.indexOf('err:') === 0) return '<div class="card"><h2>' + esc(title) + '</h2><p class="empty" role="alert">' + esc(status(st.slice(4))) + '</p><button type="button" class="sec" data-do="retry" data-k="' + key + '">Try again</button></div>';
    if (st === 'loading' && !held(key)) return skeleton('', key === 'intros' ? 'intros' : 'people');
    if (isEmpty) return '<div class="card"><h2>' + esc(title) + '</h2><p class="empty">' + esc(emptyMsg) + '</p></div>';
    return body;
  }

  /** A server resource owned by a screen: returns the data (or undefined while first loading) and starts the request if needed. */
  function res(key, url, field) {
    if (!RES[key]) RES[key] = [url, function (j) { state.data[key] = field ? j[field] : j; if (WARM_KEYS.indexOf(key) >= 0) warmSet(key, state.data[key]); }];
    if (state.data[key] === undefined && WARM_KEYS.indexOf(key) >= 0) { var w = warmGet(key); if (w) state.data[key] = w; } // shown at once; the fresh answer replaces it
    need(key); return state.data[key];
  }
  /** Loading, error-with-retry, or content, for one or more resources. `specs` is [[key, url, field], …]. */
  function loaded(title, specs, body) {
    var values = specs.map(function (x) { return res(x[0], x[1], x[2]); });
    for (var i = 0; i < specs.length; i++) {
      var st = state.load[specs[i][0]] || '';
      if (st.indexOf('err:') === 0) return '<div class="card"><h2>' + esc(title) + '</h2><p class="empty" role="alert">' + esc(status(st.slice(4))) + '</p><button type="button" class="sec" data-do="retry" data-k="' + esc(specs[i][0]) + '">Try again</button></div>';
    }
    if (values.some(function (v) { return v === undefined; })) return skeleton(title, 'list');
    return body.apply(null, values);
  }
  /** Asks the server again for everything this screen shows. What is on screen stays until the answers arrive. */
  function refresh() {
    stale.apply(null, Object.keys(state.load).filter(function (k) { return state.load[k] && state.load[k] !== 'loading'; }));
    render();
    return new Promise(function (done) {
      var until = Date.now() + 20000;
      (function wait() {
        var busy = Object.keys(state.load).some(function (k) { return state.load[k] === 'loading'; });
        if (busy && Date.now() < until) setTimeout(wait, 120); else done(!busy && !Object.keys(state.load).some(function (k) { return /^(old|err):/.test(String(state.load[k])); }));
      })();
    });
  }
  /** Mark every resource whose key starts with one of the prefixes as out of date. */
  function staleLike() {
    var prefixes = Array.prototype.slice.call(arguments);
    Object.keys(state.load).forEach(function (k) { if (prefixes.some(function (p) { return k.indexOf(p) === 0; })) stale(k); });
  }
  function focusHeading() { var h = root.querySelector('[data-heading]'); if (h) h.focus({ preventScroll: false }); }
  /** Open a screen on top of the current tab. */
  function go(name, arg) {
    var from = state.sub && state.sub.name === name ? state.sub.from : state.sub;
    state.sub = { name: name, arg: arg === undefined ? null : arg, from: from };
    render(); window.scrollTo(0, 0); focusHeading(); if (!from || from !== state.sub) enter(1);
  }
  /** Modules register screens (`views[name](arg, me)`), blocks (`hubs[tab]`), click handlers and form handlers. */
  var views = Object.create(null), hubs = Object.create(null);
  function hub(tab) { return (hubs[tab] || []).map(function (f) { return f(); }).join(''); }
  function pageHead(title, sub) { return '<header class="page"><h1 tabindex="-1" data-heading>' + esc(title) + '</h1>' + (sub ? '<p class="sub">' + esc(sub) + '</p>' : '') + '</header>'; }
  function subHeader(eyebrow, title, sub) {
    return '<button type="button" class="ghost back" data-do="back">← Back</button>' + pageHead(title, sub);
  }

  // ================================================================ introductions (unchanged semantics)
  var introExtras = [];
  /** Which inbox group an introduction belongs to for this person. */
  function introCat(i, me) {
    if (i.status === 'accepted') return 'completed';
    if (i.status === 'declined' || i.status === 'cancelled' || i.status === 'expired') return 'ended'; // closed without an introduction: kept in the history, apart from the ones that succeeded
    if ((i.connectorId === me && i.status === 'pending_connector') || (i.targetId === me && i.status === 'pending_target')) return 'needs';
    return 'waiting';
  }
  function introCard(i, me) {
    var st = STATUS[i.status] || [i.status || 'Unknown', 'mute'];
    var roles = []; if (i.requesterId === me) roles.push('requester'); if (i.connectorId === me) roles.push('connector'); if (i.targetId === me) roles.push('target');
    var acts = [], mine = introCat(i, me) === 'needs';
    if (roles.indexOf('connector') >= 0 && i.status === 'pending_connector') acts.push(['connector_accept', 'Accept request', ''], ['connector_decline', 'Decline', 'danger']);
    if (roles.indexOf('target') >= 0 && i.status === 'pending_target') acts.push(['target_accept', 'Accept request', ''], ['target_decline', 'Decline', 'danger']);
    if (roles.indexOf('requester') >= 0 && (i.status === 'pending_connector' || i.status === 'pending_target')) acts.push(['requester_cancel', 'Cancel request', 'sec full']);
    var role = roles.length ? 'Your part: ' + (roles[0] === 'requester' ? 'you asked for this' : roles[0] === 'connector' ? 'you are the person who can introduce them' : 'you are the person being introduced') : '';
    var who = i.requesterName ? (i.requesterId === me ? 'You' : i.requesterName) + ' would like to meet ' + (i.targetId === me ? 'you' : i.targetName) + (i.connectorId === me ? ', and you are the connector.' : ', through ' + i.connectorName + '.') : '';
    var outcome = i.status === 'pending_connector' ? (roles.indexOf('connector') >= 0 ? 'If you accept, the request goes to ' + (i.targetName || 'them') + ', who then decides separately. If you decline, it ends here and nothing is shared.' : 'Waiting for ' + (i.connectorName || 'the connector') + ' to decide whether to pass it on.')
      : i.status === 'pending_target' ? (roles.indexOf('target') >= 0 ? 'If you accept, you and ' + (i.requesterName || 'they') + ' are introduced and can start a conversation. If you decline, nothing is shared and ' + (i.requesterName || 'they') + ' is told only that it was declined.' : 'Waiting for ' + (i.targetName || 'them') + ' to agree. Nothing is shared until they do.')
      : i.status === 'declined' ? 'This ended with a decline. Nothing was shared, and no one needs to do anything more.'
      : i.status === 'cancelled' ? 'The requester cancelled this. Nothing was shared, and no one needs to do anything more.'
      : i.status === 'expired' ? 'No answer arrived in time, so this ended. Nothing was shared. ' + (i.requesterId === me ? 'You can send a new request.' : 'The requester can send a new request.') : '';
    var actions = acts.length ? '<div class="actions">' + acts.map(function (a) { return '<button class="' + a[2] + '" data-do="intro" data-act="' + a[0] + '" data-id="' + esc(i.id) + '"' + (isBusy('intro:' + i.id) ? ' disabled' : '') + '>' + a[1] + '</button>'; }).join('') + '</div>' : '';
    var next = outcome ? '<p class="next' + (mine ? ' mine' : '') + '">' + esc(outcome) + '</p>' : '';
    return '<div class="card' + (mine ? ' needs' : '') + '" data-intro="' + esc(i.id) + '" tabindex="-1"><div class="row"><h2>' + esc(mine ? 'Needs your answer' : 'Introduction') + '</h2><span class="pill ' + st[1] + '">' + esc(st[0]) + '</span></div>' +
      (who ? '<p class="who-line">' + esc(who) + '</p>' : '') + (mine ? next + actions : '') + (i.purpose && PURPOSE[i.purpose] ? '<p class="meta">Purpose: ' + esc(PURPOSE[i.purpose]) + '</p>' : '') + (i.message ? '<div class="msg">' + esc(i.message) + '</div>' : '') +
      (i.requesterName ? track(i, me) : '') + (mine ? '' : next) + (i.status === 'accepted' ? '<div class="notice ok" role="status"><strong>Introduced.</strong> Everyone agreed. Olora does not share anyone’s email or phone: start the conversation in a way you both choose.</div>' : '') +
      '<p class="meta">' + esc(role) + (i.expiresAt ? (role ? ' · ' : '') + 'expires ' + esc(when(i.expiresAt)) : '') + '</p>' + (mine ? '' : actions) +
      introExtras.map(function (f) { return f(i, me); }).join('') + '</div>';
  }
  var PURPOSE = { meet: 'Meet a person', career: 'Career opportunity', mentorship: 'Mentorship', business: 'Business connection', education: 'Education', collaboration: 'Collaboration', advice: 'Professional advice', other: 'Other' };
  /** Real stages only, from the server's own record: nothing is shown as done until it happened. */
  function track(i, me) {
    var ended = i.status === 'declined' || i.status === 'cancelled' || i.status === 'expired', gone = i.status === 'declined' ? 'Declined' : i.status === 'cancelled' ? 'Cancelled by the requester' : 'Expired without an answer';
    // The person looking at the card is addressed as "you", never by their own name.
    var meC = i.connectorId === me, meT = i.targetId === me;
    var cn = meC ? 'You' : (i.connectorName || 'The connector'), tn = meT ? 'You' : (i.targetName || 'The person');
    var s1 = ['Request sent', 'done', when(i.createdAt)];
    var s2 = i.connectorAcceptedAt ? [cn + ' agreed to pass it on', 'done', when(i.connectorAcceptedAt)] : i.status === 'pending_connector' ? [meC ? 'Waiting for your answer' : 'Waiting for ' + cn, 'now', meC ? 'Take the time you need' : 'They decide without pressure'] : ended ? [cn + ': ' + gone, 'end', ''] : [cn + (meC ? ' decide' : ' to decide'), 'todo', ''];
    var s3 = i.status === 'accepted' ? [tn + ' agreed', 'done', i.decidedAt ? when(i.decidedAt) : ''] : i.status === 'pending_target' ? [meT ? 'Waiting for your answer' : 'Waiting for ' + tn, 'now', meT ? 'Nothing is shared until you agree' : 'Nothing is shared until they agree'] : ended && i.connectorAcceptedAt ? [tn + ': ' + gone, 'end', ''] : [tn + (meT ? ' agree' : ' to agree'), 'todo', ''];
    var s4 = i.status === 'accepted' ? ['Introduction completed', 'done', ''] : ['Introduction completed', 'todo', ''];
    return '<ol class="track" aria-label="Progress of this introduction">' + [s1, s2, s3, s4].map(function (x) { return '<li class="' + x[1] + '"><span class="dot" aria-hidden="true"></span><span><strong>' + esc(x[0]) + '</strong>' + (x[2] ? '<small>' + esc(x[2]) + '</small>' : '') + '</span><span class="sr"> (' + (x[1] === 'done' ? 'done' : x[1] === 'now' ? 'waiting now' : x[1] === 'end' ? 'ended here' : 'not reached') + ')</span></li>'; }).join('') + '</ol>';
  }

  // ================================================================ find someone by username
  function routeBlock() {
    var s = state.search; if (!s) return '';
    if (s.error) return '<div class="card"><p class="empty" role="alert">' + esc(s.error) + '</p></div>';
    if (!s.result) return '';
    var res = s.result;
    return '<div class="card" id="routes"><h2>Routes to ' + esc(res.target.displayName) + '</h2>' + (res.status === 'found'
      ? window.Olora.routeMap(res, state.found) + (res.complete ? '' : '<p class="meta">Search stopped early. There may be more routes.</p>') +
        ''
      : '<p class="empty">No introduction route right now. It may appear once someone you know confirms a connection toward them.</p>') + '</div>';
  }
  function composeBlock() {
    var c = state.compose; if (!c) return '';
    return '<form class="card" id="composeForm"><h2>Ask ' + esc(c.name || 'your contact') + '</h2><p class="sub">They see your message and decide whether to pass it on to ' + esc(c.target || 'them') + '.</p>' +
      '<label for="pu">What is this for?</label><select id="pu"><option value="">Choose (optional)</option>' + Object.keys(PURPOSE).map(function (k) { return '<option value="' + k + '">' + esc(PURPOSE[k]) + '</option>'; }).join('') + '</select>' +
      '<label for="ms">Your message</label><textarea id="ms" rows="3" maxlength="1000" placeholder="Say why you would like to meet" required></textarea>' +
      '<div class="actions"><button type="submit"' + (isBusy('compose') ? ' disabled' : '') + '>' + spin(isBusy('compose'), 'Send request') + '</button><button type="button" class="sec" data-do="cancelCompose">Cancel</button></div></form>';
  }
  // ---- Home: an overview. The Living Thread is a single quiet line; what it says comes only from the person's real data.
  function greeting() {
    var h = new Date().getHours(), hi = h < 5 ? 'Hello' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    var first = String((state.profile && state.profile.displayName) || '').trim().split(/\s+/)[0];
    return first ? hi + ', ' + first : hi;
  }
  /** One sentence from real counts, most pressing first. While the inbox or the connection list has not arrived the Thread says so: it never shows a calm "quiet" state that may be wrong.
   *  Moods: loading (still), empty (still, no connections), quiet (still, connections but nothing waiting), active (slow drift: unread updates), waiting (drift and a pulsing knot: something needs an answer). */
  function threadFacts() {
    var n = state.inbox, c = state.conns, errs = String(state.load.inbox).indexOf('err:') === 0 || String(state.load.conns).indexOf('err:') === 0;
    var known = (c || []).filter(function (x) { return x.status === 'confirmed'; }).length;
    var waitI = n ? n.waiting.introductions : 0, waitC = n ? n.waiting.connections : 0, unread = n ? n.unread : 0;
    var text, mood;
    if (!c && !errs) { mood = 'loading'; text = 'Connecting to Olora…'; }
    else if (c && !n) { mood = known ? 'quiet' : 'empty'; text = known ? 'You have ' + (known === 1 ? 'one confirmed connection.' : known + ' confirmed connections.') : 'Your network starts with people you know.'; } // the people are known from last time; what is waiting is not, so nothing is said about it
    else if (waitI > 0) { mood = 'waiting'; text = waitI === 1 ? 'One introduction is waiting for your answer.' : waitI + ' introductions are waiting for your answer.'; }
    else if (waitC > 0) { mood = 'waiting'; text = waitC === 1 ? 'One connection request is waiting for you.' : waitC + ' connection requests are waiting for you.'; }
    else if (unread > 0) { mood = 'active'; text = unread === 1 ? 'You have one new update.' : 'You have ' + unread + ' new updates.'; }
    else if (!c) { mood = 'error'; text = 'Your network could not be loaded. Pull down to try again.'; }
    else if (known > 0) { mood = 'quiet'; text = known === 1 ? 'You have one confirmed connection. Nothing is waiting.' : 'You have ' + known + ' confirmed connections. Nothing is waiting.'; }
    else { mood = 'empty'; text = 'Your network starts with people you know.'; }
    return { text: text, mood: mood, known: known, waitI: waitI, waitC: waitC };
  }
  /** The Living Thread (static form, see thread.js): one ribbon of fine lines that folds over itself, with a dot for each confirmed connection (up to 40). It uses the same shape as the moving one
   *  (O.threadRibbon), drawn from fixed numbers, so a redraw never changes it. It shows until the canvas starts, and stays where a canvas is unavailable. */
  function thread(known) {
    var dots = Math.min(known, 40), n = 60, W = 320, H = 140, out = '', pts = '', at = window.Olora.threadRibbon;
    function xy(u, s) { var p = at(u, s); return [(W / 2 + p[0] * W / 2 * 1.06).toFixed(1), (H / 2 + p[1] * H / 2).toFixed(1)]; }
    if (at) {
      for (var k = 0; k < n; k++) { var d = ''; for (var i = 0; i <= 40; i++) d += (i ? 'L' : 'M') + xy(k / (n - 1) * 2 - 1, i / 40).join(' '); out += '<path class="t-layer" d="' + d + '" stroke-width="' + (k % 9 === 4 || k === 0 || k === n - 1 ? '1' : '.55') + '" opacity=".7"/>'; }
      for (var j = 0; j < dots; j++) { var q = xy(0.64 * (((j + 1) * 0.7548776662) % 1) - 0.32, 0.12 + 0.76 * (((j + 1) * 0.6180339887) % 1)); pts += '<circle class="t-dot" cx="' + q[0] + '" cy="' + q[1] + '" r="2"/>'; } // one dot per confirmed connection
    }
    return '<div class="thread" data-known="' + dots + '"><svg class="thread-static" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">' + out + pts + '<circle class="t-knot" cx="' + (W - 6) + '" cy="' + H / 2 + '" r="2.8"/></svg></div>';
  }
  /** Needs your attention: only rendered when the server says something is waiting. Each row goes straight to the place where it is answered. */
  function attention(f) {
    var rows = [];
    if (f.waitI > 0) rows.push([f.waitI === 1 ? 'One introduction needs your answer' : f.waitI + ' introductions need your answer', 'introductions', 'Review']);
    if (f.waitC > 0) rows.push([f.waitC === 1 ? 'One connection request is waiting' : f.waitC + ' connection requests are waiting', 'connections', 'Review']);
    if (!rows.length) return '';
    return '<section class="card home-sec" aria-labelledby="hnTitle"><h2 id="hnTitle">Needs your attention</h2><ul class="plain brief">' + rows.map(function (r) {
      return '<li><span>' + esc(r[0]) + '</span><button type="button" class="sec small" data-do="tab" data-k="' + r[1] + '">' + r[2] + '</button></li>';
    }).join('') + '</ul></section>';
  }
  /** Home answers three questions in this order: what is happening in my network, is anything waiting for me, who might be worth knowing. */
  function homeTab() {
    need('conns');
    var f = threadFacts();
    return '<header class="page"><h1 tabindex="-1" data-heading>' + esc(greeting()) + '</h1></header>' +
      '<section class="card home-moment" data-mood="' + f.mood + '" aria-label="Your network">' + thread(f.known) + '<p class="lead" role="status">' + esc(f.text) + '</p></section>' +
      attention(f) + (f.mood === 'empty' ? '<section class="card home-start" aria-labelledby="hsTitle"><h2 id="hsTitle">Add someone you already know</h2><p class="sub">Once they confirm, they can introduce you to people they know.</p><div class="actions"><button type="button" data-do="tab" data-k="search">Find someone</button><button type="button" class="sec" data-do="go" data-to="invites">Invite someone</button></div></section>' : '') + (window.Olora.peoplePreview ? window.Olora.peoplePreview() : '') + (window.Olora.recentActivity ? window.Olora.recentActivity() : '');
  }
  var INBOX = [['needs', 'Needs your response'], ['waiting', 'In progress'], ['completed', 'Completed'], ['ended', 'Declined or expired']];
  /** One inbox for every introduction: between members, and requests about people who are not on Olora yet. */
  function introductionsTab(me) {
    need('intros'); need('conns');
    var items = (state.list || []).map(function (i) { return { cat: introCat(i, me), html: introCard(i, me), open: state.intro && state.intro.id === i.id }; });
    var opened = state.intro && !(state.list || []).some(function (x) { return x.id === state.intro.id; });
    if (opened) items.unshift({ cat: introCat(state.intro, me), html: introCard(state.intro, me), open: true });
    var off = window.Olora.offnetItems ? window.Olora.offnetItems() : { list: [] };
    if (off && off.list) items = items.concat(off.list);
    var counts = {}; INBOX.forEach(function (g) { counts[g[0]] = 0; }); items.forEach(function (x) { counts[x.cat]++; });
    var f = state.inboxFilter || (counts.needs ? 'needs' : counts.waiting ? 'waiting' : counts.completed ? 'completed' : counts.ended ? 'ended' : 'needs'); // until chosen, the first group that has something
    if (state.intro && items.some(function (x) { return x.open && x.cat !== f; })) f = items.filter(function (x) { return x.open; })[0].cat; // an opened link shows its own card
    var chips = INBOX.filter(function (g) { return counts[g[0]] || f === g[0] || g[0] === 'needs'; }).map(function (g) { return '<button type="button" class="chip' + (f === g[0] ? ' on' : '') + '" data-do="inboxFilter" data-k="' + g[0] + '" aria-pressed="' + (f === g[0]) + '">' + esc(g[1]) + (counts[g[0]] ? ' <span class="count">' + counts[g[0]] + '</span>' : '') + '</button>'; }).join('');
    var loadingIntros = !state.list && String(state.load.intros).indexOf('err:') !== 0, shown = items.filter(function (x) { return x.cat === f; });
    var empty = { needs: 'Nothing needs your response.', waiting: 'Nothing in progress.', completed: 'Nothing completed yet.', ended: 'Nothing declined, cancelled or expired.' }[f];
    var none = !!state.list && !items.length && off !== null && !(off && off.error);
    // One page: search on top; under it your network, your requests, and everyone else. While a search or a person is open, only that is shown.
    return pageHead('Introduction', 'Nobody is introduced until each person agrees.') + window.Olora.findBar() + composeBlock() + window.Olora.findOut() +
      '<div id="introRest"' + (looking() || state.compose ? ' hidden' : '') + '><div class="constel-slot"></div>' + devAskCard() + updatesBlock() +
      (none ? '' : '<h2 class="sect">Your requests</h2><div class="chips segmented" role="group" aria-label="Filter introductions">' + chips + '</div>' +
          panel('intros', 'Introductions', shown.map(function (x) { return x.html; }).join('') || '<div class="card"><p class="empty">' + esc(empty) + '</p></div>', '', false)) +
      (looking() || state.compose ? '' : window.Olora.findMore()) + hub('introductions') + '</div>'; // the list of everyone is not kept in the page behind a person
  }

  // ================================================================ connections
  function connCard(c) {
    var pill = c.status === 'confirmed' ? ['Connected', 'ok'] : c.status === 'pending' ? [c.awaiting === 'you' ? 'Needs your answer' : 'Waiting for their confirmation', ''] : [c.endedByMe ? 'You ended this' : 'Connection ended', 'mute'];
    var acts = '', id = esc(c.id), busy = isBusy('connection:' + c.id) ? ' disabled' : '', open = state.connOpen === c.id;
    var report = '<button type="button" class="link more" data-do="reportConn" data-id="' + id + '" data-name="' + esc(c.other.displayName) + '">Report</button>';
    if (c.status === 'pending') acts = '<div class="actions">' + (c.awaiting === 'you' ? '<button data-do="confirm" data-id="' + id + '"' + busy + '>Confirm</button><button class="sec" data-do="declineConn" data-id="' + id + '"' + busy + '>Decline</button>' : '<button class="sec" data-do="withdraw" data-id="' + id + '"' + busy + '>Withdraw request</button>') + '</div>';
    if (c.status === 'pending') acts += report;
    var more = c.status !== 'confirmed' ? '' : '<button type="button" class="ghost manage" data-do="connMore" data-id="' + id + '" aria-expanded="' + open + '" aria-label="' + (open ? 'Close' : 'Manage') + ' ' + esc(c.other.displayName) + '">' + (open ? 'Close' : 'Manage') + '</button>';
    if (open && c.status === 'confirmed') {
      acts += '<div class="inset"><p class="meta">Confirmed by both of you ' + esc(when(c.confirmedAt)) + '</p><label class="switch"><input type="checkbox" data-do="perm" data-id="' + id + '"' + (isBusy('permission:' + c.id) ? ' disabled' : '') + (c.yourPermission === 'granted' ? ' checked' : '') + '> <span>Allow introductions through this connection</span></label>' +
        '<p class="meta">' + (c.introductionsActive ? 'Active for introduction routes.' : 'Not used for introduction routes right now.') + '</p>' +
        (c.strength ? '<p class="meta"><strong>' + esc(window.Olora.STRENGTH[c.strength.band] || '') + '.</strong> ' + esc((c.strength.reasons || []).join(' · ')) + '</p>' : '') +
        '<div class="actions"><button class="sec" data-do="revoke" data-id="' + id + '" data-name="' + esc(c.other.displayName) + '"' + busy + '>Remove</button><button class="danger" data-do="blockConn" data-id="' + id + '" data-name="' + esc(c.other.displayName) + '"' + (isBusy('block:' + c.id) ? ' disabled' : '') + '>Block</button></div>' + report + '</div>';
    }
    var sub = [handleOf(c.other), esc(TYPES[c.relationshipType] || c.relationshipType)].filter(Boolean).join(' · ') + (c.status === 'confirmed' && c.strength ? ' · ' + window.Olora.strengthPill(c.strength) : '');
    var when_ = c.status === 'confirmed' ? '' : c.status === 'pending' ? 'Expires ' + esc(when(c.confirmBy)) : c.endedByMe ? 'You ended this connection' : 'This connection ended';
    var mark = '<span class="pill ' + pill[1] + '">' + pill[0] + '</span>', calm = c.status === 'confirmed'; // a confirmed connection is one calm row
    return '<article class="person"><div class="row"><div class="who">' + avatar(c.other) + '<div><h2>' + esc(c.other.displayName) + '</h2><p class="meta">' + sub + (calm ? ' ' + mark : '') + '</p></div></div>' + (calm ? more : mark) + '</div>' +
      (c.note && (c.status !== 'confirmed' || open) ? '<div class="msg">' + esc(c.note) + '</div>' : '') + (when_ ? '<p class="meta">' + when_ + '</p>' : '') + acts + '</article>';
  }
  function connectionsTab() {
    need('conns');
    var all = state.conns || [];
    function group(title, list, note) { return list.length ? '<section class="group"><h2 class="sect">' + esc(title) + ' <span class="count">' + list.length + '</span></h2>' + (note ? '<p class="meta">' + esc(note) + '</p>' : '') + '<div class="card people">' + list.map(connCard).join('') + '</div></section>' : ''; }
    var known = all.filter(function (c) { return c.status === 'confirmed'; }), incoming = all.filter(function (c) { return c.status === 'pending' && c.awaiting === 'you'; }),
      sent = all.filter(function (c) { return c.status === 'pending' && c.awaiting !== 'you'; }), ended = all.filter(function (c) { return c.status === 'ended'; });
    var confirmed = known.length, open = !state.orbMin, mode = state.orbMode || 'all';
    var modes = [['all', 'All connections'], ['new', 'Recently connected'], ['history', 'Connection timeline']];
    var note = { all: 'Everyone you have a confirmed connection with.', new: 'People you confirmed in the last 30 days.', history: 'Your confirmed connections, oldest first.' }[mode];
    var orbModes = confirmed ? '<div class="orb3d-moods" role="group" aria-label="How to look at your network">' + modes.map(function (m) { return '<button type="button" class="orb3d-pill' + (mode === m[0] ? ' on' : '') + '" data-do="orbMode" data-k="' + m[0] + '" aria-pressed="' + (mode === m[0]) + '">' + m[1] + '</button>'; }).join('') + '</div>' : '';
    // The approved orb (orb3d.js) stands on its own at the top, as in its preview; the written list stays under it.
    if (window.Olora.orb3d) var orb3 = state.conns ? window.Olora.myOrb(state.conns, mode, orbModes) + (window.Olora.orbList ? window.Olora.orbList(state.conns, mode) : '') : '<p class="meta">Loading your connections…</p>';
    var orb = window.Olora.myOrb ? '<details class="fold orbfold" id="orbFold"' + (open ? ' open' : '') + '><summary>Your network</summary>' + (!open ? '' : '<div class="card inner">' +
      '<p class="meta" id="orbText">' + (state.conns ? (confirmed ? 'You have ' + confirmed + ' confirmed connection' + (confirmed > 1 ? 's' : '') + '. ' + note : 'You have no confirmed connections yet.') : 'Loading your connections…') + '</p>' +
      (confirmed ? '<div class="seg orbmodes" role="group" aria-label="How to look at your network">' + modes.map(function (m) { return '<button type="button" class="chip' + (mode === m[0] ? ' on' : '') + '" data-do="orbMode" data-k="' + m[0] + '" aria-pressed="' + (mode === m[0]) + '">' + m[1] + '</button>'; }).join('') + '</div>' : '') +
      '<div class="orbbox">' + window.Olora.myOrb(state.conns, mode) + '</div>' + (window.Olora.orbList ? window.Olora.orbList(state.conns, mode) : '') + '</div>') + '</details>' : '';
    var body = group('Received', incoming, '') + group('Your connections', known, '') + group('Sent', sent, '') +
      (ended.length ? '<details class="fold"><summary>Past connections (' + ended.length + ')</summary><div class="card people">' + ended.map(connCard).join('') + '</div></details>' : '');
    var empty = '<div class="card empty-state"><h2>Your network starts with people you know.</h2><p class="sub">A connection exists only when both of you confirm it.</p><div class="actions"><button type="button" data-do="tab" data-k="search">Find someone</button></div></div>';
    return pageHead('Connections', 'People you know. Both of you confirm.') + (window.Olora.orb3d ? orb3 : orb) +
      panel('conns', 'Connections', body, '', false).replace(/^$/, '') + (state.conns && !all.length ? empty : '');
  }

  // ================================================================ terms and age confirmation
  var AGREED = 'olora.policy'; // remembers that this person has accepted, so a later launch does not wait for the answer
  function setPolicy(p) {
    state.policy = p;
    var s = load(KEY);
    try { if (p.accepted && s) localStorage.setItem(AGREED, JSON.stringify({ userId: s.userId })); else localStorage.removeItem(AGREED); } catch (e) { /* storage unavailable */ }
  }
  /** The server refused a request because the current terms are not accepted: ask it again what it wants. */
  function termsChanged() {
    try { localStorage.removeItem(AGREED); } catch (e) { /* storage unavailable */ }
    // Ask again whatever the earlier answer was, including "this server has no such thing" from before it was updated.
    var st = state.load.policy;
    if (st && st !== 'loading' && !(state.policy && !state.policy.accepted)) { state.policy = null; stale('policy'); queueRender(); }
  }
  /** null = continue into the app; otherwise the screen to show first. A server without this feature (404) asks nothing. */
  function termsScreen(userId) {
    need('policy');
    var p = state.policy, st = state.load.policy || '';
    if (p) return p.accepted ? null : state.consentManage ? '<div class="view-shell solo">' + views.account() + '</div>' : consentView();
    if (st === 'err:HTTP_404' || st === 'err:NOT_FOUND') return null;
    var before = load(AGREED); if (before && before.userId === userId) return null;
    if (st.indexOf('err:') === 0) return wakingCode(st.slice(4)) ? reachView('policy') : failView('policy', st.slice(4));
    return arriving ? gettingReady() : loadingView();
  }
  function consentView() {
    var ready = state.checks.c18 && state.checks.cterms;
    return step('terms', 'Meet the right people through trusted connections.', 'Olora helps you reach someone through a person you both know. Everyone involved agrees before anything happens, and nobody is added to your network without their say.',
      '<form class="card" id="consentForm"><label class="switch"><input type="checkbox" id="c18"> <span>I am 18 or older.</span></label>' +
      '<label class="switch"><input type="checkbox" id="cterms"> <span>I accept the <a href="terms.html" target="_blank" rel="noopener">Terms of Service</a> and <a href="privacy.html" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>' +
      '<button type="submit" id="consentGo"' + (isBusy('consent') || !ready ? ' disabled' : '') + '>' + spin(isBusy('consent'), 'Get started') + '</button></form>' +
      '<button type="button" class="link" data-do="consentManage">Download my data or delete my account</button>');
  }

  // ================================================================ getting started: age and terms, username, phone number
  var STEPS = ['terms', 'username', 'about'], arriving = false; // arriving: signed in a moment ago, nothing shown yet
  /** One frame for every step: the same header and progress line, so that only the content moves. */
  function step(name, title, tag, body, back) {
    var n = STEPS.indexOf(name) + 1;
    return '<div class="auth flow" data-step="' + name + '"><div class="flow-top"><img class="logo-lg" src="logo.svg" alt="olora"><span class="meta" role="status">Step ' + n + ' of ' + STEPS.length + '</span></div>' +
      '<div class="flow-line" aria-hidden="true"><span class="at-' + n + '"></span></div>' +
      '<div class="flow-body">' + (back ? '<button type="button" class="ghost back" data-do="stepBack" data-k="' + back + '">← Back</button>' : '') + '<h1 tabindex="-1" data-heading>' + title + '</h1><p class="tag">' + tag + '</p>' + body + '<button type="button" class="link quiet" data-do="out">Sign out</button></div></div>';
  }
  /** The server did not answer (asleep, starting, or no connection). Never a dead end and never a sign-out: it keeps trying by itself. */
  function reachView(key) {
    var off = navigator.onLine === false;
    if (!off) wakeApi(false);
    return '<div class="auth ready reach" role="status"><img class="logo-lg" src="logo.svg" alt="">' +
      '<p class="meta">' + (off ? 'You are offline.' : '<span class="spin dark" aria-hidden="true"></span> Connecting to Olora…') + '</p>' +
      '<p class="meta small">' + (off ? 'Olora opens as soon as your connection is back.' : 'The server is waking up. This can take up to a minute, and it carries on by itself.') + '</p>' +
      '<button type="button" class="sec" data-do="retry" data-k="' + key + '">Try again</button></div>';
  }
  /** A real error from the server (not a sleeping one): Try again first; signing out stays a quiet second choice. */
  function failView(key, code) {
    return '<div class="auth"><div class="card"><p class="empty" role="alert">' + esc(status(code)) + '</p><button type="button" class="sec" data-do="retry" data-k="' + key + '">Try again</button><button type="button" class="link quiet" data-do="out">Sign out</button></div></div>';
  }
  var readyFrom = 0, readyTimer = null, READY_SAY = 4000;
  /** The first moments after signing in. When the server is asleep this takes longer, and then it says so instead of only turning. */
  function gettingReady() {
    var now = Date.now(); if (!readyFrom || !root.querySelector('.ready')) readyFrom = now; var slow = now - readyFrom >= READY_SAY;
    if (!slow) { clearTimeout(readyTimer); readyTimer = setTimeout(function () { if (root.querySelector('.ready')) queueRender(); }, READY_SAY - (now - readyFrom) + 50); }
    return '<div class="auth ready' + (slow ? ' reach' : '') + '" role="status"><img class="logo-lg" src="logo.svg" alt=""><p class="meta"><span class="spin dark" aria-hidden="true"></span> ' + (slow ? 'Olora is waking up…' : 'Getting things ready…') + '</p>' + (slow ? '<p class="meta small">This can take up to a minute, and it carries on by itself.</p>' : '') + '</div>';
  }
  function calm() { return (function () { try { if (localStorage.getItem('olora.motion') === 'reduce') return true; } catch (e) { /* storage unavailable */ } return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); })(); }
  var EASE = 'cubic-bezier(.2,.8,.2,1)';
  /** Shows a step. When it is a different step from the one on screen, the old one slides away as the new one arrives. */
  function showStep(markup) {
    var before = root.querySelector('.flow'), from = before && before.getAttribute('data-step');
    var ghost = from ? before.querySelector('.flow-body').cloneNode(true) : null, top = ghost ? before.querySelector('.flow-body').offsetTop : 0;
    setView(markup);
    var now = root.querySelector('.flow'); if (!now) return;
    var to = now.getAttribute('data-step'), changed = state.step !== to; state.step = to; arriving = false;
    if (!changed) return;
    window.scrollTo(0, 0);
    var head = now.querySelector('[data-heading]'); if (head) head.focus({ preventScroll: true });
    if (calm() || !now.animate) return;
    var body = now.querySelector('.flow-body'), moved = from && from !== to;
    now.classList.add('moving'); setTimeout(function () { now.classList.remove('moving'); }, 800); // no sideways scroll while things are off to one side
    if (moved) {
      // A picture of the previous step: nothing in it can be pressed, found by id or read aloud.
      Array.prototype.forEach.call(ghost.querySelectorAll('*'), function (e) { ['id', 'name', 'data-do', 'data-heading'].forEach(function (x) { e.removeAttribute(x); }); if (e.tagName === 'BUTTON' || e.tagName === 'INPUT') e.disabled = true; });
      ghost.className = 'flow-body flow-ghost'; ghost.setAttribute('aria-hidden', 'true'); ghost.setAttribute('inert', ''); ghost.style.top = top + 'px'; now.appendChild(ghost);
      var out = ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-36px)' }], { duration: 220, easing: 'ease-in', fill: 'forwards' });
      out.onfinish = out.oncancel = function () { ghost.remove(); };
      var line = now.querySelector('.flow-line span'), a = STEPS.indexOf(from) + 1, b = STEPS.indexOf(to) + 1;
      if (line && a > 0 && b > 0) line.animate([{ transform: 'scaleX(' + a / STEPS.length + ')' }, { transform: 'scaleX(' + b / STEPS.length + ')' }], { duration: 520, easing: EASE });
    }
    Array.prototype.forEach.call(body.children, function (child, i) {
      child.animate([{ opacity: 0, transform: moved ? 'translateX(32px)' : 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: (moved ? 90 : 40) + i * 55, easing: EASE, fill: 'backwards' });
    });
  }
  /** The last step is done: the app itself rises into view. */
  function arrive() {
    if (calm()) return;
    var v = root.querySelector('.view-shell'), t = root.querySelector('.tabs');
    if (v && v.animate) v.animate([{ opacity: 0, transform: 'translateY(22px)' }, { opacity: 1, transform: 'none' }], { duration: 520, easing: EASE });
    if (t && t.animate && matchMedia('(max-width: 899px)').matches) t.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], { duration: 460, delay: 120, easing: EASE, fill: 'backwards' });
  }

  // ---- phone numbers: India and Kyrgyzstan for now (the server applies the same rule, apps/api/src/admin/contacts.ts)
  var COUNTRIES = { IN: { name: 'India', code: '91', digits: 10, groups: [5, 5], valid: /^[6-9][0-9]{9}$/, example: '98765 43210' },
    KG: { name: 'Kyrgyzstan', code: '996', digits: 9, groups: [3, 3, 3], valid: /^[1-9][0-9]{8}$/, example: '555 123 456' } };
  var HAS_PHONE = 'olora.phone'; // remembers that this person has given a number, so a later launch does not wait to ask
  function rememberPhone() { var s = load(KEY); if (s) save(HAS_PHONE, { userId: s.userId }); }
  function guessCountry() { var zone = ''; try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* unknown */ } return zone === 'Asia/Bishkek' ? 'KG' : 'IN'; }
  /** What was typed or pasted → the country and the number without its country code. */
  function readPhone(raw, country) {
    var digits = String(raw).replace(/[^0-9]/g, ''), plus = /^\s*(\+|00)/.test(raw);
    if (plus) {
      digits = digits.replace(/^00/, '');
      Object.keys(COUNTRIES).forEach(function (k) { if (digits.indexOf(COUNTRIES[k].code) === 0) { country = k; } });
      if (digits.indexOf(COUNTRIES[country].code) === 0) digits = digits.slice(COUNTRIES[country].code.length);
      else return { country: country, digits: digits, foreign: digits.length > 2, partial: true }; // not (yet) a code we accept
    } else {
      var c = COUNTRIES[country];
      if (digits.length === c.digits + c.code.length && digits.indexOf(c.code) === 0) digits = digits.slice(c.code.length); // filled in with its code
      digits = digits.replace(/^0+/, ''); // the trunk zero used inside the country
    }
    return { country: country, digits: digits.slice(0, 15), foreign: false };
  }
  function layout(digits, country) {
    var out = [], at = 0;
    COUNTRIES[country].groups.forEach(function (n) { if (at < digits.length) out.push(digits.slice(at, at + n)); at += n; });
    if (digits.length > at) out.push(digits.slice(at));
    return out.join(' ');
  }
  function phoneVerdict(p) {
    var c = COUNTRIES[p.country], n = p.digits.length;
    if (p.foreign) return { ok: false, bad: true, text: 'Only Indian (+91) and Kyrgyz (+996) numbers can be used for now.' };
    if (p.partial) return { ok: false, text: 'Type +91 or +996, then your number.' };
    if (!n) return { ok: false, text: c.digits + ' digits, for example ' + c.example + '.' };
    if (p.country === 'IN' && !/^[6-9]/.test(p.digits)) return { ok: false, bad: true, text: 'Indian mobile numbers start with 6, 7, 8 or 9.' };
    if (n < c.digits) return { ok: false, text: (c.digits - n) + ' more digit' + (c.digits - n > 1 ? 's' : '') + '.' };
    if (!c.valid.test(p.digits)) return { ok: false, bad: true, text: n > c.digits ? 'That is too long. ' + c.name + ' numbers have ' + c.digits + ' digits.' : 'Check that number.' };
    return { ok: true, text: '+' + c.code + ' ' + layout(p.digits, p.country) + ' looks right.' };
  }
  /** The country switch and the number box. `saved` is the number already on the account, if any. */
  function phoneField(saved) {
    var typed = state.draft.pp, start = readPhone(saved || '', saved && saved.indexOf('+996') === 0 ? 'KG' : 'IN');
    var country = state.country || (saved ? start.country : guessCountry()); state.country = country;
    var p = readPhone(typed !== undefined ? typed : saved ? layout(start.digits, start.country) : '', country), v = phoneVerdict(p);
    return '<div class="cc" role="group" aria-label="Country" data-sel="' + country + '">' + Object.keys(COUNTRIES).map(function (k) { return '<button type="button" data-do="country" data-k="' + k + '" aria-pressed="' + (k === country) + '">' + COUNTRIES[k].name + ' <span>+' + COUNTRIES[k].code + '</span></button>'; }).join('') + '</div>' +
      '<label for="pp">Mobile number</label><div class="phonebox' + (v.ok ? ' ok' : '') + '"><span id="ppCode" aria-hidden="true">+' + COUNTRIES[country].code + '</span><input id="pp" type="tel" inputmode="tel" maxlength="24" autocomplete="tel-national" placeholder="' + COUNTRIES[country].example + '" value="' + esc(p.partial || (!p.digits && typed) ? typed : layout(p.digits, country)) + '" aria-describedby="ppHint" required></div>' +
      '<p id="ppHint" class="meta' + (v.bad ? ' err-text' : v.ok ? ' ok-text' : '') + '" aria-live="polite">' + esc(v.text) + '</p>';
  }
  /** Tidies the number while it is typed, in place: no redraw, and the cursor stays after the same digit. */
  function tidyPhone(input) {
    var raw = input.value, caret = input.selectionStart === null ? raw.length : input.selectionStart, p = readPhone(raw, state.country || guessCountry()), atEnd = caret >= raw.length;
    var before = raw.slice(0, caret).replace(/[^0-9]/g, '').length;
    state.country = p.country;
    // A country code is left as typed until the number after it begins; then the switch above shows it instead.
    if (!p.foreign && !p.partial && !/^\s*0{1,2}$/.test(raw) && !(/^\s*(\+|00)/.test(raw) && !p.digits)) {
      var text = layout(p.digits, p.country); input.value = text;
      var at = text.length; if (!atEnd) { at = 0; for (var seen = 0; at < text.length && seen < before; at++) if (text[at] !== ' ') seen++; }
      if (document.activeElement === input) input.setSelectionRange(at, at);
    }
    paintPhone(p);
  }
  function paintPhone(p) {
    var v = phoneVerdict(p), c = COUNTRIES[p.country], box = document.querySelector('.cc'), code = document.getElementById('ppCode'), input = document.getElementById('pp'), hint = document.getElementById('ppHint'), go_ = document.getElementById('phoneGo');
    if (!input) return;
    if (box) { box.setAttribute('data-sel', p.country); Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-k') === p.country); }); }
    if (code) code.textContent = '+' + c.code;
    input.placeholder = c.example;
    var was = input.parentNode.classList.contains('ok'); input.parentNode.classList.toggle('ok', v.ok); if (v.ok && !was) haptic('select');
    if (hint) { hint.textContent = v.text; hint.className = 'meta' + (v.bad ? ' err-text' : v.ok ? ' ok-text' : ''); }
    if (go_) go_.disabled = isBusy('phone') || !v.ok;
  }
  /** The full number, or null after saying what is wrong with it. */
  function typedPhone() {
    var p = readPhone(val('pp'), state.country || guessCountry()), v = phoneVerdict(p);
    if (!v.ok) { toast(v.bad ? v.text : 'Enter your ' + COUNTRIES[p.country].digits + '-digit mobile number.'); return null; }
    return '+' + COUNTRIES[p.country].code + p.digits;
  }
  // ================================================================ a blocked account
  /** The server said this account is restricted: find out how, once. */
  function restricted() { if (!state.checkAccount) { state.checkAccount = true; stale('mine'); queueRender(); } }
  /** null = carry on; a suspended account sees only the decision, the appeal, its data and the way out. */
  function blockedScreen() {
    if (!state.checkAccount) return null;
    need('mine');
    var m = state.moderation; if (!m) return null;
    var live = m.restrictions.filter(function (r) { return r.kind === 'suspend_temporary' || r.kind === 'suspend_permanent'; });
    if (!live.length) { // a document said this person is under 18
      var tr = res('trust', '/v1/trust', 'trust'); if (!tr || tr.access.restricted.indexOf('age_hold') < 0) return null;
      if (state.consentManage) return '<div class="view-shell solo">' + views.account() + '</div>'; if (state.sub && state.sub.name === 'checks' && views.checks) return '<div class="view-shell solo">' + views.checks(state.sub.arg) + '</div>';
      var ck = res('checks', '/v1/checks', 'checks'), dc = ck && ck.document, st = ck && ck.age.status;
      return '<div class="auth blocked"><img class="logo-lg" src="logo.svg" alt="olora"><h1 tabindex="-1" data-heading>Olora is for people aged 18 and over</h1><p class="tag">Your document shows that you are under 18, so your account is closed to other members.</p>' +
        '<div class="card"><p>' + (st === 'under_review' ? 'A person at Olora is looking at it. You will get an email.' : 'If this is wrong, you can ask for another look.') + '</p>' + (st === 'under_review' || !dc ? '' : '<button type="button" class="sec" data-do="checkOpen" data-k="age"' + (dc.canAppeal ? ' data-appeal="1"' : '') + '>Send another document</button>') + '</div>' +
        '<button type="button" class="sec" data-do="checkAccount">Check again</button><button type="button" class="link" data-do="consentManage">Download my data or delete my account</button><button type="button" class="link quiet" data-do="out">Sign out</button></div>';
    }
    if (state.consentManage) return '<div class="view-shell solo">' + views.account() + '</div>';
    var lasting = live.some(function (r) { return r.kind === 'suspend_permanent'; }), until = live.map(function (r) { return r.endsAt; }).filter(Boolean).sort().pop();
    return '<div class="auth blocked"><img class="logo-lg" src="logo.svg" alt="olora"><h1 tabindex="-1" data-heading>Your account is blocked</h1>' +
      '<p class="tag">' + (lasting ? 'You cannot use Olora unless this decision is changed.' : 'You can use Olora again after ' + esc(when(until)) + '.') + '</p>' +
      m.decisions.filter(function (d) { return d.action === 'suspend_temporary' || d.action === 'suspend_permanent'; }).slice(0, 1).map(function (d) {
        return '<div class="card"><h2>The reason given</h2><div class="msg">' + esc(d.reason) + '</div><p class="meta">Decided ' + esc(when(d.at)) + '</p>' +
          (d.appeal ? '<p class="notice" role="status">Appeal ' + esc(d.appeal.status === 'open' ? 'sent. It is waiting for a review.' : d.appeal.status) + (d.appeal.note ? ' — ' + esc(d.appeal.note) : '') + '</p>'
            : '<form data-form="appealForm" id="appeal-' + esc(d.actionId) + '" data-id="' + esc(d.actionId) + '"><label for="ap-' + esc(d.actionId) + '">Ask for another look</label><textarea id="ap-' + esc(d.actionId) + '" rows="3" minlength="10" maxlength="1000" required placeholder="Why should this be changed?"></textarea><button type="submit"' + (isBusy('appeal:' + d.actionId) ? ' disabled' : '') + '>' + spin(isBusy('appeal:' + d.actionId), 'Send appeal') + '</button></form>') + '</div>';
      }).join('') +
      '<button type="button" class="sec" data-do="checkAccount">Check again</button><button type="button" class="link" data-do="consentManage">Download my data or delete my account</button><button type="button" class="link quiet" data-do="out">Sign out</button></div>';
  }

  // ================================================================ notifications
  var UPDATE_TEXT = { introduction_requested: 'Someone you know asked you for an introduction.', introduction_consent_needed: 'An introduction is waiting for your answer.',
    introduction_accepted: 'An introduction was accepted.', introduction_declined: 'An introduction request was declined.',
    introduction_cancelled: 'An introduction request was cancelled.', introduction_expired: 'An introduction request expired.' };
  function badge(tab) {
    var n = state.inbox; if (!n) return '';
    var count = tab === 'introductions' ? n.waiting.introductions : tab === 'connections' ? n.waiting.connections : 0;
    if (count > 0) return '<span class="badge">' + (count > 9 ? '9+' : count) + '<span class="sr"> waiting for you</span></span>';
    return tab === 'introductions' && n.unread > 0 ? '<span class="badge dot"><span class="sr">new updates</span></span>' : '';
  }
  function updatesBlock() {
    var n = state.inbox, st = state.load.inbox || '';
    if (!n) {
      if (st.indexOf('err:') !== 0 || st === 'err:HTTP_404' || st === 'err:NOT_FOUND') return '';
      return '<div class="card"><h2>Updates</h2><p class="empty" role="alert">' + esc(status(st.slice(4))) + '</p><button type="button" class="sec" data-do="retry" data-k="inbox">Try again</button></div>';
    }
    if (!n.items.length) return '';
    var shown = state.allUpdates ? n.items : n.items.slice(0, 3);
    return '<section class="card list updates" aria-label="Updates"><h2>Updates</h2>' + shown.map(function (u) {
      var isNew = !u.read || state.fresh[u.id];
      return '<button type="button" class="rowlink update' + (isNew ? ' new' : '') + '" data-do="openIntro" data-id="' + esc(u.requestId) + '"><span><span class="what">' + esc(UPDATE_TEXT[u.event] || 'An introduction changed.') + '</span><span class="meta">' + (isNew ? 'New · ' : '') + esc(when(u.createdAt)) + '</span></span></button>';
    }).join('') + (n.items.length > 3 ? '<button type="button" class="link more" data-do="allUpdates" aria-expanded="' + state.allUpdates + '">' + (state.allUpdates ? 'Show fewer' : 'Show all updates') + '</button>' : '') + '</section>';
  }
  /** Seeing the list is reading it. They stay labelled "New" until the person leaves the tab. */
  function markSeen() {
    var n = state.inbox;
    if (state.tab !== 'introductions' || state.sub || !n || !n.unread || !n.items.length || document.hidden || !root.querySelector('.updates') || root.querySelector('#introRest[hidden]')) return; // behind an open person or a search it was not seen
    var upTo = n.items[0].id, owner = state.owner; if (marking === upTo) return;
    marking = upTo;
    call('POST', '/v1/notifications/read', { upTo: upTo }).then(function () {
      if (state.owner !== owner || !state.inbox) return;
      state.inbox.items.forEach(function (u) { if (!u.read) { state.fresh[u.id] = true; u.read = true; } });
      state.inbox.unread = 0; marking = null; // so an older answer that arrives late is marked again
      if (state.load.inbox === 'loading') stale('inbox'); // an answer already on its way was written before this: ask again
      persist(); render();
    }, function () { marking = null; }); // tried again the next time the list is opened
  }

  // ---- phone notifications. Local notices are shown by Android for updates the app has fetched. Delivery while the app is closed (FCM) needs an APK built with google-services.json:
  // the installed app says so itself (OloraNotify.firebase), and a web build made with PUSH_NATIVE=1 still forces it on. An older APK without that method stays off, so registering can never crash it.
  var dev = { perm: 'unknown' };
  var fcmReady = cfg.pushNative === true;
  function fcmProbe() {
    var P = devPlug(); if (fcmReady || !P || typeof P.firebase !== 'function') return Promise.resolve();
    try { return Promise.resolve(P.firebase()).then(function (r) { fcmReady = !!(r && r.ready === true); }, function () { /* older app: no Firebase check, push stays off */ }); } catch (e) { return Promise.resolve(); }
  }
  function devPlug() { var c = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() ? window.Capacitor.Plugins : null; return c && c.OloraNotify || null; }
  // On unless the person switched it off in Olora: once Android allows notices, this phone signs up by itself (it used to wait for a second switch nobody found).
  function devOn() { try { return localStorage.getItem('olora.devNotify') !== '0'; } catch (e) { return true; } }
  function devSet(v) { try { localStorage.setItem('olora.devNotify', v ? '1' : '0'); } catch (e) { /* kept for this visit only */ } }
  function newer(a, b) { a = String(a); b = String(b); return a.length !== b.length ? a.length > b.length : a > b; } // ids are whole numbers as text
  function devBaseline(j) { try { localStorage.setItem('olora.devSeen', j && j.items && j.items.length ? String(j.items[0].id) : '0'); } catch (e) { /* ignore */ } }
  function devCheck() { var P = devPlug(); if (!P) return Promise.resolve(); return fcmProbe().then(function () { return P.check(); }).then(function (r) { var was = dev.perm; dev.perm = r.notifications; if (was !== dev.perm && state.owner !== null) queueRender(); if (r.notifications !== 'granted' && devOn()) { pushRemove(); } else if (r.notifications === 'granted' && devOn()) pushRegister(); }, function () { dev.perm = 'unknown'; }); }
  function devNotify(j) {
    var P = devPlug(); if (!P || !devOn() || dev.perm !== 'granted' || !j || !j.items) return;
    var seen = '0'; try { seen = localStorage.getItem('olora.devSeen') || '0'; } catch (e) { /* ignore */ }
    var fresh = j.items.filter(function (u) { return !u.read && newer(u.id, seen); });
    if (!fresh.length) return;
    devBaseline(j);
    var body = fresh.length === 1 ? (UPDATE_TEXT[fresh[0].event] || 'An introduction changed.') : fresh.length + ' updates are waiting for you.';
    P.show({ id: 1, title: 'Olora', body: body }).catch(function () { /* the person turned notifications off in settings */ });
  }
  // ---- push (FCM): lets the server reach this phone while the app is closed. Only a delivery address is sent; it is removed at sign-out.
  var pushWired = false;
  function pushPlug() { var c = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() ? window.Capacitor.Plugins : null; return c && c.PushNotifications || null; }
  function pushSave(t) { try { if (t) localStorage.setItem('olora.pushToken', t); else localStorage.removeItem('olora.pushToken'); } catch (e) { /* kept for this visit only */ } }
  function pushToken() { try { return localStorage.getItem('olora.pushToken') || ''; } catch (e) { return ''; } }
  function pushRegister() {
    var P = fcmReady ? pushPlug() : null; if (!P || !devOn() || dev.perm !== 'granted' || state.owner === null) return;
    if (!pushWired) {
      pushWired = true;
      P.addListener('registration', function (t) { if (!t || !t.value || state.owner === null) return; pushSave(t.value); call('PUT', '/v1/devices/push', { token: t.value }).then(function () { pushState('ok'); }, function () { pushSave(''); pushState('server'); }); });
      P.addListener('registrationError', function () { pushState('phone'); }); // Firebase refused: Settings says so instead of staying silent
      P.addListener('pushNotificationActionPerformed', function (e) { openPlace(e && e.notification && e.notification.data && e.notification.data.open || 'introductions'); });
      // The channel must exist before a notice arrives while the app is closed, or Android files it under "Miscellaneous".
      if (P.createChannel) { try { Promise.resolve(P.createChannel({ id: 'olora_updates', name: 'Requests and answers', description: 'When someone needs your answer, or answers you', importance: 4, visibility: 0 })).catch(function () { /* the default channel is used */ }); } catch (x) { /* ignore */ } }
    }
    try { P.register(); } catch (e) { pushState('phone'); }
  }
  /** How signing this phone up for notices last went: '' not tried, 'ok', 'server' (Olora's server refused), 'phone' (Android or Firebase refused). */
  var pushReg = '';
  function pushState(v) { if (pushReg !== v) { pushReg = v; if (state.owner !== null && state.tab === 'profile') queueRender(); } }
  /** Sign-out is ONE server request: this device names its own native token and web-push endpoint, and the server removes them in the same transaction that revokes the session.
   *  Nothing local is touched until the server confirmed, so a failed sign-out leaves the person signed in WITH their notifications, and a retry is safe. */
  function pushIds() {
    var ids = {}, t = pushToken(); if (t) ids.pushToken = t;
    var sw = window.navigator && navigator.serviceWorker;
    if (!sw || !sw.getRegistration) return Promise.resolve(ids);
    return sw.getRegistration().then(function (r) { return r && r.pushManager ? r.pushManager.getSubscription() : null; }).then(function (sub) { if (sub && sub.endpoint) ids.webPushEndpoint = sub.endpoint; return ids; }, function () { return ids; });
  }
  /** Local clean-up AFTER the server removed the registrations (or the session is already gone). Never blocks sign-out. */
  function pushLocalClear() {
    var P = pushPlug(); pushSave('');
    if (P && P.unregister) { try { P.unregister(); } catch (e) { /* ignore */ } }
    var sw = window.navigator && navigator.serviceWorker;
    if (sw && sw.getRegistration) { try { sw.getRegistration().then(function (r) { return r && r.pushManager ? r.pushManager.getSubscription() : null; }).then(function (sub) { return sub ? sub.unsubscribe() : null; }).catch(function () { /* the server already dropped it */ }); } catch (e) { /* ignore */ } }
  }
  /** Removes only the native token on this device (the Phone notifications switch), not a sign-out. */
  function pushRemove() {
    var t = pushToken(), P = pushPlug(); pushSave('');
    if (!t) return Promise.resolve();
    if (P && P.unregister) { try { P.unregister(); } catch (e) { /* ignore */ } }
    return call('POST', '/v1/devices/push/remove', { token: t }).catch(function () { /* the server drops dead tokens by itself */ });
  }
  /** True only when this build can really receive push while the app is closed: the native plugin is present AND the APK carries google-services.json (it says so, or the web build forces it with PUSH_NATIVE=1). */
  function pushLive() { return fcmReady && !!pushPlug(); }
  function devCard() {
    var P = devPlug(), p = dev.perm;
    if (!P) return '';
    var on = devOn() && p === 'granted', st = pushStatus(), line;
    if (!pushLive()) line = 'This version of the app cannot get notices while it is closed. Install the newest Olora app.';
    else if (st && st.phone === false) line = 'Olora\'s server is not set up to send phone notices yet, so none can arrive while the app is closed.';
    else if (on && pushReg === 'phone') line = 'This phone could not be signed up for notices. Check that Google Play services is up to date, then turn this off and on again.';
    else if (on && pushReg === 'server') line = 'Olora could not save this phone for notices. Check your connection, then turn this off and on again.';
    else if (on && (pushReg === 'ok' || (st && st.devices > 0))) line = 'On. A short notice arrives when someone needs your answer, even when Olora is closed. Never a name or a message.';
    else line = 'A short notice when someone needs your answer, even when Olora is closed. Never a name or a message.';
    return '<label class="switch"><input type="checkbox" data-do="devToggle"' + (on ? ' checked' : '') + '> <span><strong>Phone notifications</strong><br><span class="meta">' + esc(line) + '</span></span></label>' +
      (p === 'denied' ? '<p class="meta" role="status">Notifications are off for Olora on this phone. Turn them on in settings to use this.</p><button type="button" class="sec" data-do="devSettings">Open phone settings</button>' : '');
  }

  // What the server can send and how many of this person's devices it can reach. Asked when Settings opens; names and addresses never come back.
  var pushSt = { data: null, at: 0, loading: false, testing: false, test: '' };
  function pushStatus() {
    if (!pushSt.loading && Date.now() - pushSt.at > 30000) { pushSt.loading = true; pushSt.at = Date.now();
      call('GET', '/v1/devices/push/status').then(function (j) { pushSt.data = j.result; }, function () { /* an older server: say nothing extra */ }).then(function () { pushSt.loading = false; if (state.owner !== null) queueRender(); }); }
    return pushSt.data;
  }
  /** One button that sends a notice to this person's own phones and browsers now, and says plainly what happened. */
  function pushTestCard() {
    var st = pushStatus(); if (!st) return '';
    return '<div class="push-test"><button type="button" class="sec" data-do="pushTest"' + (pushSt.testing ? ' disabled' : '') + '>Send a test notice</button>' + (pushSt.test ? '<p class="meta" role="status">' + esc(pushSt.test) + '</p>' : '') + '</div>';
  }
  function pushTestText(r) {
    if (!r.phone && !r.browser) return 'Olora\'s server is not set up to send notices yet. Nothing was sent.';
    if (!r.devices) return 'No phone or browser of yours is signed up yet. Turn notifications on above, then try again.';
    if (r.sent > 0) return 'Sent to ' + r.sent + ' of your ' + (r.devices === 1 ? 'device' : r.devices + ' devices') + '. It should arrive within a minute. If it does not, check that notifications for Olora are allowed in your phone or browser settings.';
    return 'The notice service did not accept it for any of your devices. Turn notifications off and on again, then try once more.';
  }

  /** Where a notice, an email button or a link leads. Unknown places open Home. */
  function openPlace(k) { state.sub = null; if (k === 'search') k = 'introductions'; if (k === 'introductions' || k === 'connections') { if (k === 'introductions') clearFind(); state.tab = k; stale(k === 'connections' ? 'conns' : 'intros', 'inbox'); render(); } else if (k === 'communities') { staleLike('comm:'); go('communities'); } else if (k === 'verification') { stale('checks'); go('trust', 'verification'); } else if (k === 'feedback') { stale('afb'); go('staff', 'feedback'); } else if (k === 'problems') { stale('problems'); go('staff', 'problems'); } else if (k === 'reviews') { stale('ckq'); go('staff', 'checks'); } else { state.tab = 'home'; render(); } window.scrollTo(0, 0); }
  /** Something of this person's is in motion, so an answer may come: only then is a question about notices worth asking. */
  function awaiting() { return (state.list || []).length > 0 || (state.conns || []).some(function (c) { return c.status === 'pending' && c.awaiting !== 'you'; }); }
  /** Asked once, in the phone app only, while the system has not been asked yet: the explanation comes first, then Android's own question. */
  function devAsked() { try { return localStorage.getItem('olora.devAsked') === '1'; } catch (e) { return false; } }
  function devMarkAsked() { try { localStorage.setItem('olora.devAsked', '1'); } catch (e) { /* ask again next visit */ } }
  /** The one place the phone-notification question appears: the Introduction tab, and only once the person actually has an introduction that could change. Asked once; "Not now" is remembered. */
  function devAskCard() {
    if (devAsked()) return '';
    if (!devPlug()) return awaiting() && window.Olora.pushAsk ? window.Olora.pushAsk() : ''; // the browser asks only once something could change
    // The phone app asks once, on its own screen, so notices work from the first day instead of only after a first introduction.
    if (dev.perm !== 'prompt') return '';
    var what = pushLive() ? 'Olora can tell you when your request is answered, even when it is closed. Android will ask you next.' : 'See a notice on your phone when Olora checks for updates while the app is open. Android will ask you next.';
    return '<section class="card" role="region" aria-label="Phone notifications"><h2>Know when they answer?</h2><p class="sub">' + what + '</p>' +
      '<div class="actions"><button type="button" data-do="devAllow">Allow</button><button type="button" class="sec" data-do="devLater">Not now</button></div></section>';
  }
  /** Quiet check for something new: the screen is redrawn only when the answer differs. */
  function refreshInbox() {
    var owner = state.owner;
    if (owner === null || document.hidden || !state.inbox) return;
    call('GET', '/v1/notifications', undefined, { keep: true }).then(function (j) {
      if (state.owner !== owner || JSON.stringify(j) === JSON.stringify(state.inbox)) return;
      state.inbox = j; persist(); stale('intros', 'conns'); render(); devNotify(j);
    }, function () { /* the next check will try again */ });
  }

  // ================================================================ username
  var UN_PROBLEM = { too_short: 'At least 3 characters.', too_long: 'At most 30 characters.', characters: 'Use only letters, numbers, dots and underscores.', edges: 'Start and end with a letter or number.',
    repeated: 'No two dots or underscores in a row.', reserved: 'That name is reserved.', taken: 'That username is taken.' };
  function unameHint() {
    var c = state.unameCheck; if (!c) return '<p class="meta">3–30 characters: letters, numbers, dots, underscores. Lowercase.</p>';
    if (c.pending) return '<p class="meta">Checking…</p>';
    if (c.error) return '<p class="meta err-text" role="alert">Could not check right now. You can still press the button and we will try to save it.</p>';
    return c.available ? '<p class="meta ok-text">@' + esc(c.name) + ' is available.</p>' : '<p class="meta err-text" role="alert">' + esc(UN_PROBLEM[c.reason] || 'Not available.') + '</p>';
  }
  var unameTimer = null;
  // The save button only unlocks once the typed name has been checked and is free (or the check itself could not run; the server stays the final judge).
  function unameReady() { var c = state.unameCheck; return !!c && !c.pending && (c.available === true || c.error === true); }
  function refreshUname() {
    var h = document.getElementById('unHint'); if (h) h.innerHTML = unameHint();
    var b = document.getElementById('unGo'), g = document.getElementById('gu'); if (b) b.disabled = isBusy('username') || !(unameReady() || (g && state.profile && cleanUsername(g.value) === state.profile.username));
  }
  // Saves the username and only reports success when the server confirms it is now on the profile.
  function saveUsername(name) {
    return call('PUT', '/v1/profile/username', { username: name }).then(function (j) {
      if (!j || !j.profile || j.profile.username !== name) throw { code: 'INTERNAL' };
      state.profile = j.profile; state.unameCheck = null;
    }, function (e) {
      if (e && e.code === 'USERNAME_TAKEN') state.unameCheck = { name: name, available: false, reason: 'taken' };
      else if (e && e.code === 'INVALID_INPUT') state.unameCheck = { name: name, available: false, reason: 'characters' };
      throw e;
    });
  }
  function checkUsername(raw) {
    var name = cleanUsername(raw), version = ++state.unameVersion; clearTimeout(unameTimer);
    if (!name) { state.unameCheck = null; return; }
    state.unameCheck = { pending: true, name: name };
    unameTimer = setTimeout(function () {
      call('GET', '/v1/username/check?username=' + encodeURIComponent(name), undefined, { keep: true }).then(
        function (j) { if (state.unameVersion === version) state.unameCheck = { name: name, available: j.available === true, reason: j.reason }; },
        function () { if (state.unameVersion === version) state.unameCheck = { name: name, error: true }; })
        .then(function () { if (state.unameVersion === version) refreshUname(); });
    }, 350);
  }
  // Shown once, before anything else, for accounts that do not have a username yet (new sign-ups, Google sign-ins, accounts from before usernames existed).
  function usernameGate() {
    var p = state.profile || {};
    return step('username', 'Set up your profile', 'This is what people see when they look you up. You can change it later.',
      '<form class="card" id="gateForm"><div class="photo-row"><button type="button" class="avatar-btn" data-do="pickPhoto" aria-label="Choose a profile photo' + (state.profileRequired ? '' : ' (optional)') + '">' + avatar(p) + '</button><input type="file" id="photoFile" class="sr" accept="image/jpeg,image/png,image/webp,image/gif" tabindex="-1" aria-label="Photo file"><span class="meta">' + (state.profileRequired ? 'Profile photo (required). Tap the circle to add one.' : 'Photo (optional). Add one now or later.') + '</span></div>' +
      '<label for="gn">Name</label><input id="gn" maxlength="100" autocomplete="name" value="' + esc(p.displayName || '') + '" required>' +
      '<label for="gu">Username</label><input id="gu" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="e.g. ann.lee" required value="' + esc(p.username || '') + '"><div id="unHint">' + unameHint() + '</div>' +
      (state.profileRequired ? '<label for="gh">Headline</label><input id="gh" maxlength="120" value="' + esc(p.headline || '') + '" placeholder="e.g. Medical student at Osh State University" required><label for="gl">Place</label><input id="gl" maxlength="80" value="' + esc(p.location || '') + '" placeholder="e.g. Osh" required>' : '') +
      '<p class="meta">People find you by your name or username. Your email is never shown.</p>' +
      '<button type="submit" id="unGo"' + (isBusy('username') || !(unameReady() || (p.username && cleanUsername(state.draft.gu === undefined ? p.username : state.draft.gu) === p.username)) ? ' disabled' : '') + '>' + spin(isBusy('username'), 'Continue') + '</button></form>');
  }
  // ---- the steps after the profile: who may find you, and a first look at the network. Progress is kept on this device so a refresh resumes here.
  var SETUP = 'olora.setup';
  function setup() { var v = load(SETUP); return v && v.userId === state.owner ? v : null; }
  function setSetup(patch) { var v = setup() || { userId: state.owner }; Object.keys(patch).forEach(function (k) { v[k] = patch[k]; }); save(SETUP, v); }
  /** null = nothing left to ask. Accounts that existed before this flow have no record and are never asked. */
  // ================================================================ required after sign-in: confirm email, confirm number, add a password
  // The server says which steps apply (only those it can really deliver), so a missing provider never traps anyone. If the answer cannot be had
  // (offline, an older server), the app opens as usual rather than blocking.
  var SEC_ERR = { CODE_INVALID: 'That code is not right. Check it and try again.', COOLDOWN: 'Wait a minute before asking for another code.', QUOTA_EXCEEDED: 'Too many codes today. Try again tomorrow.', DELIVERY_UNAVAILABLE: 'Olora could not send the code right now. Try again later.', INVALID_INPUT: 'Use at least 10 characters, and not your email address.', ALREADY_EXISTS: 'This is already done.' };
  function secFail(e) { if (e && SEC_ERR[e.code]) { toast(SEC_ERR[e.code]); return; } throw e; }
  function secPending() {
    var s = state.setupInfo; if (!s) return [];
    var ph = state.data.phone, phoneDone = s.phone.done || !!(ph && ph.verified);
    return [['email', s.email.required && !s.email.done], ['phone', s.phone.required && !phoneDone], ['password', s.password.required && !s.password.done]].filter(function (x) { return x[1]; }).map(function (x) { return x[0]; });
  }
  function secFrame(at, total, title, tag, body) {
    return '<div class="auth flow" data-step="sec-' + at + '"><div class="flow-top"><img class="logo-lg" src="logo.svg" alt="olora"><span class="meta" role="status">Step ' + at.n + ' of ' + total + '</span></div>' +
      '<div class="flow-body"><h1 tabindex="-1" data-heading>' + esc(title) + '</h1><p class="tag">' + esc(tag) + '</p>' + body + '<button type="button" class="link quiet" data-do="out">Sign out</button></div></div>';
  }
  // Once everything is done, the app never waits for this again on this phone: it opens at once and looks again in the background. If a step is needed after all, it then appears, and the server enforces it either way.
  function secKnownDone() { try { var v = JSON.parse(localStorage.getItem('olora.setupOk') || 'null'); return !!v && v.who === state.owner; } catch (e) { return false; } }
  function secRemember() { try { localStorage.setItem('olora.setupOk', JSON.stringify({ who: state.owner, at: Date.now() })); } catch (e) { /* checked again next launch */ } }
  function securityGate() {
    need('setupInfo');
    if (!state.setupInfo) return secKnownDone() || (state.load.setupInfo && state.load.setupInfo.indexOf('err:') === 0) ? null : gettingReady();
    var todo = secPending(); if (!todo.length) { secRemember(); return null; }
    try { localStorage.removeItem('olora.setupOk'); } catch (e) { /* ignore */ }
    var s = state.setupInfo, all = ['email', 'phone', 'password'].filter(function (k) { return s[k].required; }), at = todo[0];
    var pos = { toString: function () { return at; }, n: all.indexOf(at) + 1 };
    var sent = state.secSent === at;
    if (at === 'email') return secFrame(pos, all.length, 'Confirm your email', 'We will send a 6-digit code to ' + s.email.hint + '.',
      '<div class="card">' + (sent ? '<p class="meta" role="status">Code sent. Check your inbox.</p><form id="secEmailForm" novalidate><label for="sc">6-digit code</label><input id="sc" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>' +
        '<button type="submit"' + (isBusy('secEmail') ? ' disabled' : '') + '>' + spin(isBusy('secEmail'), 'Confirm email') + '</button></form>' : '') +
        '<button type="button"' + (sent ? ' class="ghost"' : '') + ' data-do="secSend" data-k="email"' + (isBusy('secSend') ? ' disabled' : '') + '>' + spin(isBusy('secSend'), sent ? 'Send a new code' : 'Send code') + '</button></div>');
    if (at === 'phone') return secFrame(pos, all.length, 'Confirm your mobile number', 'Used to keep your account safe. Never shown to other members.', phoneBlock(true));
    return secFrame(pos, all.length, 'Add a password', 'A password gives you a second way in. We will email you a code first.',
      '<div class="card">' + (sent ? '<p class="meta" role="status">Code sent to ' + esc(s.email.hint) + '.</p><form id="secPwForm" novalidate><label for="sc">6-digit code</label><input id="sc" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>' +
        '<label for="np1">New password (at least 10 characters)</label><input id="np1" type="password" autocomplete="new-password" minlength="10" maxlength="128" required>' +
        '<label for="np2">Repeat password</label><input id="np2" type="password" autocomplete="new-password" minlength="10" maxlength="128" required>' +
        '<button type="submit"' + (isBusy('secPw') ? ' disabled' : '') + '>' + spin(isBusy('secPw'), 'Save password') + '</button></form>' : '') +
        '<button type="button"' + (sent ? ' class="ghost"' : '') + ' data-do="secSend" data-k="password"' + (isBusy('secSend') ? ' disabled' : '') + '>' + spin(isBusy('secSend'), sent ? 'Send a new code' : 'Send code') + '</button></div>');
  }
  /** Sign-up step: optional. Pick the university you study at, in your own words; nothing is checked. */
  function aboutStep() {
    return step('about', 'Where did you study?', 'Optional. It helps Olora suggest people from the same place.',
      '<div id="aboutForm">' + (window.Olora.universityBlock ? window.Olora.universityBlock() : '') + '</div><button type="button" data-do="aboutSkip">' + ((state.data.uniMine || []).length ? 'Continue' : 'Skip for now') + '</button>', 'username');
  }
  function setupStep() {
    var v = setup(), p = state.profile; if (!v || !p) return null;
    var at = state.setupView || (!v.about && !v.net ? 'about' : null);
    if (!at) return null;
    if (at === 'username') return usernameGate();
    if (at === 'about') return aboutStep();
    return null;
  }

  // ================================================================ profile & privacy

  function row(label, to) { return '<button type="button" class="rowlink" data-do="go" data-to="' + to + '"><span class="rl">' + label + '</span></button>'; }
  /** The Profile tab is a summary and a menu in four groups; each group of settings has its own screen. */
  function profileTab() {
    var p = state.profile, facts = [p.headline, p.location].filter(Boolean).join(' · ');
    var find = p.discoverable ? 'People who know your username can find you.' : 'Nobody can look you up.';
    function group(id, title, rows) { return '<section aria-labelledby="' + id + '"><h2 class="sect" id="' + id + '">' + title + '</h2><div class="card list">' + rows.join('') + '</div></section>'; }
    return '<header class="me">' + avatar(p) + '<div><h1 tabindex="-1" data-heading>' + esc(p.displayName) + '</h1><p>' + handleOf(p) + '</p>' + (facts ? '<p class="sub">' + esc(facts) + '</p>' : '') +
      (p.discoverable ? '' : '<p class="meta"><span class="pill mute">Hidden from search</span> Change this under Privacy.</p>') + '</div></header>' +
      (p.discoveryNotice ? '<div class="card" role="region" aria-label="Discovery"><h2>People can now find you by default</h2><p class="sub">Olora now lets people find each other by name, username and shared connections unless a profile is private. Your profile is currently private and stays that way until you choose.</p><div class="actions"><button type="button" data-do="discOn">Make me findable</button><button type="button" class="sec" data-do="discKeep">Keep private</button></div></div>' : '') +
      hub('profile') +
      group('pgYou', 'Your profile', [row('Edit profile', 'editProfile'), row('Communities', 'communities'), row('Nearby and contacts', 'finding')]) +
      group('pgPriv', 'Privacy and trust', [row('Privacy', 'privacy'), row('Verification', 'trust'), row('Blocked people', 'blocked')]) +
      group('pgAcct', 'Account and settings', [row('Account & security', 'security'), row('Settings', 'settings'), row('Download my data or delete my account', 'account')]) +
      group('pgHelp', 'Help and support', (window.Olora.feedbackRows ? window.Olora.feedbackRows() : []).concat([row('Help and support', 'help'), '<a class="rowlink" href="privacy.html" target="_blank" rel="noopener">Privacy policy</a>'])) +
      '<div class="card list"><button type="button" class="rowlink signout" data-do="out">Sign out</button></div>';
  }
  views.editProfile = function () {
    var p = state.profile, other = p.identities;
    return subHeader('', 'Edit profile') +
      '<div class="card photo-edit"><button type="button" class="avatar-btn" data-do="pickPhoto" aria-label="Choose a profile photo">' + avatar(p) + '</button>' +
      '<input type="file" id="photoFile" class="sr" accept="image/jpeg,image/png,image/webp,image/gif" tabindex="-1" aria-label="Photo file">' +
      '<div class="actions"><button type="button" class="sec" data-do="pickPhoto"' + (isBusy('photo') ? ' disabled' : '') + '>' + spin(isBusy('photo'), p.avatarUrl ? 'Change photo' : 'Upload photo') + '</button>' +
      (p.avatarUrl ? '<button type="button" class="ghost" data-do="rmPhoto"' + (isBusy('photo') ? ' disabled' : '') + '>Remove photo</button>' : '') + '</div>' +
      '<p class="meta">Optional. Location details are removed. Shown to people who can see your profile.</p></div>' +
      '<form class="card" id="profForm"><label for="pn">Display name</label><input id="pn" maxlength="100" value="' + esc(p.displayName) + '" required>' +
      '<label for="ph">Headline (optional)</label><input id="ph" maxlength="120" value="' + esc(p.headline || '') + '" placeholder="e.g. Solar engineer">' +
      '<label for="pl">Place (optional)</label><input id="pl" maxlength="80" value="' + esc(p.location || '') + '" placeholder="e.g. Pune">' +
      '<label for="pd">How people can tell it is you (optional)</label><input id="pd" maxlength="160" value="' + esc(p.distinguishingNote || '') + '" placeholder="e.g. The one who runs the Tuesday study group">' +
      '<p class="meta">Shown to people who can find you. Your own words, not verified.</p>' +
      '<button type="submit"' + (isBusy('profile') ? ' disabled' : '') + '>' + spin(isBusy('profile'), 'Save profile') + '</button></form>' +
      '<form class="card" id="unameForm"><h2>Username</h2><p class="sub">Your public handle: <strong>@' + esc(p.username) + '</strong></p>' +
      (p.usernameChangeableAt ? '<p class="meta">You can change it again after ' + esc(when(p.usernameChangeableAt)) + '.</p>' :
        '<label for="nu">New username</label><input id="nu" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="@username" required><div id="unHint">' + unameHint() + '</div>' +
        '<button type="submit" class="sec" id="unGo"' + (isBusy('username') || !unameReady() ? ' disabled' : '') + '>' + spin(isBusy('username'), 'Change username') + '</button><p class="meta">Your old username becomes available to others. You can change it once a week.</p>') + '</form>' +
      (window.Olora.universityBlock ? window.Olora.universityBlock() : '') + (window.Olora.genderBlock ? window.Olora.genderBlock() : '') +
      '<div class="card"><h2>Other accounts</h2><p class="sub">Self-declared, shown only to you, and not verified.</p>' +
      (other.length ? other.map(function (x) { return '<div class="route"><div><strong>' + esc(x.platform) + '</strong> ' + esc(x.username) + '<p class="meta">Self-declared · not verified</p></div><button class="ghost" data-do="rmId" data-id="' + esc(x.id) + '">Remove</button></div>'; }).join('') : '<p class="empty">None added.</p>') +
      '<form id="idForm"><div class="two"><div><label for="ip">Platform</label><select id="ip"><option>linkedin</option><option>x</option><option>github</option><option>website</option><option>other</option></select></div><div><label for="iu">Handle</label><input id="iu" maxlength="100" autocapitalize="off" required></div></div><button type="submit" class="sec">Add</button></form></div>' +
      (window.Olora.discoveryBlock ? window.Olora.discoveryBlock() : '');
  };
  function phoneBlock(required) {
    return loaded('Contact number', [['phone', '/v1/contact/phone', 'contact']], function (c) {
      return '<form class="card" id="phoneForm" novalidate><h2>' + (required ? 'Your mobile number' : 'Contact number (optional)') + '</h2>' + phoneField(c.phone) +
        (required ? '' : '<p class="meta">Optional. Only you and Olora’s administrators see it.</p>') +
        '<div class="actions"><button type="submit" class="sec"' + (isBusy('phone') ? ' disabled' : '') + '>' + spin(isBusy('phone'), 'Save number') + '</button>' + (c.phone && !required ? '<button type="button" class="ghost" data-do="rmPhone"' + (isBusy('phone') ? ' disabled' : '') + '>Remove number</button>' : '') + '</div></form>' + phoneVerify(c);
    });
  }
  /** Confirming the number with a texted code. Shown only once a number is saved and this server can send texts. */
  function phoneVerify(c) {
    if (!c.phone) return '';
    if (c.verified) return '<div class="card"><div class="row"><h2>Number confirmed</h2><span class="pill ok">Confirmed</span></div><p class="meta">You control ' + esc(c.phone) + '.</p></div>';
    if (!c.deliveryAvailable && !c.telegramAvailable) return '';
    var p = c.pendingCode, tg = state.tgLink;
    var tgHtml = !c.telegramAvailable ? '' : (tg
      ? '<p class="meta" role="status"><span class="spin dark" aria-hidden="true"></span> In Telegram, tap <strong>Start</strong>, then <strong>Share my number</strong>. This page updates by itself.</p><a class="button" href="' + esc(tg.url) + '" target="_blank" rel="noopener noreferrer">Open Telegram</a>'
      : '<button type="button"' + (c.deliveryAvailable ? ' class="sec"' : '') + ' data-do="phoneTelegram"' + (isBusy('phoneTelegram') ? ' disabled' : '') + '>' + spin(isBusy('phoneTelegram'), 'Confirm with Telegram') + '</button>');
    var smsHtml = !c.deliveryAvailable ? '' : '<button type="button"' + (p || c.telegramAvailable ? ' class="sec"' : '') + ' data-do="phoneSend"' + (isBusy('phoneSend') ? ' disabled' : '') + '>' + spin(isBusy('phoneSend'), p ? 'Send a new code' : 'Text me a code') + '</button>';
    return '<div class="card"><h2>Confirm this number</h2><p class="meta">Prove ' + esc(c.phone) + ' is yours.</p><div class="actions">' + tgHtml + smsHtml + '</div>' +
      (p ? '<p class="meta" role="status">Code sent. It expires at ' + esc(new Date(p.expiresAt).toLocaleTimeString()) + '.</p><form id="phoneCodeForm" novalidate><label for="pc">6-digit code</label><input id="pc" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" value="' + esc(state.draft.pc || '') + '" required>' +
        '<button type="submit"' + (isBusy('phoneCode') ? ' disabled' : '') + '>' + spin(isBusy('phoneCode'), 'Confirm number') + '</button></form>' : '') + '</div>';
  }
  /** While the Telegram link is open, look for the result every few seconds. Stops when confirmed, expired, replaced, hidden for good,
   *  the person leaves the number screen, or the account changes. At most one timer exists. */
  var tgTimer = 0, tgLook = function () {};
  function stopTelegram() { clearInterval(tgTimer); tgTimer = 0; state.tgLink = null; }
  function pollTelegram() {
    clearInterval(tgTimer);
    var mine = state.tgLink, owner = state.owner;
    tgLook = function () {
      if (state.tgLink !== mine || state.owner !== owner || Date.parse(mine.expiresAt) < Date.now() || !document.getElementById('phoneForm')) { stopTelegram(); render(); return; }
      if (document.hidden) return;
      call('GET', '/v1/contact/phone').then(function (j) {
        if (state.tgLink !== mine || state.owner !== owner) return; // a late answer for an earlier link or person
        state.data.phone = j.contact;
        if (j.contact.verified) { stopTelegram(); stale('setupInfo'); toast('Number confirmed', true); }
        render();
      }, function () { /* try again next time */ });
    };
    tgTimer = setInterval(function () { tgLook(); }, 2500);
  }
  // Coming back from Telegram: look at once instead of waiting for the next turn.
  document.addEventListener('visibilitychange', function () { if (!document.hidden && tgTimer) tgLook(); });
  function phoneFail(e) {
    var m = { ALREADY_EXISTS: 'This number is already registered with another Olora account, so it cannot be confirmed here.', COOLDOWN: 'Please wait a minute before asking for another code.', QUOTA_EXCEEDED: 'Too many codes today. Try again tomorrow.', DELIVERY_UNAVAILABLE: 'Olora could not send the text right now. Try again later.', CODE_INVALID: 'That code is not right, or it expired. Ask for a new one.' };
    if (e && m[e.code]) { toast(m[e.code]); return; } throw e;
  }
  function savePhone(value, said) {
    run(function () { return call('PUT', '/v1/contact/phone', { phone: value }).then(function (j) { clearDraft('pp'); state.data.phone = j.contact; state.load.phone = 'ok'; rememberPhone(); if (said) toast(said, true); else haptic('success'); },
      function (e) { if (e && e.code === 'INVALID_INPUT') toast('Enter an Indian (+91) or Kyrgyz (+996) mobile number.'); else if (e && e.code === 'ALREADY_EXISTS') toast('This number is already registered with another Olora account. Use a different number, or sign in to that account.'); else throw e; }); }, 'phone');
  }
  views.blocked = function () {
    need('blocks'); var b = state.blocks;
    return subHeader('', 'Blocked people') + panel('blocks', 'Blocked people', '<div class="card">' + (b || []).map(function (x) { return '<div class="route"><div class="who">' + avatar(x) + '<strong>' + esc(x.displayName) + '</strong></div><button class="sec" data-do="unblock" data-id="' + esc(x.id) + '">Unblock</button></div>'; }).join('') +
      '<p class="meta">They are not told. Blocking ends any connection and hides you from each other.</p></div>', 'You have not blocked anyone.', b && !b.length);
  };
  views.settings = function () {
    var calmOn = localStorage.getItem('olora.motion') === 'reduce';
    return subHeader('', 'Settings') +
      '<div class="card"><h2>Appearance</h2><label for="themeSelect">Theme</label><select id="themeSelect"><option value="system">System default</option><option value="light">Light</option><option value="dark">Dark</option></select><p class="meta">This device only.</p>' +
      '<label class="switch"><input type="checkbox" data-do="motion"' + (calmOn ? ' checked' : '') + '> <span><strong>Reduce motion</strong><br><span class="meta">Turns off animation. Your phone’s setting is followed too.</span></span></label></div>' +
      '<div class="card"><h2>Notifications</h2><p class="sub">Olora tells you only when someone answers you or needs your answer.</p>' + devCard() + (window.Olora.pushCard ? window.Olora.pushCard() : '') + pushTestCard() + loaded('Updates', [['notifprefs', '/v1/notifications/preferences', 'preferences']], function (pr) { return '<label class="switch"><input type="checkbox" data-do="progressPref"' + (pr.progressUpdates ? ' checked' : '') + '> <span><strong>Show progress updates</strong><br><span class="meta">When someone agrees, declines or a request expires. Requests that need your answer are always shown.</span></span></label>' + (window.Olora.mailOn && window.Olora.mailOn() ? '<label class="switch"><input type="checkbox" data-do="emailPref"' + (pr.emailUpdates !== false ? ' checked' : '') + '> <span><strong>Email me too</strong><br><span class="meta">For requests and good news. Security messages are always sent.</span></span></label>' : '') + (window.Olora.quietCard ? window.Olora.quietCard(pr) : ''); }) + '</div>' +
      '<div class="card list"><button type="button" class="rowlink stack" data-do="tapOpen"><span><strong>Tap to meet</strong><small>Share your card with someone in front of you</small></span></button></div>' +
      (window.OloraHealth ? '<div class="card"><h2>Problem reports</h2><label class="switch"><input type="checkbox" data-do="problemReports"' + (window.OloraHealth.on() ? ' checked' : '') + '> <span><strong>Tell Olora when something fails</strong><br><span class="meta">Sends what went wrong, the app version and your phone model. Never your messages, contacts or anything you typed.</span></span></label></div>' : '') + hub('settings');
  };
  views.help = function () {
    var mail = cfg.contactEmail ? '<a href="mailto:' + esc(cfg.contactEmail) + '">' + esc(cfg.contactEmail) + '</a>' : '';
    return subHeader('', 'Help and support') +
      '<div class="card"><h2>How Olora works</h2><p class="sub"><strong>1. Connect with people you know.</strong> You are connected once you both confirm.</p><p class="sub"><strong>2. Find someone you would like to meet.</strong> Open Introduction and search by name, or look at who Olora suggests.</p><p class="sub"><strong>3. Ask for an introduction.</strong> Someone you both know decides whether to pass it on, and then the other person decides. Nobody is introduced until everyone agrees.</p></div>' +
      '<div class="card list"><h2>Something wrong?</h2><button type="button" class="rowlink" data-do="go" data-to="trust" data-arg="help">Report impersonation or a problem account</button><button type="button" class="rowlink" data-do="feedback" data-k="bug">Report a bug</button>' + (mail ? '<p class="meta">Contact support: ' + mail + '</p>' : '<p class="meta">This server has no support address set.</p>') + '</div>';
  };
  views.account = function () {
    return subHeader('', 'Your data and account') +
      '<div class="card"><h2>Your data</h2><p class="sub">A copy of what Olora stores about you.</p><button class="sec" data-do="export">Download my data</button></div>' +
      '<form class="card" id="delForm"><h2>Delete account</h2><p class="meta">Permanently removes your profile, connections and blocks. This cannot be undone.</p><label for="dp">Password (if you set one)</label><input id="dp" type="password" maxlength="128" autocomplete="current-password"><label for="dc">Type: delete my account</label><input id="dc" maxlength="40" autocomplete="off" required><button type="submit" class="danger">Delete my account</button></form>';
  };

  // ================================================================ shell + events
  // Exactly four primary destinations. Finding people is part of Introduction: search is at the top of that page.
  var TABS = [['home', 'Home'], ['connections', 'Connections'], ['introductions', 'Introduction'], ['profile', 'Profile']];
  var onTab = function (k) { return state.tab === k; };
  var ICONS = { home: '<path d="M4 11 12 4l8 7M6 10v10h12V10"/>', search: '<circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/>', connections: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 5a3.5 3.5 0 0 1 0 6.5M18 14.8c2 .8 3.2 2.6 3.5 5.2"/>',
    introductions: '<path d="M4 8h14m-4-4 4 4-4 4M20 16H6m4-4-4 4 4 4"/>', profile: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/>' };
  var overrides = []; // a screen that takes precedence over the tabs (an invitation waiting for an answer)
  function homeActions() {
    var n = state.inbox, up = n ? n.waiting.introductions + n.waiting.connections + (n.unread || 0) : 0;
    return '<div class="topacts"><button type="button" class="ghost iconbtn" data-do="tab" data-k="introductions" aria-label="Notifications' + (up ? ', ' + up + ' new' : '') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4"/></svg>' + (up ? '<span class="badge dot"></span>' : '') + '</button>' +
      '<button type="button" class="ghost iconbtn" data-do="tab" data-k="profile" aria-label="Your profile">' + avatar(state.profile || {}) + '</button></div>';
  }
  function chrome(content, ready) {
    var nav = '<nav class="tabs" aria-label="Sections">' + TABS.map(function (t) { return '<button type="button" class="tab' + (onTab(t[0]) ? ' on' : '') + '" data-do="tab" data-k="' + t[0] + '"' + (onTab(t[0]) ? ' aria-current="page"' : '') + '><svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[t[0]] + '</svg><span>' + t[1] + '</span>' + (ready ? badge(t[0]) : '') + '</button>'; }).join('') + '</nav>';
    return '<header class="topbar"><a class="brand" href="#" aria-label="Olora home" data-do="home"><img src="logo.svg" alt=""><span>olora</span></a>' + (state.tab === 'profile' && !state.sub ? '' : homeActions()) + '</header>' + nav + content;
  }
  function mainView() {
    var s = load(KEY), me = s.userId, body;
    need('policy'); need('profile'); need('inbox'); // all at once; waiting for one before asking for the next made sign-in feel slow
    var shut = blockedScreen();
    if (shut !== null) { setView(shut); flush(); return; }
    var first = termsScreen(me);
    if (first !== null) { showStep(first); flush(); return; }
    need('inbox');
    // Everyone needs a username before using the app. Wait for the profile so we know whether they have one.
    need('profile');
    var pst = state.load.profile || '';
    if (!state.profile) { setView(pst.indexOf('err:') === 0 ? (wakingCode(pst.slice(4)) ? reachView('profile') : failView('profile', pst.slice(4))) : arriving || state.step ? gettingReady() : loadingView()); flush(); return; }
    if (state.profileRequired === undefined && !state.profileReqAsked) { state.profileReqAsked = true; call('GET', '/v1/auth/options', null, { anon: true }).then(function (j) { state.profileRequired = j && j.profileRequired === true; render(); }, function () { state.profileRequired = false; }); }
    var needsMore = state.profileRequired === true && !(state.profile.avatarUrl && state.profile.headline && state.profile.location);
    if (!state.profile.username || needsMore || state.setupView === 'username') { showStep(usernameGate()); flush(); return; }
    var sg = securityGate();
    if (sg !== null) { showStep(sg); flush(); return; }
    var ag = window.Olora.accessGate ? window.Olora.accessGate() : null;
    if (ag !== null) { showStep(ag); flush(); return; }
    var ask = setupStep();
    if (ask !== null) { showStep(ask); flush(); return; }
    var finished = !!state.step; state.step = null; arriving = false;
    var screen = null;
    for (var oi = 0; oi < overrides.length && screen === null; oi++) screen = overrides[oi](me);
    try {
      body = screen !== null ? screen : state.sub && views[state.sub.name] ? views[state.sub.name](state.sub.arg, me)
      : state.tab === 'connections' ? connectionsTab() : state.tab === 'introductions' ? introductionsTab(me) : state.tab === 'profile' ? profileTab() : homeTab();
    } catch (err) { // a screen that fails to draw must never look like a dead button
      if (window.console) console.warn('screen failed', state.sub && state.sub.name || state.tab, err);
      body = '<section class="card" role="alert"><h2>This screen could not open</h2><p class="sub">Something went wrong in the app, not with your account or data. Go back and try again. If it keeps happening, update the app.</p><div class="actions"><button type="button" data-do="tab" data-k="home">Go to Home</button></div></section>';
    }
    waitingSince = 0; ahead();
    setView(chrome('<div class="view-shell">' + offlineNote() + (window.Olora.updateNote ? window.Olora.updateNote() : '') + body + '</div>', true));
    if (finished) { window.scrollTo(0, 0); arrive(); }
    markSeen();
    var themeSelect = document.getElementById('themeSelect');
    if (themeSelect) themeSelect.value = localStorage.getItem(THEME_KEY) || 'system';
    flush();
    var pend = load('wcim.pending');
    if (pend && !isBusy('open-intro')) { localStorage.removeItem('wcim.pending'); run(function () { return call('GET', '/v1/introductions/' + encodeURIComponent(pend)).then(function (j) { state.intro = j.introduction; state.tab = 'introductions'; }, function (e) { if (!e || e.code !== 'NOT_FOUND') throw e; state.tab = 'introductions'; stale('intros', 'inbox'); toast('That request is no longer open to you.'); }); }, 'open-intro'); }
  }
  function val(id) { var e = document.getElementById(id); return e ? e.value : ''; }
  function clearDraft() { for (var i = 0; i < arguments.length; i++) delete state.draft[arguments[i]]; }
  function act(fn, doneMsg, keys, operation) { return run(function () { return fn().then(function () { if (doneMsg) toast(doneMsg, true); if (keys) { keys.forEach(function (k) { state.changed[k] = true; }); state.changed.inbox = true; stale.apply(null, keys); stale('inbox'); } }); }, operation || 'action'); }
  /** A short movement when the screen changes: up for another section, from the side for a screen opened (1) or closed (-1). */
  function enter(way) {
    var v = root.querySelector('.view-shell');
    if (!v || !v.animate || calm()) return;
    var move = v.animate([{ opacity: 0.25, transform: way ? 'translateX(' + way * 26 + 'px)' : 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: way ? 300 : 240, easing: EASE });
    // While it is off to one side it must not make the page scroll sideways.
    var frame = v.parentNode; if (way && frame) { frame.style.overflowX = 'clip'; move.onfinish = move.oncancel = function () { frame.style.overflowX = ''; }; }
  }
  var INTRO_DONE = { connector_accept: 'Passed on. The recipient decides next.', connector_decline: 'Declined. Nothing was shared.', target_accept: 'You are introduced.', target_decline: 'Declined. Nothing was shared.', requester_cancel: 'Request cancelled.' };
  var DO = {
    orbMode: function (el) { haptic('select'); var k = el.getAttribute('data-k'); state.orbMode = k === 'new' || k === 'history' ? k : 'all'; render(); },
    home: function () { state.tab = 'home'; state.sub = null; render(); },
    tab: function (el) {
      // "Find someone" buttons (data-k="search") lead to the Introduction page with the search field ready. Opening the page always starts with an empty search.
      var find = el.getAttribute('data-k') === 'search', to = find ? 'introductions' : el.getAttribute('data-k');
      if (to === 'introductions') { clearFind(); if (window.Olora.findReset) window.Olora.findReset(); window.scrollTo(0, 0); }
      var order = ['home', 'connections', 'introductions', 'profile'], way = Math.sign(order.indexOf(to) - order.indexOf(state.tab));
      state.tab = to; state.sub = null; state.draft = {}; state.checks = Object.create(null); state.unameCheck = null;
      state.fresh = Object.create(null); state.allUpdates = false; marking = null; stale('inbox');
      stale.apply(null, { home: ['conns'], connections: ['conns'], introductions: ['intros', 'conns'], profile: ['profile', 'blocks'] }[state.tab]);
      staleLike.apply(null, { home: [], connections: [], introductions: ['offnet', 'outcomes'], profile: ['trust'] }[state.tab]);
      render(); enter(way * 0.5); // the new tab comes in from the side it sits on
      if (find) focusFind();
    },
    retry: function (el) { var k = el.getAttribute('data-k'); stale(k); if (k === 'profile') { state.policy = null; stale('policy'); } render(); },
    refresh: retryOld,
    // The session is cleared on this device only after the server confirmed the revocation, or said the session is already gone (401).
    // Any other failure keeps the person signed in and says so, so a session that is still valid on the server is never left behind silently.
    out: function () { run(function () { return pushIds().then(function (ids) { return call('POST', '/v1/auth/logout', Object.keys(ids).length ? ids : undefined, { keep: true }); }).then(function () { pushLocalClear(); localStorage.removeItem(KEY); wipe(); }, function (e) { if (e && e.status === 401) { pushLocalClear(); localStorage.removeItem(KEY); wipe(); return; } throw e; }); }, 'logout'); },
    country: function (el) {
      var k = el.getAttribute('data-k'), input = document.getElementById('pp'); if (!input || state.country === k) return;
      state.country = k; var p = readPhone(input.value, k); state.country = p.country; input.value = layout(p.digits, p.country); state.draft.pp = input.value; haptic('tick'); paintPhone(p);
    },
    introStart: function () { focusFind(); },
    aboutSkip: function () { setSetup({ about: true, net: true }); state.setupView = null; state.tab = 'home'; state.sub = null; render(); },
    aboutOff: function () { try { localStorage.setItem('olora.aboutOff.' + state.owner, '1'); } catch (e) { /* hidden for this visit */ } render(); },
    stepBack: function (el) { state.setupView = el.getAttribute('data-k'); if (state.setupView === 'visibility') setSetup({ net: false, about: false }); if (state.setupView === 'about') setSetup({ net: false, about: false }); render(); },
    problemReports: function (el) { window.OloraHealth.turn(el.checked); toast(el.checked ? 'Problem reports on' : 'Problem reports off', true, true); render(); },
    motion: function (el) { try { if (el.checked) localStorage.setItem('olora.motion', 'reduce'); else localStorage.removeItem('olora.motion'); } catch (e) { /* storage unavailable */ } toast(el.checked ? 'Motion reduced' : 'Motion on', true, true); render(); },
    rmPhone: function () { sure('Remove your contact number?', 'Remove number', function () { savePhone(null, 'Number removed'); }); },
    checkAccount: function () { state.checkAccount = false; state.moderation = null; Object.keys(state.load).forEach(function (k) { stale(k); }); render(); },
    consentManage: function () { state.consentManage = true; render(); focusHeading(); },
    allUpdates: function () { state.allUpdates = !state.allUpdates; render(); },
    openIntro: function (el) {
      var id = el.getAttribute('data-id');
      run(function () { return call('GET', '/v1/introductions/' + encodeURIComponent(id)).then(function (j) { state.intro = j.introduction; stale('intros'); }); }, 'open-intro').then(function () {
        var card = root.querySelector('[data-intro="' + id.replace(/["\\]/g, '') + '"]'); if (card) { card.focus({ preventScroll: true }); card.scrollIntoView({ block: 'center' }); }
      });
    },
    pickPhoto: function () { var f = document.getElementById('photoFile'); if (f) f.click(); },
    rmPhoto: function () { sure('Remove your photo?', 'Remove photo', function () { run(function () { return call('DELETE', '/v1/profile/photo').then(photoSaved('Photo removed')); }, 'photo'); }); },
    secSend: function (el) {
      var k = el.getAttribute('data-k'), path = k === 'email' ? '/v1/contact/code' : '/v1/account/password/code';
      run(function () { return call('POST', path, {}).then(function () { state.secSent = k; toast('Code sent'); }, secFail); }, 'secSend');
    },
    phoneTelegram: function () {
      run(function () { return call('POST', '/v1/contact/phone/telegram', {}).then(function (j) { state.tgLink = j.telegram; pollTelegram(); try { window.open(j.telegram.url, '_blank', 'noopener'); } catch (x) { /* the button below opens it */ } }, phoneFail); }, 'phoneTelegram');
    },
    phoneSend: function () {
      run(function () { return call('POST', '/v1/contact/phone/code', {}).then(function () { toast('Code sent'); state.load.phone = 'stale'; return call('GET', '/v1/contact/phone').then(function (j) { state.data.phone = j.contact; state.load.phone = 'ok'; }); }, phoneFail); }, 'phoneSend');
    },
    devToggle: function (el) {
      var P = devPlug(), on = el.checked; if (!P) return;
      if (!on) { devSet(false); pushRemove(); render(); return; }
      P.check().then(function (r) { return r.notifications === 'granted' ? r : P.request(); }).then(function (r) {
        dev.perm = r.notifications; if (r.notifications === 'granted') { devSet(true); devBaseline(state.inbox); pushRegister(); toast('Phone notifications are on'); } else devSet(false); render();
      }, function () { devSet(false); render(); });
    },
    devAllow: function () {
      var P = devPlug(); if (!P) return; devMarkAsked();
      P.request().then(function (r) { dev.perm = r.notifications; if (r.notifications === 'granted') { devSet(true); devBaseline(state.inbox); pushRegister(); toast('Phone notifications are on'); } render(); }, function () { render(); });
    },
    devLater: function () { devMarkAsked(); render(); },
    pushTest: function () {
      if (pushSt.testing) return; pushSt.testing = true; pushSt.test = 'Sending…'; render();
      call('POST', '/v1/devices/push/test', {}).then(function (j) { pushSt.test = pushTestText(j.result); pushSt.data = { phone: j.result.phone, browser: j.result.browser, devices: j.result.devices }; },
        function (e) { pushSt.test = e && e.code === 'RATE_LIMITED' ? 'Please wait a few minutes before sending another test.' : 'The test could not be sent. ' + explain(e); })
        .then(function () { pushSt.testing = false; render(); });
    },
    devSettings: function () { var P = devPlug(); if (P) P.openSettings().catch(function () {}); },
    emailPref: function (el) { var on = el.checked; act(function () { return call('PUT', '/v1/notifications/preferences', { emailUpdates: on }).then(function () { stale('notifprefs'); }); }, on ? 'Emails on' : 'Emails off', ['notifprefs'], 'prefs'); },
    progressPref: function (el) { var on = el.checked; act(function () { return call('PUT', '/v1/notifications/preferences', { progressUpdates: on }).then(function () { stale('notifprefs'); state.changed.inbox = true; }); }, 'Saved', ['notifprefs', 'inbox'], 'prefs'); },
    orbFind: function (el) {
      var q = String(el.value || '').trim().toLowerCase(), items = document.querySelectorAll('.orblist .orb-item'), first = null, shown = 0;
      Array.prototype.forEach.call(items, function (li) { var hit = !q || li.getAttribute('data-name').indexOf(q) >= 0; li.hidden = !hit; if (hit) { shown++; if (!first) first = li; } });
      if (q && first && window.Olora.orbFocus) window.Olora.orbFocus('mine', first.getAttribute('data-pid'));
      var m = document.getElementById('orbQn'); if (m) m.textContent = q ? (shown ? shown + (shown === 1 ? ' person found' : ' people found') : 'No one by that name on this orb') : '';
    },
    orbManage: function (el) {
      var id = el.getAttribute('data-id'); state.tab = 'connections'; state.sub = null; state.connFilter = 'all'; state.connOpen = id; stale('conns'); render();
      var b = root.querySelector('button[data-do=connMore][data-id="' + id.replace(/["\\]/g, '') + '"]'); if (b) { b.focus({ preventScroll: true }); b.closest('article').scrollIntoView({ block: 'center' }); }
    },
    connMore: function (el) { var id = el.getAttribute('data-id'); state.connOpen = state.connOpen === id ? null : id; render(); },
    rmId: function (el) { var id = el.getAttribute('data-id'); act(function () { return call('DELETE', '/v1/identities/' + encodeURIComponent(id)); }, 'Removed', ['profile'], 'identity:' + id); },
    export: function () {
      run(function () { return call('GET', '/v1/account/export').then(function (j) {
        var url = URL.createObjectURL(new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' })), a = document.createElement('a');
        a.href = url; a.download = 'olora-export.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        toast('Your data was downloaded.', true);
      }); }, 'export');
    },
    inboxFilter: function (el) { state.inboxFilter = el.getAttribute('data-k'); render(); },
    filter: function (el) { state.connFilter = el.getAttribute('data-k'); render(); },
    ask: function (el) { state.sub = null; state.tab = 'introductions'; state.compose = { connectorId: el.getAttribute('data-c'), name: el.getAttribute('data-name'), username: state.search.username, target: state.search.result.target.displayName }; render(); var m = document.getElementById('ms'); if (m) { m.focus(); } },
    cancelCompose: function () { state.compose = null; render(); },
    intro: function (el) { var id = el.getAttribute('data-id'); act(function () { return call('POST', '/v1/introductions/' + encodeURIComponent(id) + '/transitions', { action: el.getAttribute('data-act') }, { idem: uuid() }).then(function (j) { if (state.intro && state.intro.id === id) state.intro = j.introduction; }, function (e) { stale('intros', 'inbox'); if (e && /^(NOT_ELIGIBLE|INVALID_STATE|EXPIRED|NOT_FOUND)$/.test(e.code)) { toast({ NOT_ELIGIBLE: 'This introduction isn’t possible any more.', EXPIRED: 'This request has closed.' }[e.code] || 'This request has already been settled.'); return Promise.reject({ said: true }); } throw e; }); }, INTRO_DONE[el.getAttribute('data-act')] || 'Saved', ['intros'], 'intro:' + id); },
    confirm: function (el) { act(function () { return call('POST', '/v1/connections/' + encodeURIComponent(el.getAttribute('data-id')) + '/confirm'); }, 'Connected', ['conns'], 'connection:' + el.getAttribute('data-id')); },
    declineConn: function (el) { var id = el.getAttribute('data-id'); sure('Decline this request?', 'Decline request', function () { act(function () { return call('POST', '/v1/connections/' + encodeURIComponent(id) + '/decline'); }, 'Declined', ['conns'], 'connection:' + id); }); },
    withdraw: function (el) { act(function () { return call('POST', '/v1/connections/' + encodeURIComponent(el.getAttribute('data-id')) + '/revoke'); }, 'Withdrawn', ['conns'], 'connection:' + el.getAttribute('data-id')); },
    revoke: function (el) { var id = el.getAttribute('data-id'); sure('Remove your connection with ' + el.getAttribute('data-name') + '? It cannot be restored; you would both need to connect again.', 'Remove connection', function () { act(function () { return call('POST', '/v1/connections/' + encodeURIComponent(id) + '/revoke'); }, 'Connection removed', ['conns'], 'connection:' + id); }); },
    perm: function (el) { var on = el.checked; act(function () { return call('PUT', '/v1/connections/' + encodeURIComponent(el.getAttribute('data-id')) + '/permission', { allowIntroductions: on }); }, on ? 'Introductions allowed' : 'Introductions paused', ['conns'], 'permission:' + el.getAttribute('data-id')); },
    blockConn: function (el) { var id = el.getAttribute('data-id'); sure('Block ' + el.getAttribute('data-name') + '? This ends the connection and they are not told.', 'Block', function () { act(function () { return call('POST', '/v1/blocks', { subject: { connectionId: id } }); }, 'Blocked', ['conns', 'blocks'], 'block:' + id); }); },
    reportConn: function (el) { go('report', { connectionId: el.getAttribute('data-id'), name: el.getAttribute('data-name') }); },
    go: function (el) { go(el.getAttribute('data-to'), el.getAttribute('data-arg')); },
    back: function () { state.consentManage = false; state.sub = state.sub && state.sub.from || null; render(); focusHeading(); enter(-1); },
    copy: function (el) { copy(el.getAttribute('data-text'), 'Link copied'); },
    discOn: function () { act(function () { return call('PUT', '/v1/privacy', { discoverable: true }).then(function (j) { state.profile = j.profile; }); }, 'You are findable now', ['profile', 'trust'], 'privacy'); },
    discKeep: function () { act(function () { return call('PUT', '/v1/privacy', { discoverable: false }).then(function (j) { state.profile = j.profile; }); }, 'Kept private', ['profile', 'trust'], 'privacy'); },
    priv: function (el) { var b = {}; b[el.getAttribute('data-k')] = el.checked; act(function () { return call('PUT', '/v1/privacy', b).then(function (j) { state.profile = j.profile; }); }, 'Saved', ['profile', 'trust'], 'privacy'); },
    unblock: function (el) { act(function () { return call('DELETE', '/v1/blocks/' + encodeURIComponent(el.getAttribute('data-id'))); }, 'Unblocked', ['blocks'], 'unblock:' + el.getAttribute('data-id')); },
    routeSearch: function () { if (state.found) doRouteSearch(state.found.username); },
  };
  function focusFind() { window.scrollTo(0, 0); var i = document.getElementById('un'); if (i) i.focus({ preventScroll: true }); }
  function doRouteSearch(username) {
    state.search = { username: username, result: null }; state.compose = null;
    run(function () {
      return call('POST', '/v1/search/by-username', { username: username }).then(function (j) { state.search.result = j; }, function (e) {
        state.search.error = e && e.code === 'NOT_FOUND' ? 'No one with that username can be found.' : explain(e);
      }).then(function () { setTimeout(showRoutes, 0); });
    }, 'search');
  }
  /** The answer appears below the person's card: bring it into view. */
  function showRoutes() {
    var card = document.getElementById('routes'); if (!card) return;
    var calm = window.Olora.calm();
    card.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
  }
  // ---------------------------------------------------------------- profile photo: open, move and zoom, upload
  var MAX_PHOTO_FILE = 30 * 1024 * 1024, OUT_SIDE = 480, closeCrop = null;
  function photoSaved(message) { return function (j) { state.profile = j.profile; staleLike('trust'); toast(message, true); }; }
  /** Decodes whatever this browser can display. The file's declared type is not trusted: some phone pickers leave it empty. */
  function openPicture(file) {
    var heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name || '');
    var cannot = heic ? 'This browser cannot open HEIC photos. Choose a JPG or PNG, or take a screenshot of the photo and choose that.' : 'That picture could not be opened. Choose a JPG, PNG or WebP picture.';
    if (file.size > MAX_PHOTO_FILE) return Promise.reject('That picture is over 30 MB. Choose a smaller one.');
    if (/svg/i.test(file.type)) return Promise.reject(cannot);
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject('That file could not be read. If it is stored online, download it to this device first.'); };
      reader.onload = function () {
        // A data: address, because the content security policy does not allow blob: images.
        var data = String(reader.result), body = data.slice(data.indexOf(',') + 1), img = new Image();
        var type = /^\/9j\//.test(body) ? 'jpeg' : /^iVBOR/.test(body) ? 'png' : /^UklGR/.test(body) ? 'webp' : /^R0lGOD/.test(body) ? 'gif' : '';
        img.onload = function () { if (img.naturalWidth && img.naturalHeight) resolve(img); else reject(cannot); };
        img.onerror = function () { reject(cannot); };
        img.src = type ? 'data:image/' + type + ';base64,' + body : data;
      };
      reader.readAsDataURL(file);
    });
  }
  /** Re-encoding drops the file's metadata before anything leaves the device. */
  function cutJpeg(img, x, y, side) {
    var size = Math.max(1, Math.min(OUT_SIDE, Math.round(side))), c = document.createElement('canvas'), g, q, data;
    do {
      c.width = c.height = size; g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.imageSmoothingQuality = 'high';
      g.drawImage(img, x, y, side, side, 0, 0, size, size);
      q = 0.9; do { data = c.toDataURL('image/jpeg', q).split(',')[1]; q -= 0.1; } while (data.length > 120000 && q > 0.45);
      size = Math.round(size * 0.75);
    } while (data.length > 120000 && size > 64);
    return data;
  }
  /** Full-screen "move and scale": the circle shows exactly what the profile photo will be. */
  // While a photo is being placed, this phone looks for the face (face.js, the same finder as in the live check) and says whether the photo can later be compared with the live pictures. Only advice: any photo can be used, and nothing is sent.
  var photoEye = null, photoEyeOn = false, photoSaw = null, LOOK_SIDE = 480;
  function openPhotoEye() {
    if (photoEye || photoEye === false) return; try { photoEye = new Worker('face.js'); } catch (e) { photoEye = false; return; }
    photoEye.onerror = function () { photoEye = false; }; photoEye.onmessage = function (ev) { var m = ev.data; if ('ready' in m) { photoEyeOn = m.ready; if (!m.ready) photoEye = false; } if (photoSaw) photoSaw(m); }; photoEye.postMessage({});
  }
  /** The same limits as on the server (trust/checks/decide.ts), a little stricter. `out`: pixels on one side of the saved photo. */
  function photoAdvice(faces, out) {
    if (!faces || !faces.length) return ['', 'No clear face here. If yours is small, zoom in on it. You can also use the photo as it is; it just cannot be confirmed as you.'];
    var by = faces.slice().sort(function (a, b) { return b.w * b.h - a.w * a.h; }), f = by[0], l = f.points[0], r = f.points[1], n = f.points[2], dx = r[0] - l[0], dy = r[1] - l[1], eyes = Math.sqrt(dx * dx + dy * dy) || 1, yaw = ((n[0] - (l[0] + r[0]) / 2) * dx + (n[1] - (l[1] + r[1]) / 2) * dy) / (eyes * eyes);
    if (by.some(function (o, i) { return i && o.w * o.h > f.w * f.h * 0.3; })) return ['', 'More than one face. Zoom in until only yours is in the picture.'];
    if (eyes * out / LOOK_SIDE < 26) return ['', 'Your face is small. Zoom in on it so that it can be compared.'];
    if (Math.max(-f.x, -f.y, f.x + f.w - LOOK_SIDE, f.y + f.h - LOOK_SIDE) / f.w > 0.12) return ['', 'Part of your face is cut off. Move it to the middle.'];
    if (Math.abs(yaw) > 0.27) return ['', 'Your face is turned to the side. A photo from the front can be compared.'];
    return ['ok', 'Your face is clear. This photo can be compared with a live check.'];
  }
  function cropPhoto(img) {
    if (closeCrop) closeCrop();
    var w = img.naturalWidth, h = img.naturalHeight, short = Math.min(w, h), maxZoom = Math.max(1, Math.min(5, short / 80));
    var zoom = 1, cx = w / 2, cy = h / 2, points = new Map(), busy = false, owner = state.owner;
    var d = document.createElement('dialog'); d.className = 'crop'; d.setAttribute('aria-labelledby', 'cropTitle');
    d.innerHTML = '<div class="crop-bar"><button type="button" class="ghost" data-crop="cancel">Cancel</button><h2 id="cropTitle">Move and scale</h2><button type="button" data-crop="use">Use photo</button></div>' +
      '<canvas class="crop-stage" width="720" height="720" tabindex="0" role="img" aria-label="Photo position. Drag to move. Pinch, scroll or use plus and minus to zoom. Arrow keys move."></canvas>' +
      '<label class="crop-zoom">Zoom<input type="range" id="cropZoom" min="1" max="' + maxZoom + '" step="0.01" value="1"></label>' +
      '<p class="meta">Drag to position your face inside the circle.</p><p class="crop-face" role="status"></p><p class="crop-error" role="alert"></p>';
    document.body.appendChild(d);
    var stage = d.querySelector('canvas'), slider = d.querySelector('input'), error = d.querySelector('.crop-error'), use = d.querySelector('[data-crop=use]'), cancel = d.querySelector('[data-crop=cancel]'), g = stage.getContext('2d');
    function side() { return short / zoom; }
    var tell = d.querySelector('.crop-face'), lookAt = 0, asked = 0;
    function look() {
      clearTimeout(lookAt); if (photoEye === false) return;
      lookAt = setTimeout(function () { if (!d.isConnected || !photoEyeOn) return; var c = document.createElement('canvas'), q = c.getContext('2d'), s = side(); c.width = c.height = LOOK_SIDE; q.drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, LOOK_SIDE, LOOK_SIDE); var px = q.getImageData(0, 0, LOOK_SIDE, LOOK_SIDE).data.buffer; photoEye.postMessage({ n: ++asked, w: LOOK_SIDE, h: LOOK_SIDE, px: px }, [px]); }, 300);
    }
    photoSaw = function (m) { if (!d.isConnected) return; if ('ready' in m) { look(); return; } if (m.n !== asked) return; var a = photoAdvice(m.faces, Math.min(OUT_SIDE, Math.round(side()))); tell.textContent = a[1]; tell.classList.toggle('ok', a[0] === 'ok'); };
    openPhotoEye();
    function draw() {
      look();
      var s = side(), C = stage.width, i;
      cx = Math.min(w - s / 2, Math.max(s / 2, cx)); cy = Math.min(h - s / 2, Math.max(s / 2, cy));
      g.fillStyle = '#fff'; g.fillRect(0, 0, C, C); g.imageSmoothingQuality = 'high';
      g.drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, C, C);
      g.beginPath(); g.rect(0, 0, C, C); g.arc(C / 2, C / 2, C / 2 - 2, 0, Math.PI * 2); g.fillStyle = 'rgba(0,0,0,.6)'; g.fill('evenodd');
      g.beginPath(); g.arc(C / 2, C / 2, C / 2 - 2, 0, Math.PI * 2); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
      if (points.size) { g.beginPath(); for (i = 1; i < 3; i++) { g.moveTo(C * i / 3, 0); g.lineTo(C * i / 3, C); g.moveTo(0, C * i / 3); g.lineTo(C, C * i / 3); } g.strokeStyle = 'rgba(255,255,255,.45)'; g.lineWidth = 1; g.stroke(); }
      stage.setAttribute('data-view', [Math.round(cx - s / 2), Math.round(cy - s / 2), Math.round(s)].join(' '));
    }
    function move(dx, dy) { var k = side() / stage.getBoundingClientRect().width; cx -= dx * k; cy -= dy * k; }
    /** Zooms while keeping the picture under (px, py), given as fractions of the stage, in place. */
    function zoomTo(next, px, py) {
      var before = side(); zoom = Math.min(maxZoom, Math.max(1, next)); var after = side();
      cx += ((px === undefined ? 0.5 : px) - 0.5) * (before - after); cy += ((py === undefined ? 0.5 : py) - 0.5) * (before - after);
      slider.value = String(zoom); draw();
    }
    function at(x, y) { var r = stage.getBoundingClientRect(); return [(x - r.left) / r.width, (y - r.top) / r.height]; }
    stage.addEventListener('pointerdown', function (e) { if (busy) return; e.preventDefault(); stage.focus({ preventScroll: true }); if (stage.setPointerCapture) stage.setPointerCapture(e.pointerId); points.set(e.pointerId, [e.clientX, e.clientY]); draw(); });
    stage.addEventListener('pointermove', function (e) {
      var old = points.get(e.pointerId); if (!old || busy) return;
      if (points.size === 1) { move(e.clientX - old[0], e.clientY - old[1]); points.set(e.pointerId, [e.clientX, e.clientY]); draw(); return; }
      var all = function () { return Array.from(points.values()).slice(0, 2); }, was = all();
      points.set(e.pointerId, [e.clientX, e.clientY]); var now = all();
      var dist = function (p) { return Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) || 1; }, mid = function (p) { return [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]; };
      var m0 = mid(was), m1 = mid(now), f = at(m1[0], m1[1]);
      move(m1[0] - m0[0], m1[1] - m0[1]); zoomTo(zoom * dist(now) / dist(was), f[0], f[1]);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { stage.addEventListener(n, function (e) { if (points.delete(e.pointerId)) draw(); }); });
    stage.addEventListener('wheel', function (e) { e.preventDefault(); if (busy) return; var f = at(e.clientX, e.clientY); zoomTo(zoom * Math.exp(-e.deltaY * 0.0015), f[0], f[1]); }, { passive: false });
    stage.addEventListener('keydown', function (e) {
      var step = stage.getBoundingClientRect().width / 20, k = e.key; if (busy) return;
      if (k === 'ArrowLeft') move(step, 0); else if (k === 'ArrowRight') move(-step, 0); else if (k === 'ArrowUp') move(0, step); else if (k === 'ArrowDown') move(0, -step);
      else if (k === '+' || k === '=') zoom = Math.min(maxZoom, zoom * 1.1); else if (k === '-') zoom = Math.max(1, zoom / 1.1); else return;
      e.preventDefault(); slider.value = String(zoom); draw();
    });
    slider.addEventListener('input', function () { zoomTo(Number(slider.value)); });
    function close(byBack) {
      if (byBack === true && busy) return; // an upload in progress is not abandoned half way
      closeCrop = null; if (d.open) d.close(); d.remove(); var back = root.querySelector('button[data-do=pickPhoto]'); if (back) back.focus({ preventScroll: true });
      syncBack();
    }
    function setBusy(on) { busy = on; use.disabled = cancel.disabled = slider.disabled = on; use.innerHTML = spin(on, 'Use photo'); }
    cancel.addEventListener('click', function () { close(); });
    d.addEventListener('cancel', function (e) { e.preventDefault(); if (!busy) close(); });
    use.addEventListener('click', function () {
      if (busy) return; setBusy(true); error.textContent = '';
      Promise.resolve().then(function () { var s = side(); return call('PUT', '/v1/profile/photo', { image: cutJpeg(img, cx - s / 2, cy - s / 2, s) }); }).then(function (j) {
        if (state.owner !== owner) return; close(); photoSaved('Photo updated')(j); render();
      }, function (e) {
        setBusy(false); error.textContent = e && e.code === 'INVALID_INPUT' ? 'The server did not accept this picture. Try another one.' : explain(e);
      });
    });
    closeCrop = close;
    d.showModal(); draw(); stage.focus({ preventScroll: true });
    syncBack();
  }
  resetHooks.push(function () { waitingSince = 0; if (closeCrop) closeCrop(); if (closeSheet) closeSheet(); });
  root.addEventListener('change', function (ev) {
    var el = ev.target; if (!el || el.id !== 'photoFile') return;
    var file = el.files && el.files[0]; el.value = ''; if (!file) return;
    delete state.draft.photoFile;
    openPicture(file).then(cropPhoto, function (message) { toast(String(message)); });
  });
  var FORMS = {
    requestForm: function () {
      var u = state.found; if (!u) return;
      var body = { username: u.username, relationshipType: val('rt') }, n = val('nt').trim(); if (n) body.note = n;
      act(function () { return call('POST', '/v1/connections/request', body).then(function () { u.existing = 'pending'; clearDraft('rt', 'nt'); toast('Request sent. ' + u.displayName + ' must confirm.', true); }); }, '', ['conns'], 'request');
    },
    profForm: function () {
      var body = { displayName: val('pn').trim(), headline: val('ph').trim() || null, location: val('pl').trim() || null, distinguishingNote: val('pd').trim() || null };
      run(function () { return call('PATCH', '/v1/profile', body).then(function (j) { state.profile = j.profile; clearDraft('pn', 'ph', 'pl', 'pd'); staleLike('trust'); toast('Profile saved', true); }, function (e) {
        if (e && e.code === 'INVALID_INPUT') toast('Check the fields. Contact details are not allowed.'); else throw e;
      }); }, 'profile');
    },
    composeForm: function () {
      var c = state.compose; run(function () { return call('POST', '/v1/introductions', { connectorId: c.connectorId, targetUsername: c.username, message: val('ms'), purpose: val('pu') || undefined }, { idem: uuid() }).then(function () { clearFind(); clearDraft('ms'); state.inboxFilter = 'waiting'; toast('Request sent', true); stale('intros'); }); }, 'compose');
    },
    secEmailForm: function () {
      var code = val('sc').trim(); if (!/^[0-9]{6}$/.test(code)) { toast('Enter the 6-digit code.'); return; }
      run(function () { return call('POST', '/v1/contact/verify', { code: code }).then(function () { state.secSent = null; stale('setupInfo'); toast('Email confirmed', true); }, secFail); }, 'secEmail');
    },
    secPwForm: function () {
      var code = val('sc').trim(), a = val('np1'), b = val('np2');
      if (!/^[0-9]{6}$/.test(code)) { toast('Enter the 6-digit code.'); return; }
      if (a.length < 10) { toast('Use at least 10 characters.'); return; }
      if (a !== b) { toast('The two passwords do not match.'); return; }
      run(function () { return call('POST', '/v1/account/password/add', { code: code, password: a }).then(function (j) { state.secSent = null; state.setupInfo = j.setup; state.load.setupInfo = 'ok'; toast('Password added', true); }, secFail); }, 'secPw');
    },
    phoneCodeForm: function () {
      var code = val('pc').trim(); if (!/^[0-9]{6}$/.test(code)) { toast('Enter the 6-digit code.'); return; }
      run(function () { return call('POST', '/v1/contact/phone/verify', { code: code }).then(function (j) { clearDraft('pc'); state.data.phone = j.contact; state.load.phone = 'ok'; stale('setupInfo'); toast('Number confirmed', true); }, phoneFail); }, 'phoneCode');
    },
    phoneForm: function () { var n = typedPhone(); if (n) savePhone(n, 'Number saved'); },
    consentForm: function () {
      var adult = !!(document.getElementById('c18') || {}).checked, terms = !!(document.getElementById('cterms') || {}).checked;
      if (!adult || !terms) { toast('Tick both boxes to continue.'); return; }
      var version = state.policy.version;
      run(function () {
        var owner = state.owner, ask = function (url) { return call('GET', url).catch(function () { return null; }); };
        return call('POST', '/v1/policy', { version: version, adult: true, terms: true }).then(function (j) {
          return Promise.all([ask('/v1/profile'), ask('/v1/contact/phone')]).then(function (next) {
            if (state.owner !== owner) return;
            setPolicy(j); state.checks = Object.create(null); state.load = { policy: 'ok' }; haptic('success');
            if (next[0]) { state.profile = next[0].profile; state.load.profile = 'ok'; }
            if (next[1]) { state.data.phone = next[1].contact; state.load.phone = 'ok'; }
          });
        }, function (e) {
          if (e && e.code === 'INVALID_STATE') { state.policy = null; stale('policy'); throw { code: 'TERMS_REQUIRED' }; } // the text changed while it was open
          throw e;
        });
      }, 'consent');
    },
    gateForm: function () {
      var name = cleanUsername(val('gu')), dn = val('gn').trim(), p = state.profile, same = !!(p && p.username === name);
      if (!dn || !name) { toast('Enter your name and a username.'); return; }
      var hl = state.profileRequired ? val('gh').trim() : '', pl = state.profileRequired ? val('gl').trim() : '';
      if (state.profileRequired && (!hl || !pl)) { toast('Add your headline and place.'); return; }
      if (state.profileRequired && !(p && p.avatarUrl)) { toast('Add a profile photo to continue.'); return; }
      if (!same && !unameReady()) { toast('Wait for the username check to finish.'); return; }
      run(function () {
        return (same ? Promise.resolve() : saveUsername(name)).then(function () {
          var patch = {}; if (dn !== state.profile.displayName) patch.displayName = dn; if (hl && hl !== state.profile.headline) patch.headline = hl; if (pl && pl !== state.profile.location) patch.location = pl;
          return Object.keys(patch).length ? call('PATCH', '/v1/profile', patch).then(function (j) { state.profile = j.profile; }) : null;
        }).then(function () { if (!setup()) setSetup({ vis: false, net: false }); state.setupView = null; state.unameCheck = null; haptic('success'); });
      }, 'username');
    },
    visForm: function () {
      var pick = root.querySelector('input[name=vis]:checked'), on = !!pick && pick.value === 'yes';
      run(function () { return call('PUT', '/v1/privacy', { discoverable: on }).then(function (j) { state.profile = j.profile; setSetup({ vis: true }); state.setupView = null; delete state.draft.vis; staleLike('trust'); }); }, 'vis');
    },
    unameForm: function () {
      var name = cleanUsername(val('nu'));
      if (!name) { toast('Type a username first.'); return; }
      if (!unameReady()) { toast('Wait for the username check to finish.'); return; }
      act(function () { return saveUsername(name).then(function () { clearDraft('nu'); }); }, 'Username changed', ['profile'], 'username');
    },
    idForm: function () { act(function () { return call('POST', '/v1/identities', { platform: val('ip'), username: val('iu') }).then(function (j) { state.profile = j.profile; clearDraft('iu'); }); }, 'Added', ['profile'], 'identity-create'); },
    delForm: function () {
      var body = { confirm: val('dc').trim() }; if (val('dp')) body.password = val('dp');
      sure('Permanently delete your account and all your data?', 'Delete account', function () {
        run(function () { return call('POST', '/v1/account/delete', body).then(function () { localStorage.removeItem(KEY); wipe(); toast('Account deleted', true); }); }, 'delete');
      });
    },
  };
  // Delegated events: one listener for the whole app, so re-rendering never loses handlers.
  root.addEventListener('click', function (ev) {
    var el = ev.target.closest ? ev.target.closest('[data-do]') : null; if (!el || el.tagName === 'INPUT' || el.tagName === 'SELECT') return;
    if (el.matches('.tab:not(.on), .chip:not(.on)')) haptic('tick');
    if (DO[el.getAttribute('data-do')]) DO[el.getAttribute('data-do')](el);
  });
  root.addEventListener('change', function (ev) { var e = ev.target; if (e && e.name === 'vis') state.draft.vis = e.value; });
  root.addEventListener('toggle', function (ev) { var d = ev.target; if (d && d.id === 'moreFold' && d.open !== !!state.moreOpen) { state.moreOpen = d.open; render(); return; } if (d && d.id === 'orbFold' && d.open === !!state.orbMin) { state.orbMin = !d.open; render(); } if (d && d.id === 'orbList') state.orbListOpen = d.open; }, true);
  root.addEventListener('change', function (ev) { if (ev.target && ev.target.type === 'checkbox') haptic(ev.target.checked ? 'toggleOn' : 'toggleOff'); });
  root.addEventListener('change', function (ev) { var el = ev.target; if (el && (el.tagName === 'INPUT' || el.tagName === 'SELECT') && el.getAttribute('data-do') && DO[el.getAttribute('data-do')]) DO[el.getAttribute('data-do')](el); });
  root.addEventListener('submit', function (ev) {
    ev.preventDefault(); // every form in the app is handled here; none may navigate the page
    var f = ev.target, name = f && (f.getAttribute('data-form') || f.id); if (name && FORMS[name]) FORMS[name](f);
  });

  // Async loads re-render the page; keep whatever the user has typed (by element id) so a refresh never wipes a form.
  var lastViewKey = '';
  // The Living Thread is drawn and animated by thread.js (one canvas, one loop, handed over from page draw to page draw). The static SVG above is what shows until it starts,
  // and what stays if a canvas is unavailable. Nothing here runs a timer of its own.
  function threadMotion() { if (window.Olora.threadMount) window.Olora.threadMount(root); }
  var rq = 0; function queueRender() { if (rq) return; rq = requestAnimationFrame(function () { rq = 0; render(); }); } // many callers ask for a redraw while starting; they share one
  function render() {
    if (rq) { cancelAnimationFrame(rq); rq = 0; }
    applyTheme();
    var s = load(KEY), who = s && (s.token || s.cookie) ? s.userId : null;
    if (who !== state.owner) { if (state.owner !== null) wipe(); state.owner = who; if (who !== null) hydrate(who); }
    if (who === null) forget();
    var openNow = Array.prototype.map.call(root.querySelectorAll('details[open]:not([id]) > summary'), function (e) { return e.textContent; });
    document.body.classList.toggle('signed-in', who !== null); document.documentElement.classList.remove('boot-in');
    if (who !== null) mainView(); else { window.Olora.signedOut.view(); flush(); }
    var vk = who === null ? 'out' : state.tab + '/' + (state.sub || ''); // a new screen eases in; a redraw of the same screen does not
    if (vk !== lastViewKey) { lastViewKey = vk; root.classList.remove('enter'); void root.offsetWidth; root.classList.add('enter'); }
    else if (openNow.length) Array.prototype.forEach.call(root.querySelectorAll('details:not([open]):not([id]) > summary'), function (e) { if (openNow.indexOf(e.textContent) >= 0) e.parentNode.open = true; }); // a redraw never closes what someone just opened
    Object.keys(state.draft).forEach(function (id) { var e = document.getElementById(id); if (e && e.type !== 'checkbox' && e.type !== 'password' && e.value !== state.draft[id]) e.value = state.draft[id]; });
    Object.keys(state.checks).forEach(function (id) { var e = document.getElementById(id); if (e) e.checked = state.checks[id]; });
    var oq = state.draft.orbQ && document.getElementById('orbQ'); if (oq) DO.orbFind(oq); // a redraw keeps the list as narrow as it was
    syncBack();
    threadMotion();
  }
  root.addEventListener('input', function (ev) {
    var e = ev.target; if (e && e.id === 'orbQ') { state.draft.orbQ = e.value; DO.orbFind(e); return; }
    if (e && e.id === 'pp') tidyPhone(e);
    if (e && e.id && e.type !== 'checkbox' && e.type !== 'password' && e.type !== 'file' && !e.hasAttribute('data-secret')) state.draft[e.id] = e.value;
    if (e && (e.id === 'gu' || e.id === 'nu')) { checkUsername(e.value); refreshUname(); }
  });
  var changeHooks = [];
  root.addEventListener('change', function (ev) {
    var e = ev.target; if (!e || !e.id) return;
    if (e.type === 'checkbox' && !e.getAttribute('data-do')) state.checks[e.id] = e.checked;
    if (e.id === 'c18' || e.id === 'cterms') { var go_ = document.getElementById('consentGo'); if (go_) go_.disabled = !(state.checks.c18 && state.checks.cterms); }
    changeHooks.forEach(function (f) { f(e); });
  });
  root.addEventListener('change', function (ev) { var e = ev.target; if (e && e.id === 'themeSelect') { localStorage.setItem(THEME_KEY, e.value); applyTheme(); toast('Appearance updated.', true); } if (e && e.id && e.tagName === 'SELECT' && e.type !== 'password') state.draft[e.id] = e.value; });

  // Return from Google: browser redirect carries ?code=...; the Android app gets it via the custom-scheme deep link.
  var c0 = cap();
  devCheck();
  if (c0 && c0.App) c0.App.addListener('appStateChange', function (st) { if (st && st.isActive) devCheck().then(function () { refreshInbox(); }); });
  if (c0 && c0.App) c0.App.addListener('backButton', function () { if (!goBack()) { var leave = c0.App.minimizeApp || c0.App.exitApp; if (leave) leave.call(c0.App); } });
  // The installed app is not the website: the long public description stays on the web.
  if (c0) document.body.classList.add('native');
  // The Google tab was closed and no callback arrived. Say so, instead of leaving a login screen that seems to ignore the person.
  if (c0 && c0.Browser && c0.Browser.addListener) c0.Browser.addListener('browserFinished', function () {
    setTimeout(function () { var g = load(PKCE); if (g && (!load(KEY) || g.p) && !isBusy('auth')) { if (g.p) localStorage.removeItem(PKCE); toast('Google sign-in did not return to the app. Try again.'); } }, 1500);
  });
  // A sleeping free-tier server is woken by wakeApi below, as soon as this script runs (also on the login screen).
  // Website download button: show the newest app file an administrator uploaded (the installed app has its own update card instead).
  try {
    var apkP = document.querySelector('[data-apk]'), nat = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
    if (apkP && nat) apkP.hidden = true;
    else if (apkP) (function ask(left) { fetchT(apiBase() + '/v1/app/release', { method: 'GET', cache: 'no-store' }, 20000).then(function (r) { if (!r.ok) throw r; return r.json(); }).then(function (j) {
      var rel = j && j.result && j.result.release, note = apkP.querySelector('[data-apk-note]'), a = apkP.querySelector('a');
      if (!rel || !/^https:\/\//.test(rel.url || '')) { // none published: say so, unless the page was built with a fixed address
        if (apkP.hidden) { a.hidden = true; note.textContent = 'The Android app cannot be downloaded yet. Olora works here in your browser.'; apkP.hidden = false; }
        return;
      }
      if (a) a.setAttribute('href', apiBase() + '/v1/app/download'); // the newest upload wins over a fixed fallback
      if (note) note.textContent = 'Version ' + rel.version + ' · ' + (rel.sizeBytes / 1048576).toFixed(0) + ' MB';
      if (a) a.hidden = false; apkP.hidden = false;
    }).catch(function () { if (left) setTimeout(function () { ask(left - 1); }, 4000); /* a sleeping server needs longer than one try */ }); }(5));
  } catch (e) { /* the button is a nicety */ }
  window.Olora = {
    orbListOpen: function () { return !!state.orbListOpen; }, openConnection: function (id) { state.connOpen = id; DO.tab({ getAttribute: function (k) { return k === 'data-k' ? 'connections' : null; } }); }, warmGet: warmGet, warmSet: warmSet,
    state: state, cfg: cfg, call: call, explain: explain, esc: esc, uuid: uuid, load: load, save: save, run: run, act: act, toast: toast, render: render, spin: spin, isBusy: isBusy, val: val, clearDraft: clearDraft,
    holdSheet: function (f) { if (closeSheet && closeSheet !== f) closeSheet(); closeSheet = f; syncBack(); }, dropSheet: function (f) { if (closeSheet === f) { closeSheet = null; syncBack(); } }, haptic: haptic, sure: sure, when: when, avatar: avatar, handleOf: handleOf, copy: copy, typeOpts: typeOpts, TYPES: TYPES, res: res, loaded: loaded, stale: stale, staleLike: staleLike, go: go, focusHeading: focusHeading,
    refresh: refresh, calm: calm, phoneBlock: phoneBlock, root: root, setView: setView, signedIn: signedIn, signOutHere: function () { pushLocalClear(); localStorage.removeItem(KEY); wipe(); },
    google: { enabled: oauthEnabled, logo: GLOGO, start: function () { startGoogle().catch(function () { toast('Could not start Google sign-in.'); }); },
      /** Google asks who is here; `done` gets (purpose, token). The person stays signed in all along. */ confirm: function (purpose) { startGoogle(purpose).catch(function () { toast('Could not start Google sign-in.'); }); }, onConfirmed: function (f) { googleConfirmed = f; } },
    subHeader: subHeader, pageHead: pageHead, skeleton: skeleton, doRouteSearch: doRouteSearch, routeBlock: routeBlock, cleanUsername: cleanUsername, cap: cap, cameraOff: cameraOff, apiBase: apiBase, KEY: KEY,
    siteUrl: function () { return cfg.publicUrl ? cfg.publicUrl.replace(/#.*$/, '') : cap() ? 'https://heyolora.com/' : location.origin + '/'; }, // links made in the Android app must lead to the website, not to the app's own inner address
    views: views, hubs: hubs, accessHint: accessHint, waking: function () { return awake.busy; }, DO: DO, FORMS: FORMS, overrides: overrides, introExtras: introExtras, resetHooks: resetHooks, afterRender: afterRender, avatarUrl: safeAvatarUrl, changeHooks: changeHooks, linkHooks: linkHooks, authHooks: authHooks, thread: thread,
   
    openPlace: openPlace, notifyLater: function () { devMarkAsked(); render(); }, notifyAsk: function () { var P = devPlug(); if (!P) return Promise.resolve(); devMarkAsked(); return P.check().then(function (r) { return r.notifications === 'granted' ? r : P.request(); }).then(function (r) { dev.perm = r.notifications; if (r.notifications === 'granted') { devSet(true); devBaseline(state.inbox); pushRegister(); } }).catch(function () { /* refused or unavailable: fine */ }); },
    addHub: function (tab, f) { (hubs[tab] = hubs[tab] || []).push(f); },
  };
  (hubs.home = hubs.home || []).unshift(devAskCard);
  // The other script files register their screens first; deferred scripts and this event both run after them.
  // Links that opened the app or the page (a Google return, an introduction) are read only now: handling one draws the screen,
  // and the screen needs every script. Reading them earlier crashed the start-up and left the website with no app at all.
  function readLinks() {
    if (c0 && c0.App) c0.App.addListener('appUrlOpen', function (ev) { if (ev && ev.url && (handleCallbackUrl(ev.url) || handleDeepLink(ev.url))) { if (c0.Browser && c0.Browser.close) c0.Browser.close().catch(function () {}); } });
    // App was killed while the Custom Tab was open: the callback arrives as the launch URL instead of appUrlOpen.
    if (c0 && c0.App && c0.App.getLaunchUrl) c0.App.getLaunchUrl().then(function (r) { if (r && r.url) { if (localStorage.getItem(PKCE)) handleCallbackUrl(r.url); else handleDeepLink(r.url); } }).catch(function () {});
    if (!cap() && location.search.indexOf('intro=') !== -1) handleDeepLink(location.href);
    var q = !cap() && location.search ? new URLSearchParams(location.search) : null;
    if (q && q.get('open')) { history.replaceState(null, '', location.pathname + location.hash); openPlace(q.get('open')); }
    if (q && /^[0-9a-f-]{36}$/i.test(q.get('unsubscribe') || '')) { var key = q.get('unsubscribe'); history.replaceState(null, '', location.pathname + location.hash);
      sure('Stop these emails? Security messages are still sent. You can turn emails back on in Settings.', 'Stop emails', function () { call('POST', '/v1/email/unsubscribe/' + key, {}, { anon: true }).then(function () { toast('You will not get these emails any more', true); stale('notifprefs'); }, function () { toast('That did not work. Try the link again in a minute.'); }); }); }
    if (!cap() && location.search.indexOf('code=') !== -1) { var had = handleCallbackUrl(location.href); if (had) history.replaceState(null, '', location.pathname + location.hash); }
  }
  (function (go) { if (window.__oloraLoader) { if (window.__oloraReady) go(); else document.addEventListener('olora:ready', go, { once: true }); } else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go(); }(function () { appRan = true; render(); readLinks(); if (awake && awake.ok) { retryOld(); } })); // starts once the loader has run every script (or at DOMContentLoaded where there is no loader)
  // ---- waking the server in the background. The free server sleeps; the first request can take a minute. Saved answers are shown meanwhile, and everything is re-asked the moment it answers.
  function wakeApi(force) {
    if (!apiBase() || awake.busy || (awake.ok && !force && Date.now() - awake.at < 8 * 60 * 1000)) return;
    awake.busy = true; var tries = 0;
    (function ping() {
      fetchT(apiBase() + '/healthz', { method: 'GET', cache: 'no-store' }, 70000).then(function (r) {
        if (!r.ok) throw new Error('not yet');
        var was = awake.ok; awake.ok = true; awake.at = Date.now(); awake.busy = false; state.apiAwake = true; woke(true);
        if (appRan && (!was || force)) { retryOld(); Object.keys(state.load).forEach(function (k) { if (/^err:/.test(String(state.load[k]))) stale(k); }); if (window.Olora && window.Olora.discoverRetry) window.Olora.discoverRetry(); render(); }
      }, function () { if (++tries < 12 && navigator.onLine !== false) setTimeout(ping, Math.min(2000 * tries, 10000)); else { awake.busy = false; awake.ok = false; woke(false); } });
    })();
  }
  /** Tell everything waiting on the server whether it woke. */
  function woke(ok) { var w = awake.waiters.splice(0); w.forEach(function (f) { try { f(ok); } catch (e) { /* one waiter never stops the rest */ } }); }
  /** Resolves when the server answers its health check, or rejects after `ms` or when the wake attempts give up. */
  function wakeWait(ms) {
    return new Promise(function (res, rej) {
      var done = false, t = setTimeout(function () { if (!done) { done = true; rej(); } }, ms || 90000);
      awake.waiters.push(function (ok) { if (done) return; done = true; clearTimeout(t); if (ok) res(); else rej(); });
      wakeApi(true);
    });
  }
  wakeApi(true); // as early as the script runs, before the first screen is built
  setInterval(refreshInbox, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { wakeApi(false); retryOld(); } refreshInbox(); });
  // Coming back after a long time away (the system may have emptied the page or killed the view): repaint, and never leave a blank screen.
  var healing = false;
  function blank() { return !root.firstElementChild || root.getBoundingClientRect().height < 40; }
  function heal(force) {
    if (healing) return; healing = true;
    setTimeout(function () {
      healing = false;
      try { if (force || blank()) render(); } catch (e) { /* fall through to the notice */ }
      if (blank()) {
        var again = false; try { again = sessionStorage.getItem('olora.healed') === '1'; sessionStorage.setItem('olora.healed', '1'); } catch (e) { /* ignore */ }
        if (window.OloraHealth) window.OloraHealth.add('blank', again ? 'The screen stayed empty' : 'The screen was empty', again ? 'after a reload' : 'reloaded by itself');
        if (!again) { location.reload(); return; }
        root.innerHTML = '<section class="card"><h2>Olora needs a refresh</h2><p class="meta">Something went wrong while opening the app. Your account and data are safe.</p><button type="button" id="reloadNow">Reload</button></section>';
        var rb = document.getElementById('reloadNow'); if (rb) rb.addEventListener('click', function () { try { sessionStorage.removeItem('olora.healed'); } catch (e) { /* ignore */ } location.reload(); });
      } else { try { sessionStorage.removeItem('olora.healed'); } catch (e) { /* ignore */ } }
    }, 250);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) heal(false); });
  window.addEventListener('pageshow', function () { heal(false); });
  window.addEventListener('focus', function () { heal(false); });
  window.addEventListener('error', function () { heal(false); });
  window.addEventListener('unhandledrejection', function () { heal(false); });
  if (c0 && c0.App) c0.App.addListener('appStateChange', function (st) { if (st && st.isActive) heal(false); });
  window.addEventListener('online', retryOld);
  // Offline launch: a service worker keeps this site's own files (never anything from the API). The Android app already has them.
  if ('serviceWorker' in navigator && !cap()) {
    if (cfg.offline === true) { var regSw = function () { navigator.serviceWorker.register('sw.js').catch(function () {}); }; if (document.readyState === 'complete') regSw(); else window.addEventListener('load', regSw); } // the loader can finish after the window's load event, so do not wait for an event that has already happened
    else navigator.serviceWorker.getRegistrations().then(function (list) { list.forEach(function (r) { // a registration that holds a notification subscription stays: it is what receives them
      r.pushManager.getSubscription().then(function (s) { if (!s) r.unregister(); }, function () { r.unregister(); }); }); }).catch(function () {});
  }
})();
