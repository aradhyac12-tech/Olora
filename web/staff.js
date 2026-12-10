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
      if (e && e.code === 'CONFLICT_OF_INTEREST') O.toast('Someone else has to decide this one: you are involved in it.'); else if (e && e.code === 'INVALID_STATE') { O.staleLike.apply(null, prefixes || []); O.toast('This changed since you opened it. Please check again.'); } else throw e; }); }, key);
  }
  function access() { var t = O.res('trust', '/v1/trust', 'trust'); return t && t.access; }
  function has(a, role) { return a.staffRoles.indexOf('admin') >= 0 || a.staffRoles.indexOf(role) >= 0; }
  var TABS = [
    ['members', 'Members', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['reports', 'Reports', function (a) { return has(a, 'moderator'); }],
    ['appeals', 'Appeals', function (a) { return has(a, 'moderator') || has(a, 'identity_reviewer'); }],
    ['identity', 'Identity checks', function (a) { return has(a, 'identity_reviewer'); }],
    ['affiliations', 'Affiliations', function (a) { return a.institutionAdmin || has(a, 'identity_reviewer'); }],
    ['institutions', 'Institutions', function (a) { return a.institutionAdmin || has(a, 'admin'); }],
    ['university', 'University evidence', function (a) { return a.staffRoles.indexOf('verification_reviewer') >= 0; }],
    ['directory', 'University directory', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['communities', 'Communities', function (a) { return has(a, 'admin'); }],
    ['updates', 'App updates', function (a) { return a.staffRoles.indexOf('admin') >= 0; }],
    ['analytics', 'Pilot analytics', function (a) { return has(a, 'analyst'); }],
  ];
  var S = Object.create(null);

  // ------------------------------------------------------------------ members (administrators)
  var LENGTHS = [['7', 'For 7 days'], ['30', 'For 30 days'], ['90', 'For 90 days'], ['', 'Until I unblock them']];
  function found() { return state.data.members || (state.data.members = { q: '', only: false, list: null, error: '', run: 0, more: false }); }
  /** Searching is a POST, so that what is typed never appears in an address. */
  function findMembers(append) {
    var m = found(), run = ++m.run;
    m.error = ''; m.loading = true; if (!append) m.list = null;
    O.render();
    call('POST', '/v1/admin/members/search', { query: m.q, blockedOnly: m.only, offset: append && m.list ? m.list.length : 0 }).then(function (j) {
      if (run !== m.run) return;
      var r = j.result; m.list = append && m.list ? m.list.concat(r.members) : r.members; m.more = r.more; m.total = r.total; m.blockedTotal = r.blockedTotal;
    }, function (e) { if (run === m.run) m.error = O.explain(e); }).then(function () { if (run === m.run) { m.loading = false; O.render(); } });
  }
  function blockedPill(b) { return b ? '<span class="pill bad">Blocked' + (b.until ? ' until ' + esc(O.when(b.until)) : '') + '</span>' : ''; }
  S.members = function () {
    var m = found();
    if (m.list === null && !m.loading && !m.error) setTimeout(function () { if (m.list === null && !m.loading && !m.error) findMembers(); }, 0);
    var form = '<form class="find" id="memberSearch" role="search"><label for="mq" class="sr">Search members</label><div class="searchbar"><input id="mq" type="search" maxlength="120" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Name, username, email or number" value="' + esc(m.q) + '"><button type="submit">Search</button></div></form>' +
      '<div class="chips segmented" role="group" aria-label="Which members">' + [['', 'Everyone', m.total], ['blocked', 'Blocked', m.blockedTotal]].map(function (k) { var on = (k[0] === 'blocked') === m.only; return '<button type="button" class="chip' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-do="memberFilter" data-k="' + k[0] + '">' + k[1] + (k[2] === undefined ? '' : ' ' + k[2]) + '</button>'; }).join('') + '</div>';
    if (m.error) return form + '<div class="card"><p class="empty" role="alert">' + esc(m.error) + '</p>' + button('Try again', 'memberRetry', {}, 'sec') + '</div>';
    if (m.list === null) return form + O.skeleton('', 'people');
    if (!m.list.length) return form + empty(m.q ? 'Nobody matches that.' : m.only ? 'Nobody is blocked.' : 'No members yet.');
    return form + '<div class="card list members">' + m.list.map(function (x) {
      return '<button type="button" class="rowlink" data-do="openMember" data-id="' + esc(x.id) + '"><span><span class="what">' + esc(x.displayName) + '</span><span class="meta">' + (x.username ? '@' + esc(x.username) + ' · ' : '') + 'joined ' + esc(O.when(x.joinedAt)) + '</span></span>' + (x.isAdmin ? '<span class="pill mute">Admin</span>' : blockedPill(x.blocked)) + '</button>';
    }).join('') + '</div>' + (m.more ? button(m.loading ? 'Loading…' : 'Show more', 'memberMore', {}, 'sec') : '');
  };
  O.FORMS.memberSearch = function () { found().q = val('mq').trim(); findMembers(); };
  O.DO.memberFilter = function (el) { found().only = el.getAttribute('data-k') === 'blocked'; findMembers(); };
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
      var head = '<div class="card"><div class="row"><div><h2>' + esc(x.displayName) + '</h2><p class="meta">' + (x.username ? '@' + esc(x.username) + ' · ' : '') + 'joined ' + esc(O.when(x.joinedAt)) + (x.lastActiveOn ? ' · last active ' + esc(O.when(x.lastActiveOn)) : '') + '</p></div>' + (x.isAdmin ? '<span class="pill mute">Admin</span>' : blockedPill(x.blocked)) + '</div>' +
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
      return head + action + past;
    });
  };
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
  var ACTIONS = ['dismiss', 'request_info', 'restrict_profile', 'suspend_temporary', 'suspend_introductions', 'suspend_permanent', 'remove_affiliation', 'revoke_identity'];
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
      var affs = r.affiliations.filter(function (a) { return a.status === 'verified' || a.status === 'pending'; });
      function list(title, items) { return items.length ? '<h3>' + title + '</h3><ul class="evidence">' + items.join('') + '</ul>' : ''; }
      var facts = '<div class="card"><h2>' + esc(r.reportedName) + '</h2>' + (r.reportedUsername ? '<p class="meta">@' + esc(r.reportedUsername) + '</p>' : '') + '<p class="sub">' + esc(cap1(r.reason)) + ' · ' + esc(r.status) + '</p>' +
        (r.details ? '<div class="msg">' + esc(r.details) + '</div>' : '<p class="meta">No explanation given.</p>') +
        (r.evidenceUrl ? '<p class="meta">Link supplied by the reporter (open with care): <span class="break">' + esc(r.evidenceUrl) + '</span></p>' : '') +
        (r.infoRequest ? '<p class="meta">You asked:</p><div class="msg">' + esc(r.infoRequest) + '</div>' : '') + (r.reporterReply ? '<p class="meta">Reporter replied:</p><div class="msg">' + esc(r.reporterReply) + '</div>' : '') +
        '<p class="meta">Identity check: ' + esc(words(r.identityStatus)) + '. The reporter’s identity is not shown here.</p>' +
        list('Affiliations', r.affiliations.map(function (a) { return '<li><strong>' + esc(a.institution) + '</strong><span class="meta">' + esc(a.label) + ' · ' + esc(a.status) + '</span></li>'; })) +
        list('Restrictions in force', r.restrictions.map(function (x) { return '<li><strong>' + esc(cap1(x.kind)) + '</strong><span class="meta">since ' + esc(O.when(x.since)) + (x.endsAt ? ', until ' + esc(O.when(x.endsAt)) : '') + '</span>' +
          '<form data-form="liftForm" id="lift-' + esc(x.id) + '" data-id="' + esc(x.id) + '" data-report="' + esc(id) + '"><label for="lr-' + esc(x.id) + '">Reason for lifting</label><input id="lr-' + esc(x.id) + '" minlength="3" maxlength="500" required>' + submit('Lift restriction', 'lift:' + x.id, 'sec small') + '</form></li>'; })) + '</div>';
      var action = '<form class="card" id="actionForm" data-id="' + esc(id) + '"><h2>Decide</h2><label for="ma">Action</label><select id="ma">' + opts(ACTIONS.filter(function (a) { return a !== 'remove_affiliation' || affs.length; }), act) + '</select>' +
        (act === 'remove_affiliation' ? '<label for="mt">Affiliation to remove</label><select id="mt">' + affs.map(function (a) { return '<option value="' + esc(a.id) + '">' + esc(a.institution) + '</option>'; }).join('') + '</select>' : '') +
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
  O.changeHooks.push(function (e) { if (e.id === 'ma' || e.id === 'ir-d') { state.draft[e.id] = e.value; O.render(); } });
  O.FORMS.noteForm = function (f) { var id = f.getAttribute('data-id'); send('POST', '/v1/moderation/reports/' + id + '/notes', { note: val('mn').trim() }, 'modnote', 'Note saved', ['mr:'], function () { O.clearDraft('mn'); }); };
  O.FORMS.actionForm = function (f) {
    var id = f.getAttribute('data-id'), a = val('ma') || 'dismiss', body = { action: a, reason: val('mr').trim() };
    if (a === 'remove_affiliation') body.targetId = val('mt');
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
  var CHECKS = { document_viewed_live: 'I saw the identity document live', person_matches_document: 'The person matched the document', name_matches_profile: 'The name matched the profile' };
  var METHODS = ['live_video_document_check', 'in_person_document_check'];
  var REASONS = { reject: ['document_not_acceptable', 'person_mismatch', 'name_mismatch', 'could_not_complete_check', 'suspected_fraud', 'other'], need_info: ['schedule_live_check', 'name_clarification', 'other'], revoke: ['new_evidence', 'issued_in_error', 'impersonation_confirmed', 'name_changed', 'other'] };
  S.identity = function () {
    return O.loaded('Identity checks', [['idq', '/v1/review/identity', 'queue']], function (list) {
      if (!list.length) return empty('No identity checks are waiting.');
      return list.map(function (q) {
        var u = esc(q.userId), h = '<article class="card"><div class="row"><h3>' + who(q) + '</h3><span class="pill mute">' + esc(cap1(q.status)) + '</span></div><p class="meta">Requested ' + esc(O.when(q.requestedAt)) + (q.assigned ? (q.assignedToMe ? ' · assigned to you' : ' · assigned to another reviewer') : '') + '</p>';
        if (q.status === 'requested' || (q.status !== 'verified' && !q.assigned)) h += button('Take this check', 'idClaim', { id: q.userId }, 'sec', 'idc:' + q.userId);
        else if (q.status === 'verified') h += button('Revoke…', 'idPick', { id: q.userId }, 'sec');
        else if (q.assignedToMe) h += button('Record result…', 'idPick', { id: q.userId }, 'sec');
        if (state.data.idPick === q.userId) {
          var revoke = q.status === 'verified', d = revoke ? 'revoke' : (state.draft['ir-d'] || 'approve');
          h += '<form data-form="idDecisionForm" id="idd-' + u + '" data-id="' + u + '" data-decision="' + (revoke ? 'revoke' : '') + '">' +
            (revoke ? '' : '<label for="ir-d">Result</label><select id="ir-d">' + opts(['approve', 'need_info', 'reject'], d) + '</select>');
          if (d === 'approve') h += '<label for="ir-m">How it was checked</label><select id="ir-m">' + opts(METHODS) + '</select><fieldset class="ask"><legend>Confirm each check</legend>' +
            Object.keys(CHECKS).map(function (k) { return '<label class="switch"><input type="checkbox" id="ir-' + k + '" required> <span>' + CHECKS[k] + '</span></label>'; }).join('') + '</fieldset>' +
            '<label for="ir-n">Name as checked (must equal the profile name)</label><input id="ir-n" maxlength="100" required><label for="ir-e">Your case reference (optional, never a document number)</label><input id="ir-e" maxlength="120">';
          else h += '<label for="ir-r">Reason</label><select id="ir-r">' + opts(REASONS[d]) + '</select>';
          h += submit('Save', 'idd:' + q.userId) + button('Cancel', 'idPick', { id: '' }, 'link') + '</form>';
        }
        return h + '</article>';
      }).join('');
    });
  };
  O.DO.idClaim = function (el) { var id = el.getAttribute('data-id'); send('POST', '/v1/review/identity/' + id + '/claim', {}, 'idc:' + id, 'Assigned to you', ['idq']); };
  O.DO.idPick = function (el) { state.data.idPick = el.getAttribute('data-id') || null; delete state.draft['ir-d']; ['ir-n', 'ir-e'].forEach(function (k) { delete state.draft[k]; }); Object.keys(state.checks).forEach(function (k) { if (k.indexOf('ir-') === 0) delete state.checks[k]; }); O.render(); };
  O.FORMS.idDecisionForm = function (f) {
    var id = f.getAttribute('data-id'), d = f.getAttribute('data-decision') || val('ir-d') || 'approve', body = { decision: d };
    if (d === 'approve') { body.method = val('ir-m'); body.checks = Object.keys(CHECKS).filter(function (k) { return checked('ir-' + k); }); body.expectedName = val('ir-n').trim(); if (val('ir-e').trim()) body.evidenceReference = val('ir-e').trim();
      if (body.checks.length !== 3) { O.toast('Confirm all three checks, or choose another result.'); return; } }
    else body.reasonCode = val('ir-r');
    send('POST', '/v1/review/identity/' + id + '/decision', body, 'idd:' + id, 'Saved', ['idq', 'appeals'], function () { state.data.idPick = null; });
  };

  // ------------------------------------------------------------------ affiliations and institutions
  var AFF_REASONS = ['not_confirmed', 'insufficient_information', 'no_longer_affiliated', 'issued_in_error', 'impersonation_confirmed', 'other'];
  S.affiliations = function () {
    return O.loaded('Affiliation requests', [['affq', '/v1/review/affiliations', 'queue']], function (list) {
      if (!list.length) return empty('No affiliation requests are waiting for you.');
      return list.map(function (a) {
        var pending = a.status === 'pending';
        return '<form class="card" data-form="affDecisionForm" id="afd-' + esc(a.id) + '" data-id="' + esc(a.id) + '"><div class="row"><h3>' + who(a) + '</h3><span class="pill mute">' + esc(cap1(a.status)) + '</span></div><p class="sub">' + esc(cap1(a.relation)) + ' · ' + esc(a.institutionName) + '</p>' +
          '<p class="meta">' + esc(cap1(a.method)) + ' · ' + esc(O.when(a.createdAt)) + '</p>' + (a.note ? '<div class="msg">' + esc(a.note) + '</div>' : '') +
          '<label for="fd-' + esc(a.id) + '">Decision</label><select id="fd-' + esc(a.id) + '">' + (pending ? '<option value="approve">Confirm</option><option value="reject">Do not confirm</option>' : '<option value="revoke">Revoke</option>') + '</select>' +
          '<label for="fr-' + esc(a.id) + '">Reason (used unless confirming)</label><select id="fr-' + esc(a.id) + '">' + opts(AFF_REASONS) + '</select><label for="fe-' + esc(a.id) + '">Your reference (optional)</label><input id="fe-' + esc(a.id) + '" maxlength="120">' + submit('Save', 'afd:' + a.id) + '</form>';
      }).join('');
    });
  };
  O.FORMS.affDecisionForm = function (f) {
    var id = f.getAttribute('data-id'), d = val('fd-' + id), body = { decision: d };
    if (d !== 'approve') body.reasonCode = val('fr-' + id);
    if (val('fe-' + id).trim()) body.evidenceReference = val('fe-' + id).trim();
    send('POST', '/v1/review/affiliations/' + id + '/decision', body, 'afd:' + id, 'Saved', ['affq'], function () { O.clearDraft('fe-' + id, 'fd-' + id, 'fr-' + id); });
  };

  var INST_TYPES = ['university', 'college', 'company', 'professional_organization', 'other'], RELATIONS = ['student', 'staff', 'alumni', 'employee', 'member'];
  S.institutions = function (a) {
    var admin = has(a, 'admin');
    var create = admin ? '<form class="card" id="institutionForm"><h2>Add an institution</h2><p class="meta">Check that it is real, and that each domain belongs to it, before adding it.</p><label for="in-n">Name</label><input id="in-n" minlength="2" maxlength="120" required><label for="in-t">Type</label><select id="in-t">' + opts(INST_TYPES) + '</select><label for="in-d">Email domains (comma separated, optional)</label><input id="in-d" maxlength="600" autocapitalize="off">' + submit('Add institution', 'instmake') + '</form>' : '';
    return create + O.loaded('Institutions', [['institutions', '/v1/institutions', 'institutions']], function (list) {
      var shown = list.filter(function (i) { return admin || i.youAdminister; });
      if (!shown.length) return empty('No institutions yet.');
      return shown.map(function (i) {
        var id = esc(i.id), open = state.data.instOpen === i.id;
        var h = '<article class="card"><div class="row"><h3>' + esc(i.name) + '</h3><span class="pill ' + (i.status === 'approved' ? 'ok' : 'bad') + '">' + esc(cap1(i.status)) + '</span></div><p class="meta">' + esc(cap1(i.type)) + (i.domains.length ? ' · ' + esc(i.domains.join(', ')) : '') + '</p>';
        if (admin) h += button(i.status === 'approved' ? 'Suspend' : 'Restore', 'instStatus', { id: i.id, k: i.status === 'approved' ? 'suspended' : 'approved' }, 'sec small', 'ist:' + i.id) +
          '<form data-form="instAdminForm" id="ia-' + id + '" data-id="' + id + '"><label for="iau-' + id + '">Administrator username</label><input id="iau-' + id + '" maxlength="40" required autocapitalize="off"><label for="iag-' + id + '">Change</label><select id="iag-' + id + '"><option value="yes">Make administrator</option><option value="no">Remove administrator</option></select>' + submit('Apply', 'iam:' + i.id, 'sec small') + '</form>';
        if (i.youAdminister) {
          h += button(open ? 'Hide invitation codes' : 'Invitation codes', 'instCodes', { id: open ? '' : i.id }, 'sec small');
          if (open) h += '<form data-form="instCodeForm" id="ic-' + id + '" data-id="' + id + '"><label for="icr-' + id + '">Relationship the code confirms</label><select id="icr-' + id + '">' + opts(RELATIONS) + '</select><label for="icd-' + id + '">Expires in days (1–30)</label><input id="icd-' + id + '" type="number" min="1" max="30" value="7" required>' + submit('Create single-use code', 'icm:' + i.id) + '</form>' +
            (state.data.newCode && state.data.newCode.inst === i.id ? '<div class="notice" role="status">Copy this now; it is shown once.<br><code class="break">' + esc(state.data.newCode.code) + '</code><br>' + button('Copy code', 'copy', { text: state.data.newCode.code }, 'sec small') + '</div>' : '') +
            O.loaded('Codes', [['codes:' + i.id, '/v1/institutions/' + i.id + '/codes', 'codes']], function (codes) {
              return codes.length ? '<ul class="evidence">' + codes.map(function (c) { return '<li><strong>' + esc(cap1(c.relation)) + ' · ' + esc(c.status) + '</strong><span class="meta">expires ' + esc(O.when(c.expiresAt)) + '</span>' + (c.status === 'active' ? button('Revoke', 'codeRevoke', { id: c.id }, 'sec small', 'cr:' + c.id) : '') + '</li>'; }).join('') + '</ul>' : '<p class="empty">No codes yet.</p>';
            });
        }
        return h + '</article>';
      }).join('');
    });
  };
  O.FORMS.institutionForm = function () {
    var domains = val('in-d').split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
    send('POST', '/v1/institutions', { name: val('in-n').trim(), type: val('in-t'), domains: domains }, 'instmake', 'Institution added', ['institutions'], function () { O.clearDraft('in-n', 'in-d'); });
  };
  O.DO.instStatus = function (el) { var id = el.getAttribute('data-id'); send('PUT', '/v1/institutions/' + id + '/status', { status: el.getAttribute('data-k') }, 'ist:' + id, 'Saved', ['institutions']); };
  O.FORMS.instAdminForm = function (f) { var id = f.getAttribute('data-id'); send('PUT', '/v1/institutions/' + id + '/admins', { username: O.cleanUsername(val('iau-' + id)), admin: val('iag-' + id) === 'yes' }, 'iam:' + id, 'Saved', ['institutions', 'affq'], function () { O.clearDraft('iau-' + id); }); };
  O.DO.instCodes = function (el) { var id = el.getAttribute('data-id') || null; state.data.instOpen = id; state.data.newCode = null; if (id) O.staleLike('codes:' + id); O.render(); };
  O.FORMS.instCodeForm = function (f) { var id = f.getAttribute('data-id'); send('POST', '/v1/institutions/' + id + '/codes', { relation: val('icr-' + id), expiresInDays: Number(val('icd-' + id)) }, 'icm:' + id, 'Code created', ['codes:'], function (j) { state.data.newCode = { inst: id, code: j.code.code }; }); };
  O.DO.codeRevoke = function (el) { var id = el.getAttribute('data-id'); send('POST', '/v1/institution-codes/' + id + '/revoke', {}, 'cr:' + id, 'Revoked', ['codes:'], function () { state.data.newCode = null; }); };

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
      return '<div class="card hl"><h2>Successful introductions between the correct people</h2><p class="big">' + esc(d.successfulIntroductions) + '</p><p class="meta">Accepted, and both ends confirmed they connected. Reported as the wrong person: ' + esc(d.wrongPersonReports) + '.</p></div>' +
        '<div class="card"><h2>Totals</h2>' + rows(Object.keys(COUNTS).map(function (k) { return [COUNTS[k], d.counts[k]]; })) + '<h2>Rates</h2>' + rows([['Invitation links that brought a new member', pct(d.rates.inviteConversionPercent)], ['Introduction acceptance', pct(d.rates.acceptancePercent)], ['Profile completion', pct(d.rates.profileCompletionPercent)]]) +
        '<p class="meta">Whole-service totals only. Small numbers are shown as “&lt;5”. Activity and discovery cover ' + d.windowDays + ' days. Updated ' + esc(O.when(d.generatedAt)) + '.</p>' + button('Refresh', 'retry', { k: 'analytics' }, 'sec') + '</div>';
    });
  };

  // The administrator's way in, one tap from Profile.
  O.addHub('profile', function () {
    var a = access() || O.accessHint();
    return a && a.staffRoles.indexOf('admin') >= 0 ? '<div class="card list admin-entry"><h2>Admin</h2><button type="button" class="rowlink" data-do="go" data-to="staff" data-arg="members">Members</button><button type="button" class="rowlink" data-do="go" data-to="staff" data-arg="reports">Reports</button><button type="button" class="rowlink" data-do="go" data-to="staff" data-arg="updates">App updates</button></div>' : '';
  });
  O.views.staff = function (section) {
    var head = O.subHeader('STAFF', section === 'members' ? 'Admin' : 'Tools');
    var a = access();
    if (!a) return head + O.loaded('Tools', [['trust', '/v1/trust', 'trust']], function () { return ''; });
    var allowed = TABS.filter(function (t) { return t[2](a); });
    if (!allowed.length) return head + empty('You do not have staff or administrator access.');
    var current = allowed.filter(function (t) { return t[0] === section; })[0] || allowed[0];
    return head + '<nav class="chips" aria-label="Tool sections">' + allowed.map(function (t) { return '<button type="button" class="chip' + (t === current ? ' on' : '') + '"' + (t === current ? ' aria-current="page"' : '') + ' data-do="staffSection" data-k="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</nav>' + S[current[0]](a);
  };

  // ------------------------------------------------------------------ university evidence review (verification_reviewer role only; the server enforces it)
  var UJ = { reasons: { not_legible: 'Not legible', not_official: 'Not official', name_mismatch: 'Name mismatch', institution_mismatch: 'Institution mismatch', expired_document: 'Out of date', appears_altered: 'Appears altered', unsupported_document: 'Unsupported document', other: 'Other' } };
  S.university = function () {
    var id = state.data.uniCase;
    if (id) return O.loaded('Case', [['uc:' + id, '/v1/university/review/cases/' + id, 'case']], function (c) {
      var hist = c.history.map(function (h) { return '<li><strong>' + esc(words(h.decision)) + '</strong><span class="meta">' + esc(O.when(h.at)) + (h.byYou ? ' · you' : '') + '</span></li>'; }).join('');
      var ind = (c.checks.indicators || []).map(function (x) { return '<li>' + esc(words(x)) + '</li>'; }).join('');
      var appeals = c.appeals.filter(function (a) { return a.status === 'open'; }).map(function (a) { return '<div class="msg">Appeal: ' + esc(a.note) + '</div>' + '<form data-form="uniAppealDecide" id="uad-' + esc(a.id) + '" data-id="' + esc(a.id) + '"><label for="uadj-' + esc(a.id) + '">Reason</label><input id="uadj-' + esc(a.id) + '" minlength="10" maxlength="600" required><label class="switch"><input type="checkbox" id="uadu-' + esc(a.id) + '"> <span>Uphold: send back to review</span></label>' + submit('Decide appeal', 'uad:' + a.id, 'sec') + '</form>'; }).join('');
      return '<div class="card"><h2>' + esc(c.institution) + '</h2><p class="sub">' + esc(words(c.evidenceType)) + ' · ' + esc(words(c.status)) + ' · sent ' + esc(O.when(c.submittedAt)) + '</p><p class="meta">Account name: <strong>' + esc(c.accountName) + '</strong>. Name pre-check from the member’s own entry: ' + esc(c.identityMatch) + ' (it only helps you; read the document).</p>' +
        '<p class="meta">File checks are structural only. No text was read, no QR code decoded, no signature verified by the system.</p><ul class="evidence">' + ind + '</ul>' +
        (c.contentAvailable ? button('Open the document (logged)', 'uniOpenDoc', { id: id }, 'sec', 'uniOpen') : '<p class="meta">The document content is no longer held.</p>') + ' ' + button('Take this case', 'uniAssign', { id: id }, 'sec', 'uniAssign') + ' ' + button('Back to the list', 'uniBack', {}, 'sec') + '</div>' +
        (c.status === 'document_review_pending' || c.status === 'document_reviewed' ? '<form class="card" data-form="uniDecide" id="uniDecide" data-id="' + esc(id) + '"><h3>Decision</h3><label for="udN">Name as printed on the document</label><input id="udN" maxlength="120"><label for="udD">Decision</label><select id="udD"><option value="mark_reviewed">Document reviewed (not institution-confirmed)</option><option value="confirm_institution">Institution confirmed (needs independent proof)</option><option value="reject">Reject</option><option value="request_more">Ask for more evidence</option><option value="revoke">Revoke</option></select>' +
          '<label for="udV">Independent proof (only for “Institution confirmed”)</label><select id="udV"><option value="">None</option><option value="digital_signature">A valid digital signature I verified</option><option value="issuer_verification_link">The issuer’s own verification link I opened</option></select><label for="udI">Issuer (for confirm)</label><input id="udI" maxlength="160"><label for="udE">Evidence reference: the page, record or certificate number you checked (for confirm)</label><input id="udE" maxlength="300"><label for="udS">Where you verified it (for confirm)</label><select id="udS"><option value="issuer_website">The issuer’s own website</option><option value="signature_validation">Signature validation</option><option value="institution_statement">A statement from the institution</option></select><label for="udG">Signature result (digital signature only)</label><select id="udG"><option value="not_applicable">Not applicable</option><option value="valid">Valid</option></select>' +
          '<label for="udR">Reason (for reject)</label><select id="udR">' + opts(Object.keys(UJ.reasons), 'other') + '</select><label for="udJ">Written justification (required for confirm, revoke, or an uncertain name)</label><textarea id="udJ" rows="3" maxlength="600"></textarea>' + submit('Record decision', 'uniDecide') + '<p class="meta">Every view, download and decision is logged. Confirming the institution needs a second reviewer, a verified OLOra identity on the account, and proof you checked yourself; otherwise choose “Document reviewed”.</p></form>' : '') +
        (appeals ? '<div class="card"><h3>Appeal</h3>' + appeals + '</div>' : '') + (hist ? '<div class="card"><h3>History</h3><ul class="evidence">' + hist + '</ul></div>' : '');
    });
    return O.loaded('Cases', [['uq', '/v1/university/review/cases', 'queue']], function (q) {
      if (!q.cases.length) return empty('No university evidence is waiting.');
      return '<div class="card list">' + q.cases.map(function (c) { return '<button type="button" class="rowlink" data-do="uniOpenCase" data-id="' + esc(c.id) + '"><span><span class="what">' + esc(c.institution) + '</span><span class="meta">' + esc(words(c.evidenceType)) + ' · ' + esc(O.when(c.submittedAt)) + ' · name check: ' + esc(c.identityMatch) + (c.appealOpen ? ' · appeal' : '') + '</span></span></button>'; }).join('') + '</div>';
    });
  };
  O.DO.uniOpenCase = function (el) { state.data.uniCase = el.getAttribute('data-id'); O.render(); };
  O.DO.uniBack = function () { state.data.uniCase = null; O.staleLike('uq', 'uc:'); O.render(); };
  O.DO.uniAssign = function (el) { var id = el.getAttribute('data-id'); send('POST', '/v1/university/review/cases/' + id + '/assign', {}, 'uniAssign', 'Assigned to you', ['uq', 'uc:' + id]); };
  O.DO.uniOpenDoc = function (el) {
    var id = el.getAttribute('data-id'), win = window.open('', '_blank'); // opened first, in the click, so it is not blocked
    O.run(function () { return call('POST', '/v1/university/review/cases/' + id + '/grant', {}).then(function (g) { return call('POST', '/v1/university/review/cases/' + id + '/file', { grant: g.access.grant }); }).then(function (f) {
      var bin = atob(f.file.contentBase64), bytes = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var url = URL.createObjectURL(new Blob([bytes], { type: f.file.mime })); if (win) { win.location.href = url; } setTimeout(function () { URL.revokeObjectURL(url); }, 120000); O.staleLike('uc:' + id);
    }, function (e) { if (win) win.close(); throw e; }); }, 'uniOpen');
  };
  O.FORMS.uniDecide = function (form) {
    var id = form.getAttribute('data-id'), d = val('udD'), b = { decision: d };
    if (val('udN').trim()) b.documentName = val('udN').trim(); if (val('udJ').trim()) b.justification = val('udJ').trim(); if (val('udV')) b.independentVerification = val('udV'); if (d === 'confirm_institution') { b.issuer = val('udI').trim(); b.evidenceReference = val('udE').trim(); b.verificationSource = val('udS'); b.signatureResult = val('udG'); } if (d === 'reject' || d === 'revoke') b.reasonCode = val('udR');
    send('POST', '/v1/university/review/cases/' + id + '/decision', b, 'uniDecide', 'Recorded', ['uq', 'uc:' + id], function () { O.clearDraft('udN', 'udJ'); state.data.uniCase = null; });
  };
  O.FORMS.uniAppealDecide = function (f) { var id = f.getAttribute('data-id'); send('POST', '/v1/university/review/appeals/' + id + '/decision', { uphold: checked('uadu-' + id), justification: val('uadj-' + id).trim() }, 'uad:' + id, 'Recorded', ['uq', 'uc:'], function () { state.data.uniCase = null; }); };

  // ------------------------------------------------------------------ university directory (administrators)
  S.directory = function () {
    return O.loaded('Universities', [['uniInst', '/v1/university/institutions', 'institutions']], function (list) {
      if (!list.length) return empty('No universities yet.');
      var cur = list.filter(function (i) { return i.id === state.draft.udI; })[0] || list[0], op = state.draft.udO || 'faculty';
      return '<form class="card" data-form="uniDirForm" id="uniDirForm"><h2>Edit the directory</h2><p class="meta">' + esc(cur.name) + ' · data source: ' + esc(cur.provenance) + '. Only add what a public or institution-issued source supports.</p><label for="udI">University</label><select id="udI">' + list.map(function (i) { return '<option value="' + esc(i.id) + '"' + (i.id === cur.id ? ' selected' : '') + '>' + esc(i.name) + '</option>'; }).join('') + '</select>' +
        '<label for="udO">Add</label><select id="udO">' + [['alias', 'An alias or spelling'], ['campus', 'A campus'], ['faculty', 'A faculty'], ['department', 'A department (needs the faculty id below)'], ['programme', 'A programme (needs the faculty id below)']].map(function (k) { return '<option value="' + k[0] + '"' + (k[0] === op ? ' selected' : '') + '>' + esc(k[1]) + '</option>'; }).join('') + '</select>' +
        '<label for="udN2">Name</label><input id="udN2" maxlength="200" required>' + (op === 'department' || op === 'programme' ? '<label for="udF">Faculty id</label><input id="udF" maxlength="36" pattern="[0-9a-f-]{36}" required>' : '') + submit('Add', 'uniDir') + '<p class="meta">A spelling that already exists is refused so there are no duplicate universities.</p></form>';
    });
  };
  O.changeHooks.push(function (e) { if (e.id === 'udI' || e.id === 'udO') { state.draft[e.id] = e.value; O.render(); } });
  O.FORMS.uniDirForm = function () {
    var op = val('udO'), b = { op: op }, name = val('udN2').trim();
    if (op === 'alias') { b.institutionId = val('udI'); b.alias = name; } else if (op === 'campus' || op === 'faculty') { b.institutionId = val('udI'); b.name = name; } else { b.facultyId = val('udF').trim(); b.name = name; }
    send('POST', '/v1/university/admin/directory', b, 'uniDir', 'Added', ['uniInst', 'uniS:'], function () { O.clearDraft('udN2', 'udF'); });
  };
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
    if (!src) return '<div class="card"><h2>App updates</h2><p class="meta">Over-the-air updates are not switched on for this build. Set OTA_URL when building the website.</p></div>';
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
    return '<form class="card" id="releaseForm" data-form="releaseForm"><h2>Upload the app</h2><p class="meta">Choose the .apk on this phone. It goes straight to storage and installed apps are told a newer one is ready.' + (last ? ' Newest so far: ' + esc(last.version) + ' (build ' + esc(last.build) + ').' : '') + '</p>' +
      '<label for="rf">App file (.apk)</label><input id="rf" type="file" accept=".apk,application/vnd.android.package-archive" required>' +
      '<label for="rb">Build number</label><input id="rb" inputmode="numeric" pattern="[0-9]+" required placeholder="' + esc(last ? last.build + 1 : '1') + '"><p class="meta">Must be higher than the last one. It is the versionCode of this app file.</p>' +
      '<label for="rv">Version</label><input id="rv" required maxlength="30" placeholder="1.2.0">' +
      '<label for="rn">What is new (optional)</label><input id="rn" maxlength="400" placeholder="One short sentence">' +
      (busy('release') ? '<p class="meta" role="status">' + esc(REL.say || 'Working…') + '</p>' : '') + submit('Upload and publish', 'release') + (hist ? '<h2>Earlier uploads</h2><ul class="plain">' + hist + '</ul>' : '') + '</form>';
  }
  O.FORMS.releaseForm = function () {
    var f = document.getElementById('rf'), file = f && f.files && f.files[0], build = parseInt(val('rb'), 10), version = val('rv').trim(), notes = val('rn').trim();
    if (!file) { O.toast('Choose the app file first.'); return; }
    if (!/\.apk$/i.test(file.name) || file.size < 1000000) { O.toast('That does not look like an app file.'); return; }
    if (!(build >= 1)) { O.toast('Enter the build number.'); return; }
    O.run(function () {
      REL.say = 'Getting an upload link…';
      return call('POST', '/v1/admin/app/ticket', { build: build }).then(function (t) {
        var up = t.result || t; REL.say = 'Uploading ' + (file.size / 1048576).toFixed(1) + ' MB…'; O.render();
        var body = new FormData(); body.append('cacheControl', '3600'); body.append('', file);
        return fetch(up.uploadUrl, { method: 'PUT', body: body, headers: { 'x-upsert': 'true' } }).then(function (r) { if (!r.ok) throw { code: 'UPLOAD_FAILED' }; });
      }).then(function () { REL.say = 'Checking and publishing…'; O.render(); return call('POST', '/v1/admin/app/publish', { build: build, version: version, notes: notes }); })
        .then(function () { REL.list = null; OTA.m = null; O.toast('Published. Installed apps will be told.', true); })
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
  var FRESH = { university: ['uq', 'uc:'], directory: ['uniInst'], reports: ['mq:'], appeals: ['appeals'], identity: ['idq'], affiliations: ['affq'], institutions: ['institutions'], communities: ['commq'], analytics: ['analytics'] };
  O.DO.staffSection = function (el) { var k = el.getAttribute('data-k'); if (state.sub) { state.sub.arg = k; state.data.idPick = null; state.data.newCode = null; O.staleLike.apply(null, FRESH[k] || []); O.render(); } };
}(window.Olora));
