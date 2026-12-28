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
  var ALIAS = { live: 'verification', photo: 'verification', age: 'verification', overview: 'verification', contact: 'verification', identity: 'verification', affiliation: 'verification', education: 'verification', community: 'verification', people: 'verification', privacy: 'verification', safety: 'help', history: 'help', report: 'help', decisions: 'help' }; // old section names still open the right one
  var REASON = { document_not_acceptable: 'The document could not be accepted.', person_mismatch: 'The person did not match the document.', name_mismatch: 'The name on the document did not match your profile name.', document_already_used: 'This document already confirms another Olora account.', could_not_complete_check: 'The check could not be completed.',
    suspected_fraud: 'The reviewer suspected fraud.', send_pictures: 'The reviewer asks for pictures of your document and of your face, taken in Olora. No meeting is needed.', schedule_live_check: 'The reviewer needs to arrange a live check with you.', name_clarification: 'The reviewer needs you to clarify your name.', new_evidence: 'New information came to light.', issued_in_error: 'It was issued in error.',
    impersonation_confirmed: 'An impersonation report was confirmed.', name_changed: 'Your display name changed, so the earlier check no longer applies.', not_confirmed: 'It could not be confirmed.', insufficient_information: 'There was not enough information.', no_longer_affiliated: 'The affiliation has ended.', other: 'See the reviewer’s decision.' };
  var AFF = { pending: ['Waiting', ''], verified: ['Confirmed', 'ok'], rejected: ['Not approved', 'bad'], revoked: ['Revoked', 'bad'], expired: ['Expired', 'mute'], withdrawn: ['Withdrawn', 'mute'] };
  var METHOD = { institution_email: 'Institution email', institution_invite: 'Code from the institution’s administrator', admin_confirmation: 'Ask the institution’s administrator', manual_review: 'Ask Olora staff to review' };
  var RELATION = { student: 'Student', staff: 'Staff', alumni: 'Alumni', employee: 'Employee', member: 'Member' };
  var IMPERSONATION = { impersonating_me: 'Someone is pretending to be me', fake_identity: 'This identity is fake', duplicate_profile: 'This is a duplicate profile', misleading_affiliation: 'The affiliation is misleading', stolen_photo: 'The photo is stolen', deception: 'The account is deceiving people' };
  var GENERAL = { spam: 'Spam', harassment: 'Harassment', unsafe: 'I feel unsafe', other: 'Something else' };
  var LINKABLE = ['impersonating_me', 'duplicate_profile', 'stolen_photo'];
  var ACTION = { restrict_profile: 'Profile hidden from others', suspend_temporary: 'Account suspended temporarily', suspend_introductions: 'Introductions and invitations suspended', suspend_permanent: 'Account suspended permanently', remove_affiliation: 'Affiliation removed', revoke_identity: 'Identity check revoked' };

  function withTrust(body) { return O.loaded('Trust Center', [['trust', '/v1/trust', 'trust']], body); }
  function done(extra) { return function (j) { O.staleLike('trust'); if (extra) extra(j); }; }
  function post(url, body, key, msg, after) { O.act(function () { return call('POST', url, body || {}).then(done(after)); }, msg, [], key); }

  // ================================================================ sections
  var S = Object.create(null);
  function restrictionNotice(t) { if (t.access.restricted.indexOf('age_hold') >= 0) return ''; return t.access.restricted.length ? '<div class="notice" role="alert"><strong>Your account has a restriction.</strong> ' + button('See the decision and appeal', 'go', { to: 'trust', arg: 'decisions' }, 'sec') + '</div>' : ''; }

  S.contact = function (t) {
    var c = t.contact, p = c.pendingCode, body;
    if (!c.verified && !c.deliveryAvailable) return ''; // a check this server cannot send is not shown; an existing confirmation always is
    if (c.verified) body = '<p class="sub">Confirmed ' + esc(O.when(c.verifiedAt)) + (c.method === 'oauth_provider' ? ' through your sign-in provider.' : ' with a one-time code.') + '</p>';
    else if (!c.deliveryAvailable) body = '<p class="empty">This server has no email provider configured, so a code cannot be sent. Nothing is marked as confirmed without one.</p>';
    else body = button(p ? 'Send a new code' : 'Email me a code', 'sendCode', {}, p ? 'sec' : '', 'sendCode') +
      (p ? '<p class="meta" role="status">A code was sent. It expires at ' + esc(new Date(p.expiresAt).toLocaleTimeString()) + '. A new one can be requested after ' + esc(new Date(p.resendAfter).toLocaleTimeString()) + '.</p>' +
        '<form id="otpForm"><label for="otp">6-digit code</label><input id="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>' + submit('Confirm email', 'otp') + '</form>' : '');
    return '<p class="meta">We send a 6-digit code to ' + esc(c.email) + '. It works on any device.</p>' + body;
  };
  O.DO.sendCode = function () { post('/v1/contact/code', {}, 'sendCode', 'Code sent'); };
  O.FORMS.otpForm = function () { O.run(function () { return call('POST', '/v1/contact/verify', { code: val('otp').trim() }).then(done(function () { O.clearDraft('otp'); O.toast('Email confirmed', true); })); }, 'otp'); };

  S.identity = function (t) {
    var i = t.identity, a = '';
    var about = i.status === 'none' || i.status === 'withdrawn' || i.status === 'expired' ? '<ol class="v-steps"><li>You ask. Someone from Olora arranges a short video call or meeting.</li><li>You show an identity document. They compare it with you and with your profile name.</li><li>You see the result here. No copy of the document is kept.</li></ol>' : '';
    if (!i.available) a = '<p class="empty">Identity checks are not available on this server yet. No provider or review process is configured, so nobody can be marked as checked here.</p>';
    else {
      if (i.canRequest) a = button(i.status === 'none' ? 'Request an identity check' : 'Request a new check', 'idRequest', {}, '', 'identity');
      if (i.status === 'requested' || i.status === 'in_review') a = '<p class="meta">A reviewer will contact you to arrange the check.</p>' + button('Withdraw my request', 'idWithdraw', {}, 'sec', 'identity');
      if (i.status === 'needs_info') a = button('I am ready: send back to the reviewer', 'idResubmit', {}, '', 'identity') + button('Withdraw my request', 'idWithdraw', {}, 'sec', 'identity');
      if (i.status === 'rejected' && !i.canRequest && !i.appealOpen) a += '<p class="meta">You can ask again 7 days after the decision.</p>';
    }
    var ck = O.state.data.checks; // the way with pictures ends in the same confirmation and closes this request
    if (/^(requested|in_review|needs_info)$/.test(i.status) && ck && ck.available && ck.available.document) a = (i.reasonCode === 'send_pictures' ? '' : '<p class="sub">' + (ck.age.status === 'verified' ? 'Your age is confirmed. Your name is not yet. ' : '') + 'Send pictures of your document and your face, and they are compared with your name. No meeting is needed.</p>') + button('Send the pictures', 'checkOpen', { k: 'identity' }) + (i.status === 'needs_info' && i.reasonCode !== 'send_pictures' ? button('I am ready: send back to the reviewer', 'idResubmit', {}, 'sec', 'identity') : '') + button('Withdraw my request', 'idWithdraw', {}, 'link', 'identity');
    if (i.appealOpen) a += '<p class="notice" role="status">Your appeal is waiting for a different reviewer.</p>';
    if (i.canAppeal && !i.appealOpen) a += '<form id="idAppealForm"><label for="ia">Appeal this decision</label><textarea id="ia" rows="3" minlength="10" maxlength="1000" required placeholder="Why should it be looked at again?"></textarea>' + submit('Send appeal', 'idAppeal', 'sec') + '</form>';
    return about + (i.reasonCode ? '<p class="sub">' + esc(REASON[i.reasonCode] || words(i.reasonCode)) + '</p>' : '') +
      (i.status === 'verified' ? '<p class="meta">It ends if you change your display name. It says nothing about your work, studies or connections.</p>' : '') + a;
  };
  Object.assign(O.DO, {
    idRequest: function () { post('/v1/identity/request', {}, 'identity', 'Request sent'); },
    idWithdraw: function () { post('/v1/identity/withdraw', {}, 'identity', 'Withdrawn'); },
    idResubmit: function () { post('/v1/identity/resubmit', {}, 'identity', 'Sent'); },
  });
  O.FORMS.idAppealForm = function () { O.run(function () { return call('POST', '/v1/appeals', { subject: 'identity_check', reason: val('ia').trim() }).then(done(function () { O.clearDraft('ia'); O.toast('Appeal sent', true); })); }, 'idAppeal'); };

  S.history = function () {
    return O.loaded('History', [['trusthistory', '/v1/trust/history', 'history']], function (list) {
      if (!list.length) return '<div class="card"><p class="empty">Nothing has happened to your verifications yet.</p></div>';
      return '<div class="card"><h2>Verification history</h2><ul class="evidence">' + list.map(function (h) {
        return '<li><strong>' + esc(h.dimension) + ': ' + esc(words(h.event)) + ' → ' + esc(words(h.to)) + '</strong><span class="meta">' + esc(O.when(h.at)) + ' · ' + (h.byYou ? 'by you' : 'by a reviewer or by software') + (h.reasonCode ? ' · ' + esc(REASON[h.reasonCode] || words(h.reasonCode)) : '') + '</span></li>';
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
      state.data.reportDone = j.report && j.report.duplicate ? 'You already have an open report about this account.' : 'Report received. You can follow it here.';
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
  // ---- Verification: one short list. Each line says what it is and where it stands; opening a line shows the one thing to do there. Only checks this server can really complete are listed.
  var vOpen = null; O.resetHooks.push(function () { vOpen = null; });
  O.DO.vRow = function (el) { var k = el.getAttribute('data-k'); vOpen = vOpen === k ? null : k; O.render(); };
  O.mailOn = function () { var t = O.res('trust', '/v1/trust', 'trust'); return !!(t && t.contact.deliveryAvailable); };
  var IST = { none: ['Not verified', 'mute'], withdrawn: ['Not verified', 'mute'], expired: ['Not verified', 'mute'], requested: ['Under review', ''], in_review: ['Under review', ''], needs_info: ['Action needed', 'warn'], verified: ['Verified', 'ok'], rejected: ['Unable to verify', 'bad'], revoked: ['Not verified', 'mute'] };
  function vRow(k, label, st, sub, body) {
    var open = vOpen === k && !!body, ok = st[1] === 'ok';
    var head = '<span><strong>' + esc(label) + '</strong>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' + pill(st[0], st[1]);
    return '<li class="v-row' + (ok ? ' ok' : '') + '" data-v="' + k + '">' + (body ? '<button type="button" class="v-head" data-do="vRow" data-k="' + k + '" aria-expanded="' + open + '">' + head + '</button>' : '<div class="v-head">' + head + '</div>') + (open ? '<div class="v-body">' + body + '</div>' : '') + '</li>';
  }
  // ------------------------------------------------------------------ photo, age and identity: four lines, one state and one action each
  O.CHECK_WHY = {
    no_face: 'Your face was not in the picture when you looked straight ahead. Hold the phone at eye level, about 40 cm away, with your whole face in the oval.', turned_too_far: 'You turned so far that the camera lost your face. Turn only a little, about as far as looking at someone beside you.', too_close: 'You came so close that your face no longer fitted. Your chin and forehead must stay in the oval.', picture_black: 'The camera picture was black. Close other apps that use the camera, wipe the lens, then try again.', several_faces: 'There was more than one face. Do this alone.', too_far: 'You were too far away. Hold the phone closer.', too_dark: 'It was too dark. Face a window or a lamp.', bad_light: 'The light was too strong or too flat. Try another place.', blurred: 'The pictures were blurred. Hold the phone still.',
    eyes_covered: 'Dark glasses hide your eyes. Clear glasses are fine.', mouth_covered: 'Your mouth and nose must be visible.', glasses_glare: 'Your glasses reflected the light. Turn a little away from the lamp, or take them off if that is comfortable. You can also ask a person to look.',
    profile_covered: 'Your face is partly covered on your profile photo.', profile_cut: 'Your face is cut off on your profile photo.', profile_side: 'Your profile photo shows you from the side.', profile_small: 'Your face is too small on your profile photo. Zoom in on it, or use a photo taken closer.', profile_dark: 'Your profile photo is too dark.', profile_smooth: 'Your profile photo is too blurred, or a strong filter removed the detail.',
    not_facing: 'Look straight at the camera when asked.', movement_missed: 'We could not see one of the movements. Wait for the green ring each time, or turn on “I cannot turn my head” and move the phone instead.', face_changed: 'The face was not the same in every picture.', profile_no_face: 'There is no clear face on your profile photo.', profile_several_faces: 'More than one face was found on your profile photo. It can also be a picture on the wall or a reflection in a mirror. Zoom in on your face, or use a photo of only you.', profile_unclear: 'Your profile photo is not clear enough to compare.',
    not_same_person: 'The live pictures did not match your profile photo. Use a recent photo of yourself.', not_sure: 'We could not tell with certainty. Try better light, or ask a person to look.', needs_a_person: 'A person has to look at this one.', picture_reused: 'Please use the live camera.', interrupted: 'The check was interrupted. Please try again.', try_later: 'Something went wrong on our side. Please try again in a few minutes.', busy: 'Many people are checking right now. Please try again in a few minutes.', photo_changed: 'You changed your photo, so it needs a new check.', too_old: 'The check is a year old. Please do it again.', removed_by_you: 'You removed it.', cancelled: 'You cancelled it.', not_finished: 'You did not finish it.', incomplete: 'You did not finish it.',
    page_unreadable: 'The name, dates or number on the card could not be read. Lay it flat and take the picture again, closer, sharp and without reflections. After this one picture a person looks if it is still unclear.', barcode_unreadable: 'The barcode on the back could not be read. Take the picture again, closer, sharp and without reflections.', lines_unreadable: 'The printed lines could not be read. Take the picture again, closer and without reflections.', portrait_unclear: 'The photo on the document is not clear enough. Move closer and avoid reflections.',
    wrong_side: 'The two sides look swapped, or one is there twice. Add the front and the back again.', document_unreadable: 'The document picture could not be opened.', document_expired: 'This document has expired. Use another one that is valid. It does not have to be a passport.', not_reviewed_in_time: 'Nobody could look at it in time, so the pictures were deleted. Please send it again.', picture_unclear: 'The picture was not clear enough.', part_missing: 'Part of the document was missing in the picture.', name_clarification: 'The name needs to be clearer. Check the name you typed.', under_18: 'The document shows that you are under 18.', document_not_acceptable: 'This document could not be accepted. Another government document may work.', document_looks_altered: 'The document could not be accepted.', person_mismatch: 'The person did not match the document.', name_mismatch: 'The name did not match your profile name.', document_already_used: 'This document already confirms another Olora account, and one document can confirm only one. If that is your older account, sign in there, or remove the confirmation there first. If someone else used your document, ask for another look and tell us.', suspected_fraud: 'It could not be accepted.', new_evidence: 'New information came to light.', issued_in_error: 'It was given by mistake.', impersonation_confirmed: 'A report was confirmed.', name_changed: 'You changed your name, so it needs a new review.', other: 'It could not be confirmed.'
  };
  var CST = { not_started: ['Not started', 'mute'], pending: ['Not finished', 'warn'], processing: ['Working…', ''], needs_action: ['Try again', 'warn'], under_review: ['In review', ''], verified: ['Confirmed', 'ok'], rejected: ['Not accepted', 'bad'], expired: ['Needs renewing', 'warn'], revoked: ['Removed', 'mute'] };
  var ckScript = null;
  function openCheck(kind, appeal) { ckScript = ckScript || new Promise(function (ok, bad) { var s = document.createElement('script'); s.src = 'checks.js'; s.onload = ok; s.onerror = function () { ckScript = null; bad(new Error('offline')); }; document.head.appendChild(s); });
    ckScript.then(function () { O.CHECK_RESET(kind === 'live' ? 'photo' : kind); if (appeal) O.CHECK_APPEAL(); O.go('checks', kind === 'live' ? 'photo' : kind); }, function () { O.toast('Could not load this page. Check your connection.'); }); }
  O.CHECK_KEEP = 'You can keep this photo. It just cannot show “matched”. To get that, choose a clear photo of your face.';
  O.DO.checkOpen = function (el) { openCheck(el.getAttribute('data-k'), el.getAttribute('data-appeal') === '1'); };
  O.DO.checkRemove = function (el) { var k = el.getAttribute('data-k'); O.act(function () { return call('POST', '/v1/checks/remove', { dimension: k }).then(done(function () { O.stale('checks'); })); }, 'Removed', [], 'checks'); };
  O.DO.checkShown = function (el) { O.act(function () { return call('PUT', '/v1/checks/shown', { dimension: el.getAttribute('data-k'), shown: el.checked }).then(done(function () { O.stale('checks'); })); }, 'Saved', [], 'checks'); };
  O.DO.checkCancel = function () { O.act(function () { return call('POST', '/v1/checks/document/cancel', {}).then(done(function () { O.stale('checks'); })); }, 'Cancelled. The pictures were deleted.', [], 'checks'); };
  function checkRow(k, label, x, about, action, doc) {
    var st = x.status, why = x.reason && st !== 'verified' ? O.CHECK_WHY[x.reason] || '' : '', body = '<p class="meta">' + esc(about) + '</p>' + (why ? '<p class="sub">' + esc(why) + (/^profile_/.test(x.reason) ? ' ' + esc(O.CHECK_KEEP) : '') + '</p>' : '');
    if (k === 'photo' && !x.hasPhoto) return vRow(k, label, ['No photo', 'mute'], 'Optional. Your account works without one', '<p class="meta">Add a photo if you want others to see that it is really you.</p>' + button('Add a photo', 'go', { to: 'editProfile' }, 'sec'));
    if (st === 'verified') body += (k === 'identity' ? '' : '<label class="switch"><input type="checkbox" data-do="checkShown" data-k="' + k + '"' + (x.shown ? ' checked' : '') + '> <span>Others can see this</span></label>' + button('Remove', 'checkRemove', { k: k }, 'link', 'checks'));
    else if (st === 'under_review') body += '<p class="sub">A person at Olora will look at it. You will get an email.</p>' + (k === 'age' || k === 'identity' ? button('Cancel and delete the pictures', 'checkCancel', {}, 'link', 'checks') : '');
    else if (st === 'processing') body += '<p class="sub">The pictures are being read. This can take a minute.</p>' + button('Refresh', 'retry', { k: 'checks' }, 'sec');
    else if (st === 'rejected' && doc) body += doc.canAppeal ? button('Ask for another look', 'checkOpen', { k: k === 'age' && !doc.wantsIdentity ? 'age' : 'identity', appeal: '1' }, 'sec') : '<p class="meta">You can send another document 24 hours after the decision.</p>' + button('Send another document', 'checkOpen', { k: 'identity' }, 'sec');
    else if (st === 'not_started' && doc !== undefined) body += doc && /^(capturing|processing|under_review)$/.test(doc.status) ? '' : '<p class="sub">It is part of “Verify identity” above.</p>'; // one way in for both
    else if (k === 'photo' && /^profile_/.test(x.reason || '')) body += button('Choose or zoom a photo', 'go', { to: 'editProfile' }) + button('Compare again', 'checkOpen', { k: k }, 'link'); // the camera part went well: only another photo helps
    else body += button(action, 'checkOpen', { k: k === 'age' ? 'identity' : k });
    return vRow(k, label, k === 'photo' && st === 'needs_action' && /^profile_/.test(x.reason || '') ? ['Other photo needed', 'warn'] : CST[st] || CST.not_started, st === 'verified' ? (x.verifiedAt ? 'Confirmed ' + O.when(x.verifiedAt) : '') : { live: 'That a real person is here', photo: 'That it shows the same person', age: 'That you are 18 or older', identity: 'Your name' }[k], body);
  }
  function accountRow(t, ph) {
    var c = t.contact, p = ph && (ph.verified || ph.deliveryAvailable || ph.telegramAvailable), ok = c.verified || (ph && ph.verified);
    var body = '<p class="meta">Shows that the email or number is yours. It does not show who you are.</p>' + (c.verified ? '<p class="sub">Email confirmed ' + esc(O.when(c.verifiedAt)) + '.</p>' : S.contact(t)) + (p ? '<h3>Mobile number</h3>' + (ph.verified ? '<p class="sub">Confirmed. Only you and Olora’s administrators see it.</p>' : O.phoneBlock(true)) : '');
    return vRow('email', 'Account', ok ? ['Confirmed', 'ok'] : ['Not confirmed', 'mute'], c.verified && ph && ph.verified ? 'Email and mobile number' : c.verified ? 'Email' : ph && ph.verified ? 'Mobile number' : c.email, body);
  }
  function fourRows(t, ph, d) {
    var i = t.identity, old = /^(requested|in_review|needs_info)$/.test(i.status) && !(d.document && d.document.wantsIdentity && d.document.status === 'under_review');
    if (vOpen === 'phone') vOpen = 'email';
    var rows = [accountRow(t, ph), checkRow('live', 'Live person', d.live, 'You follow a few movements in front of the camera. It shows that a person is really there, not who it is. You do not need a profile photo.', d.live.status === 'not_started' ? 'Start' : 'Try again'), checkRow('photo', 'Profile photo', d.photo, 'The same live pictures are compared with your profile photo. A new photo needs a new comparison.', d.photo.status === 'not_started' ? 'Compare my photo' : 'Try again')];
    if (d.available.document || d.age.status !== 'not_started') rows.push(checkRow('age', 'Age', d.age, (d.available.auto === 'on' ? 'Olora reads the birth date from your document. If anything is unclear, a person looks.' : 'A reviewer looks at a government document.') + ' Your birth date is not kept.', 'Continue', d.document || null));
    if (old) rows.push(vRow('identity', 'Identity', IST[i.status], 'Optional', S.identity(t)));
    else if (d.available.document || d.identity.status !== 'not_started') rows.push(checkRow('identity', 'Identity', d.identity, (d.available.auto === 'on' ? 'Your document, your face and your name are compared, usually within a few minutes.' : 'A reviewer compares your document, your face and your name.') + ' It ends if you change your display name.', 'Continue', d.document || null));
    return rows;
  }
  S.verification = function (t) {
    var c = t.contact, i = t.identity, ph = O.res('phone', '/v1/contact/phone', 'contact'), rows = [];
    if (c.verified || c.deliveryAvailable) rows.push(vRow('email', 'Email', c.verified ? ['Verified', 'ok'] : ['Not verified', 'mute'], c.verified ? 'Confirmed ' + O.when(c.verifiedAt) : c.email, c.verified ? '' : S.contact(t)));
    if (ph && (ph.verified || ph.deliveryAvailable || ph.telegramAvailable)) rows.push(vRow('phone', 'Mobile number', ph.verified ? ['Verified', 'ok'] : ['Not verified', 'mute'], ph.verified ? 'Only you and Olora’s administrators see it' : 'Optional', ph.verified ? '' : O.phoneBlock(true)));
    // One identity line. A provider that can really confirm someone comes first; otherwise a person at Olora checks. A form that only checks spelling is never offered as identity.
    var hosted = O.idvReal && O.idvReal();
    if (hosted && (hosted.st[1] === 'ok' || !/^(requested|in_review|needs_info|verified)$/.test(i.status))) rows.push(vRow('identity', 'Identity', hosted.st, 'Optional', O.idvCard()));
    else if (i.available || i.status !== 'none') rows.push(vRow('identity', 'Identity', IST[i.status] || ['Not verified', 'mute'], i.status === 'verified' ? 'Checked ' + O.when(i.verifiedAt) + ' · until ' + O.when(i.expiresAt) : 'Optional', S.identity(t)));
    var d = O.res('checks', '/v1/checks', 'checks'); if (d && d.available.photo) rows = fourRows(t, ph, d);
    var shown = (t.claims || []).filter(function (x) { return x.status === 'verified' && x.visibility === 'shown' && x.type !== 'community'; }).map(function (x) { return x.title; }); if (d) [['live', 'Live person'], ['photo', 'Profile photo'], ['age', 'Age']].forEach(function (k) { if (d[k[0]].status === 'verified' && d[k[0]].shown) shown.push(k[1]); });
    var start = d && d.available.document && (d.identity.status === 'not_started' && !/^(requested|in_review|needs_info|verified)$/.test(i.status) || d.age.status === 'not_started') && !(d.document && /^(capturing|processing|under_review)$/.test(d.document.status)) ? '<div class="card v-start"><h2>Verify identity</h2><p class="sub">With an ID card, passport or another government document. It takes a few minutes, and a person decides.</p>' + button('Verify identity', 'checkOpen', { k: 'identity' }) + '</div>' : '';
    return restrictionNotice(t) + start + '<div class="card"><ul class="v-list">' + rows.join('') + '</ul></div>' +
      '<div class="card list"><button type="button" class="rowlink stack" data-do="go" data-to="privacy"><span><strong>What others see</strong><small>' + esc(shown.length ? shown.join(', ') : 'Nothing, unless you choose to show it') + '</small></span></button><button type="button" class="rowlink" data-do="trustSection" data-k="help">Report a problem, or see past decisions</button></div>';
  };
  // ------------------------------------------------------------------ gender: only what a person says about themselves. Never checked, never guessed, never required.
  O.genderBlock = function () {
    var g = O.res('gender', '/v1/profile/gender', 'gender'); if (!g) return ''; var v = state.draft.gv !== undefined ? state.draft.gv : g.value || '';
    return '<form class="card" id="genderForm"><h2>Gender (optional)</h2><p class="sub">Your own words. Olora never checks or guesses it.</p><label for="gv">I am</label><select id="gv">' + [['', 'Not filled in'], ['man', 'A man'], ['woman', 'A woman'], ['self_described', 'I describe it myself'], ['not_said', 'I prefer not to say']].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === v ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
      (v === 'self_described' ? '<label for="gt">In my words</label><input id="gt" maxlength="40" required value="' + esc(g.selfText || '') + '">' : '') + (v && v !== 'not_said' ? '<label class="switch"><input type="checkbox" id="gs"' + (g.shown ? ' checked' : '') + '> <span>Show it to my connections</span></label>' : '') + submit('Save', 'gender', 'sec') + '</form>';
  };
  O.changeHooks.push(function (e) { if (e.id === 'gv') { state.draft.gv = e.value; O.render(); } if (e.getAttribute('data-do') === 'checkShown') O.DO.checkShown(e); });
  O.FORMS.genderForm = function () { var v = val('gv') || null, b = { value: v, shown: checked('gs') }; if (v === 'self_described') b.selfText = val('gt').trim(); O.act(function () { return call('PUT', '/v1/profile/gender', b).then(function () { delete state.draft.gv; delete state.draft.gt; O.stale('gender'); }); }, 'Saved', [], 'gender'); };
  S.people = function (t) { return S.verification(t); };
  O.views.trust = function (section) {
    // "Confirm my email" and the like open that line at once, one time; after that the person opens and closes lines.
    var first = { contact: 'email', identity: 'identity', live: 'live', photo: 'photo', age: 'age' }[section]; if (first) { vOpen = first; if (state.sub) state.sub.arg = 'verification'; }
    section = ALIAS[section] || section; if (!S[section] || section === 'overview') section = 'verification';
    if (section === 'help') return '<button type="button" class="ghost back" data-do="trustSection" data-k="verification">← Verification</button>' + O.pageHead('Report a problem') + S.help();
    return O.subHeader('', 'Verification', 'Optional. Each line confirms one thing only. None of them says that a person is safe or honest.') + withTrust(S[section]);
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
