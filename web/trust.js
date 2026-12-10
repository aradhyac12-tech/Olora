// Trust & Identity Center (under Profile) and the report form. The four kinds of verification are always shown separately;
// there is no combined badge or score anywhere.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, spin = O.spin, busy = O.isBusy, val = O.val;
  function checked(id) { var e = document.getElementById(id); return !!(e && e.checked); }
  function button(label, doName, attrs, cls, key) {
    return '<button type="button" class="' + (cls || '') + '" data-do="' + doName + '"' + Object.keys(attrs || {}).map(function (k) { return ' data-' + k + '="' + esc(attrs[k]) + '"'; }).join('') +
      (key && busy(key) ? ' disabled' : '') + '>' + (key ? spin(busy(key), esc(label)) : esc(label)) + '</button>';
  }
  function submit(label, key, cls) { return '<button type="submit"' + (cls ? ' class="' + cls + '"' : '') + (busy(key) ? ' disabled' : '') + '>' + spin(busy(key), esc(label)) + '</button>'; }
  function pill(text, cls) { return '<span class="pill ' + (cls || 'mute') + '">' + esc(text) + '</span>'; }
  function opts(list, labels) { return list.map(function (k) { return '<option value="' + k + '">' + esc(labels[k] || k) + '</option>'; }).join(''); }
  function words(s) { return String(s || '').replace(/_/g, ' '); }
  var SECTIONS = [['verification', 'Verification'], ['education', 'Education'], ['help', 'Help']];
  var ALIAS = { overview: 'verification', contact: 'verification', identity: 'verification', affiliation: 'verification', community: 'verification', people: 'verification', privacy: 'verification', safety: 'help', history: 'help', report: 'help', decisions: 'help' }; // old section names still open the right one
  var IDENTITY = { none: ['Not checked', 'mute'], requested: ['Waiting for a reviewer', ''], in_review: ['In review', ''], needs_info: ['Needs your response', ''], verified: ['Checked', 'ok'], rejected: ['Not approved', 'bad'], revoked: ['Revoked', 'bad'], expired: ['Expired', 'mute'], withdrawn: ['Withdrawn', 'mute'] };
  var REASON = { document_not_acceptable: 'The document could not be accepted.', person_mismatch: 'The person did not match the document.', name_mismatch: 'The name on the document did not match your profile name.', could_not_complete_check: 'The check could not be completed.',
    suspected_fraud: 'The reviewer suspected fraud.', schedule_live_check: 'The reviewer needs to arrange a live check with you.', name_clarification: 'The reviewer needs you to clarify your name.', new_evidence: 'New information came to light.', issued_in_error: 'It was issued in error.',
    impersonation_confirmed: 'An impersonation report was confirmed.', name_changed: 'Your display name changed, so the earlier check no longer applies.', not_confirmed: 'It could not be confirmed.', insufficient_information: 'There was not enough information.', no_longer_affiliated: 'The affiliation has ended.', other: 'See the reviewer’s decision.' };
  var AFF = { pending: ['Waiting', ''], verified: ['Confirmed', 'ok'], rejected: ['Not approved', 'bad'], revoked: ['Revoked', 'bad'], expired: ['Expired', 'mute'], withdrawn: ['Withdrawn', 'mute'] };
  var METHOD = { institution_email: 'Institution email', institution_invite: 'Code from the institution’s administrator', admin_confirmation: 'Ask the institution’s administrator', manual_review: 'Ask Olora staff to review' };
  var RELATION = { student: 'Student', staff: 'Staff', alumni: 'Alumni', employee: 'Employee', member: 'Member' };
  var IMPERSONATION = { impersonating_me: 'Someone is pretending to be me', fake_identity: 'This identity is fake', duplicate_profile: 'This is a duplicate profile', misleading_affiliation: 'The affiliation is misleading', stolen_photo: 'The photo is stolen', deception: 'The account is deceiving people' };
  var GENERAL = { spam: 'Spam', harassment: 'Harassment', unsafe: 'I feel unsafe', other: 'Something else' };
  var LINKABLE = ['impersonating_me', 'duplicate_profile', 'stolen_photo'];
  var ACTION = { restrict_profile: 'Profile hidden from others', suspend_temporary: 'Account suspended temporarily', suspend_introductions: 'Introductions and invitations suspended', suspend_permanent: 'Account suspended permanently', remove_affiliation: 'Affiliation removed', revoke_identity: 'Identity check revoked' };

  function withTrust(body) { return O.loaded('Trust Center', [['trust', '/v1/trust', 'trust']], body); }
  function done(extra) { return function (j) { O.staleLike('trust', 'onboarding'); if (extra) extra(j); }; }
  function post(url, body, key, msg, after) { O.act(function () { return call('POST', url, body || {}).then(done(after)); }, msg, [], key); }

  // ================================================================ sections
  var S = Object.create(null);
  S.overview = function (t) {
    var c = t.contact, i = t.identity, active = t.affiliations.filter(function (a) { return a.status === 'verified'; }), g = t.community;
    function card(k, title, status, cls, text) { return '<button type="button" class="rowlink stack" data-do="go" data-to="trust" data-arg="' + k + '"><span><strong>' + title + '</strong><small>' + esc(text) + '</small>' + pill(status, cls) + '</span></button>'; }
    return restrictionNotice(t) + '<div class="card list">' +
      card('contact', 'Contact', c.verified ? 'Email confirmed' : 'Not confirmed', c.verified ? 'ok' : 'mute', 'Shows you control your email address. It says nothing about who you are.') +
      card('identity', 'Identity', (IDENTITY[i.status] || [i.status])[0], (IDENTITY[i.status] || [])[1], i.available ? 'Optional. A person checks a document live against you and your name.' : 'Not available on this server yet: no identity provider or review process is configured.') +
      card('affiliation', 'Affiliation', active.length ? active.length + ' confirmed' : 'None confirmed', active.length ? 'ok' : 'mute', 'A link to a university, company or organisation, labelled with exactly how it was confirmed.') +
      card('community', 'Community confirmation', g.signalActive ? 'Signal present' : 'No signal yet', g.signalActive ? 'ok' : 'mute', 'People who mutually confirmed you. A relationship signal, not proof of identity.') +
      '</div><div class="card list"><h2>Someone pretending to be you?</h2>' + button('Report impersonation', 'go', { to: 'trust', arg: 'report' }, 'rowlink') + '</div>';
  };
  function restrictionNotice(t) { return t.access.restricted.length ? '<div class="notice" role="alert"><strong>Your account has a restriction.</strong> ' + button('See the decision and appeal', 'go', { to: 'trust', arg: 'decisions' }, 'sec') + '</div>' : ''; }

  S.contact = function (t) {
    var c = t.contact, p = c.pendingCode, body;
    if (!c.verified && !c.deliveryAvailable) return ''; // a check this server cannot send is not shown; an existing confirmation always is
    if (c.verified) body = '<p class="sub">Confirmed ' + esc(O.when(c.verifiedAt)) + (c.method === 'oauth_provider' ? ' through your sign-in provider.' : ' with a one-time code.') + '</p>';
    else if (!c.deliveryAvailable) body = '<p class="empty">This server has no email provider configured, so a code cannot be sent. Nothing is marked as confirmed without one.</p>';
    else body = button(p ? 'Send a new code' : 'Email me a code', 'sendCode', {}, p ? 'sec' : '', 'sendCode') +
      (p ? '<p class="meta" role="status">A code was sent. It expires at ' + esc(new Date(p.expiresAt).toLocaleTimeString()) + '. A new one can be requested after ' + esc(new Date(p.resendAfter).toLocaleTimeString()) + '.</p>' +
        '<form id="otpForm"><label for="otp">6-digit code</label><input id="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>' + submit('Confirm email', 'otp') + '</form>' : '');
    return '<div class="card"><div class="row"><h2>Email</h2>' + pill(c.verified ? 'Confirmed' : 'Not confirmed', c.verified ? 'ok' : 'mute') + '</div><p class="meta">' + esc(c.email) + ' (never shown to others)</p>' + body +
      '<p class="meta">It shows you control this inbox. Others see only “email confirmed”, and only if you allow it in Privacy.</p>' ;
  };
  O.DO.sendCode = function () { post('/v1/contact/code', {}, 'sendCode', 'Code sent'); };
  O.FORMS.otpForm = function () { O.run(function () { return call('POST', '/v1/contact/verify', { code: val('otp').trim() }).then(done(function () { O.clearDraft('otp'); O.toast('Email confirmed', true); })); }, 'otp'); };

  S.identity = function (t) {
    var i = t.identity, s = IDENTITY[i.status] || [i.status, 'mute'], a = '';
    var about = '<div class="card"><h2>What is checked</h2><p class="sub">A reviewer sees an identity document live (video or in person), compares it with you, and compares the name with your profile name. Uploading a photo of an ID does not verify anyone, and Olora does not ask you to upload one. No copy of the document is stored. The result is valid for 24 months and ends if you change your display name.</p><p class="meta">It is optional. Nothing else in Olora requires it.</p></div>';
    if (!i.available) a = '<p class="empty">Identity checks are not available on this server yet. No provider or review process is configured, so nobody can be marked as checked here.</p>';
    else {
      if (i.canRequest) a = button(i.status === 'none' ? 'Request an identity check' : 'Request a new check', 'idRequest', {}, '', 'identity');
      if (i.status === 'requested' || i.status === 'in_review') a = '<p class="meta">A reviewer will contact you to arrange the check.</p>' + button('Withdraw my request', 'idWithdraw', {}, 'sec', 'identity');
      if (i.status === 'needs_info') a = button('I am ready: send back to the reviewer', 'idResubmit', {}, '', 'identity') + button('Withdraw my request', 'idWithdraw', {}, 'sec', 'identity');
      if (i.status === 'rejected' && !i.canRequest && !i.appealOpen) a += '<p class="meta">You can ask again 7 days after the decision.</p>';
    }
    if (i.appealOpen) a += '<p class="notice" role="status">Your appeal is waiting for a different reviewer.</p>';
    if (i.canAppeal && !i.appealOpen) a += '<form id="idAppealForm"><label for="ia">Appeal this decision</label><textarea id="ia" rows="3" minlength="10" maxlength="1000" required placeholder="Why should it be looked at again?"></textarea>' + submit('Send appeal', 'idAppeal', 'sec') + '</form>';
    return '<div class="card"><div class="row"><h2>Identity check</h2>' + pill(s[0], s[1]) + '</div>' + (i.reasonCode ? '<p class="sub">' + esc(REASON[i.reasonCode] || words(i.reasonCode)) + '</p>' : '') +
      (i.status === 'verified' ? '<p class="sub">Checked ' + esc(O.when(i.verifiedAt)) + '. Valid until ' + esc(O.when(i.expiresAt)) + '.</p><p class="meta">Others see it only if you turn it on in Privacy.</p>' : '') + a + (i.status === 'verified' ? '<p class="meta">What it does not prove: anything about your connections, skills or affiliations.</p>' : '') + '</div>' + (i.available ? about : '');
  };
  Object.assign(O.DO, {
    idRequest: function () { post('/v1/identity/request', {}, 'identity', 'Request sent'); },
    idWithdraw: function () { post('/v1/identity/withdraw', {}, 'identity', 'Withdrawn'); },
    idResubmit: function () { post('/v1/identity/resubmit', {}, 'identity', 'Sent'); },
  });
  O.FORMS.idAppealForm = function () { O.run(function () { return call('POST', '/v1/appeals', { subject: 'identity_check', reason: val('ia').trim() }).then(done(function () { O.clearDraft('ia'); O.toast('Appeal sent', true); })); }, 'idAppeal'); };

  S.affiliation = function (t) {
    var mine = t.affiliations.map(function (a) {
      var s = AFF[a.status] || [a.status, 'mute'];
      return '<article class="card"><div class="row"><h3>' + esc(a.institutionName) + '</h3>' + pill(s[0], s[1]) + '</div><p class="sub">' + esc(a.status === 'verified' ? a.label : METHOD[a.method]) + (a.method === 'institution_email' ? '. This shows you can read an address there; it does not show you are currently a student or employee.' : '') + '</p>' +
        (a.reasonCode ? '<p class="meta">' + esc(REASON[a.reasonCode] || words(a.reasonCode)) + '</p>' : '') + (a.status === 'verified' ? '<p class="meta">' + (a.verifiedAt ? 'Verified ' + esc(O.when(a.verifiedAt)) + '. ' : '') + (a.expiresAt ? 'Needs rechecking after ' + esc(O.when(a.expiresAt)) + '. ' : '') + 'Others see it only while “Show on my profile” is on.</p>' : '') +
        (a.status === 'revoked' || a.status === 'expired' ? '<p class="meta">' + (a.status === 'revoked' ? 'Removed by a reviewer or administrator. It is not shown to anyone.' : 'It ran out' + (a.expiresAt ? ' on ' + esc(O.when(a.expiresAt)) : '') + ' and is not shown to anyone. Add it again to renew.') + '</p>' : '') +
        (a.status === 'verified' ? '<label class="switch"><input type="checkbox" data-do="affShow" data-id="' + esc(a.id) + '"' + (a.visible ? ' checked' : '') + '> <span>Show on my profile</span></label>' : '') +
        (a.status === 'verified' || a.status === 'pending' ? button('Remove', 'affWithdraw', { id: a.id }, 'sec', 'aff:' + a.id) : '') + '</article>';
    }).join('');
    var add = O.loaded('Institutions', [['institutions', '/v1/institutions', 'institutions']], function (list) {
      var usable = list.filter(function (i) { return i.status === 'approved'; });
      if (!usable.length) return ''; // nothing to add here yet: show nothing rather than an explanation
      var chosen = usable.filter(function (i) { return i.id === val('affI'); })[0] || usable.filter(function (i) { return i.id === state.draft.affI; })[0] || usable[0];
      var methods = chosen.methods, m = methods.indexOf(state.draft.affM) >= 0 ? state.draft.affM : methods[0], pending = state.data.instCode;
      var fields = '';
      if (m === 'institution_email') fields = '<form id="affEmailForm"><label for="affE">Your address at ' + esc(chosen.domains.join(' or ')) + '</label><input id="affE" type="email" maxlength="254" required autocomplete="off">' + submit('Email me a code', 'affEmail') + '</form>' +
        (pending ? '<form id="affCodeForm"><label for="affC">6-digit code sent to your institution address</label><input id="affC" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required>' + submit('Confirm', 'affCode') + '</form>' : '');
      else if (m === 'institution_invite') fields = '<form id="affRedeemForm"><label for="affR">Code from the administrator</label><input id="affR" maxlength="43" autocomplete="off" required>' + submit('Use code', 'affRedeem') + '</form>';
      else fields = '<form id="affClaimForm"><label for="affL">Your relationship</label><select id="affL">' + opts(Object.keys(RELATION), RELATION) + '</select><label for="affN">Note for the reviewer (optional)</label><input id="affN" maxlength="300">' + submit('Send request', 'affClaim') + '<p class="meta">Do not send documents or ID numbers.</p></form>';
      return '<div class="card"><h2>Add an affiliation</h2><label for="affI">Institution</label><select id="affI">' + usable.map(function (i) { return '<option value="' + esc(i.id) + '"' + (i.id === chosen.id ? ' selected' : '') + '>' + esc(i.name) + '</option>'; }).join('') + '</select>' +
        '<label for="affM">How to confirm it</label><select id="affM">' + methods.map(function (k) { return '<option value="' + k + '"' + (k === m ? ' selected' : '') + '>' + esc(METHOD[k]) + '</option>'; }).join('') + '</select>' + fields + '</div>';
    });
    return mine + add;
  };
  O.changeHooks.push(function (e) { if (e.id === 'affI' || e.id === 'affM') { state.draft[e.id] = e.value; O.render(); } if (e.id === 'rpR') { state.draft.rpR = e.value; O.render(); } });
  function chosenInstitution() { return val('affI'); }
  O.FORMS.affEmailForm = function () { var id = chosenInstitution(); O.run(function () { return call('POST', '/v1/affiliations/email/start', { institutionId: id, email: val('affE').trim() }).then(function (j) { state.data.instCode = j.code; O.toast('Code sent', true); }, function (e) {
    if (e && e.code === 'NOT_ELIGIBLE') O.toast('That address is not on this institution’s domain.'); else throw e; }); }, 'affEmail'); };
  O.FORMS.affCodeForm = function () { O.run(function () { return call('POST', '/v1/affiliations/email/verify', { code: val('affC').trim() }).then(done(function () { state.data.instCode = null; O.clearDraft('affC', 'affE'); O.toast('Institution email confirmed', true); }), function (e) {
    if (e && e.code === 'ALREADY_EXISTS') O.toast('That address already confirms another account.'); else throw e; }); }, 'affCode'); };
  O.FORMS.affRedeemForm = function () { O.run(function () { return call('POST', '/v1/affiliations/redeem', { code: val('affR').trim() }).then(done(function () { O.clearDraft('affR'); O.toast('Affiliation added', true); }), function (e) {
    if (e && (e.code === 'INVALID_INPUT' || e.code === 'CODE_INVALID')) O.toast('That code is wrong, used or expired.'); else throw e; }); }, 'affRedeem'); };
  O.FORMS.affClaimForm = function () { var body = { institutionId: chosenInstitution(), relation: val('affL'), method: val('affM') }; if (val('affN').trim()) body.note = val('affN').trim(); O.run(function () { return call('POST', '/v1/affiliations', body).then(done(function () { O.clearDraft('affN'); O.toast('Request sent', true); })); }, 'affClaim'); };
  O.DO.affShow = function (el) { var id = el.getAttribute('data-id'), on = el.checked; O.act(function () { return call('PUT', '/v1/affiliations/' + id + '/visibility', { visible: on }).then(done()); }, on ? 'Shown' : 'Hidden', [], 'aff:' + id); };
  O.DO.affWithdraw = function (el) { var id = el.getAttribute('data-id'); O.sure('Remove this affiliation?', 'Remove affiliation', function () { post('/v1/affiliations/' + id + '/withdraw', {}, 'aff:' + id, 'Removed'); }); };

  S.community = function (t) {
    var g = t.community;
    return '<div class="card"><div class="row"><h2>Community confirmation</h2>' + pill(g.signalActive ? 'Signal present' : 'No signal yet', g.signalActive ? 'ok' : 'mute') + '</div>' +
      '<p class="sub">You have ' + g.mutuallyConfirmed + ' active mutually confirmed connection' + (g.mutuallyConfirmed === 1 ? '' : 's') + '. Only you see this number here.</p>' +
      '<p class="meta">The signal needs at least one of them to have a confirmed email and an account at least ' + g.minCounterpartAgeDays + ' days old. Pending, expired, removed and blocked connections never count. This is a relationship signal, not proof of identity, and it cannot rule out someone controlling several accounts.</p><p class="meta">Date: not recorded. This signal is worked out from your current connections each time it is shown, so it has no verification date or expiry of its own. It disappears if the connections behind it end.</p>' +
      '<label class="switch"><input type="checkbox" data-do="priv" data-k="showTrustCount"' + (g.shownToOthers ? ' checked' : '') + '> <span><strong>Let others see that I have mutually confirmed connections</strong><br><span class="meta">When the signal above is present, a viewer sees “Has mutually confirmed connections”. Never names, never a number. It describes your connections, not who you are.</span></span></label></div>';
  };

  S.history = function () {
    return O.loaded('History', [['trusthistory', '/v1/trust/history', 'history']], function (list) {
      if (!list.length) return '<div class="card"><p class="empty">Nothing has happened to your verifications yet.</p></div>';
      return '<div class="card"><h2>Verification history</h2><ul class="evidence">' + list.map(function (h) {
        return '<li><strong>' + esc(h.dimension) + ': ' + esc(words(h.event)) + ' → ' + esc(words(h.to)) + '</strong><span class="meta">' + esc(O.when(h.at)) + ' · ' + (h.byYou ? 'by you' : 'by a reviewer or the system') + (h.reasonCode ? ' · ' + esc(REASON[h.reasonCode] || words(h.reasonCode)) : '') + '</span></li>';
      }).join('') + '</ul></div>';
    });
  };

  // ------------------------------------------------------------------ reporting
  /** `target` is a username string, {connectionId, name}, or null (type a username). */
  function reportForm(target) {
    var byConnection = target && typeof target === 'object';
    var reasons = '<optgroup label="Impersonation">' + opts(Object.keys(IMPERSONATION), IMPERSONATION) + '</optgroup>' + (byConnection ? '<optgroup label="Other problems">' + opts(Object.keys(GENERAL), GENERAL) + '</optgroup>' : '');
    var reason = state.draft.rpR || 'impersonating_me';
    return '<form class="card" id="reportForm"' + (byConnection ? ' data-connection="' + esc(target.connectionId) + '"' : '') + '><h2>Report ' + (byConnection ? esc(target.name) : 'an account') + '</h2>' +
      (byConnection ? '' : '<label for="rpU">Their username</label><input id="rpU" maxlength="40" required autocomplete="off" autocapitalize="off" value="' + esc(typeof target === 'string' ? target : '') + '">') +
      '<label for="rpR">What is wrong?</label><select id="rpR">' + reasons.replace('value="' + esc(reason) + '"', 'value="' + esc(reason) + '" selected') + '</select>' +
      '<label for="rpD">Explanation (optional)</label><textarea id="rpD" rows="3" maxlength="1000"></textarea>' +
      (LINKABLE.indexOf(reason) >= 0 ? '<label for="rpE">Link that shows it (optional, https)</label><input id="rpE" maxlength="500" inputmode="url" placeholder="e.g. your own profile or the original photo">' : '') +
      '<label class="switch"><input type="checkbox" id="rpB"> <span>Also block this account (they are not told)</span></label>' + submit('Send report', 'report') +
      '<p class="meta">A person reviews every report. The reported account is not told who reported it.</p></form>';
  }
  O.FORMS.reportForm = function (form) {
    var connectionId = form.getAttribute('data-connection'), reason = val('rpR'), details = val('rpD').trim(), imp = !!IMPERSONATION[reason];
    var body = { subject: connectionId ? { connectionId: connectionId } : { username: O.cleanUsername(val('rpU')) }, reason: reason, alsoBlock: checked('rpB') };
    if (details) body.details = details;
    if (imp && val('rpE').trim()) body.evidenceUrl = val('rpE').trim();
    var sig = JSON.stringify(body), key = state.data.reportKey && state.data.reportKey.sig === sig ? state.data.reportKey.key : O.uuid();
    state.data.reportKey = { sig: sig, key: key };
    O.run(function () { return call('POST', imp ? '/v1/impersonation-reports' : '/v1/reports', body, { idem: key }).then(function (j) {
      O.clearDraft('rpU', 'rpD', 'rpE', 'rpR'); delete state.checks.rpB; state.data.reportKey = null; O.staleLike('myreports', 'blocks', 'conns');
      state.data.reportDone = j.report && j.report.duplicate ? 'You already have an open report about this account.' : 'Report received. You can follow it in Trust Center → Report.';
      O.toast(state.data.reportDone, true);
    }, function (e) { if (e && e.code === 'NOT_FOUND') O.toast('No account with that username can be found.'); else if (e && e.code === 'INVALID_INPUT') O.toast('Check the fields. A link must start with https://'); else throw e; }); }, 'report');
  };
  function confirmation() { return state.data.reportDone ? '<p class="notice" role="status">' + esc(state.data.reportDone) + '</p>' : ''; }
  O.views.report = function (target) { return O.subHeader('SAFETY', 'Report an account') + confirmation() + reportForm(target); };
  S.report = function () {
    return confirmation() + reportForm(null) + O.loaded('Your reports', [['myreports', '/v1/reports/mine', 'reports']], function (list) {
      if (!list.length) return '<div class="card"><h2>Your reports</h2><p class="empty">You have not reported anyone.</p></div>';
      var ST = { open: ['Waiting for review', ''], needs_info: ['Reviewer has a question', ''], reviewed: ['Reviewed', 'mute'], dismissed: ['Closed without action', 'mute'], actioned: ['Action taken', 'ok'] };
      return '<h2 class="sect">Your reports</h2>' + list.map(function (r) {
        var s = ST[r.status] || [r.status, 'mute'];
        return '<article class="card"><div class="row"><h3>' + esc(r.reportedName) + '</h3>' + pill(s[0], s[1]) + '</div><p class="meta">' + esc(IMPERSONATION[r.reason] || GENERAL[r.reason] || words(r.reason)) + ' · ' + esc(O.when(r.createdAt)) + '</p>' +
          (r.infoRequest ? '<div class="msg">' + esc(r.infoRequest) + '</div><form data-form="replyForm" id="reply-' + esc(r.id) + '" data-id="' + esc(r.id) + '"><label for="rr-' + esc(r.id) + '">Your answer</label><textarea id="rr-' + esc(r.id) + '" rows="2" maxlength="1000" required></textarea>' + submit('Send answer', 'reply:' + r.id, 'sec') + '</form>' : '') + '</article>';
      }).join('');
    });
  };
  O.FORMS.replyForm = function (form) { var id = form.getAttribute('data-id'); O.run(function () { return call('POST', '/v1/reports/' + id + '/reply', { text: val('rr-' + id).trim() }).then(function () { O.clearDraft('rr-' + id); O.staleLike('myreports'); O.toast('Answer sent', true); }); }, 'reply:' + id); };

  // ------------------------------------------------------------------ privacy
  var PRIVACY = [
    ['discoverable', 'Let people find me', 'On by default. People can find you by name or username, see you as a suggestion through shared connections, ask to connect, and search for a route to you. Turn it off to make your profile private.', '/v1/privacy'],
    ['findableByName', 'Let people find me by name', 'Your profile can appear in name searches. Needs “Let people find me”.'],
    ['acceptsIntroductions', 'Let people ask me for introductions', 'Account-wide. Off means nobody can route a request through you. When on, you can still turn it off for single connections, on that connection’s page.', '/v1/privacy'],
    ['allowOffnetRequests', 'Let connections ask me to invite someone', 'For people who are not on Olora yet. You can always decline or ignore.'],
    ['showContactVerified', 'Show that my email is confirmed', 'Never the address itself.'],
    ['showIdentityCheck', 'Show my identity check', 'Only the fact and date of a current check.'],
    ['showTrustCount', 'Let others see that I have mutually confirmed connections', 'Shown only while the community signal is present. Never names or a number. It does not prove identity.', '/v1/privacy'],
    ['showMutualConnections', 'Show people we both know', 'A viewer sees names only of connections you both already have, and only people who accept introductions.'],
    ['showAccountAge', 'Show how long I have been here', 'The month you joined and whether your username has been stable.'],
  ];
  var PGROUPS = [['Who can find me', ['discoverable']], ['How my connections can involve me', ['acceptsIntroductions', 'allowOffnetRequests']], ['What others can see about me', ['showContactVerified', 'showIdentityCheck', 'showTrustCount', 'showMutualConnections', 'showAccountAge']]];
  S.privacy = function (t) {
    function sw(p) { return '<label class="switch"><input type="checkbox" data-do="' + (p[3] ? 'priv' : 'trustPriv') + '" data-k="' + p[0] + '"' + (t.privacy[p[0]] ? ' checked' : '') + (busy('privacy') ? ' disabled' : '') + '> <span><strong>' + esc(p[1]) + '</strong><br><span class="meta">' + esc(p[2]) + '</span></span></label>'; }
    return PGROUPS.map(function (g, i) { return '<div class="card"><h2>' + esc(g[0]) + '</h2>' + (i === 0 ? '<p class="sub">Changes save instantly.</p>' : '') + PRIVACY.filter(function (p) { return g[1].indexOf(p[0]) >= 0; }).map(sw).join('') + '</div>'; }).join('') + '<div class="card"><h2>What is kept, and for how long</h2><ul class="plain"><li>One-time codes: removed within 7 days of expiry.</li><li>Dead invitation links: 90 days.</li><li>Names typed about people outside Olora: erased at once if they decline, otherwise 30 days after the request closes.</li><li>Closed reports: 1 year. Moderation decisions, verification history and security records: 2 years.</li></ul></div>';
  };
  O.views.privacy = function () {
    var p = state.profile;
    return O.subHeader('', 'Privacy & safety', 'Who can find you and what they see.') +
      '<div class="card"><h2>Right now</h2><p class="' + (p.discoverable ? '' : 'meta') + '">' + (p.discoverable ? 'People who know your username can look you up.' : 'Your profile is private. Nobody can look you up.') + '</p></div>' +
      withTrust(S.privacy) +
      '<div class="card list"><h2>Also</h2>' + button('Choose which affiliations are shown', 'go', { to: 'trust', arg: 'verification' }, 'rowlink') + button('Choose which communities are shown', 'go', { to: 'communities' }, 'rowlink') + button('Nearby and contacts: who can find me through them', 'go', { to: 'finding' }, 'rowlink') + button('Blocked people', 'go', { to: 'blocked' }, 'rowlink') + '</div>';
  };
  O.DO.trustPriv = function (el) { var b = {}; b[el.getAttribute('data-k')] = el.checked; O.act(function () { return call('PUT', '/v1/trust/privacy', b).then(done()); }, 'Saved', [], 'privacy'); };

  // ------------------------------------------------------------------ decisions about my account
  S.decisions = function () {
    return O.loaded('Decisions', [['trustmod', '/v1/moderation/me', 'moderation']], function (m) {
      var active = m.restrictions.length ? '<div class="notice" role="alert"><strong>In force now:</strong><br>' + m.restrictions.map(function (r) { return esc(ACTION[r.kind] || words(r.kind)) + (r.endsAt ? ' until ' + esc(O.when(r.endsAt)) : ''); }).join('<br>') + '</div>' : '';
      if (!m.decisions.length && !m.identityAppeals.length) return active + '<div class="card"><p class="empty">No moderation decisions about your account.</p></div>';
      return active + m.decisions.map(function (d) {
        return '<article class="card"><h3>' + esc(ACTION[d.action] || words(d.action)) + '</h3><p class="meta">' + esc(O.when(d.at)) + '</p><div class="msg">' + esc(d.reason) + '</div>' +
          (d.appeal ? '<p class="meta">Appeal: ' + esc(d.appeal.status) + (d.appeal.note ? ' — ' + esc(d.appeal.note) : '') + '</p>' :
            '<form data-form="appealForm" id="appeal-' + esc(d.actionId) + '" data-id="' + esc(d.actionId) + '"><label for="ap-' + esc(d.actionId) + '">Appeal</label><textarea id="ap-' + esc(d.actionId) + '" rows="3" minlength="10" maxlength="1000" required placeholder="Why should this be changed?"></textarea>' + submit('Send appeal', 'appeal:' + d.actionId, 'sec') + '<p class="meta">Someone other than the person who decided will look at it.</p></form>') + '</article>';
      }).join('') + (m.identityAppeals.length ? '<div class="card"><h3>Identity check appeals</h3>' + m.identityAppeals.map(function (a) { return '<p class="meta">' + esc(O.when(a.at)) + ': ' + esc(a.status) + (a.note ? ' — ' + esc(a.note) : '') + '</p>'; }).join('') + '</div>' : '');
    });
  };
  O.FORMS.appealForm = function (form) { var id = form.getAttribute('data-id'); O.run(function () { return call('POST', '/v1/appeals', { actionId: id, reason: val('ap-' + id).trim() }).then(function () { O.clearDraft('ap-' + id); O.staleLike('trustmod', 'mine'); O.toast('Appeal sent', true); }); }, 'appeal:' + id); };


  // ================================================================ Education and university verification (docs/UNIVERSITY_CONNECT.md)
  var EDULEVEL = { self_declared: 'mute', portal_evidence_submitted: '', document_review_pending: '', document_reviewed: 'ok', institution_confirmed: 'ok', rejected: 'bad', expired: 'mute', revoked: 'bad' };
  var EVTYPE = { student_status_certificate: 'Student-status certificate', education_certificate: 'Education certificate', digital_certificate: 'Digital certificate', qr_student_document: 'Student document with a QR code', signed_pdf: 'Signed PDF from the university', other_approved: 'Other university-issued document' };
  var AFFTYPE = { current: 'Current student', former: 'Former student', graduate: 'Graduate', other: 'Other affiliation' };
  var REJ = { not_legible: 'The document could not be read.', not_official: 'The document did not look official.', name_mismatch: 'The name did not match your profile.', institution_mismatch: 'The institution did not match.', expired_document: 'The document was out of date.', appears_altered: 'The document appeared altered.', more_evidence_needed: 'More evidence is needed. You can submit a different document.', unsupported_document: 'This kind of document is not accepted.', other: 'See the reviewer’s decision.' };
  var NOTICE = 'OLOra does not collect your MyEDU password or access your private student account. You authenticate directly with your university and provide only the evidence needed to verify your affiliation.';
  var VIS = [['institution', 'Institution'], ['faculty', 'Faculty'], ['programme', 'Programme'], ['status', 'Student, former student or graduate'], ['years', 'Years'], ['badge', 'The verification label']];
  function eduRecord(e) {
    var sess = state.data.uniSession && state.data.uniSession.recordId === e.id ? state.data.uniSession : null;
    var title = esc(e.institution) + (e.faculty ? ' · ' + esc(e.faculty) : '') + (e.programme ? ' · ' + esc(e.programme) : '');
    var live = e.evidence.filter(function (x) { return x.canWithdraw; })[0], last = e.evidence[0];
    var canStart = ['self_declared', 'rejected', 'expired', 'revoked'].indexOf(e.level) >= 0 && !live;
    var evidenceLine = last ? '<p class="meta">' + esc(EVTYPE[last.type] || last.type) + ' · ' + esc(words(last.status)) + ' · sent ' + esc(O.when(last.submittedAt)) + (last.validUntil ? ' · valid until ' + esc(O.when(last.validUntil)) : '') + '</p>' + (last.status === 'rejected' ? '<p class="meta">' + esc(REJ[last.reasonCode] || 'Not accepted.') + '</p>' : '') : '';
    var label = e.level === 'document_reviewed' ? 'A person at OLOra looked at your document. This is not confirmation by the university.' : e.level === 'institution_confirmed' ? 'Your document was confirmed through proof issued or authenticated by the institution.' : e.level === 'self_declared' ? 'Only you have said this. It is not verified.' : e.level === 'expired' ? 'The verification ran out. It is no longer shown as verified.' : '';
    var vis = '<fieldset class="vis"><legend>Who may see it (only people you are connected to; search also respects these)</legend>' + VIS.map(function (v) { return '<label class="switch"><input type="checkbox" data-do="uniVis" data-id="' + esc(e.id) + '" data-k="' + v[0] + '"' + (e.visibility[v[0]] ? ' checked' : '') + '> <span>' + esc(v[1]) + '</span></label>'; }).join('') + '</fieldset>';
    var flow = '';
    if (sess) flow = '<div class="notice"><p><strong>Step 1.</strong> Open MyEDU and sign in there. ' + esc(NOTICE) + '</p><p>' + button('Open MyEDU in a new tab', 'uniPortal', { url: sess.portalUrl }, 'sec') + '</p><ol>' + (sess.steps || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ol>' + (sess.availability ? '<p class="meta">' + esc(sess.availability) + '</p>' : '') + (sess.disclaimer ? '<p class="meta">' + esc(sess.disclaimer) + '</p>' : '') + '<p class="meta">Coming back from MyEDU does not verify anything by itself. Only the document you upload is reviewed.</p></div>' +
      '<form id="uniUploadForm"><label for="uniFile">Step 2. The document (PDF, JPEG or PNG, up to 6 MB)</label><input id="uniFile" type="file" accept="application/pdf,image/jpeg,image/png" required><label for="uniType">What it is</label><select id="uniType">' + opts(Object.keys(EVTYPE), EVTYPE) + '</select><label for="uniName">Your name exactly as printed on it</label><input id="uniName" maxlength="120" autocomplete="off"><p class="meta">Screenshots of the portal cannot be checked and will only ever be reviewed by a person. Do not include ID numbers you do not need to.</p>' + submit('Send for review', 'uniUpload') + ' ' + button('Cancel', 'uniCancel', {}, 'sec') + '</form>';
    return '<article class="card"><div class="row"><h3>' + title + '</h3>' + pill(e.label, EDULEVEL[e.level] || '') + '</div><p class="sub">' + esc(AFFTYPE[e.affiliationType] || e.affiliationType) + (e.startYear ? ' · from ' + e.startYear : '') + (e.completionYear ? ' · to ' + e.completionYear : '') + '</p>' + (label ? '<p class="meta">' + esc(label) + '</p>' : '') + (e.expiresAt && (e.level === 'document_reviewed' || e.level === 'institution_confirmed') ? '<p class="meta">Needs rechecking after ' + esc(O.when(e.expiresAt)) + '.</p>' : '') + evidenceLine + flow +
      (canStart && !sess && state.data.uniEnabled ? button('Verify through MyEDU', 'uniStart', { id: e.id }, '', 'uniStart:' + e.id) : '') + (canStart && !state.data.uniEnabled ? '<p class="meta">Document upload is not switched on for this server.</p>' : '') +
      (live ? button('Withdraw my document', 'uniWithdraw', { id: live.id }, 'sec', 'uniW:' + live.id) : '') +
      (last && last.canAppeal ? '<form data-form="uniAppealForm" id="uniAppeal-' + esc(last.id) + '" data-id="' + esc(last.id) + '"><label for="uap-' + esc(last.id) + '">Appeal this decision</label><textarea id="uap-' + esc(last.id) + '" rows="3" minlength="10" maxlength="600" required></textarea>' + submit('Send appeal', 'uniAp:' + last.id, 'sec') + '<p class="meta">A different reviewer will look at it. The first decision stays on record.</p></form>' : '') +
      (last && last.appealOpen ? '<p class="meta">Your appeal is waiting for a reviewer.</p>' : '') + vis + button('Delete this record and its document', 'uniDelete', { id: e.id }, 'sec', 'uniD:' + e.id) + '</article>';
  }
  S.education = function () {
    return O.loaded('Education', [['uni', '/v1/university/me', 'university']], function (u) {
      state.data.uniEnabled = u.evidenceEnabled;
      var recs = u.education.map(eduRecord).join('') || '<div class="card"><p class="empty">No education added yet.</p></div>';
      var add = O.loaded('Universities', [['uniInst', '/v1/university/institutions', 'institutions']], function (list) {
        if (!list.length) return '<div class="card"><p class="empty">No universities are listed on this server yet.</p></div>';
        var cur = list.filter(function (i) { return i.id === state.draft.uniI; })[0] || list[0];
        var st = O.loaded('Departments', [['uniS:' + cur.id, '/v1/university/institutions/' + cur.id + '/structure', 'structure']], function (s) {
          return '<label for="uniF">Faculty (optional)</label><select id="uniF"><option value="">Not stated</option>' + s.faculties.map(function (f) { return '<option value="' + esc(f.id) + '">' + esc(f.name) + '</option>'; }).join('') + '</select>' +
            '<label for="uniP">Programme (optional)</label><select id="uniP"><option value="">Not stated</option>' + s.programmes.filter(function (f) { return !state.draft.uniF || !f.faculty_id || f.faculty_id === state.draft.uniF; }).map(function (f) { return '<option value="' + esc(f.id) + '">' + esc(f.name) + '</option>'; }).join('') + '</select>';
        });
        return '<form class="card" id="uniAddForm"><h2>Add education</h2><p class="meta">Adding it only lists it. It stays self-declared until a document is reviewed, and nobody sees it until you choose.</p><label for="uniI">University</label><select id="uniI">' + list.map(function (i) { return '<option value="' + esc(i.id) + '"' + (i.id === cur.id ? ' selected' : '') + '>' + esc(i.name) + (i.nameLocal ? ' · ' + esc(i.nameLocal) : '') + '</option>'; }).join('') + '</select>' + st +
          '<label for="uniT">Your connection</label><select id="uniT">' + opts(Object.keys(AFFTYPE), AFFTYPE) + '</select><label for="uniY">Start year (optional)</label><input id="uniY" inputmode="numeric" pattern="[0-9]{4}" maxlength="4"><label for="uniE">End or expected end year (optional)</label><input id="uniE" inputmode="numeric" pattern="[0-9]{4}" maxlength="4">' + submit('Add', 'uniAdd') + '</form>';
      });
      var occ = u.occupation.map(function (o) { return '<article class="card"><div class="row"><h3>' + esc(o.jobTitle || o.profession) + '</h3>' + pill('Self-declared', 'mute') + '</div><p class="meta">' + esc(words(o.employmentStatus)) + (o.employer ? ' · ' + esc(o.employer) : '') + '. Never verified automatically; studying is not a profession.</p>' + button('Remove', 'uniOccDelete', { id: o.id }, 'sec', 'uniO:' + o.id) + '</article>'; }).join('');
      var occAdd = '<form class="card" id="uniOccForm"><h2>Add occupation</h2><p class="meta">Separate from education. Hidden unless you show it, and your employer is hidden unless you show that too.</p><label for="occT">Job title or profession</label><input id="occT" maxlength="120" required><label for="occS">Status</label><select id="occS">' + opts(['employed', 'self_employed', 'seeking', 'retired', 'other'], { employed: 'Employed', self_employed: 'Self-employed', seeking: 'Looking for work', retired: 'Retired', other: 'Other' }) + '</select><label for="occE">Employer (optional)</label><input id="occE" maxlength="120"><label class="switch"><input type="checkbox" id="occV"> <span>Show my occupation to people I am connected to</span></label>' + submit('Add', 'uniOcc') + '</form>';
      return '<div class="notice"><strong>Your MyEDU login stays with MyEDU.</strong> ' + esc(NOTICE) + '</div><p class="sub">Education and occupation are separate. Nothing here is a score.</p>' + recs + add + '<h2 class="sect">Occupation</h2>' + (occ || '') + occAdd;
    });
  };
  O.changeHooks.push(function (e) {
    if (e.id === 'uniI') { state.draft.uniI = e.value; delete state.draft.uniF; delete state.draft.uniP; O.render(); } // a different university has different faculties
    else if (e.id === 'uniF') { state.draft.uniF = e.value; delete state.draft.uniP; O.render(); } // only that faculty's programmes are offered, so an impossible pair cannot be sent
  });
  function staleUni() { O.staleLike('uni', 'trust', 'onboarding'); }
  O.FORMS.uniAddForm = function () { var b = { institutionId: val('uniI'), affiliationType: val('uniT') }; if (val('uniF')) b.facultyId = val('uniF'); if (val('uniP')) b.programmeId = val('uniP'); if (/^[0-9]{4}$/.test(val('uniY'))) b.startYear = Number(val('uniY'));
    if (/^[0-9]{4}$/.test(val('uniE'))) { b.completionYear = Number(val('uniE')); if (b.startYear && b.completionYear < b.startYear) { O.toast('The end year is before the start year.'); return; } }
    O.run(function () { return call('POST', '/v1/university/education', b).then(function () { O.clearDraft('uniF', 'uniP', 'uniY', 'uniE'); staleUni(); O.toast('Added. It is self-declared until you verify it.', true); }); }, 'uniAdd'); };
  O.FORMS.uniOccForm = function () { var b = { jobTitle: val('occT').trim(), employmentStatus: val('occS'), showOccupation: checked('occV') }; if (val('occE').trim()) b.employer = val('occE').trim();
    O.run(function () { return call('POST', '/v1/university/occupation', b).then(function () { O.clearDraft('occT', 'occE'); staleUni(); O.toast('Added', true); }); }, 'uniOcc'); };
  O.DO.uniVis = function (el) { var b = {}; b['show' + el.getAttribute('data-k').charAt(0).toUpperCase() + el.getAttribute('data-k').slice(1)] = el.checked; var id = el.getAttribute('data-id'); O.act(function () { return call('PUT', '/v1/university/education/' + id + '/visibility', b).then(staleUni); }, el.checked ? 'Shown' : 'Hidden', [], 'uniV:' + id); };
  O.DO.uniStart = function (el) { var id = el.getAttribute('data-id'); O.act(function () { return call('POST', '/v1/university/sessions', { educationId: id, providerId: 'myedu_oshsu' }).then(function (j) { state.data.uniSession = Object.assign({ recordId: id }, j.session); }); }, '', [], 'uniStart:' + id); };
  O.DO.uniPortal = function (el) { var url = el.getAttribute('data-url'); if (/^https:\/\/myedu2\.oshsu\.kg\//.test(url)) window.open(url, '_blank', 'noopener,noreferrer'); };
  O.DO.uniCancel = function () { var s = state.data.uniSession; state.data.uniSession = null; if (s) call('POST', '/v1/university/sessions/' + s.sessionId + '/cancel', {}).catch(function () {}); O.render(); };
  O.FORMS.uniUploadForm = function () {
    var s = state.data.uniSession, f = document.getElementById('uniFile') && document.getElementById('uniFile').files[0]; if (!s || !f) return;
    if (f.size > 6 * 1024 * 1024) { O.toast('That file is over 6 MB.'); return; }
    var rd = new FileReader();
    rd.onload = function () {
      var b = { sessionId: s.sessionId, challenge: s.challenge, evidenceType: val('uniType'), contentBase64: String(rd.result).split(',')[1] }; if (val('uniName').trim()) b.nameOnDocument = val('uniName').trim();
      O.run(function () { return call('POST', '/v1/university/evidence', b).then(function () { state.data.uniSession = null; O.clearDraft('uniName'); staleUni(); O.toast('Sent. A reviewer will look at it.', true); }); }, 'uniUpload');
    };
    rd.readAsDataURL(f);
  };
  O.DO.uniWithdraw = function (el) { var id = el.getAttribute('data-id'); O.sure('Withdraw this document? It will be deleted.', 'Withdraw', function () { O.act(function () { return call('POST', '/v1/university/evidence/' + id + '/withdraw', {}).then(staleUni); }, 'Withdrawn', [], 'uniW:' + id); }); };
  O.DO.uniDelete = function (el) { var id = el.getAttribute('data-id'); O.sure('Delete this education record and any document you sent?', 'Delete', function () { O.act(function () { return call('DELETE', '/v1/university/education/' + id).then(staleUni); }, 'Deleted', [], 'uniD:' + id); }); };
  O.DO.uniOccDelete = function (el) { var id = el.getAttribute('data-id'); O.act(function () { return call('DELETE', '/v1/university/occupation/' + id).then(staleUni); }, 'Removed', [], 'uniO:' + id); };
  O.FORMS.uniAppealForm = function (form) { var id = form.getAttribute('data-id'); O.run(function () { return call('POST', '/v1/university/evidence/' + id + '/appeal', { note: val('uap-' + id).trim() }).then(function () { O.clearDraft('uap-' + id); staleUni(); O.toast('Appeal sent', true); }); }, 'uniAp:' + id); };

  // ================================================================ screen + Profile entry
  S.verification = function (t) {
    var i = t.identity, idCard = i.available || i.status !== 'none' ? S.identity(t) : ''; // an identity check that this server cannot run is not shown at all
    return restrictionNotice(t) + S.contact(t) + idCard + S.affiliation(t) + S.community(t);
  };
  S.people = function (t) { return S.community(t); };
  O.views.trust = function (section) {
    section = ALIAS[section] || section; if (!S[section] || section === 'overview') section = 'verification';
    var nav = '<nav class="chips" aria-label="Identity and trust sections">' + SECTIONS.map(function (x) { return '<button type="button" class="chip' + (x[0] === section ? ' on' : '') + '"' + (x[0] === section ? ' aria-current="page"' : '') + ' data-do="trustSection" data-k="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</nav>';
    var body = section === 'help' ? S.help() : section === 'education' ? S.education() : withTrust(S[section]);
    return O.subHeader('', 'Verification', 'What has been confirmed about you.') + nav + body;
  };
  S.help = function () {
    return '<h2 class="sect">Report a problem</h2><p class="meta">Impersonation, a misleading affiliation or a fake account.</p>' + S.report() + '<h2 class="sect">Restrictions and appeals</h2>' + S.decisions() + '<h2 class="sect">History</h2>' + S.history();
  };
  // Switching section replaces the screen, so "Back" returns to where the Trust Center was opened from.
  O.DO.trustSection = function (el) { var k = el.getAttribute('data-k'); state.data.reportDone = null; if (state.sub) { state.sub.arg = k; if (k === 'help') O.staleLike('trusthistory', 'trustmod', 'myreports'); O.render(); } };
  O.addHub('profile', function () {
    var t = O.res('trust', '/v1/trust', 'trust');
    var ah = t ? t.access : O.accessHint(), staff = ah && (ah.staffRoles.length || ah.institutionAdmin);
    return (t ? restrictionNotice(t) : '') +
      (staff ? '<div class="card list"><h2>Staff and administrator tools</h2>' + button('Open tools', 'go', { to: 'staff' }, 'rowlink') + '</div>' : '');
  });
}(window.Olora));
