/* Signed out: sign in, create an account (with a code sent by email), forgotten password, passkeys.
   Signed in: Profile → Sign-in and security. Registers itself with app.js. */
(function () {
  'use strict';
  var O = window.Olora, state = O.state, esc = O.esc, spin = O.spin, isBusy = O.isBusy, call = O.call, run = O.run, toast = O.toast, haptic = O.haptic;
  var FLOW = 'olora.authflow';
  var options = null, asked = 0, optionsFailed = false; // what the server offers: { emailCodes, passwordSignup, passkeys }
  var forgot = false, codeError = '', secrets = Object.create(null), shown = '', depthOf = { login: 0, register: 1, forgot: 1, code: 2 };
  var EASE = 'cubic-bezier(.2,.8,.2,1)';
  function calm() { return (function () { try { if (localStorage.getItem('olora.motion') === 'reduce') return true; } catch (e) { /* storage unavailable */ } return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); })(); }
  function anon(path, body) { return call('POST', path, body, { anon: true, ms: 75000 }); }
  function ask() {
    if (options || Date.now() - asked < 8000) return;
    asked = Date.now();
    call('GET', '/v1/auth/options', null, { anon: true, ms: 75000 }).then(function (j) { options = j; optionsFailed = false; O.render(); },
      function (e) { if (e && (e.status === 404 || e.status === 401)) { options = { emailCodes: false, passwordSignup: O.cfg.passwordSignup === true, passkeys: null }; optionsFailed = false; } else optionsFailed = true; O.render(); });
  }
  /** The code step survives leaving to read the email, even if the phone closes the app meanwhile. */
  function flow() { var f = O.load(FLOW); return f && f.ticket && f.until > Date.now() ? f : null; }
  function setFlow(f) { try { if (f) localStorage.setItem(FLOW, JSON.stringify(f)); else localStorage.removeItem(FLOW); } catch (e) { /* storage unavailable */ } }
  function openFlow(purpose, email, t) { codeError = ''; delete state.draft.otpc; setFlow({ purpose: purpose, email: email, ticket: t.ticket, resendAt: Date.now() + t.resendInSeconds * 1000, until: Date.now() + 60 * 60 * 1000 }); }
  function leave() { setFlow(null); forgot = false; codeError = ''; secrets = Object.create(null); delete state.draft.otpc; }

  // ---------------------------------------------------------------- passkeys: the browser's own, or Android's through Olora's plugin
  function plugin() { var c = O.cap(); return c && c.OloraPasskey; }
  function passkeysHere(rpId) {
    if (!rpId) return false;
    if (O.cap()) return !!plugin();
    var host = location.hostname;
    return !!(window.PublicKeyCredential && navigator.credentials) && (host === rpId || host.slice(-rpId.length - 1) === '.' + rpId);
  }
  /** What the sign-in page may promise. Server capability AND this device's own capability are both needed:
   *  loading (the server has not answered yet) | available | unavailable (the server has passkeys off, or this browser/app cannot use them) | temporary (the server could not be asked right now; retry). */
  function passkeyState() {
    if (!options) return optionsFailed ? 'temporary' : 'loading';
    var rp = options.passkeys;
    if (!rp || !rp.rpId) return 'unavailable';
    return passkeysHere(rp.rpId) ? 'available' : 'unavailable';
  }
  function bytes(s) { var b = atob(s.replace(/-/g, '+').replace(/_/g, '/')), out = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; }
  function text(buf) { var s = ''; new Uint8Array(buf).forEach(function (b) { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function known(list) { return (list || []).map(function (c) { return Object.assign({}, c, { id: bytes(c.id) }); }); }
  function asJson(c) {
    var r = c.response, out = { id: c.id, rawId: text(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults ? c.getClientExtensionResults() : {}, response: { clientDataJSON: text(r.clientDataJSON) } };
    if (r.attestationObject) { out.response.attestationObject = text(r.attestationObject); if (r.getTransports) out.response.transports = r.getTransports(); }
    else { out.response.authenticatorData = text(r.authenticatorData); out.response.signature = text(r.signature); if (r.userHandle) out.response.userHandle = text(r.userHandle); }
    return out;
  }
  var ADD_FIRST = 'To add one, sign in another way, then open Profile → Settings → Account & Security.';
  /** kind 'create' or 'get'. Rejects with { quiet: true } when the person simply closed the sheet. */
  function device(kind, opts) {
    var own = plugin();
    var p = own ? own[kind]({ requestJson: JSON.stringify(opts) }).then(function (r) { return JSON.parse(r.responseJson); })
      : navigator.credentials[kind]({ publicKey: kind === 'create'
        ? Object.assign({}, opts, { challenge: bytes(opts.challenge), user: Object.assign({}, opts.user, { id: bytes(opts.user.id) }), excludeCredentials: known(opts.excludeCredentials) })
        : Object.assign({}, opts, { challenge: bytes(opts.challenge), allowCredentials: known(opts.allowCredentials) }) }).then(asJson);
    return p.catch(function (e) {
      // Android's plugin sends a text code; a browser's DOMException has a number there and says what happened in its name.
      var why = (e && (typeof e.code === 'string' ? e.code : e.name)) || '';
      // Android words a missing link between app and website in several ways, and older apps pass them on as a plain failure.
      if (own && why === 'FAILED' && /cannot be validated|rp ?id|asset ?links|securityerror/i.test(String(e.message))) why = 'DOMAIN';
      // A browser gives one and the same answer for "closed" and "there is no passkey here". When signing in, silence would look broken.
      if (kind === 'get' && why === 'NotAllowedError') throw { say: 'No passkey was used. ' + ADD_FIRST };
      if (why === 'CANCELLED' || why === 'NotAllowedError' || why === 'AbortError') throw { quiet: true };
      if (why === 'EXISTS' || why === 'InvalidStateError') throw { say: 'This device already has a passkey for your account.' };
      if (why === 'UNSUPPORTED') throw { say: 'This phone has no passkey provider set up. Turn on a passkey service (such as Google Password Manager) in your phone’s settings, and update Google Play services.' };
      if (why === 'DOMAIN') throw { say: 'Android has not linked this app to Olora’s website yet. Check your connection, close the app fully and try again.' };
      if (why === 'NONE') throw { say: 'There is no passkey for Olora on this phone yet. ' + ADD_FIRST };
      throw { say: 'The passkey could not be used on this device.' };
    });
  }
  /** Passkey problems get their own words; everything else is handled as usual. */
  function soft(e) { if (e && e.quiet) return; if (e && e.say) { toast(e.say); return; } throw e; }

  // ---------------------------------------------------------------- signed-out screens
  function field(id, label, extra, value) { return '<label for="' + id + '">' + label + '</label><input id="' + id + '" ' + extra + (value ? ' value="' + esc(value) + '"' : '') + '>'; }
  /** A password box with a "Show" button. Its value is kept in memory only, never in the saved drafts. */
  function secret(id, label, extra) {
    var open = state.checks['show-' + id];
    return '<label for="' + id + '">' + label + '</label><div class="reveal"><input id="' + id + '" data-secret type="' + (open ? 'text' : 'password') + '" maxlength="128" autocapitalize="off" autocorrect="off" spellcheck="false" ' + extra + '>' +
      '<button type="button" class="ghost" data-do="reveal" data-k="' + id + '" aria-controls="' + id + '" aria-pressed="' + !!open + '">' + (open ? 'Hide' : 'Show') + '</button></div>';
  }
  function submit(label, busy, extra) { return '<button type="submit"' + (extra || '') + (isBusy(busy) ? ' disabled' : '') + '>' + spin(isBusy(busy), label) + '</button>'; }
  function title(h, tag) { return '<h2 class="auth-title" tabindex="-1">' + h + '</h2>' + (tag ? '<p class="tag">' + tag + '</p>' : ''); }

  function screenName() { return flow() ? 'code' : forgot ? 'forgot' : state.mode === 'register' && signupOpen() ? 'register' : 'login'; }
  function signupOpen() { return options ? options.passwordSignup === true : O.cfg.passwordSignup === true; }

  function codeView(f) {
    var reset = f.purpose === 'reset', typed = state.draft.otpc || '';
    return title('Check your email', (reset ? 'If <strong>' + esc(f.email) + '</strong> has an Olora password, a 6-digit code is on its way.' : 'We sent a message to <strong>' + esc(f.email) + '</strong>. Enter the 6-digit code in it.')) +
      '<form class="card" id="codeForm" novalidate><label for="otpc">6-digit code</label><div class="otp' + (codeError ? ' wrong' : '') + '"><input id="otpc" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="12" autocomplete="one-time-code" aria-describedby="codeErr" value="' + esc(typed) + '">' +
      '<div class="otp-boxes" aria-hidden="true">' + boxes(typed) + '</div></div><p id="codeErr" class="meta err-text" role="alert">' + esc(codeError) + '</p>' +
      (reset ? secret('npw', 'New password', 'autocomplete="new-password" minlength="10" required') + '<p class="meta">At least 10 characters. Every device is signed out and saved passkeys are removed.</p>' : '') +
      submit(reset ? 'Set new password' : 'Create account', 'code') + '</form>' +
      '<button type="button" class="link" data-do="resend" id="resend"' + (wait(f) || isBusy('resend') ? ' disabled' : '') + '>' + resendLabel(f) + '</button>' +
      (reset ? '' : '<p class="meta center">No code? Check spam. If you already have an account, the message says so.</p>') +
      '<button type="button" class="link" data-do="authBack">Use a different email</button>';
  }
  function boxes(typed) { var out = ''; for (var i = 0; i < 6; i++) out += '<span class="' + (typed[i] ? 'full' : i === typed.length ? 'next' : '') + '">' + esc(typed[i] || '') + '</span>'; return out; }
  function wait(f) { return Math.max(0, Math.ceil((f.resendAt - Date.now()) / 1000)); }
  function resendLabel(f) { var s = wait(f); return s ? 'Send a new code in ' + s + ' s' : 'Send a new code'; }
  setInterval(function () {
    var b = document.getElementById('resend'), f = b && flow(); if (!f) return;
    b.textContent = resendLabel(f); b.disabled = !!wait(f) || isBusy('resend');
  }, 1000);

  function body(name) {
    if (name === 'code') return codeView(flow());
    if (name === 'forgot') {
      return title('Forgot your password?', 'Enter your email and we will send a code to set a new one.') +
        '<form class="card" id="forgotForm">' + field('em', 'Email', 'type="email" maxlength="254" autocomplete="email" inputmode="email" required') + submit('Send code', 'auth') + '</form>' +
        '<button type="button" class="link" data-do="authBack">Back to sign in</button>';
    }
    var reg = name === 'register', open = signupOpen(), google = O.google.enabled(), pkState = reg ? 'none' : passkeyState(), pk = pkState !== 'none'; // the sign-in page only offers a passkey when the server and this device can both use one
    return (google ? '<button type="button" class="google" data-do="google"' + (isBusy('auth') ? ' disabled' : '') + '>' + O.google.logo + 'Continue with Google</button>' : '') +
      passkeyBlock(pkState) +
      (google && !open ? '<p class="meta center">New to Olora? Continue with Google.</p>' : '') + (!google && !open ? '<p class="meta center">New accounts are not open on this server yet.</p>' : '') +
      (google || pkState === 'available' ? '<div class="or"><span>' + (open ? 'or use email' : 'or sign in with email') + '</span></div>' : '') +
      '<form class="card" id="authForm">' +
      (reg ? field('dn', 'Your name', 'maxlength="100" autocomplete="name" required') : '') +
      field('em', 'Email', 'type="email" maxlength="254" autocomplete="' + (reg ? 'email' : 'username') + '" inputmode="email" required') +
      secret('pw', 'Password', (reg ? 'minlength="10" autocomplete="new-password"' : 'autocomplete="current-password"') + ' required') +
      (reg ? '<p class="meta">At least 10 characters.' + (options && options.emailCodes ? ' We will email you a code to confirm the address.' : '') + '</p>' : '') +
      submit(reg ? 'Create account' : 'Sign in', 'auth') + '</form>' +
      (!reg && options && options.emailCodes ? '<button type="button" class="link" data-do="forgot">Forgot password?</button>' : '') +
      (open ? '<button type="button" class="link" id="swap" data-do="swap">' + (reg ? 'I already have an account' : 'New here? Create an account') + '</button>' : '');
  }
  var KEYICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4.5"/><path d="m11.5 11.5 8-8M16 7l3 3M14 9l2 2"/></svg>';

  // The Living Thread on every signed-out screen: decoration only (no counts, no claims), hidden from screen readers, still when motion is reduced. Smaller where a code or an email is being typed, so the form stays in view.
  O.authHooks.push(function () { var n = screenName(); return '<div class="auth-thread home-moment' + (n === 'login' || n === 'register' ? '' : ' slim') + '" data-mood="active">' + O.thread(0) + '</div>'; });
  O.signedOut = {
    view: function () {
      ask();
      var name = screenName();
      O.setView('<div class="auth" data-screen="' + name + '">' + O.authHooks.map(function (f) { return f(); }).join('') + body(name) + '</div>');
      document.body.setAttribute('data-auth', name);
      var from = shown; shown = name;
      if (!from || from === name) return;
      var way = depthOf[name] >= depthOf[from] ? 1 : -1, box = O.root.querySelector('.auth'), head = box.querySelector('.auth-title');
      window.scrollTo(0, 0);
      if (name === 'code') document.getElementById('otpc').focus({ preventScroll: true }); else if (head) head.focus({ preventScroll: true });
      if (calm() || !box.animate) return;
      box.classList.add('moving'); setTimeout(function () { box.classList.remove('moving'); }, 700);
      Array.prototype.forEach.call(box.children, function (child, i) { child.animate([{ opacity: 0, transform: 'translateX(' + way * 28 + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: i * 35, easing: EASE, fill: 'backwards' }); });
    },
    depth: function () { return depthOf[screenName()] ? 1 : 0; },
    back: function () { var n = screenName(); if (!depthOf[n]) return false; leave(); state.mode = 'login'; O.render(); return true; },
    /** A session has just been made for this person. */
    signedIn: function (j) { leave(); shown = ''; state.mode = 'login'; O.signedIn(j); },
  };
  // Passwords are put back after a redraw from memory, and forgotten once no password box is on screen or the person changes.
  O.afterRender.push(function (root) {
    var boxes = root.querySelectorAll('[data-secret]');
    if (!boxes.length) secrets = Object.create(null);
    Array.prototype.forEach.call(boxes, function (e) { if (secrets[e.id]) e.value = secrets[e.id]; });
    if (!root.querySelector('.auth[data-screen]')) shown = '';
  });
  O.resetHooks.push(function () { secrets = Object.create(null); });

  O.DO.google = function () { O.google.start(); };
  O.DO.swap = function () { state.mode = state.mode === 'register' ? 'login' : 'register'; O.render(); };
  O.DO.forgot = function () { forgot = true; O.render(); };
  O.DO.authBack = function () { O.signedOut.back(); };
  O.DO.reveal = function (el) {
    var id = el.getAttribute('data-k'), input = document.getElementById(id); if (!input) return;
    var open = input.type === 'password'; state.checks['show-' + id] = open; input.type = open ? 'text' : 'password';
    el.textContent = open ? 'Hide' : 'Show'; el.setAttribute('aria-pressed', open); haptic('tick');
  };
  function passkeyBlock(st) {
    if (st === 'available') return '<button type="button" class="sec pk-in" data-passkey="available" data-do="passkeyIn"' + (isBusy('passkey') ? ' disabled' : '') + '>' + spin(isBusy('passkey'), KEYICON + 'Sign in with a passkey') + '</button>';
    if (st === 'loading') return '<button type="button" class="sec pk-in" data-passkey="loading" disabled aria-busy="true">' + KEYICON + 'Checking passkeys…</button>';
    if (st === 'temporary') return '<div class="pk-note" data-passkey="temporary" role="status"><p class="meta center">Passkeys are temporarily unavailable. You can still sign in another way.</p><button type="button" class="link" data-do="passkeyRetry">Try passkeys again</button></div>';
    if (st === 'unavailable') return '<p class="meta center pk-note" data-passkey="unavailable">Passkeys are not available here. Sign in with email' + (O.google.enabled() ? ' or Google' : '') + '.</p>';
    return '';
  }
  O.DO.passkeyRetry = function () { asked = 0; optionsFailed = false; ask(); O.render(); };
  O.DO.passkeyIn = function () {
    var rp = options && options.passkeys;
    if (!rp) { O.toast(options ? 'Passkeys are not switched on for this server yet. Sign in another way.' : 'Still checking what this server offers. Try again in a moment.'); return; }
    if (!passkeysHere(rp.rpId)) { O.toast(O.cap() ? 'This version of the app cannot use passkeys. Update the app.' : 'This browser cannot use a passkey for this site. Sign in another way.'); return; }
    run(function () {
      return anon('/v1/auth/passkey/options', {}).then(function (a) { return device('get', a.options).then(function (response) { return anon('/v1/auth/passkey/verify', { ticket: a.ticket, response: response }); }); })
        .then(function (j) { haptic('success'); O.signedOut.signedIn(j); }).catch(soft);
    }, 'passkey');
  };
  O.DO.resend = function () {
    var f = flow(); if (!f || wait(f)) return;
    run(function () {
      return anon('/v1/auth/code/resend', { ticket: f.ticket }).then(function (t) { openFlow(f.purpose, f.email, t); toast('Sent. Use the newest code.', true); },
        function (e) { if (e && e.code === 'EXPIRED') { leave(); toast('That took too long. Start again.'); } else if (e && e.code === 'COOLDOWN') toast('Wait a moment, then send again.'); else throw e; });
    }, 'resend');
  };
  O.FORMS.authForm = function () {
    var email = O.val('em').trim(), pw = O.val('pw'), reg = screenName() === 'register', name = reg ? O.val('dn').trim() : '';
    if (!email || !pw || (reg && (!name || pw.length < 10))) { toast(reg && pw && pw.length < 10 ? 'Use at least 10 characters for the password.' : 'Fill in every field.'); return; }
    run(function () {
      var ready = options ? Promise.resolve(options) : call('GET', '/v1/auth/options', null, { anon: true, ms: 75000 }).then(function (j) { options = j; return j; }, function () { return null; });
      return ready.then(function (o) {
        if (reg && o && o.emailCodes) return anon('/v1/auth/signup/start', { email: email, password: pw, displayName: name }).then(function (t) { openFlow('signup', email.toLowerCase(), t); haptic('success'); }, codeLimits);
        var made = reg ? anon('/v1/auth/register', { email: email, password: pw, displayName: name }) : Promise.resolve();
        return made.then(function () { return anon('/v1/auth/login', { email: email, password: pw }); }).then(function (j) { O.signedOut.signedIn(j); });
      });
    }, 'auth');
  };
  function codeLimits(e) {
    if (e && e.code === 'COOLDOWN') toast('A code was just sent to this address. Wait a moment, then try again.');
    else if (e && e.code === 'QUOTA_EXCEEDED') toast('Too many codes for this address today. Try again tomorrow.');
    else throw e;
  }
  O.FORMS.forgotForm = function () {
    var email = O.val('em').trim(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { toast('Enter your email address.'); return; }
    run(function () { return anon('/v1/auth/password/forgot', { email: email }).then(function (t) { forgot = false; openFlow('reset', email.toLowerCase(), t); }, codeLimits); }, 'auth');
  };
  function wrongCode(message) {
    codeError = message; delete state.draft.otpc; haptic('warning'); O.render();
    var box = O.root.querySelector('.otp'), input = document.getElementById('otpc');
    if (input) input.focus({ preventScroll: true });
    if (box && box.animate && !calm()) box.animate([0, -9, 8, -6, 4, 0].map(function (x) { return { transform: 'translateX(' + x + 'px)' }; }), { duration: 360, easing: 'ease-out' });
  }
  O.FORMS.codeForm = function () {
    var f = flow(); if (!f) { O.render(); return; }
    var code = O.val('otpc'), reset = f.purpose === 'reset', pw = reset ? O.val('npw') : '';
    if (!/^[0-9]{6}$/.test(code)) { codeError = 'Enter all 6 digits.'; haptic('warning'); O.render(); return; }
    if (reset && pw.length < 10) { toast('Use at least 10 characters for the new password.'); return; }
    var bad = false;
    run(function () {
      codeError = '';
      return anon(reset ? '/v1/auth/password/reset' : '/v1/auth/signup/verify', reset ? { ticket: f.ticket, code: code, password: pw } : { ticket: f.ticket, code: code }).then(function (j) {
        haptic('success'); if (reset) toast('Password changed', true); O.signedOut.signedIn(j);
      }, function (e) {
        if (e && e.code === 'CODE_INVALID') bad = true;
        else if (e && e.code === 'EMAIL_TAKEN') { leave(); state.mode = 'login'; toast('This email already has an account. Sign in.'); }
        else throw e;
      });
    }, 'code').then(function () { if (bad) wrongCode('That code is wrong or has expired. Check the newest email.'); });
  };
  O.root.addEventListener('input', function (ev) {
    var e = ev.target; if (!e || !e.id) return;
    if (e.hasAttribute('data-secret')) secrets[e.id] = e.value;
    if (e.id !== 'otpc') return;
    var digits = e.value.replace(/[^0-9]/g, '').slice(0, 6); if (e.value !== digits) e.value = digits;
    state.draft.otpc = digits; codeError = '';
    var box = e.parentNode; box.classList.remove('wrong'); box.querySelector('.otp-boxes').innerHTML = boxes(digits);
    var err = document.getElementById('codeErr'); if (err) err.textContent = '';
    if (digits.length === 6) { haptic('select'); var f = flow(); if (f && f.purpose === 'signup' && !isBusy('code')) O.FORMS.codeForm(); }
  });

  // ---------------------------------------------------------------- Profile → Sign-in and security
  function day(iso) { return O.when(iso); }
  O.views.security = function () {
    ask();
    var t = O.res('trust', '/v1/trust', 'trust');
    var acct = !t ? '' : '<div class="card"><h2>Your account</h2><p class="sub">' + O.esc(t.contact.email) + '</p><p class="meta">Email: ' + (t.contact.verified ? 'confirmed' : 'not confirmed') + ' · Account: ' + (t.access.restricted.length ? 'restricted' : 'in good standing') + '</p>' +
      (t.contact.verified ? '' : '<button type="button" class="sec" data-do="go" data-to="trust" data-arg="verification">Confirm my email</button>') + '</div>';
    return O.subHeader('', 'Account & security') + acct + O.phoneBlock() + O.loaded('Sign-in and security', [['security', '/v1/account/security', 'security']], function (s) {
      var rp = options && options.passkeys, here = rp && passkeysHere(rp.rpId);
      var list = s.passkeys.length ? s.passkeys.map(function (k) {
        return '<div class="key-row"><span><strong>' + esc(k.name) + '</strong><span class="meta">Added ' + esc(day(k.createdAt)) + (k.lastUsedAt ? ' · last used ' + esc(day(k.lastUsedAt)) : '') + (k.synced ? ' · synced' : '') + '</span></span>' +
          '<button type="button" class="ghost" data-do="removeKey" data-id="' + esc(k.id) + '" aria-label="Remove ' + esc(k.name) + '"' + (isBusy('key:' + k.id) ? ' disabled' : '') + '>' + spin(isBusy('key:' + k.id), 'Remove') + '</button></div>';
      }).join('') : '<p class="meta">None yet.</p>';
      var add = !s.passkeysAvailable ? '<p class="meta">Passkeys are not switched on for this server.</p>'
        : !options ? '<p class="meta">Checking this device…</p>'
        : !here ? '<p class="meta">' + (O.cap() ? 'This version of the app cannot add passkeys. Add one at ' + esc(rp ? rp.rpId : 'the website') + '.' : 'This browser cannot add a passkey here.') + '</p>'
        : ask4 && !s.password ? '<div class="inner" role="status"><p><strong>Confirm it’s you</strong></p><p class="meta">Choose the Google account you use for Olora. You stay signed in, then add the passkey.</p><button type="button" class="google" data-do="keyGoogle"' + (isBusy('auth') ? ' disabled' : '') + '>' + O.google.logo + 'Confirm with Google</button></div>'
        : '<form id="passkeyForm" class="inner">' + (s.password ? secret('kpw', 'Your password', 'autocomplete="current-password" required') : '') +
          submit('Add a passkey', 'passkeyAdd') + '</form>';
      return '<div class="card"><h2>Passkeys</h2><p class="sub">Sign in with your fingerprint, face or screen lock. Nothing to remember, and it cannot be typed into a fake site.</p>' + list + add + '</div>' +
        (s.password ? '<form class="card" id="passForm"><h2>Password</h2>' + secret('cpw', 'Current password', 'autocomplete="current-password" required') + secret('npw2', 'New password', 'autocomplete="new-password" minlength="10" required') +
          '<p class="meta">At least 10 characters. Your other devices are signed out.</p>' + submit('Change password', 'password', ' class="sec"') + '</form>'
          : '<div class="card"><h2>Password</h2><p class="meta">You sign in with Google, so Olora holds no password for you.</p></div>') +
        '<div class="card"><h2>Devices</h2><p class="meta">Ends every session, including this one.</p><button type="button" class="sec" data-do="outAll"' + (isBusy('outAll') ? ' disabled' : '') + '>' + spin(isBusy('outAll'), 'Sign out everywhere') + '</button></div>';
    }) + '<div class="card list"><h2>Delete account</h2><button type="button" class="rowlink" data-do="go" data-to="account">Delete my account or download my data</button></div>';
  };
  function reload() { O.stale('security'); }
  function wipeSecrets() { secrets = Object.create(null); Array.prototype.forEach.call(O.root.querySelectorAll('[data-secret]'), function (e) { e.value = ''; }); }
  // Adding a passkey needs fresh proof that it is you: the password, or a sign-in from the last day. Without either, Google confirms it here and nobody has to sign out.
  var ask4 = false, proof = null; // ask4: show the Google step. proof: Google's answer, in memory only, so that a closed sheet can be tried again
  O.resetHooks.push(function () { ask4 = false; proof = null; });
  function freshProof() { return proof && Date.now() - proof.at < 10 * 60 * 1000 ? proof.token : null; }
  function addPasskey(body) {
    run(function () {
      return call('POST', '/v1/account/passkeys/options', body).then(function (a) {
        return device('create', a.options).then(function (response) { return call('POST', '/v1/account/passkeys', { ticket: a.ticket, response: response }); });
      }).then(function () { proof = null; ask4 = false; wipeSecrets(); reload(); toast('Passkey added', true); }).catch(function (e) {
        if (e && e.code === 'INVALID_CREDENTIALS') { if (body.googleToken) { proof = null; ask4 = true; toast('That is a different Google account. Choose the one you use for Olora.'); } else toast('That password is not right.'); }
        else if (e && e.code === 'REAUTH_REQUIRED') { if (O.google.enabled()) { ask4 = true; proof = null; } else toast('Sign out, sign in again, then add the passkey from this page.'); }
        else soft(e);
      });
    }, 'passkeyAdd');
  }
  O.FORMS.passkeyForm = function () {
    var pw = O.val('kpw'), needs = !!document.getElementById('kpw'), g = freshProof();
    if (needs && !pw) { toast('Enter your password first.'); return; }
    addPasskey(needs ? { password: pw } : g ? { googleToken: g } : {});
  };
  O.DO.keyGoogle = function () { O.google.confirm('passkey'); };
  O.google.onConfirmed(function (purpose, token) {
    if (purpose !== 'passkey') return;
    proof = { token: token, at: Date.now() }; ask4 = false; O.go('security');
    setTimeout(function () { addPasskey({ googleToken: token }); }, O.cap() ? 700 : 0); // in the app, the Google tab closes first
  });
  O.FORMS.passForm = function () {
    var now = O.val('cpw'), next = O.val('npw2');
    if (!now || next.length < 10) { toast(!now ? 'Enter your current password.' : 'Use at least 10 characters for the new password.'); return; }
    run(function () {
      return call('POST', '/v1/account/password', { currentPassword: now, newPassword: next }).then(function () { wipeSecrets(); toast('Password changed', true); },
        function (e) { if (e && e.code === 'INVALID_CREDENTIALS') toast('Your current password is not right.'); else throw e; });
    }, 'password');
  };
  O.DO.removeKey = function (el) {
    var id = el.getAttribute('data-id');
    O.sure('Remove this passkey? It will no longer sign you in.', 'Remove', function () {
      run(function () { return call('DELETE', '/v1/account/passkeys/' + encodeURIComponent(id)).then(function () { reload(); toast('Passkey removed', true); }); }, 'key:' + id);
    });
  };
  O.DO.outAll = function () {
    O.sure('Sign out on every device, including this one?', 'Sign out everywhere', function () {
      run(function () { return call('POST', '/v1/auth/logout-all').then(function () { O.signOutHere(); }); }, 'outAll');
    });
  };
})();
