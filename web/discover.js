// Slice 5.5: people worth knowing (with the reason for each), finding someone by what you need, the weekly summary, and the optional skills-and-interests profile.
// Everything shown comes from real data. Skills, interests and help offers are self-declared and are labelled that way. There is no AI matching here.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, busy = O.isBusy, val = O.val;
  var NEEDS = [['', 'Anyone'], ['career', 'Career'], ['education', 'Education'], ['business', 'Business'], ['projects', 'Projects'], ['expertise', 'Professional expertise'], ['mentorship', 'Mentorship'], ['collaboration', 'Collaboration'], ['skills', 'A specific skill'], ['networking', 'General networking']];
  var dd = { worth: undefined, found: null, err: '' };
  O.resetHooks.push(function () { dd = { worth: undefined, found: null, err: '' }; });

  function row(p) {
    return '<div class="route result"><div class="who">' + O.avatar(p) + '<div><strong>' + esc(p.displayName) + '</strong> ' + O.handleOf(p) + (p.headline ? '<p class="meta">' + esc(p.headline) + '</p>' : '') +
      p.reasons.map(function (r) { return '<p class="meta why">' + esc(r.text) + (r.selfDeclared ? ' <span class="pill mute">self-declared</span>' : '') + '</p>'; }).join('') + '</div></div>' +
      '<div class="rowacts"><button type="button" class="sec" data-do="openProfile" data-id="' + esc(p.username) + '">View</button>' + (p.suggestion ? fbMenu(p) : '') + '</div></div>';
  }
  function load() {
    if (dd.worth !== undefined && Date.now() - dd.at < 20000) return; var first = dd.worth === undefined; if (first) dd.worth = 'loading'; dd.at = Date.now(); // refreshed when it is older than 20 seconds, so new connections show up
    call('POST', '/v1/discover/people', {}).then(function (j) { var same = JSON.stringify(dd.worth) === JSON.stringify(j.result.people); dd.worth = j.result.people; dd.at = Date.now(); if (!same) O.render(); }, function () { dd.at = 0; if (first) { dd.worth = 'err'; O.render(); } }); // a failed refresh keeps what was shown; a failed first load says so instead of claiming there are none
  }
  /** A portrait card for a suggested person, laid out in a horizontal strip. Photo is their own profile photo (or an initial); the line under the name is the real reason they appear. */
  function pcard(p) {
    var u = O.avatarUrl ? O.avatarUrl(p && p.avatarUrl) : null;
    var pic = u ? '<img class="pc-img" src="' + esc(u) + '" alt="" referrerpolicy="no-referrer" loading="lazy">' : '<span class="pc-img ph" aria-hidden="true">' + esc(String(p.displayName || '?').trim().charAt(0).toUpperCase() || '?') + '</span>';
    var why = p.reasons.slice(0, 2).map(function (r) { return '<span class="pc-why">' + esc(r.text) + (r.selfDeclared ? ' <span class="pill mute">self-declared</span>' : '') + '</span>'; }).join('');
    return '<article class="route result pcard" aria-label="' + esc(p.displayName) + '"><h3 class="pc-name">' + esc(p.displayName) + '</h3>' + why + '<div class="pc-photo">' + pic + '</div>' +
      '<div class="pc-foot"><span class="pc-handle">' + (p.username ? '@' + esc(p.username) : '') + '</span><button type="button" class="pc-go" data-do="openProfile" data-id="' + esc(p.username) + '">View</button></div>' + (p.suggestion ? fbMenu(p) : '') + '</article>';
  }
  function strip(list, label) { return '<div class="pstrip" role="group" aria-label="' + esc(label) + '" tabindex="0">' + list.map(function (p) { p.suggestion = true; return pcard(p); }).join('') + '</div>'; }
  function worthCard() {
    load();
    var w = dd.worth === 'err' ? [] : dd.worth;
    return '<section class="card"><h2>People worth knowing</h2><p class="sub">Each suggestion says why it appears. Nothing here connects you to anyone.</p>' +
      (w === 'loading' ? '<p class="meta" role="status">Looking…</p>' : w && w.length ? strip(w, 'People worth knowing') :
        '<p class="empty">No suggestions yet.</p><p class="meta">Based on your connections, communities and shared interests.</p><div class="actions"><button type="button" class="sec" data-do="go" data-to="invites">Invite someone I know</button><button type="button" class="sec" data-do="go" data-to="communities">Explore communities</button></div>') + '</section>';
  }
  function needCard() {
    var f = dd.found;
    return '<form class="card" id="needForm"><h2>What do you need?</h2><p class="sub">Describe who you want to meet. Matched against what people chose to publish.</p>' +
      '<label for="nd">I am looking for help with</label><select id="nd">' + NEEDS.map(function (n) { return '<option value="' + n[0] + '">' + esc(n[1]) + '</option>'; }).join('') + '</select>' +
      '<label for="nq">Who would you like to meet?</label><textarea id="nq" rows="2" maxlength="200" placeholder="For example: someone experienced in biotechnology startups"></textarea>' +
      '<button type="submit"' + (busy('need') ? ' disabled' : '') + '>' + O.spin(busy('need'), 'Show people') + '</button>' +
      (dd.err ? '<p class="empty" role="alert">' + esc(dd.err) + '</p>' : '') +
      (f ? (f.people.length ? '<div class="routes" aria-live="polite">' + f.people.map(row).join('') + '</div><p class="meta">Matched on: ' + esc(f.terms.join(', ')) + '</p>' : '<p class="empty" role="status">Nobody who chose to publish matching details was found. Try other words, or invite someone who may know the right person.</p>') : '') + '</form>';
  }
  function weekCard() {
    return O.loaded('Your week', [['week', '/v1/insights/week', 'week']], function (w) {
      var items = [[w.introductionsWaiting, 'waiting for your answer'], [w.introductionsCompleted, 'introductions completed'], [w.newConnections, 'new confirmed connections'], [w.invitationsAccepted, 'invitations accepted'], [w.communitiesJoined, 'communities joined']];
      return '<section class="card"><h2>Your week</h2><p class="sub">The last seven days, counted from what actually happened.</p><ul class="plain stats">' + items.map(function (x) { return '<li><strong>' + x[0] + '</strong> ' + esc(x[1]) + '</li>'; }).join('') + '</ul></section>';
    });
  }
  /** Home: the same real suggestions, as a short preview (three people at most) with a way to the full Discover. */
  O.homeWorth = function () {
    load();
    var w = dd.worth, more = '<div class="actions"><button type="button" class="sec" data-do="tab" data-k="search">Explore more in Connections</button></div>';
    var head = '<section class="card home-sec" aria-labelledby="hwTitle"><h2 id="hwTitle">People worth knowing</h2>';
    if (w === 'err') return head + '<p class="empty" role="alert">Could not load suggestions. Check your connection.</p><div class="actions"><button type="button" class="sec" data-do="worthRetry">Try again</button></div></section>';
    if (w === 'loading' || w === undefined) return head + '<p class="meta" role="status">Looking…</p></section>';
    if (!w || !w.length) return head + '<p class="empty">No suggestions yet.</p><p class="meta">They come from your connections, communities and shared interests.</p>' + more + '</section>';
    return head + '<p class="sub">Each one says why it appears. Nothing here connects you to anyone.</p>' + strip(w.slice(0, 8), 'People worth knowing') + more + '</section>';
  };
  /** Home: this week in a few lines. Only things that happened are listed. */
  O.homeWeek = function () {
    return O.loaded('Your week', [['week', '/v1/insights/week', 'week']], function (w) {
      var lines = [];
      if (w.introductionsWaiting > 0) lines.push([w.introductionsWaiting + (w.introductionsWaiting === 1 ? ' introduction is' : ' introductions are') + ' waiting for your answer.', 'introductions', 'Answer now']);
      if (w.newConnections > 0) lines.push([w.newConnections + ' new confirmed connection' + (w.newConnections === 1 ? '' : 's') + '.', 'connections', 'See them']);
      if (w.introductionsCompleted > 0) lines.push([w.introductionsCompleted + (w.introductionsCompleted === 1 ? ' introduction was' : ' introductions were') + ' accepted.', 'introductions', 'View']);
      if (w.invitationsAccepted > 0) lines.push([w.invitationsAccepted + (w.invitationsAccepted === 1 ? ' invitation was' : ' invitations were') + ' accepted.', 'connections', 'View']);
      if (w.communitiesJoined > 0) lines.push([w.communitiesJoined + (w.communitiesJoined === 1 ? ' community' : ' communities') + ' joined.', 'search', 'Explore']);
      return '<section class="card home-sec" aria-labelledby="hkTitle"><h2 id="hkTitle">Your week</h2><p class="sub">The last seven days, from what actually happened.</p>' + (lines.length ? '<ul class="plain brief">' + lines.map(function (x) { return '<li><span>' + esc(x[0]) + '</span> <button type="button" class="link" data-do="tab" data-k="' + x[1] + '">' + esc(x[2]) + '</button></li>'; }).join('') + '</ul>' : '<p class="empty">A quiet week. Nothing needs you.</p>') + '</section>';
    });
  };
  // ---- Relationship Journal: a private, chronological list of things that actually happened, read from the records themselves.
  var JTEXT = { first_connection: ['Your first confirmed connection', 'tab:connections'], connection_confirmed: ['Connection confirmed', 'tab:connections'], introduction_requested: ['You asked for an introduction', 'tab:introductions'],
    introduction_completed: ['Introduction accepted', 'tab:introductions'], community_joined: ['You joined a community', 'go:communities'] };
  O.views.journal = function () {
    return O.subHeader('', 'Relationship Journal', 'A private record of how your network has developed. Only you see it, and it lists only things that happened.') +
      O.loaded('Your journal', [['journal', '/v1/journal', 'journal']], function (j) {
        if (!j.events.length) return '<div class="card empty-state"><h2>Your story starts with your first connection.</h2><p class="sub">Nothing is written here until something actually happens.</p><div class="actions"><button type="button" data-do="tab" data-k="search">Find someone</button></div></div>';
        return '<ol class="journal">' + j.events.map(function (e) {
          var t = JTEXT[e.kind] || ['Update', 'tab:connections'], k = t[1].split(':'), act = k[0] === 'tab' ? 'data-do="tab" data-k="' + k[1] + '"' : 'data-do="go" data-to="' + k[1] + '"';
          return '<li><time datetime="' + esc(e.at) + '">' + esc(O.when(e.at)) + '</time><button type="button" class="rowlink" ' + act + '><strong>' + esc(t[0]) + '</strong>' + (e.name ? ' <span class="meta">' + esc(e.name) + '</span>' : '') + '</button></li>';
        }).join('') + '</ol>' + (j.next ? '<p class="meta">Showing the most recent 30.</p>' : '');
      });
  };
  O.journalEntry = function () { return '<section class="card home-sec"><h2>Relationship Journal</h2><p class="sub">Your private history: connections, introductions and communities, as they happened.</p><div class="actions"><button type="button" class="sec" data-do="openJournal">Open your journal</button></div></section>'; };
  function quick(label, to) { return '<button type="button" class="sec" data-do="go" data-to="' + to + '">' + esc(label) + '</button>'; }
  /** The other ways to find someone, folded away so the search stays the one thing on the screen. Nothing inside loads until it is opened. */
  O.addHub('search', function () { return O.devAskCard ? O.devAskCard() : ''; });
  O.addHub('search', function () {
    if (state.results || state.found || state.compose) return '';
    var open = !!state.moreOpen;
    return '<details class="fold" id="moreFold"' + (open ? ' open' : '') + '><summary>More ways to find people</summary>' + (!open ? '' :
      '<div class="quick" role="group" aria-label="Other ways to start">' + quick('Invite someone I know', 'invites') + quick('Explore communities', 'communities') + quick('People near me or in my contacts', 'finding') + '</div>' +
      needCard()) + '</details>';
  });
  // Private feedback menu: the other person is never told. Every choice is reversible (Reset) and expires on its own.
  var FB = [['relevant', 'Relevant'], ['not_relevant', 'Not relevant'], ['know_them', 'I already know them'], ['not_interested', 'Not interested'], ['hide', 'Hide this']];
  function fbMenu(p) {
    var k = p.reasons && p.reasons[0] && p.reasons[0].kind;
    return '<details class="fold"><summary>Feedback</summary><div class="quick" role="group" aria-label="Private feedback about this suggestion">' +
      FB.map(function (f) { return '<button type="button" class="link" data-do="feedback" data-k="' + f[0] + '" data-id="' + esc(p.username) + '">' + f[1] + '</button>'; }).join('') +
      (k ? '<button type="button" class="link" data-do="feedback" data-k="fewer" data-r="' + esc(k) + '" data-id="' + esc(p.username) + '">Show fewer like this</button>' : '') +
      '<button type="button" class="link" data-do="feedbackReset">Reset my suggestions</button></div><p class="meta">Private. They are never told.</p></details>';
  }
  O.DO.feedback = function (el) {
    var u = el.getAttribute('data-id'), k = el.getAttribute('data-k'), r = el.getAttribute('data-r'), body = { username: u, kind: k };
    if (k === 'fewer') body.reasonKind = r;
    if (k !== 'relevant' && k !== 'fewer' && Array.isArray(dd.worth)) dd.worth = dd.worth.filter(function (p) { return p.username !== u; });
    O.render();
    call('POST', '/v1/discover/feedback', body).catch(function () { dd.at = 0; });
  };
  O.DO.feedbackReset = function () { call('DELETE', '/v1/discover/feedback').then(function () { dd.worth = undefined; O.render(); }, function () { dd.at = 0; }); };
  O.DO.dismissPerson = function (el) {
    var u = el.getAttribute('data-id'); if (Array.isArray(dd.worth)) dd.worth = dd.worth.filter(function (p) { return p.username !== u; }); O.render(); // gone at once; the server remembers it for 90 days
    call('POST', '/v1/discover/dismiss', { username: u }).catch(function () { dd.at = 0; });
  };
  O.DO.openJournal = function () { O.stale('journal'); O.go('journal'); };
  O.DO.worthRetry = function () { dd.worth = undefined; O.render(); };
  O.FORMS.needForm = function () {
    dd.err = '';
    O.run(function () {
      return call('POST', '/v1/discover/people', { need: val('nd') || undefined, q: val('nq').trim() || undefined }).then(function (j) { dd.found = j.result; }, function (e) { dd.found = null; dd.err = 'Could not search right now.'; throw e; });
    }, 'need');
  };

  // ---- the optional profile: skills, interests, what you can help with, who you want to meet. Each part has its own visibility switch.
  function list(v) { return String(v || '').split(/[,\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  O.views.discoveryInfo = function () {
    return O.subHeader('', 'Skills & interests', 'All optional. This is what you say about yourself: Olora has not checked any of it. Each part is hidden until you choose to show it.') +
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
          '<button type="submit"' + (busy('disc') ? ' disabled' : '') + '>' + O.spin(busy('disc'), 'Save') + '</button><p class="meta">Skills and job titles you list are never shown as verified.</p></form>';
      });
  };
  O.FORMS.discForm = function () {
    var on = function (id) { var e = document.getElementById(id); return !!(e && e.checked); };
    O.run(function () {
      return call('PUT', '/v1/profile/discovery', { skills: list(val('ds')).slice(0, 10), interests: list(val('di')).slice(0, 10), canHelp: val('dh').trim() || null, wantsToMeet: val('dw').trim() || null, showSkills: on('dsS'), showInterests: on('diS'), industry: val('dgi').trim() || null, education: val('dge').trim() || null, experience: val('dgx').trim() || null, showBackground: on('dgS'), showCanHelp: on('dhS'), showWants: on('dwS') })
        .then(function () { O.stale('mydisc'); dd.worth = undefined; dd.found = null; O.toast('Saved', true); });
    }, 'disc');
  };
}(window.Olora));
