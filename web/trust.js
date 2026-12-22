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
  var SECTIONS = [['verification', 'Verification'], ['help', 'Help']];
  var ALIAS = { overview: 'verification', contact: 'verification', identity: 'verification', affiliation: 'verification', education: 'verification', community: 'verification', people: 'verification', privacy: 'verification', safety: 'help', history: 'help', report: 'help', decisions: 'help' }; // old section names still open the right one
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
    var c = t.contact, i = t.identity, g = t.community;
    function card(k, title, status, cls, text) { return '<button type="button" class="rowlink stack" data-do="go" data-to="trust" data-arg="' + k + '"><span><strong>' + title + '</strong><small>' + esc(text) + '</small>' + pill(status, cls) + '</span></button>'; }
    return restrictionNotice(t) + '<div class="card list">' +
      card('contact', 'Contact', c.verified ? 'Email confirmed' : 'Not confirmed', c.verified ? 'ok' : 'mute', 'Shows you control your email address. It says nothing about who you are.') +
      card('identity', 'Identity', (IDENTITY[i.status] || [i.status])[0], (IDENTITY[i.status] || [])[1], i.available ? 'Optional. A person checks a document live against you and your name.' : 'Not available on this server yet: no identity provider or review process is configured.') +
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
    ['discoverable', 'Appear in search and suggestions', 'On by default. People can find you by name or username, see you as a suggestion through shared connections, ask to connect, and search for a route to you. Turn it off to make your profile private.', '/v1/privacy'],
    ['acceptsIntroductions', 'Allow introductions through me', 'On by default. Each connection can still say no for itself. Turn this off to pause every introduction through you.', '/v1/privacy'],
    ['allowOffnetRequests', 'Let connections ask me to invite someone', 'For people who are not on Olora yet. You can always decline or ignore.'],
    ['showContactVerified', 'Show that my email is confirmed', 'Never the address itself.'],
    ['showIdentityCheck', 'Show my identity check', 'Only the fact and date of a current check.'],
    ['showTrustCount', 'Let others see that I have mutually confirmed connections', 'Shown only while the community signal is present. Never names or a number. It does not prove identity.', '/v1/privacy'],
    ['showMutualConnections', 'Show people we both know', 'A viewer sees names only of connections you both already have, and only people who accept introductions.'],
    ['showAccountAge', 'Show how long I have been here', 'The month you joined and whether your username has been stable.'],
  ];
  var PGROUPS = [['Who can find me', ['discoverable']], ['How my connections can involve me', ['acceptsIntroductions']], ['What others can see about me', ['showIdentityCheck', 'showTrustCount', 'showMutualConnections', 'showAccountAge']]];
  S.privacy = function (t) {
    function sw(p) { return '<label class="switch"><input type="checkbox" data-do="' + (p[3] ? 'priv' : 'trustPriv') + '" data-k="' + p[0] + '"' + (t.privacy[p[0]] ? ' checked' : '') + (busy('privacy') ? ' disabled' : '') + '> <span><strong>' + esc(p[1]) + '</strong><br><span class="meta">' + esc(p[2]) + '</span></span></label>'; }
    return PGROUPS.map(function (g, i) { return '<div class="card"><h2>' + esc(g[0]) + '</h2>' + (i === 0 ? '<p class="sub">Changes save instantly.</p>' : '') + PRIVACY.filter(function (p) { return g[1].indexOf(p[0]) >= 0; }).map(sw).join('') + '</div>'; }).join('');
  };
  O.views.privacy = function () {
    var p = state.profile;
    return O.subHeader('', 'Privacy & safety', 'Who can find you and what they see.') +
      '<div class="card"><h2>Right now</h2><p class="' + (p.discoverable ? '' : 'meta') + '">' + (p.discoverable ? 'People who know your username can look you up.' : 'Your profile is private. Nobody can look you up.') + '</p></div>' +
      withTrust(S.privacy) +
      '';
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


  // ================================================================ screen + Profile entry
  // Verification as one guided path: red or green badges (icon only) for what is done, and only the NEXT thing left to do is shown, one step at a time.
  var BADGE = {
    username: '<path d="M16 8a4 4 0 1 0-1.2 2.9V13a1.5 1.5 0 0 0 3 0v-1a6 6 0 1 0-2.3 4.7M12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/>',
    email: '<path d="M4 6h16v12H4zM4 7l8 6 8-6"/>',
    mobile: '<path d="M8 3h8v18H8zM11 18h2"/>'
  };
  function badge(k, label, ok) {
    return '<span class="vbadge ' + (ok ? 'ok' : 'bad') + '" role="img" aria-label="' + esc(label + ': ' + (ok ? 'verified' : 'not verified')) + '" title="' + esc(label + (ok ? ' verified' : ' not verified')) + '"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + BADGE[k] + '</svg></span>';
  }

  // ---- the one list of claims, built by the server (GET /v1/trust -> claims). Exact status, method, issuer, dates, visibility, and what it does NOT prove. Never a score.
  var CST = { verified: ['Verified', 'ok'], pending: ['Pending', 'info'], not_verified: ['Not verified', 'mute'], expired: ['Expired', 'bad'], revoked: ['Revoked', 'bad'], rejected: ['Rejected', 'bad'], unavailable: ['Unavailable', 'mute'] };
  var CVIS = { shown: 'Shown to people you are connected to', hidden: 'Hidden from others', never_public: 'Never shown to others' };
  function dd(x) { try { return new Date(x).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { return ''; } }
  function claimRow(c) {
    var st = CST[c.status] || CST.not_verified, meta = [];
    if (c.method) meta.push(c.method); if (c.issuer) meta.push(c.issuer);
    if (c.verifiedAt) meta.push('Verified ' + dd(c.verifiedAt)); if (c.expiresAt) meta.push((c.status === 'expired' ? 'Expired ' : 'Expires ') + dd(c.expiresAt));
    return '<li class="claim"><div class="row"><strong>' + esc(c.title) + '</strong>' + pill(st[0], st[1]) + '</div><p class="meta">' + esc(c.label) + '</p>' + (meta.length ? '<p class="meta">' + esc(meta.join(' · ')) + '</p>' : '') +
      '<p class="meta">' + esc(CVIS[c.visibility] || '') + '</p><details><summary>What this does not prove</summary><p class="meta">' + esc(c.scope) + '</p></details></li>';
  }
  S.claims = function (t) {
    var cl = t.claims || []; if (!cl.length) return '';
    var shown = cl.filter(function (c) { return c.status === 'verified' && c.visibility === 'shown' && c.type !== 'community'; });
    var sm = t.summary || { verified: 0, pending: 0 };
    return '<div class="card"><h2>Your verifications</h2><p class="meta" role="status">' + sm.verified + ' verified' + (sm.pending ? ', ' + sm.pending + ' pending' : '') + '</p><ul class="claims">' + cl.map(claimRow).join('') + '</ul>' +
      '<details class="more"><summary>What others can see</summary>' + (shown.length ? '<ul class="claims">' + shown.map(function (c) { return '<li>' + esc(c.label) + '</li>'; }).join('') + '</ul>' : '<p class="meta">Nothing yet. You choose what to show in Privacy.</p>') + '</details></div>';
  };
  var moreOpen = false; // the folded section stays as the person left it when the screen redraws
  document.addEventListener('click', function (e) { var sm = e.target && e.target.closest && e.target.closest('#moreVerify > summary'); if (sm) moreOpen = !sm.parentNode.open; }, true); // read before the browser flips it, so a quick redraw cannot lose it
  S.verification = function (t) {
    var prof = state.profile || {}, ph = O.res('phone', '/v1/contact/phone', 'contact');
    var steps = [
      { k: 'username', label: 'Username', ok: !!prof.username, body: '<div class="card"><p class="meta">Choose a username.</p>' + button('Edit profile', 'go', { to: 'editProfile' }, 'sec') + '</div>' },
      { k: 'email', label: 'Email', ok: !!t.contact.verified, body: S.contact(t) || '<div class="card"><p class="meta">Email confirmation is not available on this server yet.</p></div>' },
      { k: 'mobile', label: 'Mobile number', ok: !!(ph && ph.verified), body: O.phoneBlock(true) },
    ];
    var next = steps.filter(function (x) { return !x.ok; })[0], done = steps.filter(function (x) { return x.ok; }).length;
    var head = '<div class="card"><div class="vbadges">' + steps.map(function (x) { return badge(x.k, x.label, x.ok); }).join('') + '</div><p class="meta" role="status">' + (next ? done + ' of ' + steps.length + ' done. Next: ' + esc(next.label) + '.' : 'Everything is verified.') + '</p></div>';
    var i = t.identity, idCard = i.available || i.status !== 'none' ? S.identity(t) : ''; // an identity check that this server cannot run is not shown at all
    return restrictionNotice(t) + head + (next ? next.body : '') + (O.idvCard ? O.idvCard() : '') + idCard + S.claims(t) + '<details class="more card" id="moreVerify"' + (moreOpen ? ' open' : '') + '><summary>More ways to verify</summary>' + S.community(t) + '</details>';
  };
  S.people = function (t) { return S.community(t); };
  O.views.trust = function (section) {
    section = ALIAS[section] || section; if (!S[section] || section === 'overview') section = 'verification';
    var nav = '<nav class="chips" aria-label="Identity and trust sections">' + SECTIONS.map(function (x) { return '<button type="button" class="chip' + (x[0] === section ? ' on' : '') + '"' + (x[0] === section ? ' aria-current="page"' : '') + ' data-do="trustSection" data-k="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</nav>';
    var body = section === 'help' ? S.help() : withTrust(S[section]);
    return O.subHeader('', 'Verification') + nav + body;
  };
  S.help = function () {
    return '<h2 class="sect">Report a problem</h2><p class="meta">Impersonation or a fake account.</p>' + S.report() + '<h2 class="sect">Restrictions and appeals</h2>' + S.decisions() + '<h2 class="sect">History</h2>' + S.history();
  };
  // Switching section replaces the screen, so "Back" returns to where the Trust Center was opened from.
  O.DO.trustSection = function (el) { var k = el.getAttribute('data-k'); state.data.reportDone = null; if (state.sub) { state.sub.arg = k; if (k === 'help') O.staleLike('trusthistory', 'trustmod', 'myreports'); O.render(); } };
  O.addHub('profile', function () {
    var t = O.res('trust', '/v1/trust', 'trust');
        return (t ? restrictionNotice(t) : '');
  });
}(window.Olora));
