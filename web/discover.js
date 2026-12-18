// Slice 5.5: people worth knowing (with the reason for each), finding someone by what you need, the weekly summary, and the optional skills-and-interests profile.
// Everything shown comes from real data. Skills, interests and help offers are self-declared and are labelled that way. There is no AI matching here.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, busy = O.isBusy, val = O.val;
  var NEEDS = [['', 'Anyone'], ['career', 'Career'], ['education', 'Education'], ['business', 'Business'], ['projects', 'Projects'], ['expertise', 'Professional expertise'], ['mentorship', 'Mentorship'], ['collaboration', 'Collaboration'], ['skills', 'A specific skill'], ['networking', 'General networking']];
  var dd = { worth: undefined, found: null, err: '' };
  O.resetHooks.push(function () { dd = { worth: undefined, found: null, err: '' }; });
  O.discoverRetry = function () { if (dd.worth === 'err') dd.worth = undefined; dd.at = 0; };

  /** One person card for every list in the app (Home suggestions, search results, need-based results).
   *  Portrait or initial, name with @username, ONE strongest reason, a second reason only when it says something different, honest evidence labels, one action.
   *  c = { person: {displayName, username, avatarUrl}, line, why: [{text, selfDeclared, kind}], tags: [text], action: html, more: html } */
  O.personCard = function (c) {
    var p = c.person, why = (c.why || []).filter(Boolean), first = why[0], second = why[1] && why[1].kind !== (first && first.kind) ? why[1] : null;
    function reason(r) { return '<p class="pc-why why">' + esc(r.text) + (r.selfDeclared ? ' <span class="pill mute">self-declared</span>' : (r.kind === 'discoverable' ? '' : ' <span class="pill ok">from your network</span>')) + '</p>'; }
    return '<article class="route result pcard" aria-label="' + esc(p.displayName) + '"><div class="pc-main">' + O.avatar(p) +
      '<div class="pc-body"><h3 class="pc-name">' + esc(p.displayName) + '</h3>' + (p.username ? '<p class="pc-handle">@' + esc(p.username) + '</p>' : '') + (c.line ? '<p class="pc-line">' + esc(c.line) + '</p>' : '') + (c.extra || []).map(function (x) { return '<p class="pc-line">' + esc(x) + '</p>'; }).join('') + '</div></div>' +
      (first ? reason(first) : '') + (second ? reason(second) : '') +
      ((c.tags || []).length ? '<p class="pc-tags">' + c.tags.map(function (t) { return '<span class="pill mute">' + esc(t) + '</span>'; }).join(' ') + '</p>' : '') +
      '<div class="pc-acts">' + c.action + (c.more || '') + '</div></article>';
  };
  function suggestion(p) {
    p.suggestion = true;
    return O.personCard({ person: p, line: p.headline || '', why: p.reasons, action: '<button type="button" class="sec pc-go" data-do="openProfile" data-id="' + esc(p.username) + '" aria-label="View profile of ' + esc(p.displayName) + '">View profile</button>', more: fbMenu(p) });
  }
  /** Portrait card (Home): large photo, name over it, one honest reason, handle and one primary action. Never connects by itself. */
  function portrait(p) {
    p.suggestion = true;
    var r = (p.reasons || [])[0], tone = Math.abs(String(p.username).split('').reduce(function (a, c) { return a * 31 + c.charCodeAt(0); }, 7)) % 8;
    var pic = p.avatarUrl ? '<img class="ph-img" src="' + esc(p.avatarUrl) + '" alt="" loading="lazy" decoding="async">' : '<span class="ph-init ph-h' + tone + '" aria-hidden="true">' + esc(String(p.displayName).trim().charAt(0).toUpperCase()) + '</span>';
    return '<article class="phcard" aria-label="' + esc(p.displayName) + '"><div class="ph-photo">' + pic + '<h3 class="ph-name">' + esc(p.displayName) + '</h3>' +
      (r ? '<p class="ph-why">' + esc(r.text) + '</p>' : '') + '</div>' +
      '<div class="ph-foot"><span class="ph-handle">@' + esc(p.username) + '</span><button type="button" class="ph-go" data-do="openProfile" data-id="' + esc(p.username) + '" aria-label="View profile of ' + esc(p.displayName) + '">View profile</button></div>' +
      (p.headline ? '<p class="ph-line">' + esc(p.headline) + '</p>' : '') + fbMenu(p) + '</article>';
  }
  function row(p) { return O.personCard({ person: p, line: p.headline || '', why: p.reasons, action: '<button type="button" class="sec pc-go" data-do="openProfile" data-id="' + esc(p.username) + '">View profile</button>' }); }
  function load() {
    if (dd.worth !== undefined && Date.now() - dd.at < 20000) return; var first = dd.worth === undefined; if (first) { var kept = O.warmGet('people'); if (Array.isArray(kept) && kept.length) { dd.worth = kept; first = false; } else dd.worth = 'loading'; } dd.at = Date.now(); // refreshed when it is older than 20 seconds, so new connections show up
    call('POST', '/v1/discover/people', {}).then(function (j) { var all = (j.result.people || []).concat(j.result.discoverable || []); var same = JSON.stringify(dd.worth) === JSON.stringify(all); dd.worth = all; dd.at = Date.now(); if (all.length) O.warmSet('people', all.slice(0, 24)); if (!same) O.render(); }, function () { dd.at = 0; if (first) { dd.worth = 'err'; O.render(); } }); // a failed refresh keeps what was shown; a failed first load says so instead of claiming there are none
  }
  function needCard() {
    var f = dd.found;
    return '<form class="card" id="needForm"><h2>Find by what you need</h2><p class="sub">Describe who you want to meet. Matched only against details people chose to publish, which they wrote themselves.</p>' +
      '<label for="nd">I am looking for help with</label><select id="nd">' + NEEDS.map(function (n) { return '<option value="' + n[0] + '">' + esc(n[1]) + '</option>'; }).join('') + '</select>' +
      '<label for="nq">Who would you like to meet?</label><textarea id="nq" rows="2" maxlength="200" placeholder="For example: someone experienced in biotechnology startups"></textarea>' +
      '<button type="submit"' + (busy('need') ? ' disabled' : '') + '>' + O.spin(busy('need'), 'Show people') + '</button>' +
      (dd.err ? '<p class="empty" role="alert">' + esc(dd.err) + '</p>' : '') +
      (f ? (f.people.length ? '<div class="pgrid" aria-live="polite">' + f.people.map(row).join('') + '</div><p class="meta">Matched on: ' + esc(f.terms.join(', ')) + '</p>' : '<p class="empty" role="status">Nobody who chose to publish matching details was found. Try other words, or invite someone who may know the right person.</p>') : '') + '</form>';
  }
  /** Home: the same real suggestions, as a short preview (`limit` people, three on Home) with one clear way to find more. */
  // Find People: the same authoritative service as Home. Personalized first, then discoverable members, with a stateless "show more".
  O.discoverSection = function () {
    load(); var w = dd.worth;
    if (w === 'err') return '<section class="card"><h2>Discover on OLOra</h2><p class="empty" role="alert">Could not load members.</p><div class="actions"><button type="button" class="sec" data-do="worthRetry">Try again</button></div></section>';
    if (w === 'loading' || w === undefined) return '<section class="card"><h2>Discover on OLOra</h2><div class="skeleton" role="status"><span class="sr">Loading…</span><span class="sk w80"></span><span class="sk w55"></span></div></section>';
    var per = (w || []).filter(function (p) { return p.tier !== 'discoverable'; }), dis = (w || []).filter(function (p) { return p.tier === 'discoverable'; });
    if (!per.length && !dis.length) return '<section class="card"><h2>Discover on OLOra</h2><p class="empty">No other members are discoverable right now.</p></section>';
    return (per.length ? '<section class="card"><h2>Recommended for you</h2><p class="sub">Each one says why it appears.</p><div class="pgrid">' + per.map(suggestion).join('') + '</div></section>' : '') +
      (dis.length ? '<section class="card"><h2>Discover on OLOra</h2><p class="sub">Members who chose to be discoverable. Nothing here connects you to anyone.</p><div class="pgrid">' + dis.map(suggestion).join('') + '</div>' +
        '<div class="actions"><button type="button" class="sec" data-do="discoverMore"' + (dd.busy ? ' disabled' : '') + '>' + (dd.done ? 'No more members right now' : 'Show more') + '</button></div></section>' : '');
  };
  O.DO.discoverMore = function () {
    if (dd.busy || dd.done || !Array.isArray(dd.worth)) return; dd.busy = true; O.render();
    var seen = dd.worth.map(function (p) { return p.username; });
    call('POST', '/v1/discover/people', { limit: 12, exclude: seen.slice(-80) }).then(function (j) {
      var more = (j.result.discoverable || []).filter(function (p) { return seen.indexOf(p.username) < 0; }); dd.busy = false; if (!more.length) dd.done = true; else dd.worth = dd.worth.concat(more); O.render();
    }, function () { dd.busy = false; O.toast('Could not load more', false); O.render(); });
  };
  O.peoplePreview = function () {
    load();
    var w = dd.worth, head = '<section class="card home-sec" aria-labelledby="hwTitle"><h2 id="hwTitle">People on OLOra</h2>';
    if (w === 'err') return head + '<p class="empty" role="alert">Could not load people.</p><div class="actions"><button type="button" class="sec" data-do="worthRetry">Try again</button></div></section>';
    if (w === 'loading' || w === undefined) return head + '<div class="skeleton" role="status"><span class="sr">Loading…</span><span class="sk w80"></span><span class="sk w55"></span><span class="sk w35"></span></div></section>';
    if (!w || !w.length) return head + '<p class="empty">No other members are discoverable right now.</p><div class="actions"><button type="button" class="sec" data-do="tab" data-k="search">Find more people</button></div></section>';
    var per = w.filter(function (p) { return p.tier !== 'discoverable'; }), dis = w.filter(function (p) { return p.tier === 'discoverable'; });
    var grid = function (id, title, sub, list) { return list.length ? '<h3 class="sect" id="' + id + '">' + title + '</h3><p class="sub">' + sub + '</p><div class="phgrid" role="group" aria-labelledby="' + id + '">' + list.map(portrait).join('') + '</div>' : ''; };
    return head + grid('hwKnow', 'People you may know', 'Each one says why. Nothing here connects you to anyone.', per) +
      grid('hwMeet', 'People worth meeting', 'Members who chose to be discoverable on OLOra. Open a profile to connect or ask for an introduction.', dis) +
      '<div class="actions"><button type="button" class="sec" data-do="discoverMore"' + (dd.busy || dd.done ? ' disabled' : '') + '>' + (dd.done ? 'That is everyone for now' : dd.busy ? 'Loading…' : 'Show more people') + '</button> <button type="button" class="link" data-do="tab" data-k="search">Find more people</button></div></section>';
  };

  var TYPE_LABEL = { acquaintance: 'Acquaintances', colleague: 'Colleagues', classmate: 'Classmates', family: 'Family', community_member: 'Community members' };
  /** Connections: counts from the person's own confirmed relationships. Nothing here is a score; it is collapsed until opened. */
  O.networkInsights = function () {
    var n = O.res('netIns', '/v1/insights/network', 'network'); if (!n) return '';
    var max = Math.max.apply(null, [1].concat(n.byMonth.map(function (m) { return m.count; })));
    return '<details class="card fold" id="netInsights"><summary>Network insights</summary>' +
      '<ul class="stats"><li><strong>' + n.total + '</strong> <span class="meta">confirmed</span></li><li><strong>' + n.last30 + '</strong> <span class="meta">last 30 days</span></li><li><strong>' + n.last90 + '</strong> <span class="meta">last 90 days</span></li><li><strong>' + n.introReady + '</strong> <span class="meta">can introduce</span></li></ul>' +
      (n.byMonth.length ? '<h3 class="sect">New connections by month</h3><ul class="bars">' + n.byMonth.map(function (m) { return '<li><span class="meta">' + esc(m.month) + '</span><meter min="0" max="' + max + '" value="' + m.count + '" aria-label="' + esc(m.month) + ': ' + m.count + '"></meter><span>' + m.count + '</span></li>'; }).join('') + '</ul>' : '') +
      (n.byType.length ? '<h3 class="sect">How you know them</h3><ul class="plain">' + n.byType.map(function (t) { return '<li>' + esc(TYPE_LABEL[t.type] || t.type) + ' · ' + t.count + '</li>'; }).join('') + '</ul>' : '') +
      (n.communities.length ? '<h3 class="sect">Shared communities</h3><ul class="plain">' + n.communities.map(function (c) { return '<li>' + esc(c.name) + ' · ' + c.connections + '</li>'; }).join('') + '</ul><p class="meta">Counts only people who chose to show their membership.</p>' : '') + '</details>';
  };
  /** Explore: people one and two steps beyond the member's own connections. Opened on request; a list, so it works with any screen reader. */
  var ex = { open: false, list: null, via: null, trail: [], err: '', total: 0, more: false, cursor: null, req: 0, retry: null };
  /** One page of the current list. `append` continues after ex.cursor (the server's position marker); otherwise the list starts again. A late answer to an older request is ignored. */
  function exLoad(via, append) {
    var mine = ++ex.req, cursor = append ? ex.cursor : null;
    ex.err = ''; ex.retry = function () { return exLoad(via, append); };
    return O.run(function () {
      return call('GET', '/v1/network/explore?limit=20' + (via ? '&via=' + encodeURIComponent(via) : '') + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')).then(function (j) {
        if (mine !== ex.req) return;
        var r = j.explore, have = {}, base = append && ex.list ? ex.list : [];
        base.forEach(function (p) { have[p.username] = true; });
        ex.via = r.via; ex.total = r.total; ex.more = Boolean(r.hasMore && r.nextCursor); ex.cursor = r.nextCursor || null;
        ex.list = base.concat(r.people.filter(function (p) { return !have[p.username]; })); // a person is never listed twice
      }, function (e) {
        if (mine !== ex.req) return;
        ex.err = e && e.code === 'NOT_FOUND' ? 'This person is no longer in your reach.' : 'Could not load this. Try again.';
        if (e && e.code === 'NOT_FOUND') { ex.retry = null; ex.more = false; }
        if (!append) ex.list = ex.list || []; // an earlier page stays on screen when a later one fails
      });
    }, 'explore').then(function () { O.render(); });
  }
  function exSnap() { return { via: ex.via, list: ex.list, total: ex.total, more: ex.more, cursor: ex.cursor }; }
  O.DO.exploreOpen = function () { ex.open = true; ex.trail = []; ex.list = null; ex.cursor = null; exLoad(null, false); O.render(); };
  O.DO.exploreClose = function () { ex.open = false; ex.req++; O.render(); };
  O.DO.exploreInto = function (el) { var u = el.getAttribute('data-id'); ex.trail.push(exSnap()); ex.list = null; ex.cursor = null; ex.more = false; exLoad(u, false); O.render(); };
  O.DO.exploreBack = function () { var prev = ex.trail.pop(); if (!prev) return; ex.req++; ex.err = ''; ex.retry = null; ex.via = prev.via; ex.list = prev.list; ex.total = prev.total; ex.more = prev.more; ex.cursor = prev.cursor; O.render(); }; // the earlier list comes back as it was, with its pages
  O.DO.exploreMore = function () { if (ex.more && !(busy && busy('explore'))) exLoad(ex.via ? ex.via.username : null, true); };
  O.DO.exploreRetry = function () { if (ex.retry) ex.retry(); };
  O.exploreNetwork = function () {
    if (!ex.open) return '<section class="card"><h2>Explore your network</h2><p class="sub">See who your connections know. You can only reach people through someone who accepts introductions.</p><button type="button" class="sec" data-do="exploreOpen">Explore</button></section>';
    var isBusy = busy('explore');
    var head = ex.via ? 'Connections of ' + esc(ex.via.displayName) : 'People your connections know';
    var rows = (ex.list || []).map(function (p) {
      var tag = (p.degree === 2 ? '2nd degree' : '3rd degree') + (p.through.length ? ' · through ' + p.through.join(', ') : '') + (p.mutuals > 1 ? ' · ' + p.mutuals + ' shared connections' : '');
      return O.personCard({ person: p, line: p.headline || '', tags: [tag], action: '<button type="button" class="sec pc-go" data-do="openProfile" data-id="' + esc(p.username) + '">View profile</button>' + (p.degree === 2 ? ' <button type="button" class="link" data-do="exploreInto" data-id="' + esc(p.username) + '">Who they know</button>' : '') });
    }).join('');
    var body = ex.list === null ? '<p class="meta" role="status">Loading…</p>' : rows + (ex.list.length || ex.err ? '' : '<p class="empty">Nobody more to show here.</p>') +
      (ex.err ? '<p class="empty" role="alert">' + esc(ex.err) + (ex.retry ? ' <button type="button" class="link" data-do="exploreRetry">Try again</button>' : '') + '</p>' : '');
    return '<section class="card" aria-labelledby="exTitle"><h2 id="exTitle" tabindex="-1">' + head + '</h2>' + body +
      (ex.more && !ex.err ? '<button type="button" class="sec" data-do="exploreMore"' + (isBusy ? ' disabled' : '') + '>' + (isBusy ? 'Loading…' : 'Show more') + '</button>' : '') +
      '<p class="acts">' + (ex.via ? '<button type="button" class="link" data-do="exploreBack">Back</button> ' : '') + '<button type="button" class="link" data-do="exploreClose">Close</button></p></section>';
  };
  /** Home: what actually happened in the last seven days, in a few lines, only when something did. Anything waiting for an answer is shown above, not here. */
  O.recentActivity = function () {
    var w = O.res('week', '/v1/insights/week', 'week'); if (!w) return '';
    var lines = [];
    if (w.newConnections > 0) lines.push([w.newConnections + (w.newConnections === 1 ? ' new confirmed connection' : ' new confirmed connections'), 'connections']);
    if (w.introductionsCompleted > 0) lines.push([w.introductionsCompleted + (w.introductionsCompleted === 1 ? ' introduction accepted' : ' introductions accepted'), 'introductions']);
    if (w.invitationsAccepted > 0) lines.push([w.invitationsAccepted + (w.invitationsAccepted === 1 ? ' invitation accepted' : ' invitations accepted'), 'connections']);
    if (w.communitiesJoined > 0) lines.push([w.communitiesJoined + (w.communitiesJoined === 1 ? ' community joined' : ' communities joined'), 'connections']);
    if (!lines.length) return '';
    return '<section class="card home-sec" aria-labelledby="hkTitle"><h2 id="hkTitle">Recent activity</h2><ul class="plain brief">' + lines.slice(0, 3).map(function (x) {
      return '<li><span>' + esc(x[0]) + ' <span class="meta">this week</span></span><button type="button" class="link" data-do="tab" data-k="' + x[1] + '">Open</button></li>';
    }).join('') + '</ul></section>';
  };
  // The standalone Relationship Journal screen (O.views.journal) and its Home card are retired: the Connections timeline and the Introduction inbox already hold the same history.
  // GET /v1/journal and the server code stay in place.
  /** "More ways to connect": one secondary destination for everything that is not a plain search. Nothing here asks for location or contacts until a button inside it is pressed. */
  var MORE = [['Needs-based search', 'Describe who you want to meet. Matches only what people chose to publish.', 'moreNeeds'], ['Communities', 'Join a community or see the ones you are in.', 'communities'], ['Nearby and contacts', 'Opt in to be found nearby, or check your contacts. Nothing is read until you choose.', 'finding'], ['Invitations', 'Invite someone you know with a private link.', 'invites']];
  O.views.more = function () {
    return O.subHeader('', 'More ways to connect', 'Search by name is usually quickest. These are for when you do not have a name.') +
      '<div class="card list">' + MORE.map(function (m) { return '<button type="button" class="rowlink stack" data-do="go" data-to="' + m[2] + '"><span><strong>' + esc(m[0]) + '</strong><small>' + esc(m[1]) + '</small></span></button>'; }).join('') + '</div>';
  };
  O.views.moreNeeds = function () { return O.subHeader('', 'Needs-based search', 'Describe who you want to meet.') + needCard(); };
  // Private feedback: the other person is never told. Every choice is reversible (Reset) and expires on its own. One quiet menu per card.
  var FB = [['relevant', 'This is relevant'], ['not_relevant', 'Not relevant'], ['know_them', 'I already know them'], ['not_interested', 'Not interested'], ['hide', 'Hide this']];
  function fbMenu(p) {
    var k = p.reasons && p.reasons[0] && p.reasons[0].kind;
    return '<details class="pc-fb"><summary aria-label="More options for ' + esc(p.displayName) + '"><span aria-hidden="true">⋯</span></summary><div class="pc-menu" role="group" aria-label="Options for this person"><button type="button" class="link" data-do="openProfile" data-id="' + esc(p.username) + '">See mutual connections</button><button type="button" class="link" data-do="openProfile" data-id="' + esc(p.username) + '">Ask for an introduction</button><button type="button" class="link" data-do="blockPerson" data-id="' + esc(p.username) + '" data-name="' + esc(p.displayName) + '">Block</button><p class="meta">Private feedback. They are never told.</p><div role="group" aria-label="Private feedback about this suggestion">' +
      FB.map(function (f) { return '<button type="button" class="link" data-do="feedback" data-k="' + f[0] + '" data-id="' + esc(p.username) + '">' + f[1] + '</button>'; }).join('') +
      (k ? '<button type="button" class="link" data-do="feedback" data-k="fewer" data-r="' + esc(k) + '" data-id="' + esc(p.username) + '">Show fewer like this</button>' : '') +
      '<button type="button" class="link" data-do="feedbackReset">Reset my suggestions</button></div></div></details>';
  }
  O.DO.blockPerson = function (el) {
    var u = el.getAttribute('data-id'), n = el.getAttribute('data-name');
    O.sure('Block ' + n + '? They will no longer appear for you or see you, and they are not told. You can unblock them under Profile > Blocked people.', 'Block', function () {
      if (Array.isArray(dd.worth)) dd.worth = dd.worth.filter(function (p) { return p.username !== u; }); O.warmSet('people', dd.worth);
      O.render();
      call('POST', '/v1/discover/block', { username: u }).then(function () { O.toast('Blocked', true); O.stale && O.stale('blocks'); }, function () { dd.at = 0; O.toast('Could not block just now', false); O.render(); });
    });
  };
  O.DO.feedback = function (el) {
    var u = el.getAttribute('data-id'), k = el.getAttribute('data-k'), r = el.getAttribute('data-r'), body = { username: u, kind: k };
    if (k === 'fewer') body.reasonKind = r;
    if (k !== 'relevant' && k !== 'fewer' && Array.isArray(dd.worth)) dd.worth = dd.worth.filter(function (p) { return p.username !== u; }); O.warmSet('people', dd.worth);
    O.render();
    call('POST', '/v1/discover/feedback', body).then(function () { O.toast('Noted. It stays private.', true); }, function () { dd.at = 0; });
  };
  O.DO.feedbackReset = function () { call('DELETE', '/v1/discover/feedback').then(function () { dd.worth = undefined; O.warmSet('people', []); O.render(); }, function () { dd.at = 0; }); };
  O.DO.dismissPerson = function (el) {
    var u = el.getAttribute('data-id'); if (Array.isArray(dd.worth)) dd.worth = dd.worth.filter(function (p) { return p.username !== u; }); O.warmSet('people', dd.worth); O.render(); // gone at once; the server remembers it for 90 days
    call('POST', '/v1/discover/dismiss', { username: u }).catch(function () { dd.at = 0; });
  };
  O.DO.worthRetry = function () { dd.worth = undefined; O.render(); };
  O.FORMS.needForm = function () {
    dd.err = '';
    O.run(function () {
      return call('POST', '/v1/discover/people', { need: val('nd') || undefined, q: val('nq').trim() || undefined }).then(function (j) { dd.found = j.result; }, function (e) { dd.found = null; dd.err = 'Could not search right now.'; throw e; });
    }, 'need');
  };

  // ---- the optional profile: skills, interests, what you can help with, who you want to meet. Each part has its own visibility switch.
  function list(v) { return String(v || '').split(/[,\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  /** Skills and interests live inside Edit profile as an optional section. Every part is hidden from other people until its own switch is turned on. */
  O.discoveryBlock = function () {
    return '<h2 class="sect">Skills and interests (optional)</h2><p class="meta">What you say about yourself. Olora has not checked any of it, and it is shown as self-declared.</p>' +
      O.loaded('Your details', [['mydisc', '/v1/profile/discovery', 'discovery']], function (d) {
        function part(id, label, hint, field, on, key, multi) {
          return '<div class="card inner"><label for="' + id + '">' + label + '</label>' + (multi ? '<input id="' + id + '" maxlength="500" value="' + esc(field.join(', ')) + '" placeholder="' + esc(hint) + '">' : '<textarea id="' + id + '" rows="2" maxlength="300" placeholder="' + esc(hint) + '">' + esc(field || '') + '</textarea>') +
            '<label class="switch"><input type="checkbox" id="' + key + '"' + (on ? ' checked' : '') + '> <span><strong>Show this to people looking for someone</strong><br><span class="meta">Shown as self-declared. Off means nobody can find you with it.</span></span></label></div>';
        }
        return '<form data-form="discForm" id="discForm">' + part('ds', 'Skills (up to 10, separated by commas)', 'For example: biotechnology, grant writing', d.skills, d.showSkills, 'dsS', true) +
          part('di', 'Areas of interest (up to 10)', 'For example: startups, education', d.interests, d.showInterests, 'diS', true) +
          '<div class="card inner"><label for="dgi">Industry</label><input id="dgi" maxlength="80" value="' + esc(d.industry || '') + '"><label for="dge">Education</label><input id="dge" maxlength="200" value="' + esc(d.education || '') + '"><label for="dgx">Experience</label><input id="dgx" maxlength="300" value="' + esc(d.experience || '') + '">' +
            '<label class="switch"><input type="checkbox" id="dgS"' + (d.showBackground ? ' checked' : '') + '> <span><strong>Show this to people looking for someone</strong><br><span class="meta">Shown as self-declared. Not checked by Olora.</span></span></label></div>' +
          part('dh', 'What I can help others with', 'A sentence or two', d.canHelp, d.showCanHelp, 'dhS', false) + part('dw', 'The kind of people I would like to meet', 'A sentence or two', d.wantsToMeet, d.showWants, 'dwS', false) +
          '<button type="submit"' + (busy('disc') ? ' disabled' : '') + '>' + O.spin(busy('disc'), 'Save skills and interests') + '</button><p class="meta">Skills and job titles you list are never shown as verified.</p></form>';
      });
  };
  O.views.discoveryInfo = function () { return O.subHeader('', 'Skills and interests', 'All optional. Each part is hidden until you choose to show it.') + O.discoveryBlock(); };
  O.FORMS.discForm = function () {
    var on = function (id) { var e = document.getElementById(id); return !!(e && e.checked); };
    O.run(function () {
      return call('PUT', '/v1/profile/discovery', { skills: list(val('ds')).slice(0, 10), interests: list(val('di')).slice(0, 10), canHelp: val('dh').trim() || null, wantsToMeet: val('dw').trim() || null, showSkills: on('dsS'), showInterests: on('diS'), industry: val('dgi').trim() || null, education: val('dge').trim() || null, experience: val('dgx').trim() || null, showBackground: on('dgS'), showCanHelp: on('dhS'), showWants: on('dwS') })
        .then(function () { O.stale('mydisc'); dd.worth = undefined; dd.found = null; O.toast('Saved', true); });
    }, 'disc');
  };
}(window.Olora));
