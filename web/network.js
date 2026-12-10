// Discovery, profile authenticity, onboarding, invitations, off-network introductions, communities and introduction outcomes.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, spin = O.spin, busy = O.isBusy, val = O.val;
  var TOKEN = /^[A-Za-z0-9_-]{43}$/, INVITE = 'olora.invite';
  var COMMUNITY_TYPES = { university: 'University', college: 'College', professional_organization: 'Professional organisation', workplace: 'Workplace', alumni_network: 'Alumni network', local_community: 'Local community' };
  var JOIN = { open: 'Anyone can join', approval: 'An administrator approves each request', code: 'Joining needs a code', affiliation: 'Needs a confirmed affiliation' };
  function checked(id) { var e = document.getElementById(id); return !!(e && e.checked); }
  function options(map, selected) { return Object.keys(map).map(function (k) { return '<option value="' + esc(k) + '"' + (k === selected ? ' selected' : '') + '>' + esc(map[k]) + '</option>'; }).join(''); }
  function button(label, doName, attrs, cls, key) {
    return '<button type="button" class="' + (cls || '') + '" data-do="' + doName + '"' + Object.keys(attrs || {}).map(function (k) { return ' data-' + k + '="' + esc(attrs[k]) + '"'; }).join('') +
      (key && busy(key) ? ' disabled' : '') + '>' + (key ? spin(busy(key), esc(label)) : esc(label)) + '</button>';
  }
  function submit(label, key, cls) { return '<button type="submit"' + (cls ? ' class="' + cls + '"' : '') + (busy(key) ? ' disabled' : '') + '>' + spin(busy(key), esc(label)) + '</button>'; }
  function check(id, strong, text, on) { return '<label class="switch"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '> <span><strong>' + esc(strong) + '</strong>' + (text ? '<br><span class="meta">' + esc(text) + '</span>' : '') + '</span></label>'; }

  // ================================================================ invitation waiting for an answer
  var memoryToken = null, preview = null; // preview: {token, signedIn, loading, data, error, done}
  function pendingToken() { if (memoryToken) return memoryToken; try { return sessionStorage.getItem(INVITE); } catch (e) { return null; } }
  function setToken(t) { memoryToken = t; preview = null; try { if (t) sessionStorage.setItem(INVITE, t); else sessionStorage.removeItem(INVITE); } catch (e) { /* memory only */ } }
  function takeFromHash() {
    var m = /^#\/join\/([A-Za-z0-9_-]{43})$/.exec(location.hash || '');
    if (!m) return false;
    setToken(m[1]); history.replaceState(null, '', location.pathname + location.search); return true; // keep the token out of history
  }
  O.linkHooks.push(function (u) {
    var t = u.hostname === 'join' ? u.pathname.replace(/^\/+/, '') : (/^#\/join\/(.+)$/.exec(u.hash || '') || [])[1];
    if (!t || !TOKEN.test(t)) return false;
    setToken(t); return true;
  });
  function loadPreview(signedIn) {
    var token = pendingToken(); if (!token) return null;
    if (preview && preview.token === token && preview.signedIn === signedIn) return preview;
    var p = preview = { token: token, signedIn: signedIn, loading: true };
    call('POST', '/v1/invites/preview', { token: token }, signedIn ? undefined : { anon: true }).then(function (j) { p.data = j.invite; }, function (e) {
      p.error = e && e.code === 'NOT_FOUND' ? 'This invitation is no longer valid. It may have expired, been used or been withdrawn. Ask the person who sent it for a new one.' : O.explain(e);
      p.retry = !(e && e.code === 'NOT_FOUND');
    }).then(function () { p.loading = false; if (preview === p) O.render(); });
    return p;
  }
  function inviteProblem(p) {
    return '<p class="empty" role="alert">' + esc(p.error) + '</p>' + (p.retry ? button('Try again', 'inviteRetry', {}, 'sec') : '') + button('Dismiss', 'inviteDismiss', {}, 'link');
  }
  O.authHooks.push(function () {
    var p = loadPreview(false); if (!p) return '';
    var body;
    if (p.done) body = '<p class="notice" role="status">' + esc(p.done) + '</p>';
    else if (p.loading) body = '<p class="meta"><span class="spin dark" aria-hidden="true"></span> Checking your invitation…</p>';
    else if (p.error) body = inviteProblem(p);
    else body = '<h2>' + esc(p.data.invitedBy) + ' invited you to Olora</h2><p class="sub">Create an account or sign in to see the invitation and decide. Nothing happens until you do, and no profile exists for you now.</p>' +
      button(p.data.kind === 'offnet' ? 'No thanks, decline this invitation' : 'Not interested', p.data.kind === 'offnet' ? 'inviteDeclineAnon' : 'inviteDismiss', {}, 'link', 'invite');
    return '<div class="card hl" id="inviteBanner">' + body + '</div>';
  });
  O.overrides.push(function () {
    var p = loadPreview(true); if (!p) return null;
    var head = O.pageHead('You have an invitation');
    if (p.done) return head + '<div class="card"><p class="notice" role="status">' + esc(p.done) + '</p>' + button('Continue', 'inviteDismiss') + '</div>';
    if (p.loading) return head + '<div class="card"><p class="meta"><span class="spin dark" aria-hidden="true"></span> Checking your invitation…</p></div>';
    if (p.error) return head + '<div class="card">' + inviteProblem(p) + '</div>';
    var i = p.data;
    if (i.ownLink) return head + '<div class="card"><p class="empty">This is your own invitation link. Send it to the person you want to invite.</p>' + button('Continue', 'inviteDismiss') + '</div>';
    if (i.yourResponse) return head + '<div class="card"><p class="empty">You already ' + esc(i.yourResponse) + ' this invitation.</p>' + button('Continue', 'inviteDismiss') + '</div>';
    var off = i.kind === 'offnet';
    return head + '<form class="card" id="inviteForm"><h2>' + esc(i.invitedBy) + ' invited you</h2>' +
      (off ? '<p class="sub">' + esc(i.requestedBy) + ' asked ' + esc(i.invitedBy) + ' for an introduction to you. Accepting does not introduce you yet: you will still be asked separately, and can say no.</p>' :
        '<p class="sub">Accepting lets you send ' + esc(i.invitedBy) + ' a connection request, which they must confirm.</p>') +
      check('ivKnow', 'I know ' + i.invitedBy + ' — send them a connection request', off ? 'An introduction can only go through ' + i.invitedBy + ' if you both confirm this connection.' : '', !off) +
      '<label for="ivType">How do you know them?</label><select id="ivType">' + O.typeOpts() + '</select>' +
      (off ? check('ivFind', 'Let people find me', 'Needed for this introduction to take place. You can turn it off any time in Profile. Leave it off to stay private.', false) : '') +
      '<p class="meta">Expires ' + esc(O.when(i.expiresAt)) + '.</p>' + submit('Accept invitation', 'invite') + button('Decline', 'inviteDecline', {}, 'danger', 'invite') + button('Decide later', 'inviteDismiss', {}, 'link') + '</form>';
  });
  function answer(decision) {
    var p = preview; if (!p) return;
    var body = { token: p.token, decision: decision };
    if (decision === 'accept') { body.knowsInviter = checked('ivKnow'); body.relationshipType = val('ivType'); if (checked('ivFind')) body.makeDiscoverable = true; }
    O.run(function () { return call('POST', '/v1/invites/redeem', body).then(function (j) {
      var r = j.result;
      p.done = r.outcome === 'declined' ? 'You declined. Nothing was shared.' :
        r.connection === 'pending' ? 'Accepted. A connection request was sent; it counts only after ' + p.data.invitedBy + ' confirms it.' :
          r.connection === 'existing' ? 'Accepted. You are already connected or have a pending request.' : 'Accepted. No connection was created.';
      O.stale('conns', 'profile'); O.staleLike('offnet', 'onboarding');
    }); }, 'invite');
  }
  Object.assign(O.DO, {
    inviteDismiss: function () { setToken(null); O.render(); },
    inviteRetry: function () { preview = null; O.render(); },
    inviteDecline: function () { answer('decline'); },
    inviteDeclineAnon: function () { var p = preview; O.run(function () { return call('POST', '/v1/invites/decline', { token: p.token }, { anon: true }).then(function () { p.done = 'Declined. Nothing about you was kept beyond the fact that the invitation was declined.'; try { sessionStorage.removeItem(INVITE); } catch (e) { /* none */ } }); }, 'invite'); },
  });
  O.FORMS.inviteForm = function () { answer('accept'); };

  // ================================================================ onboarding
  var STEPS = {
    account: ['Create your account', '', null],
    communities: ['Join a community', 'Optional. Membership never connects you to anyone by itself.', ['communities']],
    profile: ['Complete your basic profile', 'A headline or photo helps people check it is you.', ['editProfile']],
    contact: ['Confirm your email', 'Shows the address is yours. It does not verify your identity.', ['trust', 'contact']],
    people: ['Add people you know', 'Look them up on this page, or invite them. Olora reads your contacts only if you turn that on yourself.', ['focus']],
    invites: ['Invite a connector', 'Send a private link to someone who knows the people you want to meet.', ['invites']],
    routes: ['Explore introduction routes', 'Available once someone has confirmed a connection with you.', ['focus']],
  };
  function onboarding() {
    var o = O.res('onboarding', '/v1/onboarding', 'onboarding');
    if (!o) return state.load.onboarding && state.load.onboarding.indexOf('err:') === 0 ? '<div class="card"><p class="empty" role="alert">Your setup checklist could not be loaded.</p>' + button('Try again', 'retry', { k: 'onboarding' }, 'sec') + '</div>' : '';
    if (o.dismissed || o.steps.every(function (s) { return s.done; })) return '';
    var all = state.data.allSteps === true, done = o.steps.filter(function (s) { return s.done; }).length;
    function open(s) {
      var go = STEPS[s.id][2]; if (s.done || !go || !s.available) return '';
      return go[0] === 'tab' ? button('Open', 'tab', { k: go[1] }, 'sec small') : go[0] === 'focus' ? button('Open', 'focusFind', { id: s.id }, 'sec small') : button('Open', 'go', go[1] ? { to: go[0], arg: go[1] } : { to: go[0] }, 'sec small');
    }
    var head = '<div class="next-head"><h2>Getting started</h2><span class="meta">' + done + ' of ' + o.steps.length + '</span>' + button(all ? 'Show less' : 'All steps', 'allSteps', {}, 'link') + '</div>';
    if (!all) { // one thing to do next; the rest is a tap away
      var todo = o.steps.filter(function (s) { return !s.done && s.available && STEPS[s.id]; });
      var next = todo.filter(function (s) { return !s.optional; })[0] || todo[0];
      if (!next) return '';
      return '<section class="card next" aria-label="Getting started">' + head + '<ol class="steps"><li><div><strong>' + esc(STEPS[next.id][0]) + '</strong><p class="meta">' + esc(STEPS[next.id][1]) + '</p></div>' + open(next) + '</li></ol></section>';
    }
    return '<section class="card next" aria-label="Getting started">' + head + '<ol class="steps">' +
      o.steps.map(function (s) {
        var d = STEPS[s.id]; if (!d) return '';
        return '<li class="' + (s.done ? 'done' : '') + '"><div><strong>' + esc(d[0]) + (s.optional ? ' <span class="meta">optional</span>' : '') + '</strong>' +
          (s.done ? '<p class="meta">Done</p>' : '<p class="meta">' + esc(s.available ? d[1] : 'Not available on this server yet.') + '</p>') + '</div>' + open(s) + '</li>';
      }).join('') + '</ol><div class="foot">' + button('Hide this checklist', 'onboardingHide', {}, 'link', 'onboarding') + '</div></section>';
  }
  O.DO.allSteps = function () { state.data.allSteps = state.data.allSteps !== true; O.render(); };
  O.DO.focusFind = function () { var e = document.getElementById('un'); if (e) { e.scrollIntoView({ block: 'center' }); e.focus(); } };
  O.DO.onboardingHide = function () { O.act(function () { return call('PUT', '/v1/onboarding', { dismissed: true }); }, 'Checklist hidden', ['onboarding'], 'onboarding'); };

  // ================================================================ finding a person
  function findForm() {
    var mine = O.res('comm:mine', '/v1/communities?mine=true', 'communities') || [];
    var active = mine.filter(function (c) { return c.membership && c.membership.status === 'active'; });
    return '<form class="find" id="findForm" role="search"><label for="un">Search name or @username</label><div class="searchbar"><input id="un" type="search" maxlength="80" placeholder="Name or @username" autocomplete="off" autocapitalize="off" spellcheck="false" required>' + submit('Find person', 'lookup') + '</div>' +
      (active.length ? '<label for="fc">Prefer members of (optional)</label><select id="fc"><option value="">Everyone</option>' + active.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'; }).join('') + '</select>' : '') +
      '<p class="meta">People appear only if they chose to be findable.</p></form>';
  }
  function resultsBlock() {
    var r = state.results; if (!r) return '';
    if (r.error) return '<div class="card"><p class="empty" role="alert">' + esc(r.error) + '</p>' + (r.contact ? '' : '<p class="meta">Press Find person to try again.</p>') + (r.contact ? button('Confirm my email', 'go', { to: 'trust', arg: 'contact' }, 'sec') : '') + '</div>' + (r.none ? alternatives() : '');
    if (!r.list) return '';
    if (!r.list.length) return '<div class="card"><h2>No one found for “' + esc(r.query) + '”</h2><p class="empty">They may not be on Olora, may have chosen not to be findable, or may use a different name. Exact usernames work best.</p></div>' + alternatives();
    return '<div class="card"><h2>' + (r.list.length === 1 ? 'One match' : r.list.length + ' possible matches') + '</h2><p class="sub">Open a profile and check it is the right person. Olora never picks one for you.</p><div class="pgrid">' +
      r.list.map(function (p) {
        var tags = []; if (p.emailConfirmed) tags.push('Email confirmed'); if (p.identityChecked) tags.push('Identity checked');
        var route = p.route === 'none' ? 'No introduction route yet' : p.route === 'direct' ? 'You are already connected' : p.route === 'available' ? 'An introduction may be possible' : '';
        var why = (p.reasons || []).slice(0, 1).map(function (t) { return { text: 'Why listed: ' + t, kind: 'listed' }; }); if (route) why.push({ text: route, kind: 'route' });
        return O.personCard({ person: p, line: [p.headline, p.location].filter(Boolean).join(' · '), extra: (p.affiliations || []).slice(0, 1), why: why, tags: tags,
          action: button('View profile', 'openProfile', { id: p.username }, 'sec pc-go', 'profileCard:' + p.username) });
      }).join('') + '</div>' + (r.more ? '<p class="meta">There are more matches. Type more of the name or use the @username.</p>' : '') + '</div>' + alternatives();
  }
  function alternatives() {
    return '<div class="card"><h2>Not who you were looking for?</h2>' + button('More ways to connect', 'go', { to: 'more' }, 'sec') + button('Reach someone who is not on Olora yet', 'go', { to: 'offnet' }, 'sec') + '</div>';
  }
  // ---- everyone who is available, A to Z. Profiles stay locked until the two people are connected.
  var dir = { list: null, next: null, err: '', q: '', started: false };
  O.resetHooks.push(function () { dir = { list: null, next: null, err: '', q: '', started: false }; });
  function dirLoad(more) {
    var body = {}; if (dir.q) body.q = dir.q; if (more && dir.next) body.after = dir.next;
    return O.run(function () {
      return call('POST', '/v1/discover/directory', body).then(function (j) {
        dir.list = (more && dir.list ? dir.list : []).concat(j.result.people); dir.next = j.result.next; dir.err = '';
      }, function (e) { var unverified = e && e.code === 'CONTACT_NOT_VERIFIED'; dir.errRetry = !unverified; dir.err = unverified ? 'Confirm your email first (Profile → Verification) to browse people.' : O.explain(e); if (!dir.list) dir.list = []; });
    }, 'directory');
  }
  O.DO.dirMore = function () { dirLoad(true); };
  O.DO.dirRetry = function () { dir.err = ''; dir.list = null; dirLoad(false); };
  O.FORMS.dirFilterForm = function () { dir.q = val('dq').trim(); dir.list = null; dir.next = null; dirLoad(false); };
  function directoryBlock() {
    if (!dir.started) { dir.started = true; setTimeout(function () { dirLoad(false); }, 0); }
    var rows = (dir.list || []).map(function (p) {
      var tag = p.existing === 'confirmed' ? 'Connected' : p.existing === 'pending' ? 'Request sent' : 'Profile locked until you connect';
      return O.personCard({ person: p, line: p.headline || '', tags: [tag], action: button('View profile', 'openProfile', { id: p.username, from: 'list' }, 'sec pc-go', 'profileCard:' + p.username) });
    }).join('');
    return '<section class="card" role="region" aria-label="Everyone on Olora"><h2>Everyone on Olora</h2><p class="sub">People who chose to be findable. Their profile stays locked until you connect.</p>' +
      '<form id="dirFilterForm" class="searchbar" role="search"><label class="sr" for="dq">Filter this list by name</label><input id="dq" type="search" maxlength="80" placeholder="Filter by name" autocomplete="off" value="' + esc(dir.q) + '">' + submit('Filter', 'directory') + '</form>' +
      (dir.err ? '<p class="empty" role="alert">' + esc(dir.err) + '</p>' + (dir.errRetry ? button('Try again', 'dirRetry', {}, 'sec', 'directory') : '') : '') +
      (dir.list === null ? '<p class="meta" role="status">Loading…</p>' : dir.list.length ? '<div class="pgrid">' + rows + '</div>' : (dir.err ? '' : '<p class="empty">' + (dir.q ? 'Nobody matches “' + esc(dir.q) + '”.' : 'Nobody else is available yet. Invite someone you know.') + '</p>')) +
      (dir.next ? button('Show more', 'dirMore', {}, 'sec', 'directory') : '') + '</section>';
  }
  function profileCard() {
    var f = state.found; if (!f) return '';
    if (f.error) return '<div class="card"><p class="empty" role="alert">' + esc(f.error) + '</p>' + (f.retryId ? button('Try again', 'openProfile', { id: f.retryId, from: f.retryList ? 'list' : '' }, 'sec', 'profileCard:' + f.retryId) : '') + '</div>' + (f.none ? alternatives() : '');
    var facts = [f.headline, f.location].filter(Boolean).join(' · ');
    var head = '<div class="who">' + O.avatar(f) + '<div><h2 tabindex="-1" data-heading>' + esc(f.displayName) + '</h2><p class="meta">' + O.handleOf(f) + (facts ? ' · ' + esc(facts) : '') + '</p></div></div>' +
      (f.distinguishingNote ? '<div class="msg"><span class="meta">In their words:</span><br>' + esc(f.distinguishingNote) + '</div>' : '') +
      (f.locked ? '<div class="notice lock" role="note"><strong>This profile is locked.</strong> Their details open when you are connected.</div>' : '') +
      (f.locked && !f.evidence.length ? '' : '<h3 class="sect">What is known</h3>') + (f.evidence.length ? '<ul class="evidence">' + f.evidence.map(function (e) {
        return '<li class="ev ' + esc(e.kind) + '"><strong>' + esc(e.label) + (e.kind === 'affiliation' ? ' · ' + esc(e.detail) : '') + '</strong>' + (e.at ? '<span class="meta">' + esc(O.when(e.at)) + '</span>' : '') + (e.detail && e.kind !== 'affiliation' ? '<span class="meta">' + esc(e.detail) + '</span>' : '') + '</li>';
      }).join('') + '</ul>' : (f.locked ? '' : '<p class="empty">Nothing about this account has been checked or shared. The name and picture were chosen by the account owner.</p>')) +
      (f.similarNames > 0 ? '<p class="notice" role="note">' + f.similarNames + ' other findable account' + (f.similarNames > 1 ? 's use' : ' uses') + ' this name. Check the username and details.</p>' : '');
    var actions;
    if (!f.confirmed) actions = '<fieldset class="ask"><legend>Is this the person you are looking for?</legend><p class="meta">Check the username and details above. Olora has not verified this is the person you mean.</p><div class="actions">' + button('Yes, this is them', 'confirmPerson', {}, '', 'confirmPerson') + button('No, not this person', 'notPerson', {}, 'sec') + '</div></fieldset>';
    else {
      actions = '';
      if (f.existing !== 'none') actions += '<p class="empty">You already have a ' + (f.existing === 'confirmed' ? 'confirmed connection' : 'pending request') + ' with this person. See Connections.</p>';
      else {
        var form = '<form id="requestForm" class="inset"><h3>Ask to connect</h3><p class="meta">Only if you know each other. They decide; nothing is connected until they confirm.</p><label for="rt">How do you know them?</label><select id="rt">' + O.typeOpts() + '</select><label for="nt">Note (optional)</label><input id="nt" maxlength="200" placeholder="e.g. We met at the meetup">' + submit('Send connection request', 'request') + '</form>';
        var viaSomeone = f.route === 'none'
          ? '<div class="decide"><p class="meta">No introduction route is available right now. One can appear when someone you know connects with ' + esc(f.displayName) + '.</p>' + button('Check again', 'routeSearch', {}, 'link', 'search') + '</div>'
          : '<div class="decide"><h3>Ask through someone you both know</h3><p class="meta">The person you both know decides whether to pass your request on. Then ' + esc(f.displayName) + ' decides separately. Nobody is introduced without both agreeing.</p>' + button('Request introduction', 'routeSearch', {}, '', 'search') + '</div>';
        actions += viaSomeone + '<div class="decide quiet"><p class="meta">Do you already know ' + esc(f.displayName) + '?</p>' + button('Connect if you know this person', 'directOpen', {}, f.route === 'none' && !f.direct ? '' : 'sec') + '</div>' + (f.direct ? form : '');
      }
    }
    return '<article class="card profile-card">' + head + actions + button('Report impersonation', 'go', { to: 'report', arg: f.username }, 'link') + '</article>';
  }
  function openProfile(username, fromList) {
    state.tab = state.introNew ? 'introductions' : 'search'; state.sub = null; state.search = null; state.compose = null; state.found = null; // started from Introduction: stay there
    O.run(function () {
      return call('POST', '/v1/discovery/profile', { username: username }).then(function (j) { state.found = j.profile; if (fromList) state.found.confirmed = true; /* picked from the list by name and picture; the duplicate-name notice still shows */ }, function (e) {
        state.found = e && (e.code === 'NOT_FOUND' || e.code === 'INVALID_INPUT') ? { error: 'No one with that username can be found. They may not exist, or may have chosen not to be findable.', none: true } : { error: O.explain(e), retryId: username, retryList: !!fromList };
      }).then(function () { setTimeout(O.focusHeading, 0); });
    }, 'profileCard:' + username);
  }
  // Find by university: only fields their owners chose to show can match. Shared attendance is labelled as such and is never called a mutual connection.
  var UNI = { list: null, out: null, busy: false };
  function uniFinder() {
    return O.loaded('Universities', [['uniInst', '/v1/university/institutions', 'institutions']], function (list) {
      if (!list.length) return '';
      var res = UNI.out ? (UNI.out.length ? '<ul class="evidence">' + UNI.out.map(function (p) { return '<li><strong>' + esc(p.displayName) + '</strong><span class="meta">' + (p.username ? '@' + esc(p.username) + ' · ' : '') + esc(p.reasons.join(' · ') || 'Matches your search') + '</span></li>'; }).join('') + '</ul>' : '<p class="empty">Nobody matches. People appear here only if they chose to show that detail.</p>') : '';
      return '<form class="card" data-form="uniFind" id="uniFind"><h2>Find by university</h2><label for="ufI">University</label><select id="ufI">' + list.map(function (i) { return '<option value="' + esc(i.id) + '">' + esc(i.name) + '</option>'; }).join('') + '</select><label for="ufO">Or by occupation (optional)</label><input id="ufO" maxlength="60" autocomplete="off">' + '<button type="submit"' + (UNI.busy ? ' disabled' : '') + '>Search</button><p class="meta">Only people who chose to show it can be found this way. Studying at the same place is not the same as knowing the same people.</p>' + res + '</form>';
    });
  }
  O.FORMS.uniFind = function () {
    var b = { institutionId: val('ufI') }; if (val('ufO').trim()) b.occupation = val('ufO').trim(); UNI.busy = true; O.render();
    call('POST', '/v1/university/search', b).then(function (j) { UNI.out = j.result.people; }, function () { UNI.out = []; }).then(function () { UNI.busy = false; O.render(); });
  };
  O.addHub('search', function () { return findForm() + resultsBlock() + profileCard() + (state.found && state.found.confirmed ? O.routeBlock() : '') +
    (!state.results && !state.found ? onboarding() + directoryBlock() : ''); });
  O.addHub('search', function () { return uniFinder(); });
  O.FORMS.findForm = function () {
    var raw = val('un').trim(); if (!raw) return;
    state.found = state.search = state.compose = state.results = null;
    if (O.cleanUsername(raw) === (state.profile && state.profile.username)) { state.found = { error: 'That is your own username. You cannot look yourself up.' }; O.render(); return; }
    if (raw.charAt(0) === '@') { openProfile(O.cleanUsername(raw)); return; }
    if (raw.length < 3) { O.toast('Type at least 3 characters.'); return; }
    var body = { query: raw }; if (val('fc')) body.communityId = val('fc');
    O.run(function () { return call('POST', '/v1/discovery/search', body).then(function (j) { state.results = { query: raw, list: j.search.results, more: j.search.more }; }, function (e) {
      state.results = { error: O.explain(e), contact: !!(e && e.code === 'CONTACT_NOT_VERIFIED') };
    }); }, 'lookup');
  };
  Object.assign(O.DO, {
    openProfile: function (el) { openProfile(el.getAttribute('data-id'), el.getAttribute('data-from') === 'list'); },
    notPerson: function () { state.found = null; state.search = null; O.render(); var e = document.getElementById('un'); if (e) e.focus(); },
    directOpen: function () { if (!state.found) return; state.found.direct = true; O.render(); var e = document.getElementById('rt'); if (e) e.focus(); },
    confirmPerson: function () { var f = state.found; O.run(function () { return call('POST', '/v1/discovery/confirm', { username: f.username }).then(function () { f.confirmed = true; }); }, 'confirmPerson'); },
  });

  // ================================================================ shareable links
  var fresh = Object.create(null); // tokens live only in memory, only until the person leaves
  O.resetHooks.push(function () { fresh = Object.create(null); });
  function fullLink(l) { var base = O.cfg.publicUrl || (O.cap() ? '' : location.origin + location.pathname); return base ? base + l.paths.web : l.paths.app; }
  function linkBox(l) {
    var url = fullLink(l);
    return '<div class="notice" role="status"><strong>Private link, shown only now.</strong> Anyone who has it can use it, so send it only to the person it is for.<code class="tok">' + esc(url) + '</code>' +
      '<div class="actions">' + button('Copy link', 'copy', { text: url }) + (navigator.share ? button('Share…', 'share', { text: url }, 'sec') : '') + '</div><p class="meta">Expires ' + esc(O.when(l.expiresAt)) + '.</p></div>';
  }
  O.DO.share = function (el) { navigator.share({ title: 'Invitation to Olora', url: el.getAttribute('data-text') }).catch(function () { /* closed by the person */ }); };

  O.views.invites = function () {
    return O.subHeader('', 'Invite someone you know to Olora.', 'You get a private link and send it yourself, by any app you like. Olora sends nothing for you, and the link holds no personal details about you.') +
      '<form class="card" id="inviteMakeForm"><h2>New invitation link</h2><label for="imUses">How many people may use it?</label><select id="imUses"><option value="1">1 person</option><option value="3">3 people</option><option value="10">10 people</option></select>' +
      '<label for="imDays">Valid for</label><select id="imDays"><option value="7">7 days</option><option value="1">1 day</option><option value="30">30 days</option></select>' + submit('Create link', 'inviteMake') +
      '<p class="meta">Opening a link never creates a connection on its own: you still confirm each person.</p></form>' + (fresh.personal ? linkBox(fresh.personal) : '') +
      O.loaded('Your links', [['invites', '/v1/invites', 'invites']], function (list) {
        if (!list.length) return '<div class="card"><h2>Your links</h2><p class="empty">No links yet.</p></div>';
        return '<div class="card"><h2>Your links</h2><div class="routes">' + list.map(function (l) {
          return '<div class="route"><div><strong>Created ' + esc(O.when(l.createdAt)) + '</strong><p class="meta">' + l.useCount + ' of ' + l.maxUses + ' used · ' + l.joinedAsNewMember + ' new member' + (l.joinedAsNewMember === 1 ? '' : 's') + ' · expires ' + esc(O.when(l.expiresAt)) + '</p></div>' +
            (l.status === 'active' ? button('Revoke', 'inviteRevoke', { id: l.id }, 'sec', 'revoke:' + l.id) : '<span class="pill mute">' + esc(l.status) + '</span>') + '</div>';
        }).join('') + '</div></div>';
      });
  };
  O.FORMS.inviteMakeForm = function () { O.run(function () { return call('POST', '/v1/invites', { maxUses: Number(val('imUses')), expiresInDays: Number(val('imDays')) }).then(function (j) { fresh.personal = j.invite; O.stale('invites'); O.staleLike('onboarding'); }); }, 'inviteMake'); };
  O.DO.inviteRevoke = function (el) { var id = el.getAttribute('data-id'); O.act(function () { return call('POST', '/v1/invites/' + id + '/revoke', {}).then(function () { if (fresh.personal && fresh.personal.id === id) delete fresh.personal; }); }, 'Link revoked', ['invites'], 'revoke:' + id); };

  // ================================================================ off-network introductions
  function dv(id) { var e = document.getElementById(id); return e ? e.value : (state.draft[id] || ''); }
  var OFFSTEPS = ['Who might know them?', 'Who would you like to meet?', 'Why would you like to meet them?', 'Check and send'];
  O.views.offnet = function () {
    var at = state.data.offStep || 1;
    return O.subHeader('', 'Reach someone who is not on Olora yet', 'Ask one of your own connections to invite them. Nothing is sent to that person unless your connection agrees and sends it.') +
      O.loaded('Your connections', [['offnetConnectors', '/v1/offnet/connectors', 'connectors']], function (list) {
        if (!list.length) return '<div class="card"><h2>No one to ask yet</h2><p class="empty">You need a confirmed connection who accepts introductions. Invite someone you know, or look them up on Discover.</p>' + button('Invite someone I know', 'go', { to: 'invites' }) + '</div>';
        var chosen = list.filter(function (c) { return c.connectionId === dv('ofC'); })[0];
        var head = '<p class="meta" role="status">Step ' + at + ' of 4: ' + esc(OFFSTEPS[at - 1]) + '</p><div class="flow-line" aria-hidden="true"><span class="at-' + at + '"></span></div>';
        var back = at > 1 ? button('Back', 'offStep', { k: String(at - 1) }, 'sec') : '';
        if (at === 1) return head + '<form class="card" id="offStepForm"><label for="ofC">Who might know this person?</label><select id="ofC" required><option value="">Choose a connection</option>' +
          list.map(function (c) { return '<option value="' + esc(c.connectionId) + '"' + (c.connectionId === dv('ofC') ? ' selected' : '') + '>' + esc(c.displayName) + (c.username ? ' (@' + esc(c.username) + ')' : '') + '</option>'; }).join('') + '</select>' +
          '<p class="meta">Only people you confirmed who allow introductions.</p><button type="submit">Next</button></form>';
        if (at === 2) return head + '<form class="card" id="offStepForm"><label for="ofN">Name of the person</label><input id="ofN" maxlength="80" minlength="2" required autocomplete="off" value="' + esc(dv('ofN')) + '">' +
          '<label for="ofX">What helps your connection tell who you mean (optional)</label><input id="ofX" maxlength="160" placeholder="e.g. Works on solar inverters in Pune" autocomplete="off" value="' + esc(dv('ofX')) + '">' +
          '<p class="meta">Do not enter an email address or phone number.</p><div class="actions"><button type="submit">Next</button>' + back + '</div></form>';
        if (at === 3) return head + '<form class="card" id="offStepForm"><label for="ofM">Why would you like to meet them?</label><textarea id="ofM" rows="4" maxlength="1000" required>' + esc(dv('ofM')) + '</textarea>' +
          '<p class="meta">Only you and your chosen connection can see this.</p><div class="actions"><button type="submit">Next</button>' + back + '</div></form>';
        return head + '<form class="card" id="offnetForm"><h2>Your request</h2><dl class="sum"><dt>Person you want to meet</dt><dd>' + esc(dv('ofN')) + (dv('ofX') ? '<br><span class="meta">' + esc(dv('ofX')) + '</span>' : '') + '</dd>' +
          '<dt>Connection you are asking</dt><dd>' + esc(chosen ? chosen.displayName : '') + '</dd><dt>Your message</dt><dd>' + esc(dv('ofM')) + '</dd></dl>' +
          '<h3>What happens next</h3><p class="meta">The connector decides whether to help, then the person you want to reach decides. Nothing is sent unless both agree.</p><div class="actions">' + submit('Send to my connection', 'offnet') + back + '</div></form>';
      });
  };
  O.DO.offStep = function (el) { state.data.offStep = Number(el.getAttribute('data-k')); O.render(); O.focusHeading(); };
  O.FORMS.offStepForm = function () {
    var at = state.data.offStep || 1;
    if (at === 1 && !dv('ofC')) { O.toast('Choose a connection.'); return; }
    if (at === 2 && dv('ofN').trim().length < 2) { O.toast('Enter their name.'); return; }
    if (at === 3 && !dv('ofM').trim()) { O.toast('Say why you would like to meet them.'); return; }
    ['ofC', 'ofN', 'ofX', 'ofM'].forEach(function (id) { var e = document.getElementById(id); if (e) state.draft[id] = e.value; });
    state.data.offStep = at + 1; O.render(); O.focusHeading();
  };
  O.FORMS.offnetForm = function () {
    var body = { connectionId: dv('ofC'), targetName: dv('ofN').trim(), message: dv('ofM').trim() }; if (dv('ofX').trim()) body.targetContext = dv('ofX').trim();
    if (!body.connectionId) { O.toast('Choose a connection.'); return; }
    var key = state.data.offnetKey && state.data.offnetKey.body === JSON.stringify(body) ? state.data.offnetKey.key : O.uuid();
    state.data.offnetKey = { body: JSON.stringify(body), key: key }; // a retry of the same request cannot create two
    O.run(function () { return call('POST', '/v1/offnet', body, { idem: key }).then(function () { O.clearDraft('ofC', 'ofN', 'ofX', 'ofM'); state.data.offnetKey = null; state.data.offStep = 1; state.sub = null; state.tab = 'introductions'; O.staleLike('offnet'); O.toast('Sent. Your connection decides whether to invite them.', true); }, function (e) {
      if (e && e.code === 'INVALID_INPUT') O.toast('Check the fields. Email addresses and phone numbers are not allowed in the name or description.');
      else if (e && e.code === 'COOLDOWN') O.toast('This connection recently declined a request about this person.'); else throw e;
    }); }, 'offnet');
  };
  var OFF = { pending_connector: ['Waiting for connection', ''], connector_accepted: ['Agreed to invite', ''], target_joined: ['Joined Olora', 'ok'], introduced: ['Introduction started', 'ok'], connector_declined: ['Declined', 'bad'], target_declined: ['Closed', 'mute'], cancelled: ['Cancelled', 'mute'], expired: ['Expired', 'mute'] };
  function offCard(r) {
    var s = OFF[r.status] || [r.status, 'mute'], mine = r.role === 'requester', key = 'off:' + r.id, a = '';
    var who = r.targetName || 'someone outside Olora';
    if (mine) {
      if (r.status === 'target_joined') a = '<p class="meta">They joined. The introduction can start once they and ' + esc(r.otherName) + ' have confirmed their connection and they allow it.</p>' + button('Continue introduction', 'offIntroduce', { id: r.id }, '', key);
      if (r.status === 'pending_connector' || r.status === 'connector_accepted' || r.status === 'target_joined') a += button('Cancel request', 'offCancel', { id: r.id }, 'sec', key);
    } else if (r.status === 'pending_connector') a = '<p class="meta">Accept only if you know them and are happy to invite them. You can also ignore this; it expires ' + esc(O.when(r.expiresAt)) + '.</p><div class="actions">' + button('Accept request', 'offRespond', { id: r.id, k: 'accept' }, '', key) + button('Decline', 'offRespond', { id: r.id, k: 'decline' }, 'danger', key) + '</div>';
    else if (r.status === 'connector_accepted') {
      a = (fresh[r.id] ? linkBox(fresh[r.id]) : r.linkActive ? '<p class="meta">A link is active. For safety it cannot be shown again; creating a new one replaces it.</p>' : '<p class="meta">Create a private link and send it to them yourself.</p>') +
        (r.linksIssued < 3 ? button(r.linksIssued ? 'Create a replacement link' : 'Invite the person', 'offLink', { id: r.id }, '', key) : '<p class="meta">No more links can be created for this request.</p>') +
        (r.linkActive ? button('Revoke the link', 'offRevoke', { id: r.id }, 'sec', key) : '') + button('Withdraw my agreement', 'offRespond', { id: r.id, k: 'decline' }, 'link', key);
    }
    return '<div class="card"><div class="row"><h3>' + (mine ? 'You asked ' + esc(r.otherName) : esc(r.otherName) + ' asks you') + '</h3><span class="pill ' + s[1] + '">' + esc(s[0]) + '</span></div><p class="chain meta">To meet ' + esc(who) + '</p>' +
      (r.targetContext ? '<p class="meta">' + esc(r.targetContext) + '</p>' : '') + (r.message ? '<div class="msg">' + esc(r.message) + '</div>' : '') + a + '</div>';
  }
  /** Requests about people outside Olora, sorted into the same groups as other introductions. null while loading. */
  function offCat(r) {
    var st = r.status;
    if (st === 'introduced') return 'completed';
    if (st === 'connector_declined' || st === 'target_declined' || st === 'cancelled' || st === 'expired') return 'ended';
    if (r.role === 'requester') return st === 'target_joined' ? 'needs' : 'waiting';
    return st === 'target_joined' ? 'waiting' : 'needs'; // the connector is asked to help, or has the link to send
  }
  O.offnetItems = function () {
    var o = O.res('offnet', '/v1/offnet', 'offnet'); if (!o) return state.load.offnet && state.load.offnet.indexOf('err:') === 0 ? { error: true, list: [] } : null;
    var list = [];
    o.invitedMe.forEach(function (x) {
      var open = x.status === 'target_joined';
      list.push({ cat: open ? 'waiting' : (x.status === 'introduced' ? 'completed' : /declin|cancel|expire/.test(x.status) ? 'ended' : 'waiting'), html: '<div class="card"><div class="row"><h2>You were invited</h2><span class="pill mute">Outside Olora</span></div><p class="meta">' + esc(x.requesterName) + ' asked ' + esc(x.connectorName) + ' for an introduction to you.</p>' +
        (open ? '<p class="meta">An introduction starts only when everyone agrees. Nothing is shared with ' + esc(x.requesterName) + ' until then.</p>' + button('I do not want this introduction', 'offWithdraw', { id: x.id }, 'sec', 'off:' + x.id) : '<p class="meta">Status: ' + esc((OFF[x.status] || [x.status])[0]) + '</p>') + '</div>' });
    });
    o.requests.forEach(function (r) { list.push({ cat: offCat(r), html: offCard(r) }); });
    return { list: list };
  };
  function offAct(id, path, body, msg) { O.act(function () { return call('POST', '/v1/offnet/' + id + '/' + path, body || {}); }, msg, ['offnet', 'intros'], 'off:' + id); }
  Object.assign(O.DO, {
    offRespond: function (el) { var id = el.getAttribute('data-id'), d = el.getAttribute('data-k'); if (d === 'decline') delete fresh[id]; offAct(id, 'respond', { decision: d }, d === 'accept' ? 'Accepted. Create a link when you are ready.' : 'Declined'); },
    offCancel: function (el) { var id = el.getAttribute('data-id'); O.sure('Cancel this request? Any invitation link stops working.', 'Cancel request', function () { offAct(id, 'cancel', {}, 'Cancelled'); }); },
    offIntroduce: function (el) { var id = el.getAttribute('data-id'); O.run(function () { return call('POST', '/v1/offnet/' + id + '/introduce', {}).then(function () { O.toast('Introduction started', true); O.stale('intros'); O.staleLike('offnet'); }, function (e) {
      if (e && e.code === 'NOT_ELIGIBLE') O.toast('Not possible yet. Both connections must be confirmed and everyone must allow introductions and be findable.'); else throw e; }); }, 'off:' + id); },
    offLink: function (el) { var id = el.getAttribute('data-id'); O.run(function () { return call('POST', '/v1/offnet/' + id + '/invite', {}).then(function (j) { fresh[id] = j.invite; O.staleLike('offnet'); }); }, 'off:' + id); },
    offRevoke: function (el) { var id = el.getAttribute('data-id'); delete fresh[id]; offAct(id, 'revoke-invite', {}, 'Link revoked'); },
    offWithdraw: function (el) { var id = el.getAttribute('data-id'); O.sure('Refuse this introduction? The request is closed.', 'Refuse', function () { offAct(id, 'withdraw', {}, 'Closed'); }); },
  });

  // ================================================================ did it connect the right people?
  var OUTCOMES = { connected: 'Yes, we connected', wrong_person: 'Wrong person', no_contact: 'No contact yet' };
  O.introExtras.push(function (i, me) {
    if (i.status !== 'accepted' || (i.requesterId !== me && i.targetId !== me)) return '';
    var list = O.res('outcomes', '/v1/outcomes', 'outcomes'); if (!list) return '';
    var mine = list.filter(function (o) { return o.introductionId === i.id; })[0];
    return '<fieldset class="ask"><legend>Did this introduction connect the right people?</legend><div class="chips">' + Object.keys(OUTCOMES).map(function (k) {
      return '<button type="button" class="chip' + (mine && mine.outcome === k ? ' on' : '') + '" aria-pressed="' + (mine && mine.outcome === k) + '" data-do="outcome" data-id="' + esc(i.id) + '" data-k="' + k + '">' + OUTCOMES[k] + '</button>';
    }).join('') + '</div></fieldset>';
  });
  O.DO.outcome = function (el) { var id = el.getAttribute('data-id'); O.act(function () { return call('PUT', '/v1/introductions/' + id + '/outcome', { outcome: el.getAttribute('data-k') }); }, 'Thank you', ['outcomes'], 'outcome:' + id); };

  // ================================================================ communities
  var commFilter = { q: '', type: '' };
  O.resetHooks.push(function () { commFilter = { q: '', type: '' }; });
  function commCard(c) {
    var m = c.membership, key = 'comm:' + c.id, a = '';
    if (c.status !== 'approved') a = '<p class="meta">Waiting for Olora staff to approve it. Nobody can join yet.</p>';
    else if (!m || m.status === 'left' || m.status === 'rejected') a = '<form data-form="joinForm" id="join-' + esc(c.id) + '" data-id="' + esc(c.id) + '">' +
      (c.joinMethod === 'code' ? '<label for="jc-' + esc(c.id) + '">Joining code</label><input id="jc-' + esc(c.id) + '" maxlength="43" autocomplete="off" required>' : '') +
      check('js-' + c.id, 'Show my membership', 'Off: nobody sees that you belong, apart from approval requests to administrators.', false) + submit(c.joinMethod === 'approval' ? 'Ask to join' : 'Join', key, 'sec') + '</form>';
    else if (m.status === 'pending') a = '<p class="meta">Your request is waiting for an administrator.</p>' + button('Withdraw request', 'commLeave', { id: c.id }, 'sec', key);
    else if (m.status === 'removed') a = '<p class="meta">An administrator removed you from this community.</p>';
    else a = '<label class="switch"><input type="checkbox" data-do="commShow" data-id="' + esc(c.id) + '"' + (m.showMembership ? ' checked' : '') + '> <span>Show my membership on my profile</span></label>' +
      (m.role === 'admin' ? button('Manage', 'go', { to: 'community', arg: c.id }, 'sec') : '') + button('Leave', 'commLeave', { id: c.id }, 'link', key);
    return '<article class="card"><div class="row"><h3>' + esc(c.name) + '</h3><span class="pill ' + (c.verified ? 'ok' : 'mute') + '">' + (c.verified ? 'Verified by Olora' : c.status === 'approved' ? 'Not verified' : esc(c.status)) + '</span></div>' +
      '<p class="meta">' + esc(COMMUNITY_TYPES[c.type] || c.type) + (c.location ? ' · ' + esc(c.location) : '') + (c.institutionName ? ' · ' + esc(c.institutionName) : '') + (c.approximateMembers ? ' · about ' + c.approximateMembers + ' members' : '') + '</p>' +
      '<p class="sub">' + esc(c.description) + '</p>' + (c.membershipRules ? '<p class="meta">Rules: ' + esc(c.membershipRules) + '</p>' : '') + '<p class="meta">' + esc(JOIN[c.joinMethod]) + (m && m.status === 'active' ? (m.role === 'admin' ? ' · You are an administrator' : ' · You are a member') : '') + '</p>' + a + '</article>';
  }
  O.views.communities = function () {
    var key = 'comm:list:' + commFilter.type + ':' + commFilter.q;
    var url = '/v1/communities?q=' + encodeURIComponent(commFilter.q) + (commFilter.type ? '&type=' + encodeURIComponent(commFilter.type) : '');
    return O.subHeader('', 'Communities', 'Join a community to discover people from a university, workplace or professional group. Being in the same community does not automatically mean you know someone, and there is no public member list.') +
      '<form class="card" id="commSearchForm" role="search"><label for="cq">Name</label><input id="cq" maxlength="80" autocomplete="off"><label for="ct">Type</label><select id="ct"><option value="">Any type</option>' + options(COMMUNITY_TYPES) + '</select>' + submit('Search communities', 'commSearch', 'sec') + '</form>' +
      O.loaded('Communities', [[key, url, 'communities']], function (list) {
        return list.length ? list.map(commCard).join('') : '<div class="card"><p class="empty">No communities match. You can propose one below; Olora staff review it before anyone can join.</p></div>';
      }) + button('Propose a community', 'go', { to: 'communityNew' }, 'sec');
  };
  O.FORMS.commSearchForm = function () { commFilter = { q: val('cq').trim(), type: val('ct') }; O.staleLike('comm:list'); O.render(); };
  O.FORMS.joinForm = function (form) {
    var id = form.getAttribute('data-id'), body = { showMembership: checked('js-' + id) }, code = val('jc-' + id).trim(); if (code) body.code = code;
    O.run(function () { return call('POST', '/v1/communities/' + id + '/join', body).then(function (j) { O.clearDraft('jc-' + id); delete state.checks['js-' + id]; O.staleLike('comm:', 'onboarding'); O.toast(j.community.membership.status === 'pending' ? 'Request sent' : 'You joined', true); }, function (e) {
      if (e && e.code === 'NOT_ELIGIBLE') O.toast('This community needs a confirmed affiliation. Add one in Trust Center → Affiliation.'); else throw e; }); }, 'comm:' + id);
  };
  O.DO.commLeave = function (el) { var id = el.getAttribute('data-id'); O.act(function () { return call('POST', '/v1/communities/' + id + '/leave', {}).catch(function (e) { if (e && e.code === 'INVALID_STATE') throw { code: 'LAST_ADMIN' }; throw e; }).then(function () { O.staleLike('comm:', 'onboarding'); }); }, 'Done', [], 'comm:' + id); };
  O.DO.commShow = function (el) { var id = el.getAttribute('data-id'), on = el.checked; O.act(function () { return call('PUT', '/v1/communities/' + id + '/visibility', { show: on }).then(function () { O.staleLike('comm:'); }); }, on ? 'Membership shown' : 'Membership hidden', [], 'comm:' + id); };
  O.views.communityNew = function () {
    var insts = O.res('institutions', '/v1/institutions', 'institutions') || [], mine = insts.filter(function (i) { return i.youAdminister; });
    return O.subHeader('COMMUNITIES', 'Propose a community', 'Olora staff review every community. Being listed does not mean verified.') + (fresh.joinCode ? '<div class="notice" role="status"><strong>Joining code, shown only now:</strong><code class="tok">' + esc(fresh.joinCode) + '</code>' + button('Copy code', 'copy', { text: fresh.joinCode }) + '</div>' : '') +
      '<form class="card" id="commNewForm"><label for="cnN">Name</label><input id="cnN" maxlength="100" minlength="2" required><label for="cnT">Type</label><select id="cnT">' + options(COMMUNITY_TYPES) + '</select>' +
      '<label for="cnL">Location (optional)</label><input id="cnL" maxlength="80"><label for="cnD">Description</label><textarea id="cnD" rows="3" minlength="10" maxlength="500" required></textarea><label for="cnR">Membership rules (optional)</label><textarea id="cnR" rows="2" maxlength="500"></textarea>' +
      '<label for="cnJ">How people join</label><select id="cnJ"><option value="approval">' + JOIN.approval + '</option><option value="open">' + JOIN.open + '</option><option value="code">' + JOIN.code + '</option>' + (mine.length ? '<option value="affiliation">' + JOIN.affiliation + '</option>' : '') + '</select>' +
      (mine.length ? '<label for="cnI">Institution (only for affiliation joining)</label><select id="cnI">' + mine.map(function (i) { return '<option value="' + esc(i.id) + '">' + esc(i.name) + '</option>'; }).join('') + '</select>' : '') +
      check('cnC', 'Show an approximate member count', 'Only once there are at least 10 members.', false) + submit('Send for review', 'commNew') + '</form>';
  };
  O.FORMS.commNewForm = function () {
    var body = { name: val('cnN').trim(), type: val('cnT'), description: val('cnD').trim(), joinMethod: val('cnJ'), memberCountVisible: checked('cnC') };
    if (val('cnL').trim()) body.location = val('cnL').trim(); if (val('cnR').trim()) body.membershipRules = val('cnR').trim();
    if (body.joinMethod === 'affiliation') body.institutionId = val('cnI');
    O.run(function () { return call('POST', '/v1/communities', body).then(function (j) { fresh.joinCode = j.result.joinCode; O.clearDraft('cnN', 'cnD', 'cnL', 'cnR'); O.staleLike('comm:'); O.toast('Sent for review', true); if (!j.result.joinCode) O.go('communities'); }); }, 'commNew');
  };
  O.views.community = function (id) {
    return O.subHeader('COMMUNITIES', 'Manage community', 'You see requests to join and members who chose to be visible. You cannot see anyone’s activity or connections.') +
      O.loaded('Community', [['comm:manage:' + id, '/v1/communities/' + encodeURIComponent(id) + '/manage', 'manage']], function (m) {
        var c = m.community, person = function (p, actions) { return '<div class="route"><div><strong>' + esc(p.displayName) + '</strong> ' + O.handleOf(p) + '</div><div class="inline">' + actions + '</div></div>'; };
        return '<div class="card"><h2>' + esc(c.name) + '</h2><h3 class="sect">Waiting to join</h3>' + (m.pending.length ? m.pending.map(function (p) { return person(p, button('Approve', 'commMember', { id: id, k: p.memberRef, arg: 'approve' }, 'small') + button('Decline', 'commMember', { id: id, k: p.memberRef, arg: 'reject' }, 'sec small')); }).join('') : '<p class="empty">No requests.</p>') +
          '<h3 class="sect">Visible members</h3>' + (m.visibleMembers.length ? m.visibleMembers.map(function (p) { return person(p, p.role === 'admin' ? '<span class="pill mute">Admin</span>' : button('Make admin', 'commMember', { id: id, k: p.memberRef, arg: 'make_admin' }, 'sec small') + button('Remove', 'commMember', { id: id, k: p.memberRef, arg: 'remove' }, 'danger small')); }).join('') : '<p class="empty">No one has chosen to be listed.</p>') +
          (m.visibleMembers.filter(function (p) { return p.role === 'admin'; }).length > 1 ? button('Step down as administrator', 'commStepDown', { id: id }, 'link', 'commMember') : '') + '</div>' +
          (fresh.joinCode ? '<div class="notice" role="status"><strong>New joining code, shown only now:</strong><code class="tok">' + esc(fresh.joinCode) + '</code>' + button('Copy code', 'copy', { text: fresh.joinCode }) + '</div>' : '') +
          '<form class="card" id="commEditForm" data-id="' + esc(id) + '"><h2>Settings</h2><label for="ceD">Description</label><textarea id="ceD" rows="3" minlength="10" maxlength="500" required>' + esc(c.description) + '</textarea>' +
          check('ceC', 'Show an approximate member count', 'Only once there are at least 10 members.', m.memberCountVisible) + submit('Save', 'commEdit') + (c.joinMethod === 'code' ? button('Replace the joining code', 'commRotate', { id: id }, 'sec', 'commEdit') : '') + '</form>';
      });
  };
  O.DO.commStepDown = function (el) { var id = el.getAttribute('data-id'); O.sure('Step down? You stay a member. Another administrator would have to appoint you again.', 'Step down', function () { O.run(function () { return call('POST', '/v1/communities/' + id + '/step-down', {}).catch(function (e) { if (e && e.code === 'INVALID_STATE') throw { code: 'LAST_ADMIN' }; throw e; }).then(function () { O.staleLike('comm:'); O.toast('You are now a member', true); O.go('communities'); }); }, 'commMember'); }); };
  O.DO.commMember = function (el) {
    var id = el.getAttribute('data-id'), d = el.getAttribute('data-arg'), ref = el.getAttribute('data-k');
    function send() { O.act(function () { return call('POST', '/v1/communities/' + id + '/members', { memberRef: ref, decision: d }).catch(function (e) { if (d === 'make_admin' && e && (e.code === 'NOT_ELIGIBLE' || e.code === 'INVALID_STATE')) throw { code: 'NOT_APPOINTABLE' }; throw e; }); }, 'Done', ['comm:manage:' + id], 'commMember'); }
    if (d === 'remove') O.sure('Remove this member? They cannot rejoin.', 'Remove member', send);
    else if (d === 'make_admin') O.sure('Make this member an administrator? You cannot undo this yourself: only they can step down.', 'Make administrator', send);
    else send();
  };
  O.FORMS.commEditForm = function (form) { var id = form.getAttribute('data-id'); O.act(function () { return call('PATCH', '/v1/communities/' + id, { description: val('ceD').trim(), memberCountVisible: checked('ceC') }).then(function () { O.clearDraft('ceD'); delete state.checks.ceC; O.staleLike('comm:'); }); }, 'Saved', [], 'commEdit'); };
  O.DO.commRotate = function (el) { var id = el.getAttribute('data-id'); O.sure('Replace the code? The old one stops working.', 'Replace code', function () { O.run(function () { return call('PATCH', '/v1/communities/' + id, { rotateCode: true }).then(function (j) { fresh.joinCode = j.result.joinCode; }); }, 'commEdit'); }); };
  O.resetHooks.push(function () { setToken(null); });


  // ================================================================ people you may know: address book and nearby (both off until you turn them on)
  var ppl = { contacts: null, resume: null, progress: '', nearby: null, note: '', err: '', ask: null, tried: {}, perm: { contacts: 'unknown', location: 'unknown' } };
  O.resetHooks.push(function () { ppl = { contacts: null, resume: null, progress: '', nearby: null, note: '', err: '', ask: null, tried: {}, perm: { contacts: 'unknown', location: 'unknown' } }; });
  function nat() { var c = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() ? window.Capacitor.Plugins : null; return c; }
  function sha(text) {
    return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (b) { return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); });
  }
  function matchNote(p) {
    var by = p.matchedBy || (p.via ? [p.via] : []), e = by.indexOf('email') >= 0, ph = by.indexOf('phone') >= 0;
    // Says WHICH kind of detail matched. Never shows the address or number, and never says whose contact it was.
    return e && ph ? 'Matched on an email address and a verified phone number in your contacts' : e ? 'Matched on an email address in your contacts' : ph ? 'Matched on a verified phone number in your contacts' : '';
  }
  function personRow(p) {
    var note = matchNote(p);
    return '<div class="route result"><div class="who">' + O.avatar(p) + '<div><strong>' + esc(p.displayName) + '</strong> ' + O.handleOf(p) + (p.headline ? '<p class="meta">' + esc(p.headline) + '</p>' : '') + (note ? '<p class="meta">' + esc(note) + '</p>' : '') + '</div></div>' +
      button('View', 'openProfile', { id: p.username }, 'sec', 'profileCard:' + p.username) + '</div>';
  }
  function peopleList(list, none) { return list === null ? '' : list.length ? '<div class="routes">' + list.map(personRow).join('') + '</div><p class="meta">Looking at someone connects nothing. You still check it is the right person, and they still confirm.</p>' : '<p class="empty">' + esc(none) + '</p>'; }
  // Scanning MY contacts (outbound) and being found through THEIR contacts (inbound) are separate permissions and separate cards.
  var REGION_KEY = 'olora.region';
  function savedRegion() { try { var r = localStorage.getItem(REGION_KEY); if (r && window.OloraScan.REGIONS[r]) return r; } catch (e) { /* none saved */ } return ''; }
  function deviceRegion() { try { var l = (navigator.languages && navigator.languages[0]) || navigator.language || ''; var m = /[-_]([A-Za-z]{2})$/.exec(l); var c = m && m[1].toUpperCase(); return c && window.OloraScan.REGIONS[c] ? c : ''; } catch (e) { return ''; } } // the phone's language setting only, never an IP address
  /** The country of the person's OWN saved mobile number (e.g. +996 or +91): a far better hint than the phone's language, which is often just "en-US". Never guessed from an IP address. */
  function ownRegion() { try { O.res('phone', '/v1/contact/phone', 'contact'); var ph = O.state.data.phone && O.state.data.phone.phone, L = window.libphonenumber; var n = ph && L && L.parsePhoneNumberFromString(ph); var c = n && n.country; return c && window.OloraScan.REGIONS[c] ? c : ''; } catch (e) { return ''; } }
  var libAsked = false; // calling codes and your own country come from the phone library, which loads when this picker is first drawn
  function regionOptions(sel) { var R = window.OloraScan.REGIONS; if (!window.libphonenumber && !libAsked) { libAsked = true; window.OloraScan.ready().then(function () { O.render(); }, function () { libAsked = false; }); } return '<option value="">Not set (national-format numbers are skipped)</option>' + Object.keys(R).sort(function (a, b) { return R[a].name.localeCompare(R[b].name); }).map(function (k) { return '<option value="' + k + '"' + (k === sel ? ' selected' : '') + '>' + esc(R[k].name) + ' (+' + R[k].cc + ')</option>'; }).join(''); }
  O.views.finding = function () {
    if (nat()) refreshPerms();
    var reg = savedRegion() || ownRegion() || deviceRegion(), working = busy('findContacts');
    return O.subHeader('', 'People you may know', 'Look through your own contacts, and choose separately whether others can find you.') +
      (ppl.err ? '<div class="notice" role="alert">' + esc(ppl.err) + '</div>' : '') +
      O.loaded('People you may know', [['finding', '/v1/finding', 'finding']], function (f) {
        var app = !!nat();
        return '<div class="card"><h2>Look through my contacts</h2>' +
          '<p class="sub">Finds people who chose to be findable. It does not show your profile to them.</p>' +
          '<details class="meta"><summary>What is sent, and what is not</summary><ul><li>Sent: for each email address or phone number you choose to check, a one-way fingerprint (SHA-256) of the cleaned-up value. Never names, notes, photos or the address itself.</li>' +
            '<li>Not kept: Olora does not store the fingerprints you send, your address book, or which contacts matched. It keeps only a daily count of how many values were checked.</li>' +
            '<li>Not anonymous: a fingerprint of a guessable address can be guessed by anyone who can read the request, so Olora does not call this anonymous.</li>' +
            '<li>Stop any time with the Stop button. Turn off Olora\u2019s access to contacts in your phone\u2019s settings.</li></ul></details>' +
          (app ? '<label class="field"><span>Region for phone numbers saved without a country code</span><select data-do="scanRegion" aria-describedby="regionHelp">' + regionOptions(reg) + '</select></label>' +
            '<p class="meta" id="regionHelp">' + (reg ? 'Using ' + esc(window.OloraScan.REGIONS[reg].name) + (savedRegion() ? ', which you chose.' : ownRegion() === reg ? ', from your own number. Change it if that is wrong.' : ', from your phone\u2019s language. Change it if that is wrong.') : 'Pick one so numbers like 098765 43210 can be read. Numbers that already start with + are always read.') + '</p>' +
            (ppl.ask === 'contacts' ? '' : '<div class="row">' + [button('Check emails', 'findContacts', { mode: 'email' }, '', 'findContacts'), button('Check phone numbers', 'findContacts', { mode: 'phone' }, 'sec', 'findContactsP'), button('Check both', 'findContacts', { mode: 'both' }, 'sec', 'findContactsB')].map(function (b) { return working || ppl.progress ? b.replace('<button ', '<button disabled ') : b; }).join('') + '</div>') + permBlock('contacts')
            : '<p class="meta">Reading contacts works in the Olora Android app. Install it to use this.</p>') +
          (ppl.progress ? '<p class="meta" role="status">' + esc(ppl.progress) + '</p><button type="button" class="ghost" data-do="contactsStop">Stop</button>' : '') + (ppl.resume ? button('Continue (' + ppl.resume.items.length + ' left)', 'contactsResume', {}, '', 'contactsResume') : '') +
          (ppl.note ? '<p class="meta" role="status">' + esc(ppl.note) + '</p>' : '') + peopleList(ppl.contacts, 'Nobody from your contacts is on Olora and findable this way yet.') + (working ? '' : '') + '</div>' +
          '<details class="card fold"' + (ppl.foldOpen ? ' open' : '') + '><summary>Who can find me through contacts</summary><p class="sub">Separate from searching yours.</p>' +
          [['byContacts', 'By my confirmed email', f.byContacts], ['byPhone', 'By my verified phone', f.byPhone]].map(function (r) {
            return '<div class="row"><span><strong>' + r[1] + '</strong><br><span class="meta">' + (r[2] ? 'Others can find you this way.' : 'Nobody can find you this way.') + '</span></span>' + button(r[2] ? 'Stop' : 'Allow', 'findSet', { k: r[0], v: r[2] ? 'off' : 'on' }, 'sec', 'finding') + '</div>';
          }).join('') + '</details>' +
          '<div class="card"><h2>Nearby</h2><p class="sub">Shares only a rough area (about 1 km) for 30 minutes.</p>' +
          (f.nearby ? (ppl.ask === 'location' ? '' : button('Find people near me', 'findNearby', {}, '', 'findNearby')) + permBlock('location') + peopleList(ppl.nearby, 'Nobody who is sharing their area is close to you right now.') + button('Stop sharing my area', 'findSet', { k: 'nearby', v: 'off' }, 'link', 'finding')
            : button('Find people near me', 'nearbyStart', {}, '', 'finding') + '<p class="meta">Needs location access. Others nearby see only a rough area.</p>') + '</div>';
      });
  };
  O.DO.scanRegion = function (el) { try { if (el.value) localStorage.setItem(REGION_KEY, el.value); else localStorage.removeItem(REGION_KEY); } catch (e) { /* kept for this screen only */ } O.render(); };
  /** Stop or allow a way of being found. Plain buttons with the current state in words (no switches); stopping removes the stored match value / area at once. */
  O.DO.findSet = function (el) {
    var k = el.getAttribute('data-k'), b = {}; b[k] = el.getAttribute('data-v') === 'on'; if (k === 'nearby' && !b[k]) ppl.nearby = null; ppl.err = ''; if (k !== 'nearby') ppl.foldOpen = true;
    O.act(function () { return call('PUT', '/v1/finding', b); }, b[k] ? 'Saved' : 'Stopped', ['finding'], 'finding');
  };
  O.DO.nearbyStart = function () { ppl.err = ''; O.run(function () { return call('PUT', '/v1/finding', { nearby: true }).then(function () { O.stale('finding'); }); }, 'finding').then(function () { O.DO.findNearby(); }); };
  O.DO.findToggle = function (el) {
    var k = el.getAttribute('data-k'), b = {}; b[k] = el.checked; if (k === 'nearby' && !el.checked) ppl.nearby = null; ppl.err = ''; // inbound switches never change what I can scan or what I already found
    O.act(function () { return call('PUT', '/v1/finding', b); }, 'Saved', ['finding'], 'finding');
  };
  // ---- permissions. One place decides what is asked, when, and what to say if the answer is no.
  // States: granted | prompt (never asked, or asked and can be asked again) | denied | unknown. In a browser the browser asks for itself.
  function normPerm(v) { return v === 'granted' ? 'granted' : v === 'denied' ? 'denied' : v === 'prompt' || v === 'prompt-with-rationale' ? 'prompt' : 'unknown'; }
  function checkPerm(kind) {
    var c = nat();
    try {
      if (kind === 'contacts') return c && c.Contacts && c.Contacts.checkPermissions ? c.Contacts.checkPermissions().then(function (r) { return normPerm(r && r.contacts); }, function () { return 'unknown'; }) : Promise.resolve('unknown');
      if (navigator.permissions && navigator.permissions.query) return navigator.permissions.query({ name: 'geolocation' }).then(function (r) { return normPerm(r.state); }, function () { return 'unknown'; });
    } catch (e) { /* fall through */ }
    return Promise.resolve('unknown');
  }
  function openSettings(kind) { var c = nat(), L = c && ((kind === 'contacts' && c.OloraContacts) || c.OloraLocation || c.OloraContacts); if (L && L.openSettings) L.openSettings().catch(function () {}); }
  function refreshPerms() {
    return Promise.all([checkPerm('contacts'), checkPerm('location')]).then(function (r) { var ch = ppl.perm.contacts !== r[0] || ppl.perm.location !== r[1]; ppl.perm.contacts = r[0]; ppl.perm.location = r[1]; if (ch) O.render(); });
  }
  var WHY = {
    contacts: 'Olora will read the email addresses in your contacts (and phone numbers, if you turn that on), and send a one-way fingerprint of each so it can find members. The addresses themselves are not sent and the fingerprints are not kept. A fingerprint of an email can be guessed by someone who could read the connection, so only do this on a network you trust.',
    location: 'Olora will read your rough location once, round it to about 1 km on this phone, and share only that for 30 minutes. It never sends your exact position.'
  };
  var DENIED = {
    contacts: 'Olora cannot read your contacts because access is off. Turn on Contacts for Olora in your phone’s settings, then come back.',
    location: 'Olora cannot see your location because access is off. Turn on Location for Olora in your phone’s settings, then come back.'
  };
  // the line under a button: why we ask first, or how to fix a no
  function permBlock(kind) {
    if (!nat() && kind === 'contacts') return '';
    if (ppl.ask === kind) return '<div class="notice" role="dialog" aria-label="Before your phone asks"><p><strong>Before your phone asks</strong></p><p class="meta">' + esc(WHY[kind]) + '</p>' + button('Continue', kind === 'contacts' ? 'contactsGo' : 'nearbyGo', {}, '', kind + 'Go') + ' ' + button('Not now', 'permNo', {}, 'secondary', 'permNo') + '</div>';
    if (ppl.perm[kind] === 'denied' && ppl.tried[kind] && nat()) return '<div class="notice" role="status"><p class="meta">' + esc(DENIED[kind]) + '</p>' + button('Open phone settings', 'permSettings', {}, '', 'permSettings') + '</div>';
    return '';
  }
  function fail(kind, e) {
    var code = e && (e.code !== undefined ? e.code : e.message);
    if (code === 1 || code === 'denied') { ppl.perm[kind] = 'denied'; ppl.tried[kind] = true; return nat() ? DENIED[kind] : 'Your browser did not allow location, so nothing was shared. Allow it for this site in the address bar and try again.'; }
    if (code === 2) return 'Your phone could not work out where you are. Check that Location is switched on in your phone’s quick settings, then try again.';
    if (code === 3) return 'Finding your location took too long. Try again where the signal is better.';
    if (code === 'none') return 'This device cannot share a location.';
    // Not a device problem: say which part failed, never blame the phone's location for a server answer.
    if (code === 'NETWORK' || code === 'TIMEOUT') return 'Cannot reach Olora. Check your connection and try again.';
    if (e && e.status === 403) return 'Olora did not accept this. Nearby has to be switched on for your account first; try again, or switch it on in Profile → Privacy.';
    if (e && e.status === 400) return 'That location was not valid. Try again in a moment.';
    if (e && e.status === 429) return 'Too many tries. Wait a little, then try again.';
    if (e && typeof e.status === 'number') return 'Olora had a problem on its side. Nothing was lost; try again in a moment. (Error ' + e.status + (e.code && !/^HTTP_/.test(e.code) ? ' ' + e.code : '') + ')';
    return (e && e.message) || 'Could not get your location.';
  }
  O.explainFailure = fail;
  O.DO.permNo = function () { ppl.ask = null; O.render(); };
  O.DO.permSettings = function () { openSettings(); };
  // asks first (on the phone app only) when the system has not been asked yet; otherwise goes straight on
  // 'denied' before we ever asked may only mean 'never asked': ask once, and trust it after that.
  function gate(kind, go) {
    ppl.err = ''; ppl.note = '';
    if (!nat()) return go();
    // The check and the action must not share one busy key: the action starts its own run, and a nested run with the same key does nothing.
    var proceed = false;
    O.run(function () { return checkPerm(kind).then(function (st) { ppl.perm[kind] = st; if (st === 'granted') { ppl.ask = null; proceed = true; return null; } if (st === 'denied' && ppl.tried[kind]) { ppl.ask = null; return null; } ppl.ask = kind; return null; }); }, 'perm' + kind).then(function () { if (proceed) go(true); });
  }
  O.DO.findContacts = function (el) {
    var c = nat(), P = c && c.Contacts, mode = (el && el.getAttribute && el.getAttribute('data-mode')) || 'email';
    if (!P) { ppl.err = 'Reading contacts needs the Olora Android app.'; O.render(); return; }
    ppl.mode = mode === 'phone' || mode === 'both' ? mode : 'email';
    gate('contacts', function () { O.DO.contactsGo(); }); // permission is asked HERE, after the person chose to look: never at launch
  };
  // ---- the contact scan. Everything is checked (nothing is silently cut), progress is shown, and a failure keeps what was found and what is left.
  function scanProblem(e, r) {
    var code = e && e.code, left = r ? ' Checked ' + r.checked + ' of ' + r.total + '; ' + r.people.length + ' found so far.' : '';
    if (code === 'CANCELLED') return 'Stopped.' + left + ' Press Continue whenever you want to finish; nothing is lost.';
    if (code === 'RATE_LIMITED' || (e && e.status === 429)) return 'Olora has checked as many contacts as it allows for now.' + left + ' Continue later; nothing is lost.';
    if (code === 'CONTACT_NOT_VERIFIED') return 'Confirm your email first (Profile → Verification), then look through your contacts.';
    if (code === 'FORBIDDEN') return 'This account cannot look through contacts right now.';
    if (code === 'DELIVERY_UNAVAILABLE') return 'Finding people through contacts is not available on this server right now.';
    if (code === 'NETWORK' || code === 'TIMEOUT') return 'The connection dropped.' + left + ' Press Continue to pick up where it stopped.';
    return 'Olora had a problem on its side.' + left + ' Press Continue to try again.';
  }
  function scanDone(r, st, total) {
    ppl.contacts = (ppl.contacts || []).concat(r.people.filter(function (p) { return !(ppl.contacts || []).some(function (q) { return q.username === p.username; }); }));
    if (r.complete) {
      ppl.resume = null; var bits = [];
      if (st.invalid) bits.push(st.invalid + ' not valid'); if (st.noCountry) bits.push(st.noCountry + ' phone number' + (st.noCountry === 1 ? '' : 's') + ' saved without a country code (choose a region above)'); if (st.ambiguous) bits.push(st.ambiguous + ' phone number' + (st.ambiguous === 1 ? '' : 's') + ' that could be read two ways'); if (st.duplicates) bits.push(st.duplicates + ' repeated');
      ppl.note = 'Checked ' + total + ' contact detail' + (total === 1 ? '' : 's') + (bits.length ? ' (left out: ' + bits.join(', ') + ')' : '') + '. Olora does not keep them.';
    } else { ppl.resume = { items: r.remaining, total: total, stats: st }; ppl.err = scanProblem(r.error, r); }
  }
  function scanRun(items, st, total) {
    var Sc = window.OloraScan; ppl.stop = false;
    return Sc.run(items, function (body) { return call('POST', '/v1/finding/contacts', body); }, { shouldStop: function () { return ppl.stop; }, onProgress: function (at, all) { ppl.progress = 'Checking ' + (total - items.length + at) + ' of ' + total + '…'; O.render(); } }).then(function (r) { ppl.progress = ''; r.total = total; r.checked = total - items.length + r.checked; scanDone(r, st, total); });
  }
  O.DO.contactsStop = function () { ppl.stop = true; ppl.progress = 'Stopping…'; O.render(); };
  O.DO.contactsResume = function () { var rs = ppl.resume; if (!rs) return; ppl.err = ''; O.run(function () { return scanRun(rs.items, rs.stats, rs.total); }, 'findContacts'); };
  O.DO.contactsGo = function () {
    var c = nat(), P = c && c.Contacts; ppl.err = ''; ppl.note = ''; ppl.ask = null; ppl.resume = null;
    if (!P) { ppl.err = 'Reading contacts needs the Olora Android app.'; O.render(); return; }
    O.run(function () {
      // permission is checked every time: it may have been taken away since the last scan
      return checkPerm('contacts').then(function (st) { return st === 'granted' ? st : P.requestPermissions().then(function (perm) { ppl.tried.contacts = true; return normPerm(perm && perm.contacts); }); }).then(function (st) {
        ppl.perm.contacts = st;
        if (st !== 'granted') { ppl.contacts = null; if (st === 'unknown') ppl.err = 'Olora could not confirm access to your contacts, so nothing was read.'; return; }
        var Sc = window.OloraScan;
        var mode = ppl.mode || 'email', wantPhones = mode !== 'email', wantEmails = mode !== 'phone';
        return (wantPhones ? Sc.ready() : Promise.resolve()).catch(function () { var e = new Error('phone library'); e.libFailed = true; throw e; }).then(function () {
          return P.getContacts({ projection: { emails: true, phones: true } }).then(function (res) {
            var region = savedRegion() || ownRegion() || deviceRegion(), got = Sc.collect(res.contacts || [], { phones: wantPhones, emails: wantEmails, region: region }), st2 = got.stats;
            if (!got.emails.length && !got.phones.length) { ppl.contacts = []; ppl.note = st2.contacts ? 'None of your ' + st2.contacts + ' contact' + (st2.contacts === 1 ? '' : 's') + ' has ' + (wantEmails && wantPhones ? 'an email address or a readable phone number' : wantPhones ? 'a readable phone number' : 'an email address') + ', so there was nothing to check.' : 'Your contacts list is empty, so there was nothing to check.'; return; }
            return Promise.all([Sc.hashAll(got.emails), Sc.hashAll(got.phones)]).then(function (h) {
              var items = h[0].map(function (x) { return { k: 'e', h: x }; }).concat(h[1].map(function (x) { return { k: 'p', h: x }; })), over = Math.max(0, items.length - Sc.DAILY);
              if (over) { items = items.slice(0, Sc.DAILY); ppl.note = over + ' contact detail' + (over === 1 ? '' : 's') + ' beyond the daily limit of ' + Sc.DAILY + ' were not checked. Try those tomorrow. '; }
              ppl.contacts = []; return scanRun(items, st2, items.length);
            });
          });
        });
      }).catch(function (e) { ppl.progress = ''; ppl.err = e && e.libFailed ? 'Olora could not load the phone number tools. Nothing was read or sent. Check your connection and try again.' : e && e.code ? scanProblem(e, null) : 'Olora could not read your contacts. Nothing was sent.'; });
    }, 'findContacts');
  };
  function here() {
    var c = nat(), G = c && c.Geolocation; // a native Geolocation plugin is used if one is ever added; otherwise the WebView asks, and the manifest permissions let it
    var ask = G ? G.requestPermissions({ permissions: ['location'] }).then(function (p) { if (p.location !== 'granted' && p.coarseLocation !== 'granted') throw new Error('denied'); return G.getCurrentPosition({ enableHighAccuracy: false, timeout: 15000 }); }).then(function (r) { return r.coords; })
      : new Promise(function (ok, no) { if (!navigator.geolocation) return no(new Error('none')); navigator.geolocation.getCurrentPosition(function (r) { ok(r.coords); }, no, { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }); });
    return ask.then(function (cd) { return { lat: Math.round(cd.latitude * 100) / 100, lon: Math.round(cd.longitude * 100) / 100 }; }); // rounded here too: the exact position is never sent
  }
  O.DO.findNearby = function () { gate('location', function () { O.DO.nearbyGo(); }); };
  O.DO.nearbyGo = function () {
    ppl.err = ''; ppl.ask = null;
    O.run(function () {
      return here().then(function (pos) { ppl.perm.location = 'granted'; return call('POST', '/v1/finding/here', pos); }).then(function () { return call('GET', '/v1/finding/nearby'); }).then(function (j) { ppl.nearby = j.result.people; }, function (e) { ppl.err = fail('location', e); });
    }, 'findNearby');
  };
  // coming back from the phone's settings: look again so the screen matches what was just changed
  (function () { var c = window.Capacitor && window.Capacitor.Plugins; if (c && c.App && c.App.addListener) c.App.addListener('appStateChange', function (s) { if (s && s.isActive) refreshPerms(); }); }());

  // ---- after sign-in, in the phone app: one screen asks for what Olora needs. Nearby is required; contacts and notifications are asked too but may be refused.
  // There is no explanation screen of our own for contacts: Android's own question is the consent. A browser asks for itself, so nothing is shown there.
  var acc = { err: '', denied: false, probed: false, ready: false, matched: false };
  O.resetHooks.push(function () { acc = { err: '', denied: false, probed: false, ready: false, matched: false }; });
  function accessDone() { try { var v = JSON.parse(localStorage.getItem('olora.access') || 'null'); return !!v && v.who === state.owner; } catch (e) { return false; } }
  function accessMark() { try { localStorage.setItem('olora.access', JSON.stringify({ who: state.owner })); } catch (e) { /* asked again next launch */ } }
  function permRow(icon, name, tag, text) { return '<div class="perm"><span class="pi" aria-hidden="true">' + icon + '</span><div><strong>' + name + '</strong> <span class="pill ' + (tag === 'Required' ? 'ok' : 'mute') + '">' + tag + '</span><p class="meta">' + text + '</p></div></div>'; }
  O.accessGate = function () {
    if (!nat() || state.owner === null) return null;
    if (!acc.probed) { acc.probed = true; refreshPerms().then(function () { acc.ready = true; O.render(); }, function () { acc.ready = true; }); }
    var done = accessDone();
    if (done && (!acc.ready || ppl.perm.location !== 'denied')) return null; // asked before; shown again only if Nearby was switched off later
    var working = busy('access');
    return '<div class="auth flow" data-step="access"><div class="flow-top"><img class="logo-lg" src="logo.svg" alt="olora"></div><div class="flow-body">' +
      '<h1 tabindex="-1" data-heading>Let Olora work properly</h1><p class="tag">Android will ask you for each one.</p>' +
      '<div class="card perms">' +
        permRow('◎', 'Nearby', 'Required', 'Find and be found by people close to you. Only a rough area (about 1 km) is shared, for 30 minutes at a time.') +
        permRow('☺', 'Contacts', 'Later', 'Not asked now. Only if you choose to look through your contacts, Android will ask then. Looking never makes you findable.') +
        permRow('◔', 'Notifications', 'Optional', 'Tells you when someone answers an introduction.') + '</div>' +
      (acc.err ? '<div class="notice" role="alert"><p>' + esc(acc.err) + '</p>' + (acc.denied ? button('Open phone settings', 'permSettings', {}, 'sec', 'permSettings') : '') + '</div>' : '') +
      '<button type="button" data-do="accessAllow"' + (working ? ' disabled' : '') + '>' + spin(working, acc.denied ? 'Try again' : 'Continue') + '</button>' +
      '<button type="button" class="link" data-do="out">Sign out</button></div></div>';
  };
  O.DO.accessAllow = function () {
    acc.err = ''; acc.denied = false;
    var pos = null;
    O.run(function () {
      // 1. Ask the phone for everything first, so a slow or failing server can never stop a permission from being asked.
      return here().then(function (p) { pos = p; ppl.perm.location = 'granted'; }).then(function () {
        return O.notifyAsk ? O.notifyAsk() : null; // contacts are NOT requested here
      }).then(function () {
        // 2. Only then tell the server: Nearby on, where I am, and contacts if allowed.
        return call('PUT', '/v1/finding', { nearby: true }).then(function () { return call('POST', '/v1/finding/here', pos); }); // inbound contact discovery is never switched on here
      }).then(function () { accessMark(); acc.ready = true; O.stale('finding'); }, function (e) {
        var code = e && (e.code !== undefined ? e.code : e.message); acc.denied = code === 1 || code === 'denied'; ppl.perm.location = acc.denied ? 'denied' : ppl.perm.location;
        acc.err = acc.denied ? 'Nearby is needed to use Olora. Turn on Location for Olora in your phone’s settings, then come back and press Try again.' : fail('location', e);
      });
    }, 'access');
  };
  O.refreshPerms = refreshPerms;

  // boot: an invitation in the address bar, now or later
  takeFromHash();
  window.addEventListener('hashchange', function () { if (takeFromHash()) O.render(); });
}(window.Olora));
