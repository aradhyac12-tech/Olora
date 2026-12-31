// Verify your identity: legal name, date of birth (18+) and a credential, checked by an authorised provider. OLOra stores no document and no credential number.
// The screen can only ever show "Identity verified" when the SERVER says so; format checks and a missing provider have their own, plainly different states.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, val = O.val;
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var V = { step: 1, given: '', middle: '', family: '', dob: ['', '', ''], method: 'passport', country: '', number: '', exp: ['', '', ''], consent: false, err: '', busy: false, result: null, timer: 0 };
  var countries = null;
  function regions() {
    if (countries) return countries; countries = [];
    try { var dn = new Intl.DisplayNames(['en'], { type: 'region' }), A = 65; for (var i = 0; i < 26; i++) for (var j = 0; j < 26; j++) { var c = String.fromCharCode(A + i, A + j), n = dn.of(c); if (n && n !== c && c !== 'ZZ') countries.push([c, n]); } } catch (e) { /* the list stays empty */ }
    countries.sort(function (a, b) { return a[1] < b[1] ? -1 : 1; }); return countries;
  }
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function dateSel(id, parts, y0, y1) {
    var d = '<option value="">Day</option>', m = '<option value="">Month</option>', y = '<option value="">Year</option>', i;
    for (i = 1; i <= 31; i++) d += '<option value="' + i + '"' + (String(parts[0]) === String(i) ? ' selected' : '') + '>' + i + '</option>';
    for (i = 0; i < 12; i++) m += '<option value="' + (i + 1) + '"' + (String(parts[1]) === String(i + 1) ? ' selected' : '') + '>' + MONTHS[i] + '</option>';
    for (i = y1; i >= y0; i--) y += '<option value="' + i + '"' + (String(parts[2]) === String(i) ? ' selected' : '') + '>' + i + '</option>';
    return '<div class="datepick" role="group" aria-label="' + esc(id) + '"><select id="' + id + 'D" aria-label="Day">' + d + '</select><select id="' + id + 'M" aria-label="Month">' + m + '</select><select id="' + id + 'Y" aria-label="Year">' + y + '</select></div>';
  }
  function readDate(id) { return [val(id + 'D'), val(id + 'M'), val(id + 'Y')]; }
  function iso(p) { return p[0] && p[1] && p[2] ? p[2] + '-' + two(+p[1]) + '-' + two(+p[0]) : ''; }
  function realDate(p) { if (!(p[0] && p[1] && p[2])) return false; var d = new Date(Date.UTC(+p[2], +p[1] - 1, +p[0])); return d.getUTCFullYear() === +p[2] && d.getUTCMonth() === +p[1] - 1 && d.getUTCDate() === +p[0]; }
  function collect() {
    if (V.step === 1) { V.given = (val('idGiven') || '').trim(); V.middle = (val('idMiddle') || '').trim(); V.family = (val('idFamily') || '').trim(); V.dob = readDate('idDob'); }
    if (V.step === 3) { V.country = val('idCountry') || ''; V.number = (val('idNumber') || '').trim(); V.exp = readDate('idExp'); var c = document.getElementById('idConsent'); V.consent = !!(c && c.checked); }
  }
  function data() { return O.res('idv', '/v1/idv/me', 'idv') || null; }
  var STATUS = {
    identity_verified: ['Identity verified', 'ok'], provider_pending: ['Verification pending', 'warn'], provider_unavailable: ['Provider unavailable', 'mute'], format_validated_identity_unverified: ['Details checked, identity not verified', 'warn'],
    identity_mismatch: ['Details need correction', 'bad'], age_ineligible: ['Age requirement not met', 'bad'], needs_review: ['Needs a closer look', 'warn'], verification_failed: ['Could not be verified', 'bad'],
    re_verification_required: ['Verify again', 'warn'], revoked: ['Removed', 'mute'], cancelled: ['Cancelled', 'mute'], not_started: ['Not started', 'mute']
  };
  var TEXT = {
    identity_verified: 'Your legal name and date of birth were confirmed by the provider, and you are 18 or older. Others never see your legal name, birth date or number.',
    provider_pending: 'Finish the check with the provider. This page updates by itself.',
    provider_unavailable: 'This method is not available yet, so nothing was sent. Choose another method.',
    format_validated_identity_unverified: 'Your details are well formed, but no identity provider is connected, so your identity is NOT verified. Nothing was sent anywhere and no badge was added.',
    identity_mismatch: 'The details you entered do not match what the provider confirmed. Check your legal name and date of birth exactly as on your passport.',
    age_ineligible: 'You must have completed your 18th birthday to verify your identity on OLOra.',
    needs_review: 'The name is close to, but not exactly, what the provider confirmed. Enter your name exactly as on the document and try again.',
    verification_failed: 'The identity could not be verified. You can try again.',
    re_verification_required: 'Start a new verification to keep your identity confirmed.', revoked: 'Your verified identity was removed.', cancelled: 'You cancelled this check.'
  };
  var REJECT = {
    invalid_name: 'Use letters only for your name.', invalid_date: 'That date does not exist.', future_date: 'The date of birth cannot be in the future.', unsupported_country: 'Choose the country that issued the passport.',
    invalid_number: 'That passport number does not look right for this country.', invalid_expiry: 'That expiry date does not look right.', expired: 'This passport has expired.', attempt_in_progress: 'A check is already in progress.',
    already_verified: 'Your identity is already verified.', mrz_format: 'The machine readable lines are not valid.', mrz_check_digit: 'The machine readable lines contain a typing error.', mrz_mismatch: 'The machine readable lines do not match what you entered.'
  };
  function summary() { var d = data(); return d ? d.status : null; }
  // ------------------------------------------------------------ the card shown in Verification
  /** A provider that can truly confirm an identity is connected (or this person already has a result from one). Without one there is nothing to offer: checking how a passport number is written proves nobody. */
  O.idvReal = function () {
    var d = data(); if (!d) return null; var st = d.status.status;
    if (st !== 'identity_verified' && !d.methods.some(function (m) { return m.available && m.mode === 'provider'; })) return null;
    return { st: st === 'identity_verified' ? ['Verified', 'ok'] : st === 'provider_pending' ? ['Under review', ''] : /mismatch|review|re_verification/.test(st) ? ['Action needed', 'warn'] : /failed|ineligible/.test(st) ? ['Unable to verify', 'bad'] : ['Not verified', 'mute'] };
  };
  O.idvCard = function () {
    var d = data(), st = d ? d.status.status : 'not_started', s = STATUS[st] || [st, 'mute'];
    var btn = st === 'identity_verified' ? '<button type="button" class="sec" data-do="idvAgain">Verify again</button><button type="button" class="link" data-do="idvRemove">Remove</button>' :
      st === 'provider_pending' ? '<button type="button" data-do="idvOpen">Continue</button>' : '<button type="button" data-do="idvOpen">' + (st === 'not_started' ? 'Verify your identity' : 'Try again') + '</button>';
    return '<div id="idvCard"><p class="sub">' + esc(st === 'not_started' ? 'You photograph your passport and take a selfie on the provider’s secure page. Olora receives only the result.' : TEXT[st] || '') + '</p><div class="actions">' + btn + '</div></div>';
  };
  // ------------------------------------------------------------ the flow
  function steps() { return '<p class="meta" role="status">Step ' + V.step + ' of 4</p>'; }
  function methodsShown() { var d = data(); return d ? d.methods.filter(function (m) { return m.available; }) : [{ id: 'passport', available: true, recommended: true, mode: 'format_only' }]; }
  function s1() {
    return '<form id="idvForm1" data-form="idvNext"><p class="sub">Confirm your legal identity and eligibility.</p><p class="notice">You must have completed your 18th birthday. Enter your name exactly as it appears on your passport.</p>' +
      '<label for="idGiven">Legal first name</label><input id="idGiven" autocomplete="given-name" maxlength="80" required value="' + esc(V.given) + '">' +
      '<label for="idMiddle">Middle name (optional)</label><input id="idMiddle" autocomplete="additional-name" maxlength="80" value="' + esc(V.middle) + '">' +
      '<label for="idFamily">Legal surname</label><input id="idFamily" autocomplete="family-name" maxlength="80" required value="' + esc(V.family) + '">' +
      '<label>Date of birth</label>' + dateSel('idDob', V.dob, new Date().getUTCFullYear() - 100, new Date().getUTCFullYear()) + '<button type="submit">Continue</button></form>';
  }
  function s2() {
    var list = methodsShown(), cards = list.map(function (m) {
      var name = m.id === 'passport' ? 'Passport' : m.id === 'aadhaar' ? 'Aadhaar' : 'PAN', note = m.id === 'passport' ? (m.mode === 'provider' ? 'Recommended' : 'Recommended. No provider is connected yet, so your identity cannot be verified.') : 'India only';
      return '<button type="button" class="rowlink stack" data-do="idvMethod" data-k="' + m.id + '"><span><strong>' + name + '</strong><small>' + esc(note) + '</small></span></button>';
    }).join('');
    return '<p class="sub">Choose how to confirm it.</p>' + cards + '<div class="actions"><button type="button" class="sec" data-do="idvBack">Back</button></div>';
  }
  function consentBlock(m) {
    var prov = m && m.hosted ? 'The check is run by Didit, an identity verification service. On its secure page you photograph your passport and take a selfie; Didit processes those images and returns only the result to OLOra. OLOra never receives the images or your passport number.' : m && m.mode === 'provider' ? 'The check is run by the identity provider OLOra has connected. It receives the details you enter here.' : 'No identity provider is connected yet. Your details stay on OLOra and are only format-checked; your identity will NOT be verified.';
    return '<div class="card inset"><h3>What happens</h3><p class="meta">Checked: your legal name, date of birth (18 or older) and that the credential is valid. ' + esc(prov) + ' OLOra keeps no document and no credential number: only the last four characters, a one-way fingerprint to stop one passport being used twice, and the result. Your entered details are deleted when the check ends. Unverified attempts are deleted after 90 days. You can ask for correction or deletion at any time from this screen or by contacting support. If verification is unavailable, nothing is verified.</p>' +
      '<label class="check"><input type="checkbox" id="idConsent"' + (V.consent ? ' checked' : '') + '> <span>I agree to this check.</span></label></div>';
  }
  function s3() {
    var m = methodsShown().filter(function (x) { return x.id === V.method; })[0], fields = '';
    if (V.method === 'passport' && m && m.hosted) fields = '<p class="sub">Next you will photograph your passport and take a selfie on Didit’s secure page. You do not type your passport number here.</p>';
    else if (V.method === 'passport') {
      var opts = '<option value="">Choose a country</option>' + regions().map(function (c) { return '<option value="' + c[0] + '"' + (V.country === c[0] ? ' selected' : '') + '>' + esc(c[1]) + '</option>'; }).join('');
      var y = new Date().getUTCFullYear();
      fields = '<label for="idCountry">Issuing country</label><select id="idCountry" required>' + opts + '</select><label for="idNumber">Passport number</label><input id="idNumber" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24" required value="' + esc(V.number) + '"><label>Expiry date</label>' + dateSel('idExp', V.exp, y - 3, y + 20);
    } else fields = '<p class="sub">You will continue with the authorised ' + (V.method === 'aadhaar' ? 'UIDAI' : 'Income Tax Department') + ' flow. OLOra never sees your ' + (V.method === 'aadhaar' ? 'Aadhaar number or biometrics' : 'PAN password or OTP') + '.</p>';
    return '<form id="idvForm3" data-form="idvSend">' + fields + consentBlock(m) + '<div class="actions"><button type="submit"' + (V.busy ? ' disabled' : '') + '>' + (V.busy ? 'Checking…' : 'Verify') + '</button><button type="button" class="sec" data-do="idvBack">Back</button></div></form>';
  }
  function s4() {
    var d = data(), r = V.result, st = r ? r.status : d ? d.status.status : 'not_started', o = (r || (d && d.status) || {}).outcomes || {}, s = STATUS[st] || [st, 'mute'];
    var rows = '<ul class="idv-outcomes"><li>Input validated: <strong>' + (o.inputValidated ? 'yes' : 'no') + '</strong></li><li>Identity independently verified: <strong>' + (o.identityVerified ? 'yes' : 'no') + '</strong></li><li>18+ confirmed: <strong>' + (o.ageConfirmed ? 'yes' : 'no') + '</strong></li></ul>';
    var link = r && r.redirectUrl && st === 'provider_pending' ? '<button type="button" data-do="idvProvider" data-url="' + esc(r.redirectUrl) + '">Continue with the provider</button>' : '';
    var id = (r || (d && d.status) || {}).attemptId, cancel = st === 'provider_pending' && id ? '<button type="button" class="sec" data-do="idvCancel" data-id="' + esc(id) + '">Cancel</button>' : '';
    var retry = ['identity_mismatch', 'verification_failed', 'needs_review', 'provider_unavailable', 'format_validated_identity_unverified', 'cancelled', 'age_ineligible'].indexOf(st) >= 0 && st !== 'age_ineligible' ? '<button type="button" class="sec" data-do="idvRetry">' + (st === 'provider_unavailable' ? 'Choose another method' : 'Change details') + '</button>' : '';
    return '<div class="card" role="status"><div class="row"><h2>' + esc(s[0]) + '</h2></div><p class="sub">' + esc(TEXT[st] || '') + '</p>' + (st === 'identity_verified' || r || (d && d.status.attemptId) ? rows : '') + '<div class="actions">' + link + retry + cancel + '<button type="button" class="' + (link || retry || cancel ? 'link' : '') + '" data-do="idvDone">Done</button></div></div>';
  }
  O.views.idverify = function () {
    var body = V.step === 1 ? s1() : V.step === 2 ? s2() : V.step === 3 ? s3() : s4();
    return O.subHeader('', 'Verify your identity') + steps() + (V.err ? '<p class="notice" role="alert">' + esc(V.err) + '</p>' : '') + body;
  };
  function stopPoll() { clearTimeout(V.timer); V.timer = 0; }
  function poll() {
    stopPoll(); if (!(state.sub && state.sub.name === 'idverify') || V.step !== 4) return;
    V.timer = setTimeout(function () { call('GET', '/v1/idv/me').then(function (j) { var s = j.idv.status; if (V.result && s.attemptId === V.result.attemptId && s.status !== V.result.status) { V.result = Object.assign({}, s, { redirectUrl: null }); O.stale && O.stale('idv'); O.staleLike('trust'); } else if (V.result && s.attemptId === V.result.attemptId && s.status === 'provider_pending') V.result.expiresAt = s.expiresAt; O.render(); if (V.result && V.result.status === 'provider_pending') poll(); }, function () { poll(); }); }, 3000);
  }
  function reset() { stopPoll(); V = { step: 1, given: '', middle: '', family: '', dob: ['', '', ''], method: 'passport', country: '', number: '', exp: ['', '', ''], consent: false, err: '', busy: false, result: null, timer: 0 }; }
  O.DO.idvOpen = function () { var d = data(); var st = d ? d.status.status : 'not_started'; reset(); if (st === 'provider_pending') { V.step = 4; V.result = Object.assign({}, d.status); } state.sub = null; O.go('idverify'); if (V.step === 4) poll(); };
  O.FORMS.idvNext = function () {
    collect(); V.err = '';
    if (!V.given || !V.family) V.err = 'Enter your legal first name and surname.';
    else if (!realDate(V.dob)) V.err = 'Choose a real date of birth.';
    else { var now = new Date(), b = new Date(Date.UTC(+V.dob[2], +V.dob[1] - 1, +V.dob[0])); if (b > now) V.err = 'The date of birth cannot be in the future.'; }
    if (!V.err) V.step = methodsShown().length > 1 ? 2 : 3; if (V.step === 3) V.method = 'passport'; O.render();
  };
  O.DO.idvMethod = function (el) { V.method = el.getAttribute('data-k'); V.step = 3; V.err = ''; O.render(); };
  O.DO.idvBack = function () { collect(); V.err = ''; V.step = V.step === 3 ? (methodsShown().length > 1 ? 2 : 1) : 1; O.render(); };
  O.DO.idvRetry = function () { var s = V.result ? V.result.status : ''; V.result = null; V.err = ''; V.step = s === 'provider_unavailable' ? 2 : 1; O.render(); };
  O.FORMS.idvSend = function () {
    collect(); V.err = '';
    if (!V.consent) { V.err = 'Please agree to the check to continue.'; return O.render(); }
    var body = { method: V.method, given: V.given, middle: V.middle || null, family: V.family, dob: iso(V.dob), consent: true, consentVersion: 'v1' };
    var hosted = (methodsShown().filter(function (x) { return x.id === 'passport'; })[0] || {}).hosted;
    if (V.method === 'passport' && !hosted) {
      if (!V.country || !V.number || !realDate(V.exp)) { V.err = 'Choose the issuing country, enter the number and choose the expiry date.'; return O.render(); }
      body.issuingCountry = V.country; body.credentialNumber = V.number; body.expiry = iso(V.exp);
    }
    V.busy = true; O.render();
    call('POST', '/v1/idv/attempts', body).then(function (j) {
      V.busy = false; var r = j.idv;
      if (!r.accepted) { V.err = REJECT[r.reason] || 'Those details could not be used. Check them and try again.'; V.step = r.reason === 'invalid_name' || r.reason === 'invalid_date' || r.reason === 'future_date' ? 1 : 3; }
      else { V.result = r.view; V.step = 4; V.number = ''; }
      O.staleLike('trust'); if (O.stale) O.stale('idv'); O.render(); if (V.step === 4) poll();
    }, function (e) { V.busy = false; V.err = e && e.code === 'IDENTITY_TAKEN' ? 'This passport is already verified on another OLOra account.' : O.explain(e); V.number = V.number; O.render(); });
  };
  O.DO.idvProvider = function (el) { var u = el.getAttribute('data-url'); if (/^https:\/\//.test(u)) window.open(u, '_blank', 'noopener,noreferrer'); };
  O.DO.idvCancel = function (el) { call('POST', '/v1/idv/attempts/' + el.getAttribute('data-id') + '/cancel', {}).then(function (j) { V.result = j.idv; O.stale && O.stale('idv'); O.render(); }, function (e) { V.err = O.explain(e); O.render(); }); };
  O.DO.idvDone = function () { reset(); O.stale && O.stale('idv'); O.DO.back ? O.DO.back() : O.render(); };
  O.DO.idvAgain = function () { call('POST', '/v1/idv/reverify', {}).then(function () { O.stale && O.stale('idv'); O.staleLike('trust'); O.DO.idvOpen(); }, function (e) { O.toast(O.explain(e)); }); };
  O.DO.idvRemove = function () { call('POST', '/v1/idv/revoke', {}).then(function () { O.stale && O.stale('idv'); O.staleLike('trust'); O.toast('Verified identity removed', true); O.render(); }, function (e) { O.toast(O.explain(e)); }); };
  O.afterRender.push(function () { if (!(state.sub && state.sub.name === 'idverify')) stopPoll(); });
  O.resetHooks.push(reset);
}(window.Olora));
