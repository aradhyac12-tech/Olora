// Staff and administrator tools. The server decides every permission; this file only chooses which screens to offer.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, busy = O.isBusy, val = O.val;
  function checked(id) { var e = document.getElementById(id); return !!(e && e.checked); }
  function words(s) { return String(s || '').replace(/_/g, ' '); }
  function cap1(s) { s = words(s); return s.charAt(0).toUpperCase() + s.slice(1); }
  function opts(list, selected) { return list.map(function (k) { return '<option value="' + esc(k) + '"' + (k === selected ? ' selected' : '') + '>' + esc(cap1(k)) + '</option>'; }).join(''); }
  function button(label, doName, attrs, cls, key) {
    return '<button type="button" class="' + (cls || '') + '" data-do="' + doName + '"' + Object.keys(attrs || {}).map(function (k) { return ' data-' + k + '="' + esc(attrs[k]) + '"'; }).join('') +
      (key && busy(key) ? ' disabled' : '') + '>' + (key ? spin(busy(key), esc(label)) : esc(label)) + '</button>';
  }
  function spin(on, label) { return O.spin(on, label); }
  function submit(label, key, cls) { return '<button type="submit"' + (cls ? ' class="' + cls + '"' : '') + (busy(key) ? ' disabled' : '') + '>' + spin(busy(key), esc(label)) + '</button>'; }
  function empty(text) { return '<div class="card"><p class="empty">' + esc(text) + '</p></div>'; }
  function who(x) { return esc(x.displayName) + (x.username ? ' <span class="meta">@' + esc(x.username) + '</span>' : ''); }
  /** POST/PUT/PATCH, then mark the named resources stale. Conflicts of interest get a plain explanation. */
  function send(method, url, body, key, msg, prefixes, after) {
    O.run(function () { return call(method, url, body || {}).then(function (j) { O.staleLike.apply(null, (prefixes || []).concat(['trust'])); if (after) after(j); if (msg) O.toast(msg, true); }, function (e) {
      if (e && e.code === 'CONFLICT_OF_INTEREST') O.toast('Someone else has to decide this one: you are involved in it.'); else if (e && e.code === 'CHECK_AGAIN') { state.data.ckTwice = true; O.toast('Software could not find this birth date on the document. Look at it once more, then tick the box.'); O.render(); } else if (e && e.code === 'EXPIRED') O.toast('This document has expired. Choose “Ask for new pictures”.'); else if (e && e.code === 'DATES_DIFFER') O.toast('This date is not the one in the printed lines. Check it again. If they really differ, do not confirm: ask for new pictures.'); else if (e && e.code === 'IDENTITY_TAKEN') { if (state.data.ckCase) { state.data.ckCase.taken = true; state.draft['ck-d'] = 'reject'; } O.toast('This document already confirms another account.'); O.render(); } else if (e && e.code === 'INVALID_STATE') { O.staleLike.apply(null, prefixes || []); O.toast('This changed since you opened it. Please check again.'); } else throw e; }); }, key);
  }
  function access() { var t = O.res('trust', '/v1/trust', 'trust'); return t && t.access; }
  function has(a, role) { return a.staffRoles.indexOf('admin') >= 0 || a.staffRoles.indexOf(role) >= 0; }
  var TABS = [
    ['members', 'Members', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['reports', 'Reports', function (a) { return has(a, 'moderator'); }],
    ['appeals', 'Appeals', function (a) { return has(a, 'moderator') || has(a, 'identity_reviewer'); }],
    ['checks', 'Photo, age and identity', function (a) { return has(a, 'identity_reviewer'); }],
    ['chips', 'Passport chips', function (a) { return has(a, 'admin'); }],
    ['identity', 'Live meetings', function (a) { return has(a, 'identity_reviewer'); }],
    ['directory', 'University directory', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['communities', 'Communities', function (a) { return has(a, 'admin'); }],
    ['feedback', 'Stars and bugs', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['problems', 'App problems', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['updates', 'App updates', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['analytics', 'Pilot analytics', function (a) { return has(a, 'analyst'); }],
  ];
  var S = Object.create(null);

  // ------------------------------------------------------------------ members (administrators)
  var LENGTHS = [['7', 'For 7 days'], ['30', 'For 30 days'], ['90', 'For 90 days'], ['', 'Until I unblock them']];
  function found() { return state.data.members || (state.data.members = { q: '', only: '', list: null, error: '', run: 0, more: false }); }
  /** Searching is a POST, so that what is typed never appears in an address. */
  function findMembers(append) {
    var m = found(), run = ++m.run;
    m.error = ''; m.loading = true; if (!append) m.list = null;
    O.render();
    call('POST', '/v1/admin/members/search', { query: m.q, blockedOnly: m.only === 'blocked', staffOnly: m.only === 'staff', offset: append && m.list ? m.list.length : 0 }).then(function (j) {
      if (run !== m.run) return;
      var r = j.result; m.list = append && m.list ? m.list.concat(r.members) : r.members; m.more = r.more; m.total = r.total; m.blockedTotal = r.blockedTotal; m.staffTotal = r.staffTotal;
    }, function (e) { if (run === m.run) m.error = O.explain(e); }).then(function () { if (run === m.run) { m.loading = false; O.render(); } });
  }
  function blockedPill(b) { return b ? '<span class="pill bad">Blocked' + (b.until ? ' until ' + esc(O.when(b.until)) : '') + '</span>' : ''; }
  S.members = function () {
    var m = found();
    if (m.list === null && !m.loading && !m.error) setTimeout(function () { if (m.list === null && !m.loading && !m.error) findMembers(); }, 0);
    var form = '<form class="find" id="memberSearch" role="search"><label for="mq" class="sr">Search members</label><div class="searchbar"><input id="mq" type="search" maxlength="120" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Name, username, email or number" value="' + esc(m.q) + '"><button type="submit">Search</button></div></form>' +
      '<div class="chips segmented" role="group" aria-label="Which members">' + [['', 'Everyone', m.total], ['staff', 'Admins and reviewers', m.staffTotal], ['blocked', 'Blocked', m.blockedTotal]].map(function (k) { var on = k[0] === m.only; return '<button type="button" class="chip' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-do="memberFilter" data-k="' + k[0] + '">' + k[1] + (k[2] === undefined ? '' : ' ' + k[2]) + '</button>'; }).join('') + '</div>';
    if (m.error) return form + '<div class="card"><p class="empty" role="alert">' + esc(m.error) + '</p>' + button('Try again', 'memberRetry', {}, 'sec') + '</div>';
    if (m.list === null) return form + O.skeleton('', 'people');
    if (!m.list.length) return form + empty(m.q ? 'Nobody matches that.' : m.only === 'blocked' ? 'Nobody is blocked.' : m.only ? 'Nobody else has access yet.' : 'No members yet.');
    return form + '<div class="card list members">' + m.list.map(function (x) {
      return '<button type="button" class="rowlink" data-do="openMember" data-id="' + esc(x.id) + '"><span><span class="what">' + esc(x.displayName) + '</span><span class="meta">' + (x.username ? '@' + esc(x.username) + ' · ' : '') + 'joined ' + esc(O.when(x.joinedAt)) + '</span></span>' + (x.isAdmin ? '<span class="pill mute">Admin</span>' : x.blocked ? blockedPill(x.blocked) : x.isReviewer ? '<span class="pill mute">Reviewer</span>' : '') + '</button>';
    }).join('') + '</div>' + (m.more ? button(m.loading ? 'Loading…' : 'Show more', 'memberMore', {}, 'sec') : '');
  };
  O.FORMS.memberSearch = function () { found().q = val('mq').trim(); findMembers(); };
  O.DO.memberFilter = function (el) { found().only = el.getAttribute('data-k'); findMembers(); };
  O.DO.memberRetry = function () { findMembers(); };
  O.DO.memberMore = function () { if (!found().loading) findMembers(true); };
  O.DO.openMember = function (el) { var id = el.getAttribute('data-id'); O.staleLike('adm:' + id); delete state.data['adm:' + id]; O.go('member', id); };
  function contactRow(label, value, scheme, missing) {
    if (!value) return '<div class="route"><div><p class="meta">' + label + '</p><strong>' + missing + '</strong></div></div>';
    return '<div class="route"><div><p class="meta">' + label + '</p><a class="break" href="' + scheme + ':' + esc(value) + '">' + esc(value) + '</a></div>' + button('Copy', 'copy', { text: value }, 'sec small') + '</div>';
  }
  O.views.member = function (id) {
    return O.subHeader('', 'Member') + O.loaded('Member', [['adm:' + id, '/v1/admin/members/' + id, 'member']], function (x) {
      var u = esc(x.id);
      var head = '<div class="card"><div class="row"><div><h2>' + esc(x.displayName) + '</h2><p class="meta">' + (x.username ? '@' + esc(x.username) + ' · ' : '') + 'joined ' + esc(O.when(x.joinedAt)) + (x.lastActiveOn ? ' · last active ' + esc(O.when(x.lastActiveOn)) : '') + '</p></div>' + (x.isAdmin ? '<span class="pill mute">Admin</span>' : x.blocked ? blockedPill(x.blocked) : x.isReviewer ? '<span class="pill mute">Reviewer</span>' : '') + '</div>' +
        contactRow('Email' + (x.emailConfirmed ? ' · confirmed' : ' · not confirmed'), x.email, 'mailto', '') + contactRow('Phone · not verified', x.phone, 'tel', 'Not added') +
        '<p class="meta">Opening this page is recorded in the audit log.</p></div>';
      var action = '';
      if (x.you) action = '<div class="card"><p class="empty">This is your own account.</p></div>';
      else if (x.isAdmin) action = '<div class="card"><p class="empty">Administrators cannot block each other.</p></div>';
      else if (x.blocked) action = '<form class="card" data-form="unblockForm" id="un-' + u + '" data-id="' + u + '"><h2>Unblock</h2><label for="ur">Reason (they can read it)</label><textarea id="ur" rows="2" minlength="3" maxlength="500" required></textarea>' + submit('Unblock ' + x.displayName, 'unblock:' + x.id) + '</form>';
      else {
        var days = state.draft.bd === undefined ? '7' : state.draft.bd;
        action = '<form class="card" data-form="blockForm" id="bl-' + u + '" data-id="' + u + '" data-name="' + esc(x.displayName) + '"><h2>Block from Olora</h2><p class="sub">They are signed in only to read your reason, appeal, download their data or delete the account.</p>' +
          '<label for="bd">How long</label><select id="bd">' + LENGTHS.map(function (l) { return '<option value="' + l[0] + '"' + (l[0] === days ? ' selected' : '') + '>' + l[1] + '</option>'; }).join('') + '</select>' +
          '<label for="br">Reason (they can read it)</label><textarea id="br" rows="3" minlength="3" maxlength="500" required></textarea><p class="meta">A block without an end date needs at least 20 characters.</p><button type="submit" class="danger"' + (busy('block:' + x.id) ? ' disabled' : '') + '>' + spin(busy('block:' + x.id), 'Block') + '</button></form>';
      }
      var past = (x.appeals.length ? '<div class="card"><h2>Appeals</h2><ul class="evidence">' + x.appeals.map(function (a) { return '<li><span>' + esc(a.reason) + '</span><span class="meta">' + esc(cap1(a.status)) + ' · ' + esc(O.when(a.at)) + '</span></li>'; }).join('') + '</ul></div>' : '') +
        (x.history.length ? '<div class="card"><h2>History</h2><ul class="evidence">' + x.history.map(function (h) { return '<li><strong>' + esc(cap1(h.action)) + '</strong><span>' + esc(h.reason) + '</span><span class="meta">' + esc(h.actor || 'system') + ' · ' + esc(O.when(h.at)) + '</span></li>'; }).join('') + '</ul></div>' : '');
      var give = function (role, on, title, note) { return '<div class="route"><div><strong>' + title + '</strong><p class="meta">' + note + '</p></div>' + button(on ? 'Remove' : 'Make ' + title.toLowerCase(), 'memberRole', { id: x.id, k: role, on: on ? '' : '1', name: x.displayName }, on ? 'sec small' : 'small', 'role:' + x.id) + '</div>'; };
      var roles = x.you ? '<div class="card"><h2>Access</h2><p class="sub">You are an administrator. Only another administrator can change that.</p></div>' : x.blocked && !x.isAdmin && !x.isReviewer ? '' : '<div class="card"><h2>Access</h2>' + give('identity_reviewer', x.isReviewer, 'Reviewer', 'Looks at documents and live pictures and decides. Sees no contact details and cannot block anyone.' + (x.isAdmin ? ' Administrators can do this already.' : '')) + give('admin', x.isAdmin, 'Admin', 'Everything: members and their contact details, blocking, reviews, updates, and who has access.') + '</div>';
      return head + roles + action + past;
    });
  };
  O.DO.memberRole = function (el) {
    var id = el.getAttribute('data-id'), role = el.getAttribute('data-k'), on = el.getAttribute('data-on') === '1', name = el.getAttribute('data-name'), what = role === 'admin' ? 'admin' : 'reviewer';
    O.sure(on ? (role === 'admin' ? 'Make ' + name + ' an admin? They will be able to do everything you can, including giving access to others.' : 'Make ' + name + ' a reviewer? They will see passports, ID cards and live pictures of members. Choose someone you trust.') : 'Take back ' + what + ' access from ' + name + '? It ends at once.', on ? 'Make ' + what : 'Remove access', function () {
      send('POST', '/v1/admin/members/' + id + '/role', { role: role, on: on }, 'role:' + id, on ? name + ' is now ' + (role === 'admin' ? 'an admin' : 'a reviewer') : 'Access removed', ['adm:' + id, 'ckq'], function () { delete state.data['adm:' + id]; if (state.data.members) state.data.members.list = null; });
    });
  };
  O.DO.chooseReviewer = function () { found().only = ''; O.go('staff', 'members'); findMembers(); };
  /** After a change, both the member and the list are asked for again. */
  function moderate(id, verb, body, msg, drafts) {
    send('POST', '/v1/admin/members/' + id + '/' + verb, body, verb + ':' + id, msg, ['adm:' + id, 'mq:'], function () { O.clearDraft.apply(null, drafts); delete state.data['adm:' + id]; if (state.data.members) state.data.members.list = null; });
  }
  O.FORMS.blockForm = function (f) {
    var id = f.getAttribute('data-id'), name = f.getAttribute('data-name'), days = val('bd'), reason = val('br').trim(), body = { reason: reason };
    if (days) body.days = Number(days); else if (reason.length < 20) { O.toast('Write at least 20 characters for a block with no end date.'); return; }
    O.sure('Block ' + name + ' from Olora? Their invitations stop at once.', 'Block', function () { moderate(id, 'block', body, 'Blocked', ['br', 'bd']); });
  };
  O.FORMS.unblockForm = function (f) { var id = f.getAttribute('data-id'); moderate(id, 'unblock', { reason: val('ur').trim() }, 'Unblocked', ['ur']); };

  // ------------------------------------------------------------------ moderation queue and detail
  var ACTIONS = ['dismiss', 'request_info', 'restrict_profile', 'suspend_temporary', 'suspend_introductions', 'suspend_permanent', 'revoke_identity'];
  S.reports = function () {
    var status = state.data.queueStatus || 'open';
    var tabs = '<nav class="chips" aria-label="Report status">' + ['open', 'closed'].map(function (s) { return '<button type="button" class="chip' + (s === status ? ' on' : '') + '" aria-pressed="' + (s === status) + '" data-do="queueStatus" data-k="' + s + '">' + cap1(s) + '</button>'; }).join('') + '</nav>';
    return tabs + O.loaded('Report queue', [['mq:' + status, '/v1/moderation/reports?status=' + status, 'reports']], function (list) {
      if (!list.length) return empty('No ' + status + ' reports.');
      return list.map(function (r) {
        return '<article class="card"><div class="row"><h3>' + esc(r.reportedName) + '</h3><span class="pill mute">' + esc(cap1(r.status)) + '</span></div><p class="meta">' + esc(cap1(r.reason)) + ' · ' + esc(r.kind) + ' · ' + esc(O.when(r.createdAt)) +
          ' · ' + r.openReportsAboutSubject + ' open about this account' + (r.replied ? ' · reporter replied' : '') + '</p>' + button('Review', 'openReport', { id: r.id }, 'sec') + '</article>';
      }).join('') + '<p class="meta">A number of reports is not proof. Check the evidence before acting.</p>';
    });
  };
  O.DO.queueStatus = function (el) { state.data.queueStatus = el.getAttribute('data-k'); O.staleLike('mq:'); O.render(); };
  O.DO.openReport = function (el) { var id = el.getAttribute('data-id'); O.staleLike('mr:' + id); O.go('staffReport', id); };
  O.views.staffReport = function (id) {
    return O.subHeader('MODERATION', 'Report') + O.loaded('Report', [['mr:' + id, '/v1/moderation/reports/' + id, 'report']], function (r) {
      var act = state.draft.ma || 'dismiss';
      function list(title, items) { return items.length ? '<h3>' + title + '</h3><ul class="evidence">' + items.join('') + '</ul>' : ''; }
      var facts = '<div class="card"><h2>' + esc(r.reportedName) + '</h2>' + (r.reportedUsername ? '<p class="meta">@' + esc(r.reportedUsername) + '</p>' : '') + '<p class="sub">' + esc(cap1(r.reason)) + ' · ' + esc(r.status) + '</p>' +
        (r.details ? '<div class="msg">' + esc(r.details) + '</div>' : '<p class="meta">No explanation given.</p>') +
        (r.evidenceUrl ? '<p class="meta">Link supplied by the reporter (open with care): <span class="break">' + esc(r.evidenceUrl) + '</span></p>' : '') +
        (r.infoRequest ? '<p class="meta">You asked:</p><div class="msg">' + esc(r.infoRequest) + '</div>' : '') + (r.reporterReply ? '<p class="meta">Reporter replied:</p><div class="msg">' + esc(r.reporterReply) + '</div>' : '') +
        '<p class="meta">Identity check: ' + esc(words(r.identityStatus)) + '. The reporter’s identity is not shown here.</p>' +
        list('Restrictions in force', r.restrictions.map(function (x) { return '<li><strong>' + esc(cap1(x.kind)) + '</strong><span class="meta">since ' + esc(O.when(x.since)) + (x.endsAt ? ', until ' + esc(O.when(x.endsAt)) : '') + '</span>' +
          '<form data-form="liftForm" id="lift-' + esc(x.id) + '" data-id="' + esc(x.id) + '" data-report="' + esc(id) + '"><label for="lr-' + esc(x.id) + '">Reason for lifting</label><input id="lr-' + esc(x.id) + '" minlength="3" maxlength="500" required>' + submit('Lift restriction', 'lift:' + x.id, 'sec small') + '</form></li>'; })) + '</div>';
      var action = '<form class="card" id="actionForm" data-id="' + esc(id) + '"><h2>Decide</h2><label for="ma">Action</label><select id="ma">' + opts(ACTIONS, act) + '</select>' +
        (act === 'suspend_temporary' ? '<label for="md">Days (1–90)</label><input id="md" type="number" min="1" max="90" value="7" required>' : '') +
        '<label for="mr">Reason (the account holder sees this for actions against them)</label><textarea id="mr" rows="3" minlength="3" maxlength="500" required></textarea>' +
        (act === 'suspend_permanent' ? '<p class="meta">Administrators only, with at least 20 characters of justification.</p>' : '') + submit('Record decision', 'modact') +
        '<p class="meta">Do not include anything that identifies the reporter.</p></form>';
      var notes = '<div class="card"><h2>Internal notes</h2>' + (r.notes.length ? '<ul class="evidence">' + r.notes.map(function (n) { return '<li><span>' + esc(n.note) + '</span><span class="meta">' + esc(n.author || 'former staff') + ' · ' + esc(O.when(n.at)) + '</span></li>'; }).join('') + '</ul>' : '<p class="empty">No notes yet.</p>') +
        '<form id="noteForm" data-id="' + esc(id) + '"><label for="mn">Add a note</label><textarea id="mn" rows="2" maxlength="1000" required></textarea>' + submit('Save note', 'modnote', 'sec') + '</form></div>' +
        '<div class="card"><h2>Decision history</h2>' + (r.history.length ? '<ul class="evidence">' + r.history.map(function (h) { return '<li><strong>' + esc(cap1(h.action)) + '</strong><span>' + esc(h.reason) + '</span><span class="meta">' + esc(h.actor || 'system') + ' · ' + esc(O.when(h.at)) + '</span></li>'; }).join('') + '</ul>' : '<p class="empty">No earlier decisions about this account.</p>') + '</div>';
      return facts + action + notes;
    });
  };
  O.changeHooks.push(function (e) { if (e.id === 'ma' || e.id === 'ir-d' || e.id === 'ck-d') { state.draft[e.id] = e.value; O.render(); } });
  O.FORMS.noteForm = function (f) { var id = f.getAttribute('data-id'); send('POST', '/v1/moderation/reports/' + id + '/notes', { note: val('mn').trim() }, 'modnote', 'Note saved', ['mr:'], function () { O.clearDraft('mn'); }); };
  O.FORMS.actionForm = function (f) {
    var id = f.getAttribute('data-id'), a = val('ma') || 'dismiss', body = { action: a, reason: val('mr').trim() };
    if (a === 'suspend_temporary') body.days = Number(val('md'));
    function decide() { send('POST', '/v1/moderation/reports/' + id + '/actions', body, 'modact', 'Decision recorded', ['mr:', 'mq:', 'appeals'], function () { O.clearDraft('mr', 'md', 'ma'); }); }
    if (a === 'dismiss' || a === 'request_info') decide();
    else O.sure(cap1(a) + '? The account holder will be able to appeal.', cap1(a), decide);
  };
  O.FORMS.liftForm = function (f) { var id = f.getAttribute('data-id'); send('POST', '/v1/moderation/restrictions/' + id + '/lift', { reason: val('lr-' + id).trim() }, 'lift:' + id, 'Restriction lifted', ['mr:'], function () { O.clearDraft('lr-' + id); }); };

  S.appeals = function () {
    return O.loaded('Appeals', [['appeals', '/v1/moderation/appeals', 'appeals']], function (list) {
      if (!list.length) return empty('No appeals are waiting for you. Appeals about your own decisions go to someone else.');
      return list.map(function (a) {
        return '<form class="card" data-form="appealDecisionForm" id="apd-' + esc(a.id) + '" data-id="' + esc(a.id) + '"><h3>' + who(a) + '</h3><p class="meta">' + esc(a.subjectType === 'identity_check' ? 'Identity check' : cap1(a.action)) + ' · ' + esc(O.when(a.createdAt)) + '</p>' +
          '<p class="meta">Original reason: ' + esc(words(a.originalReason)) + '</p><div class="msg">' + esc(a.appealReason) + '</div><label for="ad-' + esc(a.id) + '">Decision</label><select id="ad-' + esc(a.id) + '"><option value="denied">Keep the original decision</option><option value="upheld">Uphold the appeal</option></select>' +
          '<label for="an-' + esc(a.id) + '">Explanation (shown to them)</label><textarea id="an-' + esc(a.id) + '" rows="2" minlength="3" maxlength="500" required></textarea>' + submit('Decide appeal', 'apd:' + a.id) + '</form>';
      }).join('');
    });
  };
  O.FORMS.appealDecisionForm = function (f) { var id = f.getAttribute('data-id'); send('POST', '/v1/moderation/appeals/' + id + '/decision', { decision: val('ad-' + id), note: val('an-' + id).trim() }, 'apd:' + id, 'Appeal decided', ['appeals', 'mq:', 'mr:', 'idq'], function () { O.clearDraft('an-' + id, 'ad-' + id); }); };

  // ------------------------------------------------------------------ identity review
  var CHECKS = { document_viewed_live: 'I saw the identity document live', person_matches_document: 'The person matched the document', name_matches_profile: 'The legal name matched the profile', dob_matches_document: 'The date of birth matched', age_at_least_18: 'The person is at least 18' };
  var METHODS = ['live_video_document_check', 'in_person_document_check'];
  var REASONS = { reject: ['document_not_acceptable', 'person_mismatch', 'name_mismatch', 'could_not_complete_check', 'suspected_fraud', 'other'], need_info: ['send_pictures', 'schedule_live_check', 'name_clarification', 'other'], revoke: ['new_evidence', 'issued_in_error', 'impersonation_confirmed', 'name_changed', 'other'] };
  S.identity = function () {
    var ck = O.res('checks', '/v1/checks', 'checks'), canPictures = !!(ck && ck.available && ck.available.document); // not every server can take pictures of documents
    return O.loaded('Identity checks', [['idq', '/v1/review/identity', 'queue']], function (list) {
      if (!list.length) return empty('No identity checks are waiting.');
      return list.map(function (q) {
        var u = esc(q.userId), h = '<article class="card"><div class="row"><h3>' + who(q) + '</h3><span class="pill mute">' + esc(cap1(q.status)) + '</span></div><p class="meta">Requested ' + esc(O.when(q.requestedAt)) + (q.assigned ? (q.assignedToMe ? ' · assigned to you' : ' · assigned to another reviewer') : '') + '</p>';
        var open = q.status !== 'verified', free = q.status === 'requested' || (open && !q.assigned);
        // Nothing here can be read from this screen: the reviewer meets the person, or the pictures are in the other list. Say which.
        if (open && q.pictures) return h + '<p class="sub">They sent pictures of their document. Look at those: when you confirm the identity there, this request closes by itself.</p>' + button('Open the pictures', 'staffSection', { k: 'checks' }) + '</article>';
        if (q.status === 'needs_info') return h + '<p class="sub">' + (q.reasonCode === 'send_pictures' ? 'Asked to send pictures. They will appear under “Photo, age and identity”.' : 'Waiting for their answer.') + '</p></article>';
        if (open && state.data.idPick !== q.userId) h += '<p class="sub">They asked for a live meeting, so there are no pictures here. Only record a result if you met them, on a video call or in person, and they showed you their document.</p>' + (canPictures && (free || q.assignedToMe) ? button('Ask for pictures instead', 'idPictures', { id: q.userId, k: free ? '1' : '' }, '', 'idd:' + q.userId) : '');
        if (free) h += button('Take this check', 'idClaim', { id: q.userId }, 'sec', 'idc:' + q.userId);
        else if (q.status === 'verified') h += button('Revoke…', 'idPick', { id: q.userId }, 'sec');
        else if (q.assignedToMe) h += state.data.idPick === q.userId ? '' : button('I met them: record the result', 'idPick', { id: q.userId }, 'sec');
        if (state.data.idPick === q.userId) {
          var revoke = q.status === 'verified', d = revoke ? 'revoke' : (state.draft['ir-d'] || 'approve');
          h += '<form data-form="idDecisionForm" id="idd-' + u + '" data-id="' + u + '" data-decision="' + (revoke ? 'revoke' : '') + '">' +
            (revoke ? '' : '<label for="ir-d">Result</label><select id="ir-d">' + opts(['approve', 'need_info', 'reject'], d) + '</select>');
          if (d === 'approve') h += '<p class="notice" role="note">Only if you met them and held their document in view. Never fill this in from what you know or guess.</p><label for="ir-m">How it was checked</label><select id="ir-m">' + opts(METHODS) + '</select><fieldset class="ask"><legend>Confirm each check</legend>' +
            Object.keys(CHECKS).map(function (k) { return '<label class="switch"><input type="checkbox" id="ir-' + k + '" required> <span>' + CHECKS[k] + (k === 'name_matches_profile' ? ': “' + esc(q.displayName) + '”' : '') + '</span></label>'; }).join('') + '</fieldset>' +
            '<label for="ir-b">Date of birth, read from the document they showed you (used once to work out age, never saved)</label><input id="ir-b" type="date" required><label for="ir-e">Your case reference (optional, never a document number)</label><input id="ir-e" maxlength="120">';
          else h += '<label for="ir-r">Reason</label><select id="ir-r">' + opts(REASONS[d]) + '</select>';
          h += submit('Save', 'idd:' + q.userId) + button('Cancel', 'idPick', { id: '' }, 'link') + '</form>';
        }
        return h + '</article>';
      }).join('');
    });
  };
  // ------------------------------------------------------------------ photo, age and document cases
  var PERSON = { history: 'an earlier check was refused or taken back, or they asked for another look', warning: 'there is a warning on the account', camera_program: 'an unusual camera', used_elsewhere: 'the document was used on another account', age_unclear: '18 or older is not certain', name_differs: 'the names differ', chip_differs: 'the chip does not agree with the page', chip_copied: 'the chip did not prove that it is the original', no_chip: 'the chip was not read', not_camera: 'not taken with Olora’s camera', lines_unclear: 'what is printed could not be read for certain', other_document: 'another country or kind than chosen', face_unclear: 'the faces are not certain', looks_copied: 'it looks like a copy', page_unclear: 'the rest of the page could not be read or differs', expired: 'it says it has expired' };
  var R_REJECT = [['document_not_acceptable', 'Document not acceptable'], ['document_looks_altered', 'Document looks altered'], ['person_mismatch', 'Not the same person'], ['name_mismatch', 'Name does not match'], ['document_already_used', 'Document already confirms another account'], ['under_18', 'Under 18'], ['suspected_fraud', 'Suspected fraud'], ['other', 'Other']];
  var R_AGAIN = [['picture_unclear', 'Picture not clear'], ['part_missing', 'Part of it is missing'], ['document_expired', 'Document has expired'], ['name_clarification', 'Name needs to be clearer'], ['other', 'Other']];
  var SIG = { same_photo_file: 'Same photo file as another account', similar_photo: 'Photo very similar to another account’s', document_on_other_account: 'Document also used on another account', repeated_failures: 'Many failed live checks', replayed_picture: 'Sent an old picture instead of the live camera', photo_changed_after_check: 'Changed the photo right after confirming it', virtual_camera: 'Used a camera program', chip_changed: 'Passport chip data did not match its signature' };
  function fact(label, v, good, bad) { return '<li><span>' + esc(label) + '</span><strong class="' + (v === good ? 'ok' : v === bad ? 'bad' : '') + '">' + esc({ read: 'Read, all check digits agree', unclear: 'Not readable', none: 'None found', yes: 'Looks the same', no: 'Looks different', unsure: 'Not certain', poor: 'Printed photo too unclear to tell', exact: 'Same', potential: 'Close, please compare', mismatch: 'Different', genuine: 'Genuine, signed by the country', hash_mismatch: 'Data was changed', signature_invalid: 'Signature is wrong', country_mismatch: 'Signed by another country', unknown_issuer: 'Country certificate not in the list', certificate_expired: 'Certificate has expired', certificate_revoked: 'Signed with a cancelled certificate', look: 'Please compare yourself', trust_list_missing: 'No certificate list loaded', trust_list_outdated: 'Certificate list is too old', unsupported_algorithm: 'Not supported', chip_unreadable: 'Not readable', not_supported: 'This passport cannot show it', not_answered: 'The chip did not answer', 'true': 'Yes', 'false': 'No' }[String(v)] || 'Not known') + '</strong></li>'; }
  S.checks = function () {
    var cur = state.data.ckCase;
    if (cur) return caseView(cur);
    return O.loaded('Checks', [['ckq', '/v1/review/checks', 'review']], function (r) {
      if (!r) return empty('Checks are not set up on this server yet.');
      return (r.own && r.own.waiting ? '<div class="card" role="note"><h2>Your own check is waiting</h2><p class="sub">You cannot decide it yourself. ' + (r.own.otherReviewers ? 'Another reviewer has to look at it.' : 'There is no other reviewer yet. Choose someone you trust; they will then see it here.') + '</p>' + (!r.own.otherReviewers && (access() || { staffRoles: [] }).staffRoles.indexOf('admin') >= 0 ? button('Choose a reviewer', 'chooseReviewer') : '') + '</div>' : '') + (r.cases.length ? r.cases.map(function (k) { return '<article class="card"><div class="row"><h3>' + who(k) + '</h3><span class="pill mute">' + esc(k.kind === 'photo' ? 'Live and photo' : k.wantsIdentity ? 'Age and identity' : 'Age') + '</span></div><p class="meta">' + esc(O.when(k.submittedAt)) + (k.appeal ? ' · asks for another look' : '') + (k.escalated ? ' · passed to an administrator' : '') + (k.taken && !k.mine ? ' · with another reviewer' : '') + (k.docType ? ' · ' + esc((KIND[k.docType] || '') + (k.country ? ', ' + land(k.country) : '')) : '') + '</p>' + button(k.mine ? 'Continue' : 'Open', 'ckOpen', { id: k.id }, 'sec', 'cko:' + k.id) + '</article>'; }).join('') : empty('No checks are waiting.')) +
        (r.signals.length ? '<div class="card"><h2>Worth a look</h2><p class="meta">Reasons to look, not proof. Nobody is told or blocked.</p><ul class="evidence">' + r.signals.map(function (s) { return '<li><strong>' + who(s) + '</strong><span>' + esc(SIG[s.kind] || s.kind) + (s.n > 1 ? ' · ' + s.n + ' times' : '') + '</span>' + button('Seen', 'ckSeen', { id: s.id }, 'link', 'cks:' + s.id) + '</li>'; }).join('') + '</ul></div>' : '') +
        (r.approved.length ? '<details class="card"><summary>Confirmed lately</summary><ul class="evidence">' + r.approved.map(function (a) { return '<li><strong>' + who(a) + '</strong><span>' + ({ live: 'Live person', photo: 'Profile photo', age: 'Age' }[a.dimension]) + (a.auto ? ' · automatic' : '') + ' · ' + esc(O.when(a.at)) + '</span>' + button('Take back', 'ckRevoke', { id: a.userId, k: a.dimension }, 'link', 'ckr:' + a.userId) + '</li>'; }).join('') + '</ul></details>' : '');
    });
  };
  // The official certificates that passport chips are checked against. The server fetches and checks them by itself.
  var CH_PROBLEM = { list_unreachable: 'The official website did not answer. The server tries again later.', list_not_valid: 'The file from the official website could not be checked, so it was not used.', interrupted: 'The last update was interrupted. The server tries again later.', try_later: 'The last update did not finish. The server tries again later.' };
  function land(code) { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code === 'KS' ? 'XK' : code) || code; } catch (e) { return code; } }
  S.chips = function () {
    return O.loaded('Passport chips', [['chl', '/v1/admin/chip-list', 'list']], function (r) {
      if (!r) return empty('Passport chips are not set up on this server yet.'); var l = r.loaded, busy = state.data.chBusy, cur = l ? l.countries.filter(function (c) { return c.cancelled === 'current'; }).length : 0;
      return '<div class="card"><h2>' + (l ? l.countries.length + ' countries' : 'No certificates yet') + '</h2><p class="sub">' + (l ? l.certificates + ' certificates, updated ' + esc(O.when(l.at)) + '. Lists of cancelled certificates from ' + cur + ' countries.' : 'Until they are here, a chip can be read but not proved genuine.') + ' The server updates them by itself.</p>' + (r.problem ? '<p class="notice" role="note">' + esc(CH_PROBLEM[r.problem] || CH_PROBLEM.try_later) + '</p>' : '') + (l && l.old ? '<p class="notice" role="note">The certificates are too old to be used.</p>' : '') +
        '<div class="actions">' + (r.updating ? '<p class="meta" role="status">Updating. This can take a few minutes.</p>' + button('Refresh', 'retry', { k: 'chl' }, 'sec') : button('Update now', 'chUpdate', {}, 'sec', 'chu')) + '</div></div>' +
        (l ? '<details class="card"><summary>Countries</summary><p class="meta">“Cancelled: no list” means a chip still counts, but a cancelled signing certificate of that country would not be noticed. The reviewer sees this too.</p><ul class="ck-report">' + l.countries.map(function (c) { return [land(c.code), c]; }).sort(function (a, b) { return a[0].localeCompare(b[0]); }).map(function (x) { return '<li><span>' + esc(x[0]) + '</span><strong class="' + (x[1].cancelled === 'current' ? 'ok' : '') + '">' + ({ current: 'Cancelled: checked', old: 'Cancelled: old list', none: 'Cancelled: no list' }[x[1].cancelled]) + '</strong></li>'; }).join('') + '</ul><p class="meta">A passport from a country that is not here can still be reviewed by its pictures.</p></details>' : '') +
        '<details class="card"><summary>Load a file by hand</summary><p class="sub">Only needed if updating fails for a long time. Take the “German Master List” from bsi.bund.de and nowhere else: a false list would make false passports look real.</p>' + (l ? '<p class="meta break">Signed by ' + esc(l.signedBy) + ', certificate ' + esc(l.signer) + '</p>' : '') + '<label for="chFile">Zip or .ml file</label><input type="file" id="chFile"' + (busy ? ' disabled' : '') + '>' + (busy ? '<p class="meta" role="status">Checking the list…</p>' : '') + '</details>';
    });
  };
  O.DO.chUpdate = function () { send('POST', '/v1/admin/chip-update', {}, 'chu', 'Updating', ['chl']); };
  document.addEventListener('change', function (ev) {
    var f = ev.target && ev.target.id === 'chFile' && ev.target.files && ev.target.files[0]; if (!f) return; delete state.draft.chFile; if (f.size > 5000000) return O.toast('This file is too large.');
    var r = new FileReader(); state.data.chBusy = true; O.render(); r.onerror = function () { state.data.chBusy = false; O.toast('This file could not be opened.'); O.render(); };
    r.onload = function () { O.call('POST', '/v1/admin/chip-list', { file: String(r.result).split(',')[1] || '' }).then(function (j) { state.data.chBusy = false; O.stale('chl'); O.toast(j.list.certificates + ' certificates loaded'); O.render(); }, function (e) { state.data.chBusy = false; O.toast(e && e.code === 'INVALID_INPUT' ? 'This is not a signed master list.' : O.explain(e)); O.render(); }); }; r.readAsDataURL(f);
  });
  S.feedback = function () {
    return O.loaded('Stars and bugs', [['afb', '/v1/admin/feedback', 'feedback']], function (r) {
      if (!r) return empty('Reviews are not set up on this server yet.');
      var item = function (f) { return '<article class="card"><div class="row"><h3>' + who(f) + '</h3>' + (f.stars ? O.feedbackStars(f.stars) : '') + '</div><p class="fb-text">' + esc(f.text) + '</p><p class="meta">' + esc([O.when(f.at), f.place, f.device].filter(Boolean).join(' · ')) + '</p>' + button('Done', 'fbDone', { id: f.id }, 'sec', 'fbd:' + f.id) + '</article>'; };
      return '<div class="card"><div class="row"><h2>' + (r.count ? r.average.toFixed(1) + ' of 5' : 'No stars yet') + '</h2><span class="meta">' + r.count + (r.count === 1 ? ' rating' : ' ratings') + '</span></div>' + (r.count ? '<p class="meta">' + [5, 4, 3, 2, 1].map(function (n) { return n + '★ ' + r.stars[n - 1]; }).join(' &nbsp; ') + '</p>' : '') + '</div><h2 class="sect">Bugs (' + r.bugs.length + ')</h2>' + (r.bugs.length ? r.bugs.map(item).join('') : empty('No open bug reports.')) + '<h2 class="sect">Comments (' + r.ratings.length + ')</h2>' + (r.ratings.length ? r.ratings.map(item).join('') : empty('No comments.'));
    });
  };
  O.DO.fbDone = function (el) { var id = el.getAttribute('data-id'); send('POST', '/v1/admin/feedback/' + id + '/done', {}, 'fbd:' + id, 'Done', ['afb']); };
  // ------------------------------------------------------------------ app problems (administrators): what the app reported by itself. Every text here came from a device: shown escaped, never as a link.
  var PKIND = { crash: 'Crash', freeze: 'Freeze', error: 'Error', blank: 'Empty screen', load: 'Did not start', server: 'Server', check: 'Device' };
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function phoneLine(d) { var p = d.phone || {}; return [p.where, p.model, p.system, p.chrome && 'Chrome ' + p.chrome, p.app && 'app ' + p.app, p.web && 'web ' + p.web].filter(Boolean).join(' · '); }
  function asText(p) {
    return ['Olora problem: ' + p.title, 'Kind: ' + p.kind + ', seen ' + p.total + ' times, first ' + p.firstAt + ', last ' + p.lastAt].concat(p.reports.map(function (r, i) { var d = r.details || {}; return ['', 'Report ' + (i + 1) + ' (' + (d.happenedAt || r.at) + ', ' + (r.signedIn ? 'signed in' : 'not signed in') + ')', 'Phone: ' + JSON.stringify(d.phone || {}), 'Screen: ' + (d.place || ''), 'Steps: ' + (d.trail || []).join(' | '), d.stack || d.message || ''].join('\n'); })).join('\n').slice(0, 12000);
  }
  S.problems = function () {
    return O.loaded('App problems', [['problems', '/v1/admin/problems', 'problems']], function (x) {
      var server = '<div class="card"><h2>Server now</h2><ul class="ck-report">' + x.server.map(function (s) { return '<li><span>' + esc(s.name) + '<br><span class="meta">' + esc(s.say) + '</span></span><span class="pill ' + (s.ok ? 'ok' : 'bad') + '">' + (s.ok ? 'OK' : 'Look') + '</span></li>'; }).join('') + '</ul>' + button('Check again', 'problemsAgain', {}, 'sec') + '</div>';
      if (!x.ready) return '<div class="card"><h2>One step is missing</h2><p>The database has no place for reports yet. Run <strong>0066_app_problems.sql</strong> once in the Supabase SQL editor. Until then phones keep their reports and send them later.</p></div>' + server;
      return '<h2 class="sect">Open (' + x.open.length + ')</h2>' + (x.open.length ? x.open.map(function (p) {
        var d = p.reports[0] && p.reports[0].details || {}, o = state.data.pOpen === p.id;
        return '<article class="card problem"><div class="row"><span class="pill ' + (p.kind === 'crash' || p.kind === 'blank' || p.kind === 'load' ? 'bad' : 'info') + '">' + esc(PKIND[p.kind] || p.kind) + '</span><span class="meta">' + esc(O.when(p.lastAt)) + '</span></div><h3 class="break">' + esc(p.title) + '</h3><p class="meta">' + esc([count(p.total, 'time', 'times'), p.people ? count(p.people, 'member', 'members') : 'not signed in', d.place && 'on ' + d.place].filter(Boolean).join(' · ')) + '</p><p class="meta break">' + esc(phoneLine(d)) + '</p>' +
          (o ? p.reports.map(function (r) { var y = r.details || {}; return '<div class="p-more"><p class="meta">' + esc(O.when(r.at)) + ' · ' + esc(phoneLine(y)) + '</p>' + ((y.trail || []).length ? '<p class="meta break">Steps: ' + esc(y.trail.join(' → ')) + '</p>' : '') + '<pre tabindex="0" aria-label="Technical details">' + esc(y.stack || y.message || 'No more details') + '</pre></div>'; }).join('') : '') +
          '<div class="actions">' + button(o ? 'Hide details' : 'Details', 'problemMore', { id: p.id }, 'sec') + button('Copy for Claude', 'problemCopy', { id: p.id }, 'sec') + button('Fixed', 'problemFixed', { id: p.id }, 'sec', 'pf:' + p.id) + '</div></article>';
      }).join('') : empty('No open problems. When Olora fails on any phone, it appears here by itself.')) + (x.fixed ? '<p class="meta">' + count(x.fixed, 'problem', 'problems') + ' marked fixed. One comes back here if a newer version still has it.</p>' : '') + server;
    });
  };
  O.DO.problemMore = function (el) { var id = el.getAttribute('data-id'); state.data.pOpen = state.data.pOpen === id ? null : id; O.render(); };
  O.DO.problemFixed = function (el) { var id = el.getAttribute('data-id'); send('POST', '/v1/admin/problems/' + id + '/fixed', {}, 'pf:' + id, 'Marked fixed', ['problems']); };
  O.DO.problemsAgain = function () { O.stale('problems'); O.render(); };
  O.DO.problemCopy = function (el) { var p = (O.state.data.problems && O.state.data.problems.open || []).filter(function (x) { return x.id === el.getAttribute('data-id'); })[0]; if (!p) return; navigator.clipboard.writeText(asText(p)).then(function () { O.toast('Copied. Paste it to Claude.', true); }, function () { O.toast('Copying is not allowed here.'); }); };
  var KIND = { national_id: 'ID card', passport: 'Passport', driving_licence: 'Driving licence', residence_permit: 'Residence permit', travel_document: 'Travel document' };
  // What this document is, and what software cannot say about it.
  function docFacts(k) { var p = k.profile; return '<h3>' + esc((KIND[k.docType] || 'Document') + (k.country ? ', ' + land(k.country) : '')) + '</h3>' + (p ? '<p class="meta">Expected: ' + esc(p.versions) + '. Issued by: ' + esc(p.authority) + '. ' + esc(p.limits) + '</p>' : ''); }
  /** Software could not read the document, so the reviewer reads what it would have checked. Nothing typed here is saved. */
  function byHand(k, c) {
    var r = k.report || {}; if (r.lines === 'read' || r.chip === 'genuine') return ''; var p = k.profile || {};
    return '<label for="ck-num">Document number (used once, so one document cannot confirm two accounts)</label><input id="ck-num" maxlength="40" autocomplete="off" required><label for="ck-exp">Valid until</label><input id="ck-exp" type="date">' + (p.expiry === 'sometimes' ? c('noexp', 'No expiry date is printed on it') : '') + (state.data.ckTwice ? c('twice', 'I looked at the birth date again and it is right') : '');
  }
  // Where a picture came from, as the server recorded it. The words of the app are never used.
  function cameFrom(k, side) { var s = (k.sources || {})[side]; return !s || !s.source ? '' : s.source === 'camera_capture' ? ' · Olora camera' : s.facts.note === 'none' ? ' · origin not known' : ' · from gallery'; }
  function sourceRows(k) {
    var any = ['document', 'document_back'].map(function (side) { var s = (k.sources || {})[side]; if (!s || !s.source) return ''; var f = s.facts || {}, did = [f.fromWidth ? f.fromWidth + ' × ' + f.fromHeight : f.width + ' × ' + f.height, String(f.format || '').toUpperCase(), f.upright && 'set upright', f.turned && 'turned by the member', f.cut && 'cut by the member', f.program && 'names an editing program'].concat((f.issues || []).map(function (i) { return { small: 'small', blurry: 'perhaps blurred', dark: 'dark', glare: 'perhaps a reflection' }[i]; })).filter(Boolean).join(', ');
      return '<li><span>' + (side === 'document' ? 'Document' : 'Back') + ', received ' + esc(O.when(s.receivedAt)) + '<br><span class="meta">' + esc(did) + '</span></span><strong>' + (s.source === 'camera_capture' ? 'Olora camera' : f.note === 'none' ? 'Not known' : 'From gallery') + '</strong></li>'; }).join('');
    var g = ['document', 'document_back'].some(function (x) { var s = (k.sources || {})[x]; return s && s.source === 'gallery_import'; });
    return any ? '<h3>Where the pictures came from</h3><ul class="ck-report">' + any + '</ul>' + (g ? '<p class="notice" role="note">An imported photo does not show that they have the document, or that it is genuine. Compare the face with the live picture. Ask for a camera picture if you need one.</p>' : '<p class="meta">“Olora camera” is how it reached us. A changed app could imitate it.</p>') : '';
  }
  function caseView(k) {
    var img = function (key, label) { return k.images[key] ? '<figure class="ck-ev' + (state.data.ckZoom === key ? ' big' : '') + '"><button type="button" class="ck-zoom" data-do="ckZoom" data-k="' + key + '" aria-pressed="' + (state.data.ckZoom === key) + '"><img alt="' + esc(label) + '. ' + (state.data.ckZoom === key ? 'Make smaller' : 'Make larger') + '" src="data:image/jpeg;base64,' + k.images[key] + '"></button><figcaption>' + esc(label) + '</figcaption></figure>' : ''; }, r = k.report || {}, doc = k.kind === 'document', d = state.draft['ck-d'] || 'approve', c = function (id, t) { return '<label class="switch"><input type="checkbox" id="ck-' + id + '"> <span>' + t + '</span></label>'; };
    var pick = function (list) { return '<label for="ck-r">Reason</label><select id="ck-r">' + list.map(function (o) { return '<option value="' + o[0] + '">' + esc(o[1]) + '</option>'; }).join('') + '</select>'; };
    if (k.taken) { if (d === 'approve') d = 'reject'; if (d === 'reject') R_REJECT.sort(function (a, b) { return (b[0] === 'document_already_used') - (a[0] === 'document_already_used'); }); }
    var used = !k.taken && !k.others.length ? '' : '<div class="notice" role="note"><strong>' + (k.taken ? 'This document already confirms another account' : 'This document was also sent by another account') + '</strong><p>' + (k.taken ? 'One document can confirm one account, so this one cannot be confirmed. It may be the same person with a second account, or someone using a document that is not theirs. The live face shows which.' : 'Nobody is confirmed with it yet. Compare the live face carefully: only the person on the document may be confirmed.') + '</p>' +
      (k.others.length ? '<ul class="evidence">' + k.others.map(function (o) { return '<li><strong>' + who(o) + '</strong><span>' + (o.blocked ? 'Blocked' : o.confirmed ? 'Confirmed with it' : 'Not confirmed') + '</span>' + button('Open', 'openMember', { id: o.userId }, 'link') + (o.confirmed && !o.blocked ? button('Take its confirmation back', 'ckFree', { id: o.userId, name: o.displayName }, 'link', 'ckf:' + o.userId) : '') + '</li>'; }).join('') + '</ul>' + (k.taken ? '<p>If the other account is the wrong one, take its confirmation back. The document is free again at once, and you can confirm this one.</p>' : '') : k.taken ? '<p>Not sure who it belongs to? Pass it to an administrator.</p>' : '') + '</div>';
    return button('← All checks', 'ckClose', {}, 'ghost back') + '<article class="card"><h3>' + who(k) + '</h3>' + (k.appealNote ? '<div class="msg"><span class="meta">Asks for another look:</span><br>' + esc(k.appealNote) + '</div>' : '') + (k.memberNote ? '<div class="msg"><span class="meta">They say:</span><br>' + esc(k.memberNote) + '</div>' : '') + '<div class="ck-evs">' + img('document', 'Document' + cameFrom(k, 'document')) + img('document_back', 'Back' + cameFrom(k, 'document_back')) + img('tilt_1', 'Tilted 1') + img('tilt_2', 'Tilted 2') + img('tilt_3', 'Tilted 3') + img('selfie', 'Live picture') + img('selfie_2', 'Live picture 2') + img('selfie_3', 'Live picture 3') + img('profile', 'Profile photo') + '</div>' +
      (doc ? sourceRows(k) + docFacts(k) + '<ul class="ck-report">' + (r.source === 'page' ? fact('Printed text, two readings agree', 'read', 'read') : fact(r.source === 'barcode' ? 'Barcode on the back' : 'Printed lines', r.lines, 'read')) + (r.stateSame === undefined ? '' : fact('Country chosen and on the document', r.stateSame, true, false) + fact('Kind chosen and on the document', r.kindSame, true, false)) + fact('18 or older, by the ' + (r.source === 'barcode' ? 'barcode' : r.source === 'page' ? 'printed text' : 'lines'), r.adult, true, false) + fact('Face: document and live', r.portrait, 'yes', 'no') + (k.legalName ? fact('Name typed (' + k.legalName + ') and document', r.legalName, 'exact', 'mismatch') + fact('Profile name and document', r.profileName, 'exact', 'mismatch') : '') + fact('Used on another account', r.usedElsewhere, false, true) + (r.secondPhoto && r.secondPhoto !== 'none' ? fact('Small second photo on the document', r.secondPhoto, 'yes') : '') + (r.tilted && r.tilted !== 'none' ? fact('Tilted pictures: same photo', r.tilted, 'yes') : '') + (r.printed ? '<li><span>Same values in the printed text</span><strong>' + esc([['number', 'number'], ['name', 'surname'], ['dob', 'birth date'], ['expiry', 'expiry']].map(function (q) { return q[1] + (r.printed[q[0]] ? ' ✓' : ' ?'); }).join(', ')) + '</strong></li>' : '') + (r.chip ? '</ul><h3>Chip</h3><ul class="ck-report">' + fact('Data on the chip', r.chip, 'genuine', /mismatch|invalid|revoked/.test(r.chip) ? r.chip : '') + (r.chip === 'genuine' ? fact('Same document as in the picture', r.chipSame, true, false) + fact('Face: chip and live', r.chipFace, 'yes', 'no') + fact('Original chip, not a copy', r.chipOriginal, 'yes', 'no') + fact('Cancelled certificates checked', r.chipCancelledChecked, true) + fact('Expired', r.chipExpired, false, true) : '') : '') + '</ul>' + '<details><summary>What to look for</summary><ul class="ck-facts"><li>Tap a picture to enlarge it.</li><li><strong>Swapped photo:</strong> a line, bubble or different paper around the photo; a stamp or pattern that stops at its edge; a small second photo of someone else.</li><li><strong>Copy or screen:</strong> in the tilted pictures nothing shiny changes, or you see pixels, stripes, a frame or a cursor.</li><li><strong>Changed text:</strong> letters of another size, weight or height; dates that differ from the lines at the bottom.</li><li><strong>Made by AI:</strong> broken small print, letters that are not letters, patterns that melt together.</li><li>Not sure? Ask for new pictures or the chip. Do not refuse on a guess.</li></ul></details>' + (r.fromFile || r.edited || r.colourless || r.sidesAlike ? '<p class="notice" role="note">' + [r.edited ? 'The picture file names an editing program' : '', r.fromFile ? 'The picture was chosen from a file, not taken in Olora' : '', r.sidesAlike ? 'Front and back look like the same picture' : '', r.colourless ? 'Hardly any colour: perhaps a black-and-white copy' : ''].filter(Boolean).join('. ') + '. A reason to look closer, not proof.</p>' : '') + '<p class="meta">' + (r.chip === 'genuine' ? 'The chip’s data is real and unchanged. Still compare the faces yourself.' : 'Without a genuine chip the computer cannot tell whether a document is real: look at the print, the edges, the photo and the font. “?” means the text was not found, which is common.') + '</p>' : '') +
      (r.person && r.person.length ? '<p class="notice" role="note"><strong>Why it was not automatic:</strong> ' + r.person.map(function (c) { return esc(PERSON[c] || c); }).join(', ') + '.</p>' : '') + used + (k.signals.length ? '<p class="notice" role="note">' + k.signals.map(function (s) { return esc(SIG[s] || s); }).join('. ') + '.</p>' : '') +
      '<form data-form="ckDecide" id="ckDecide"><label for="ck-d">Result</label><select id="ck-d">' + [['approve', 'Confirm'], ['again', 'Ask for new pictures'], ['reject', 'Do not accept']].filter(function (o) { return !(k.taken && o[0] === 'approve'); }).map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === d ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
      (d === 'approve' ? (doc ? c('document_photo_reviewed', 'I looked at the document and it looks genuine') + c('selfie_matches_document', 'The live picture and the document show the same person') + '<label for="ck-b">Date of birth on the document (used once, never saved)</label><input id="ck-b" type="date" required>' + byHand(k, c) +
        (k.wantsIdentity ? c('identity', 'Also confirm the identity: the name on the document is the profile name, “' + esc(k.displayName) + '”') : '') : c('live_person_seen', 'These look like camera pictures of a person, not of a photo or a screen') + (k.wantsPhoto ? c('selfie_matches_profile', 'The live pictures and the profile photo show the same person') : '') + '<p class="meta">Glasses, scars, a beard, make-up or a disability are never a reason to refuse. If you are not sure, ask for new pictures.</p>') : pick(d === 'again' ? R_AGAIN : doc ? R_REJECT : R_REJECT.filter(function (x) { return !/document|under/.test(x[0]); }))) +
      submit('Save', 'ckd') + '</form>' + (k.escalated ? '' : button('Not sure: pass to an administrator', 'ckEscalate', {}, 'link', 'cke')) + '<p class="meta">The pictures are deleted with your decision, or on ' + esc(O.when(k.deleteAt)) + '.</p></article>';
  }
  O.DO.ckZoom = function (el) { var k = el.getAttribute('data-k'); state.data.ckZoom = state.data.ckZoom === k ? null : k; O.render(); };
  function ckForget() { state.data.ckCase = state.data.ckZoom = null; state.data.ckTwice = false; ['ck-num', 'ck-exp'].forEach(function (x) { delete state.draft[x]; }); delete state.draft['ck-d']; delete state.draft['ck-b']; Object.keys(state.checks).forEach(function (k) { if (k.indexOf('ck-') === 0) delete state.checks[k]; }); }
  O.DO.ckOpen = function (el) { var id = el.getAttribute('data-id'); ckForget(); O.act(function () { return O.call('POST', '/v1/review/checks/' + id + '/open', {}).then(function (j) { state.data.ckCase = j.case; }); }, '', [], 'cko:' + id); };
  O.DO.ckClose = function () { ckForget(); O.stale('ckq'); O.render(); };
  O.DO.ckSeen = function (el) { var id = Number(el.getAttribute('data-id')); send('POST', '/v1/review/signals/seen', { id: id }, 'cks:' + id, 'Done', ['ckq']); };
  O.DO.ckRevoke = function (el) { var id = el.getAttribute('data-id'); send('POST', '/v1/review/members/' + id + '/revoke-check', { dimension: el.getAttribute('data-k'), reasonCode: 'issued_in_error' }, 'ckr:' + id, 'Taken back', ['ckq']); };
  /** An administrator found that the other account is the wrong one: its age and identity end, and the open case is read again. */
  O.DO.ckFree = function (el) {
    var id = el.getAttribute('data-id'), k = state.data.ckCase, gone = function (e) { if (!e || (e.code !== 'INVALID_STATE' && e.code !== 'NOT_FOUND')) throw e; }; // one of the two may not be confirmed
    O.sure('Take back the age and identity of ' + el.getAttribute('data-name') + '? They are told that something changed. Do this only if the document is not theirs.', 'Take back', function () {
      O.act(function () { return O.call('POST', '/v1/review/members/' + id + '/revoke-check', { dimension: 'age', reasonCode: 'new_evidence' }).catch(gone).then(function () { return O.call('POST', '/v1/review/identity/' + id + '/decision', { decision: 'revoke', reasonCode: 'new_evidence' }).catch(gone); }).then(function () { return O.call('POST', '/v1/review/checks/' + k.id + '/open', {}); }).then(function (j) { state.data.ckCase = j.case; delete state.draft['ck-d']; }); }, 'Taken back', ['ckq', 'idq'], 'ckf:' + id);
    });
  };
  O.DO.ckEscalate = function () { send('POST', '/v1/review/checks/' + state.data.ckCase.id + '/escalate', {}, 'cke', 'Passed on', ['ckq'], ckForget); };
  O.FORMS.ckDecide = function () {
    var k = state.data.ckCase, d = val('ck-d') || 'approve', b = { decision: d }, go = function () { send('POST', '/v1/review/checks/' + k.id + '/decision', b, 'ckd', 'Saved. The pictures were deleted.', ['ckq', 'idq'], ckForget); };
    if (d !== 'approve') b.reasonCode = val('ck-r');
    else if (k.kind === 'photo') { b.confirmed = ['live_person_seen', 'selfie_matches_profile'].filter(function (x) { return checked('ck-' + x); }); if (!b.confirmed.length) return O.toast('Confirm what you can see, or choose another result.'); }
    else { b.confirmed = ['document_photo_reviewed', 'selfie_matches_document'].filter(function (x) { return checked('ck-' + x); }); if (b.confirmed.length !== 2) return O.toast('Confirm both, or choose another result.'); b.dateOfBirth = val('ck-b'); if (document.getElementById('ck-num')) { b.documentNumber = val('ck-num').trim(); if (checked('ck-noexp')) b.noExpiry = true; else if (val('ck-exp')) b.expiryDate = val('ck-exp'); else return O.toast('Type the expiry date.'); if (checked('ck-twice')) b.dateChecked = true; if (b.documentNumber.length < 4) return O.toast('Type the document number.'); } if (k.wantsIdentity && checked('ck-identity')) { b.identity = true; b.expectedName = k.displayName; b.confirmed.push('name_matches_profile'); } }
    if (d === 'approve' && k.kind === 'document' && k.wantsIdentity && !b.identity) return O.sure('Confirm only the age? They also asked for their identity. It will be refused with “name does not match”. If the name is right, go back and switch on “Also confirm the identity”.', 'Only the age', go); // a forgotten switch must not refuse someone
    go();
  };

  O.DO.idClaim = function (el) { var id = el.getAttribute('data-id'); send('POST', '/v1/review/identity/' + id + '/claim', {}, 'idc:' + id, 'Assigned to you', ['idq']); };
  /** One tap: take the request if nobody has it, then ask the member for pictures. They are told, and the pictures come to the ordinary list. */
  O.DO.idPictures = function (el) {
    var id = el.getAttribute('data-id'), url = '/v1/review/identity/' + id;
    O.act(function () { return (el.getAttribute('data-k') ? O.call('POST', url + '/claim', {}) : Promise.resolve()).then(function () { return O.call('POST', url + '/decision', { decision: 'need_info', reasonCode: 'send_pictures' }); }); }, 'Asked for pictures', ['idq'], 'idd:' + id);
  };
  O.DO.idPick = function (el) { state.data.idPick = el.getAttribute('data-id') || null; delete state.draft['ir-d']; ['ir-b', 'ir-e'].forEach(function (k) { delete state.draft[k]; }); Object.keys(state.checks).forEach(function (k) { if (k.indexOf('ir-') === 0) delete state.checks[k]; }); O.render(); };
  O.FORMS.idDecisionForm = function (f) {
    var id = f.getAttribute('data-id'), d = f.getAttribute('data-decision') || val('ir-d') || 'approve', body = { decision: d };
    if (d === 'approve') { body.method = val('ir-m'); body.checks = Object.keys(CHECKS).filter(function (k) { return checked('ir-' + k); }); body.expectedName = ((state.data.idq || []).filter(function (q) { return q.userId === id; })[0] || {}).displayName; /* the name that stood beside the box they ticked */ body.dateOfBirth = val('ir-b'); if (val('ir-e').trim()) body.evidenceReference = val('ir-e').trim();
      if (body.checks.length !== Object.keys(CHECKS).length) { O.toast('Confirm every check, or choose another result.'); return; } }
    else body.reasonCode = val('ir-r');
    send('POST', '/v1/review/identity/' + id + '/decision', body, 'idd:' + id, 'Saved', ['idq', 'appeals'], function () { state.data.idPick = null; });
  };

  // ------------------------------------------------------------------ community review and analytics
  S.communities = function () {
    return O.loaded('Communities', [['commq', '/v1/review/communities', 'communities']], function (list) {
      if (!list.length) return empty('No communities to review.');
      return list.map(function (c) {
        var id = esc(c.id);
        return '<form class="card" data-form="commDecisionForm" id="cd-' + id + '" data-id="' + id + '"><div class="row"><h3>' + esc(c.name) + '</h3><span class="pill mute">' + esc(cap1(c.status)) + (c.verified ? ' · verified' : '') + '</span></div><p class="meta">' + esc(cap1(c.type)) + (c.location ? ' · ' + esc(c.location) : '') + (c.institutionName ? ' · ' + esc(c.institutionName) : '') + '</p><p class="sub">' + esc(c.description) + '</p>' +
          '<label for="cds-' + id + '">Status</label><select id="cds-' + id + '">' + opts(['approved', 'rejected', 'suspended'], c.status === 'pending' ? 'approved' : c.status) + '</select><label class="switch"><input type="checkbox" id="cdv-' + id + '"' + (c.verified ? ' checked' : '') + '> <span>Verified: I confirmed that the people running it represent it</span></label>' + submit('Save', 'cd:' + c.id) + '</form>';
      }).join('');
    });
  };
  O.FORMS.commDecisionForm = function (f) { var id = f.getAttribute('data-id'); send('POST', '/v1/review/communities/' + id + '/decision', { status: val('cds-' + id), verified: checked('cdv-' + id) }, 'cd:' + id, 'Saved', ['commq', 'comm'], function () { delete state.checks['cdv-' + id]; delete state.draft['cds-' + id]; }); };

  var COUNTS = { registered: 'Registered people', active: 'Active in the window', completedProfiles: 'Completed profiles', verifiedContacts: 'Confirmed emails', activeCommunities: 'Active communities', mutualConnections: 'Mutual connections', successfulDiscoveries: 'People confirmed as found', introductionRequests: 'Introduction requests',
    acceptedIntroductions: 'Accepted introductions', invitationsCreated: 'Invitation links created', membersFromInvitations: 'New members from invitations', communityJoins: 'Community joins', impersonationReports: 'Impersonation reports' };
  S.analytics = function () {
    return O.loaded('Pilot analytics', [['analytics', '/v1/analytics', 'analytics']], function (d) {
      function pct(v) { return v === null ? 'Not enough data' : v + '%'; }
      function rows(list) { return '<dl class="stats">' + list.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>'; }).join('') + '</dl>'; }
      var list = function (h, sub, r) { return '<div class="card"><h2>' + h + '</h2><p class="meta">' + sub + '</p>' + rows(r) + '</div>'; }, f = d.funnel, s = d.discovery;
      return (f ? '<div class="card hl"><h2>Weekly meaningful connections</h2><p class="big">' + esc(d.weeklyMeaningfulConnections) + '</p><p class="meta">New connections both people confirmed, plus introductions everyone agreed to, in the last 7 days. The week before: ' + esc(d.previousWeek) + '.</p></div>' +
        list('New members', 'Joined in the last ' + esc(d.windowDays) + ' days, and how far they have come.', [['Joined', f.joined], ['Asked someone', f.asked], ['Connected', f.connected], ['Introduced', f.introduced]]) +
        list('Finding people', 'Daily totals only. Nobody’s views are recorded.', [['Suggestions shown', s.suggestionsShown], ['Nothing to suggest', s.nothingToSuggest], ['Profiles opened', s.profilesOpened], ['Connection requests', s.connectionRequests]]) : '') +
        '<div class="card hl"><h2>Successful introductions between the correct people</h2><p class="big">' + esc(d.successfulIntroductions) + '</p><p class="meta">Accepted, and both ends confirmed they connected. Reported as the wrong person: ' + esc(d.wrongPersonReports) + '.</p></div>' +
        '<div class="card"><h2>Totals</h2>' + rows(Object.keys(COUNTS).map(function (k) { return [COUNTS[k], d.counts[k]]; })) + '<h2>Rates</h2>' + rows([['Invitation links that brought a new member', pct(d.rates.inviteConversionPercent)], ['Introduction acceptance', pct(d.rates.acceptancePercent)], ['Profile completion', pct(d.rates.profileCompletionPercent)]]) +
        '<p class="meta">Whole-service totals only. Small numbers are shown as “&lt;5”. Activity and discovery cover ' + d.windowDays + ' days. Updated ' + esc(O.when(d.generatedAt)) + '.</p>' + button('Refresh', 'retry', { k: 'analytics' }, 'sec') + '</div>';
    });
  };

  // One "Admin" row in Profile; everything else lives inside Admin, grouped by what the work is.
  // Related tools share one entry and a switch at the top, so the home page stays short: Reports+Appeals, the three verification queues, and the two university lists.
  var CLUSTERS = [
    ['Reports and appeals', 'Open reports, decisions and appeals', ['reports', 'appeals']],
    ['Verification', 'Photo, age and identity checks', ['checks', 'identity', 'chips']],
    ['Universities', 'Requests for missing universities', ['directory']],
  ];
  var ADMIN_GROUPS = [
    ['People and safety', ['members', 'Reports and appeals']],
    ['Verification', ['Verification', 'Universities']],
    ['Community and product', ['problems', 'feedback', 'communities', 'updates', 'analytics']],
  ];
  var clusterOf = function (k) { return CLUSTERS.filter(function (c) { return c[2].indexOf(k) >= 0; })[0]; };
  var TAB_NOTE = { members: 'Search, block, choose admins and reviewers', reports: 'Open reports and decisions', appeals: 'Appeals against decisions', checks: 'Cases waiting for a decision', feedback: 'What members say and what is broken', identity: 'Checks done in a live meeting', chips: 'Country certificates for passport chips', directory: 'Requests for missing universities', communities: 'Proposals and members', updates: 'Publish app versions', problems: 'Crashes and failures, reported by the app', analytics: 'Whole-service totals' };
  O.addHub('profile', function () {
    var a = access() || O.accessHint();
    return a && (a.staffRoles.length) ? '<div class="card list admin-entry"><button type="button" class="rowlink stack" data-do="go" data-to="staff" data-arg="home"><span><strong>Admin</strong><small>Members, reports, reviews, communities, updates</small></span></button></div>' : '';
  });
  O.views.staff = function (section) {
    var a = access(); if (!a && String(state.load.trust).indexOf('err:') !== 0) { a = O.accessHint(); if (a && !a.staffRoles.length) a = null; }
    if (!a) return O.subHeader('', 'Admin') + O.loaded('Admin', [['trust', '/v1/trust', 'trust']], function () { return ''; });
    var allowed = TABS.filter(function (t) { return t[2](a); });
    if (!allowed.length) return O.subHeader('', 'Admin') + empty('You do not have staff or administrator access.');
    var current = allowed.filter(function (t) { return t[0] === section; })[0];
    var byKey = function (k) { return allowed.filter(function (t) { return t[0] === k; })[0]; };
    if (!current) { // the Admin home: a few grouped rows, only what this person may open
      var row = function (key, title, note) { return '<button type="button" class="rowlink stack" data-do="staffSection" data-k="' + key + '"><span><strong>' + esc(title) + '</strong><small>' + esc(note) + '</small></span></button>'; };
      return O.subHeader('', 'Admin', 'Everything for running OLOra, in one place.') + ADMIN_GROUPS.map(function (g) {
        var rows = g[1].map(function (name) {
          var c = CLUSTERS.filter(function (x) { return x[0] === name; })[0];
          if (c) { var first = c[2].map(byKey).filter(Boolean)[0]; return first ? row(first[0], c[0], c[1]) : ''; }
          var t = byKey(name); return t ? row(t[0], t[1], TAB_NOTE[t[0]] || '') : '';
        }).join('');
        return rows ? '<div class="card list"><h2>' + esc(g[0]) + '</h2>' + rows + '</div>' : '';
      }).join('');
    }
    var cl = clusterOf(current[0]), pick = '';
    if (cl) { var sibs = cl[2].map(byKey).filter(Boolean); if (sibs.length > 1) pick = '<nav class="chips segmented" aria-label="' + esc(cl[0]) + '">' + sibs.map(function (t) { return '<button type="button" class="chip' + (t[0] === current[0] ? ' on' : '') + '" aria-pressed="' + (t[0] === current[0]) + '" data-do="staffSection" data-k="' + t[0] + '">' + esc(t[1]) + '</button>'; }).join('') + '</nav>'; }
    return '<button type="button" class="ghost back" data-do="staffSection" data-k="home">← Admin</button><header class="page"><h1 tabindex="-1" data-heading>' + esc(cl ? cl[0] : current[1]) + '</h1></header>' + pick + S[current[0]](a);
  };

  // ------------------------------------------------------------------ university directory (administrators): requests for institutions that are missing
  S.directory = function () {
    return O.loaded('Requests', [['dirsub', '/v1/admin/directory/submissions', 'submissions']], function (list) {
      if (!list.length) return empty('No university requests are waiting. Requests appear here when someone cannot find their university.');
      return '<div class="card list">' + list.map(function (s) {
        return '<div class="route"><div><strong>' + esc(s.name) + '</strong><p class="meta">' + esc(s.country) + ' · <span class="break">' + esc(s.website) + '</span></p></div><div class="actions">' +
          '<button type="button" data-do="dirDecide" data-id="' + esc(s.id) + '" data-k="1">Add to the list</button><button type="button" class="ghost" data-do="dirDecide" data-id="' + esc(s.id) + '" data-k="0">Decline</button></div></div>'; }).join('') +
        '</div><p class="meta">Check the website is the institution\u2019s own before adding it. Added entries are marked unconfirmed in the data and show no badge.</p>';
    });
  };
  O.DO.dirDecide = function (el) { var id = el.getAttribute('data-id'), yes = el.getAttribute('data-k') === '1'; send('POST', '/v1/admin/directory/submissions/' + id + '/decision', { approve: yes }, 'dirdec:' + id, yes ? 'Added' : 'Declined', ['dirsub']); };
  // ------------------------------------------------------------------ app updates (administrators): what installed apps will download
  var OTA = { m: null, err: '', busy: false, at: 0 };
  function otaLoad() {
    var src = (O.cfg || {}).otaUrl; if (!src || OTA.busy) return; OTA.busy = true; OTA.err = '';
    fetch(src + (src.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('status ' + r.status); return r.json(); })
      .then(function (m) { OTA.m = m; OTA.at = Date.now(); }, function () { OTA.m = null; OTA.err = 'The update file could not be read. Check that it is published at the address above.'; })
      .then(function () { OTA.busy = false; O.render(); });
  }
  S.updates = function () {
    var src = (O.cfg || {}).otaUrl, mine = window.APP_BUILD || {}, m = OTA.m;
    if (!src) return releaseCard() + '<div class="card"><h2>App updates</h2><p class="meta">Over-the-air updates are not switched on for this build. Set OTA_URL when building the website.</p></div>';
    if (!m && !OTA.err && !OTA.busy) setTimeout(otaLoad, 0);
    var live = m ? (mine.version && m.version === mine.version ? 'In step: apps download the same version this website runs.' : Date.parse(mine.builtAt) > Date.parse(m.builtAt) ? 'This website is newer than the published update. Publish it so apps get it.' : 'The published update is newer than this page. Reload to see the latest website.') : '';
    var rows = m ? '<dl class="stats"><div><dt>Live version</dt><dd>' + esc(m.version) + '</dd></div><div><dt>Built</dt><dd>' + esc(O.when(m.builtAt)) + '</dd></div><div><dt>Size</dt><dd>' + esc(m.size ? Math.round(m.size / 1024) + ' KB' : 'Unknown') + '</dd></div>' +
      '<div><dt>Lowest app build allowed</dt><dd>' + esc(m.minApkBuild || 'Any') + '</dd></div><div><dt>Newest app build</dt><dd>' + esc(m.latestApkBuild || 'Not set') + '</dd></div><div><dt>Files tracked</dt><dd>' + esc(m.files ? Object.keys(m.files).length : 'Not recorded') + '</dd></div></dl>' +
      (m.notes ? '<h2>What apps are told</h2><p>' + esc(m.notes) + '</p>' : '<p class="meta">No release note is set. Apps work out “what is new” from the files that changed.</p>') +
      '<p class="meta">' + esc(live) + '</p>' + (m.apkUrl ? '<p class="meta">App download: ' + esc(m.apkUrl) + '</p>' : '<p class="meta">No app download address is set. Apps too old for an update are not offered a new one.</p>') : '';
    return releaseCard() + '<div class="card"><h2>App updates</h2><p class="meta">Installed apps check ' + esc(src) + ' and download newer web files quietly. They switch when the person taps Restart.</p>' + (OTA.busy && !m ? '<p class="meta">Reading the update file…</p>' : '') + (OTA.err ? '<p class="empty">' + esc(OTA.err) + '</p>' : '') + rows +
      button('Check again', 'otaRefresh', {}, 'sec') + '</div>' +
      '<div class="card"><h2>How to publish</h2><ol class="plain"><li>Build the website with OTA_URL, ANDROID_APK_URL and PUSH_NATIVE set as needed.</li><li>Upload the whole dist folder, including ota/manifest.json and the version zip.</li><li>Come back here and check again. Apps pick it up within half an hour, or at their next start.</li></ol><p class="meta">Publishing is part of the build, so it cannot be done from this screen. Native changes (new plugins, permissions, push) need a new app file.</p></div>';
  };
  // Upload an app file (APK) from the phone's storage: ticket, send the file straight to storage, then publish.
  var REL = { list: null, busy: false };
  function relLoad() { if (REL.busy || REL.list) return; REL.busy = true; call('GET', '/v1/admin/app/releases').then(function (j) { REL.list = j.result || j; }, function () { REL.list = { enabled: false, releases: [] }; }).then(function () { REL.busy = false; O.render(); }); }
  function releaseCard() {
    relLoad(); var r = REL.list;
    if (!r) return '<div class="card"><h2>Upload the app</h2><p class="meta">Loading…</p></div>';
    var last = r.releases && r.releases[0], mb = function (n) { return (n / 1048576).toFixed(1) + ' MB'; };
    var hist = (r.releases || []).map(function (x) { return '<li><strong>' + esc(x.version) + '</strong> <span class="meta">build ' + esc(x.build) + ' · ' + esc(mb(x.sizeBytes)) + ' · ' + esc(O.when(x.createdAt)) + '</span></li>'; }).join('');
    if (!r.enabled) return '<div class="card"><h2>Upload the app</h2><p class="meta">Uploading is not switched on. Add SUPABASE_SERVICE_ROLE_KEY to the API’s settings, then reload.</p>' + (hist ? '<ul class="plain">' + hist + '</ul>' : '') + '</div>';
    return '<form class="card" id="releaseForm" data-form="releaseForm"><h2>Upload the app</h2><p class="meta">New versions built by APKForge appear here by themselves. To add one by hand, choose the .apk on this phone.' + (last ? ' Newest so far: ' + esc(last.version) + ' (build ' + esc(last.build) + ').' : ' <strong>Nothing is uploaded yet, so the website has no download.</strong>') + '</p>' +
      '<label for="rf">App file (.apk)</label><input id="rf" type="file" accept=".apk,application/vnd.android.package-archive" required><p class="meta" id="rs" role="status">' + esc(REL.note || 'Build number and version are read from the file.') + '</p>' +
      '<label for="rb">Build number</label><input id="rb" inputmode="numeric" pattern="[0-9]+" required placeholder="' + esc(last ? last.build + 1 : '1') + '"><p class="meta">Must be higher than the last one. It is the versionCode of this app file.</p>' +
      '<label for="rv">Version</label><input id="rv" required maxlength="30" placeholder="1.2.0">' +
      '<label for="rn">What is new (optional)</label><input id="rn" maxlength="400" placeholder="One short sentence">' +
      (busy('release') ? '<p class="meta" role="status">' + esc(REL.say || 'Working…') + '</p>' : '') + submit('Upload and publish', 'release') + (hist ? '<h2>Earlier uploads</h2><ul class="plain">' + hist + '</ul>' : '') + '</form>';
  }
  // ---- reads package, version, build number and signing key from the app file itself, so that nothing has to be typed or can be typed wrong
  function bytes(file, a, b) { return file.slice(a, b).arrayBuffer().then(function (x) { return new DataView(x); }); }
  function apkInfo(file) {
    var N = file.size, tail = Math.min(N, 66000), out = {};
    return bytes(file, N - tail, N).then(function (t) {
      var e = tail - 22; while (e >= 0 && t.getUint32(e, true) !== 0x06054b50) e--; if (e < 0) throw new Error('zip');
      var size = t.getUint32(e + 12, true), at = t.getUint32(e + 16, true);
      return Promise.all([bytes(file, at, at + size), bytes(file, Math.max(0, at - 65536), at)]);
    }).then(function (r) {
      out.key = signer(r[1]); var d = r[0], p = 0, name = 'AndroidManifest.xml';
      while (p + 46 <= d.byteLength && d.getUint32(p, true) === 0x02014b50) {
        var n = d.getUint16(p + 28, true), s = ''; if (n === name.length) for (var i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(p + 46 + i));
        if (s === name) { var how = d.getUint16(p + 10, true), len = d.getUint32(p + 20, true), off = d.getUint32(p + 42, true); return bytes(file, off, off + 30).then(function (h) { var st = off + 30 + h.getUint16(26, true) + h.getUint16(28, true), part = file.slice(st, st + len); return how === 0 ? part.arrayBuffer() : new Response(part.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer(); }); }
        p += 46 + n + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
      }
      throw new Error('manifest');
    }).then(function (b) {
      var v = new DataView(b), p = 8, texts = [], ids = [];
      while (p + 8 <= v.byteLength) {
        var kind = v.getUint16(p, true), size = v.getUint32(p + 4, true); if (size < 8) break;
        if (kind === 0x0001) texts = strings(v, p); else if (kind === 0x0180) { for (var i = p + 8; i < p + size; i += 4) ids.push(v.getUint32(i, true)); }
        else if (kind === 0x0102) { // the first element is <manifest>
          var ext = p + 16, at = ext + v.getUint16(ext + 8, true), step = v.getUint16(ext + 10, true), count = v.getUint16(ext + 12, true);
          for (var k = 0; k < count; k++, at += step) { var nm = v.getUint32(at + 4, true), type = v.getUint8(at + 15), val = v.getUint32(at + 16, true); if (ids[nm] === 0x0101021b) out.build = val; else if (ids[nm] === 0x0101021c && type === 3) out.version = texts[val]; else if (texts[nm] === 'package') out.pack = texts[val]; }
          return out;
        }
        p += size;
      }
      throw new Error('manifest');
    }).then(function () { return out.key ? crypto.subtle.digest('SHA-256', out.key).then(function (h) { out.key = Array.prototype.map.call(new Uint8Array(h), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('').toUpperCase(); return out; }) : out; });
  }
  function strings(v, p) {
    var n = v.getUint32(p + 8, true), utf8 = (v.getUint32(p + 16, true) & 256) !== 0, base = p + v.getUint32(p + 20, true), first = p + v.getUint16(p + 2, true), out = [];
    for (var i = 0; i < n; i++) { var o = base + v.getUint32(first + i * 4, true), len; if (utf8) { o += v.getUint8(o) & 128 ? 2 : 1; len = v.getUint8(o); if (len & 128) { len = (len & 127) << 8 | v.getUint8(o + 1); o++; } o++; } else { len = v.getUint16(o, true) * 2; o += 2; } out.push(new TextDecoder(utf8 ? 'utf-8' : 'utf-16le').decode(new Uint8Array(v.buffer, v.byteOffset + o, len))); }
    return out;
  }
  /** The first certificate in the signing block (APK Signature Scheme v2 or v3), or null when there is none to read. */
  function signer(v) {
    try {
      var end = v.byteLength, len = v.getUint32(end - 24, true), p = end - len, u = function (o) { return v.getUint32(o, true); }; if (u(end - 16) !== 0x204b5041) return null; // "APK "
      while (p < end - 24) { var id = u(p + 8), size = u(p); if (id === 0x7109871a || id === 0xf05368c0) { var data = p + 12 + 4 + 4 + 4, certs = data + 4 + u(data), one = certs + 4; return new Uint8Array(v.buffer.slice(v.byteOffset + one + 4, v.byteOffset + one + 4 + u(one))); } p += 8 + size; }
    } catch (e) { /* not readable */ } return null;
  }
  O.APK_INFO = apkInfo; var OWN_KEYS = ['D31CF2F41D9634DDBEF767161BFB4A3C9B7760C15B2383B977A0BC63A72022BA', '612AC19B64D73038D39FAD428E7AEAE4F04D8B2A13C0560B6C9D908E5D16DB09']; // the same list as android-signing.json (a test compares them)
  document.addEventListener('change', function (ev) {
    if (!ev.target || ev.target.id !== 'rf') return; var f = ev.target.files && ev.target.files[0]; if (!f) return;
    var say = function (x) { REL.note = x; var e = document.getElementById('rs'); if (e) e.textContent = x; }, set = function (id, x) { var i = document.getElementById(id); if (i) { i.value = x; i.dispatchEvent(new Event('input', { bubbles: true })); } };
    REL.bad = ''; say('Reading the file…');
    apkInfo(f).then(function (i) {
      if (i.pack !== 'com.heyolora.app') REL.bad = 'This is another app (' + i.pack + '), not Olora.';
      else if (i.key && OWN_KEYS.indexOf(i.key) < 0) REL.bad = 'This file is signed with another key. Phones that have Olora could not update to it. Use the file from APKForge.';
      if (REL.bad) { say(REL.bad); return; }
      if (!(i.build >= 1)) throw new Error('build');
      set('rb', String(i.build)); if (i.version) set('rv', i.version); say('Olora ' + (i.version || '') + ', build ' + i.build + '. Ready to upload.');
    }).catch(function () { say('The numbers could not be read here. Type them in below.'); });
  });
  O.FORMS.releaseForm = function () {
    var f = document.getElementById('rf'), file = f && f.files && f.files[0], build = parseInt(val('rb'), 10), version = val('rv').trim(), notes = val('rn').trim();
    if (!file) { O.toast('Choose the app file first.'); return; }
    if (!/\.apk$/i.test(file.name) || file.size < 1000000) { O.toast('That does not look like an app file.'); return; }
    if (REL.bad) { O.toast(REL.bad); return; }
    if (!(build >= 1)) { O.toast('Enter the build number.'); return; }
    O.run(function () {
      REL.say = 'Getting an upload link…';
      return call('POST', '/v1/admin/app/ticket', { build: build }).then(function (t) {
        var up = t.result || t; REL.say = 'Uploading ' + (file.size / 1048576).toFixed(1) + ' MB…'; O.render();
        var body = new FormData(); body.append('cacheControl', '3600'); body.append('', file);
        return fetch(up.uploadUrl, { method: 'PUT', body: body, headers: { 'x-upsert': 'true' } }).then(function (r) { if (!r.ok) throw { code: 'UPLOAD_FAILED' }; });
      }).then(function () { REL.say = 'Checking and publishing…'; O.render(); return call('POST', '/v1/admin/app/publish', { build: build, version: version, notes: notes }); })
        .then(function () { REL.list = null; REL.note = ''; OTA.m = null; O.toast('Published. Installed apps will be told.', true); })
        .catch(function (e) {
          if (e && e.code === 'INVALID_STATE') O.toast('That build number is not higher than the last one.');
          else if (e && e.code === 'UPLOAD_FAILED') O.toast('The upload did not finish. Try again on a steadier connection.');
          else if (e && e.code === 'NOT_FOUND') O.toast('The file did not arrive in storage. Try again.');
          else if (e && e.code === 'DELIVERY_UNAVAILABLE') O.toast('Uploading is not switched on for this server.');
          else O.toast('Could not publish. Nothing was changed.');
        });
    }, 'release');
  };
  O.DO.otaRefresh = function () { OTA.m = null; OTA.err = ''; OTA.busy = false; otaLoad(); O.render(); };
  var FRESH = { directory: ['dirsub'], reports: ['mq:'], appeals: ['appeals'], checks: ['ckq'], feedback: ['afb'], identity: ['idq'], communities: ['commq'], analytics: ['analytics'] };
  O.DO.staffSection = function (el) { var k = el.getAttribute('data-k'); if (state.sub) { state.sub.arg = k; state.data.idPick = null; state.data.newCode = null; O.staleLike.apply(null, FRESH[k] || []); O.render(); } };
}(window.Olora));
