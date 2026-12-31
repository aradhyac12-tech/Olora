// Private conversations and activity plans. The server decides who may talk and what each button may do; this file only shows it.
// Messages are never written to browser storage: what is on screen lives in memory and is asked for again next time.
(function (O) {
  'use strict';
  var call = O.call, esc = O.esc, state = O.state;
  var ACT = { coffee: 'Coffee', study: 'Study together', walk: 'Walk', call: 'Quick online call', discussion: 'Professional discussion', custom: 'Something else' };
  var REASONS = { harassment: 'Harassment', spam: 'Spam', unsafe: 'Feels unsafe', impersonation: 'Pretending to be someone else', other: 'Something else' };
  var box, list, listErr, listAt, threads, pending, sel, hidden, older, busyList, busyThread, stick, seenDraft;
  function reset() { if (box) box(); box = null; list = null; listErr = ''; listAt = 0; threads = {}; pending = {}; sel = null; hidden = {}; older = {}; busyList = false; busyThread = false; stick = false; seenDraft = {}; }
  reset(); O.resetHooks.push(reset);

  function why(e) {
    var c = e && e.code;
    if (c === 'NOT_ELIGIBLE') return 'You can’t send messages in this conversation.';
    if (c === 'COOLDOWN') return 'Give them a chance to reply before sending more.';
    if (c === 'RATE_LIMITED') return 'That was a lot at once. Wait a minute, then try again.';
    if (c === 'INVALID_STATE') return 'This plan changed. Check it and answer again.';
    if (c === 'EXPIRED') return 'This suggestion expired.';
    if (c === 'QUOTA_EXCEEDED') return 'There are already several open suggestions here. Answer or cancel one first.';
    if (c === 'INVALID_INPUT') return 'Check the fields. A time must be in the future.';
    return O.explain(e);
  }
  function zone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } }
  function at(isoText, tz) {
    var o = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
    try { if (tz) o.timeZone = tz; return new Date(isoText).toLocaleString(undefined, o); } catch (e) { return new Date(isoText).toLocaleString(); }
  }
  function clock(isoText) {
    var d = new Date(isoText), today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  function current() { return state.sub && state.sub.name === 'chat' ? state.sub.arg : null; }
  function signedIn() { return state.owner !== null && state.owner !== undefined; }

  // ------------------------------------------------------------------ data
  function loadList() {
    if (busyList || !signedIn()) return; busyList = true; var owner = state.owner;
    call('GET', '/v1/conversations').then(function (j) {
      busyList = false; if (state.owner !== owner) return;
      var changed = listErr !== '' || JSON.stringify(j) !== JSON.stringify(list); list = j; listErr = ''; listAt = Date.now(); if (changed) O.render();
    }, function (e) { busyList = false; if (state.owner !== owner) return; listAt = Date.now(); var msg = why(e); if (!list && msg !== listErr) { listErr = msg; O.render(); } });
  }
  function atBottom() { return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80; }
  function toBottom() { window.requestAnimationFrame(function () { window.scrollTo(0, document.documentElement.scrollHeight); }); }
  function merge(t, j, mode) {
    var known = {}, all = mode === 'older' ? j.messages.concat(t ? t.messages : []) : (t ? t.messages : []).concat(j.messages);
    var messages = all.filter(function (m) { if (known[m.id]) return false; known[m.id] = 1; return true; });
    return { conversation: j.conversation, proposals: j.proposals, starters: messages.length ? [] : t && mode ? t.starters : j.starters, messages: messages, hasMore: mode === 'newer' && t ? t.hasMore : j.hasMore, readUpTo: j.readUpTo };
  }
  function loadThread(id, mode) {
    if (busyThread || !signedIn()) return; busyThread = true; var owner = state.owner, t = threads[id], q = '';
    if (mode === 'newer' && t && t.conversation) q = '?after=' + (t.messages.length ? t.messages[t.messages.length - 1].id : '0');
    else if (mode === 'older' && t && t.messages.length) q = '?before=' + t.messages[0].id;
    else mode = '';
    call('GET', '/v1/conversations/' + encodeURIComponent(id) + q).then(function (j) {
      busyThread = false; if (state.owner !== owner) return;
      var first = !t || !t.conversation, next = merge(mode ? t : null, j, mode), changed = first || JSON.stringify(next) !== JSON.stringify(t);
      var follow = first || (mode === 'newer' && atBottom() && next.messages.length > t.messages.length);
      threads[id] = next;
      markRead(id);
      if (changed && current() === id) { O.render(); if (follow) toBottom(); }
    }, function (e) {
      busyThread = false; if (state.owner !== owner) return;
      if (e && e.code === 'NOT_FOUND') { threads[id] = { error: 'This conversation is not available.' }; if (current() === id) O.render(); }
      else if (!t) { threads[id] = { error: why(e) }; if (current() === id) O.render(); }
    });
  }
  function markRead(id) {
    var t = threads[id]; if (!t || !t.messages || current() !== id || document.hidden) return;
    var last = null; for (var i = t.messages.length - 1; i >= 0; i--) if (!t.messages[i].mine) { last = t.messages[i].id; break; }
    if (!last || Number(last) <= Number(t.readUpTo || 0)) return;
    t.readUpTo = last;
    call('POST', '/v1/conversations/' + encodeURIComponent(id) + '/read', { upTo: last }).then(function () { loadList(); }, function () { t.readUpTo = '0'; });
  }
  O.chatUnread = function () { return list ? list.unread : 0; };
  // One quiet timer: an open conversation is checked every few seconds, the inbox far less often, nothing while the app is hidden.
  var beat = 0;
  window.setInterval(function () {
    if (document.hidden || !signedIn() || navigator.onLine === false) return;
    beat++;
    var id = current();
    if (id) loadThread(id, threads[id] && threads[id].conversation ? 'newer' : '');
    else if (state.sub && state.sub.name === 'messages') { if (beat % 2 === 0) loadList(); }
    else if (beat % 12 === 0) loadList();
  }, 5000);
  O.afterRender.push(function () {
    document.body.classList.toggle('in-chat', !!current());
    if (signedIn() && !list && !busyList && Date.now() - listAt > 15000) loadList();
  });

  // ------------------------------------------------------------------ screens
  O.inboxRow = function () {
    var n = list ? list.unread : 0, any = list && list.conversations.length;
    if (!any) return '';
    return '<div class="card list chat-entry"><button type="button" class="rowlink" data-do="go" data-to="messages"><span>Conversations' + (n ? ' <span class="count">' + n + ' new</span>' : '') + '</span></button></div>';
  };
  function contextLine(c) { return c.introducedBy ? 'Introduced by ' + c.introducedBy : c.basis === 'connection' ? 'Connected' : c.basis === 'introduction' ? 'Introduced' : 'Closed to new messages'; }
  O.views.messages = function () {
    if (!list) { if (!listErr) loadList(); return O.subHeader('', 'Conversations') + (listErr ? '<div class="card"><p class="empty" role="alert">' + esc(listErr) + '</p><button type="button" class="sec" data-do="chatRetry">Try again</button></div>' : '<p class="meta" role="status">Loading…</p>'); }
    if (Date.now() - listAt > 8000) loadList();
    var rows = list.conversations.map(function (c) {
      var last = c.lastMessage ? (c.lastMessage.mine ? 'You: ' : '') + c.lastMessage.text : contextLine(c);
      return '<button type="button" class="chat-row' + (c.unread ? ' unread' : '') + '" data-do="openChat" data-id="' + esc(c.id) + '">' + O.avatar(c.with) + '<span class="chat-row-main"><strong>' + esc(c.with.displayName) + '</strong><small>' + esc(last) + '</small></span>' +
        '<span class="chat-row-side">' + (c.lastMessage ? '<small>' + esc(clock(c.lastMessage.at)) + '</small>' : '') + (c.unread ? '<span class="pill ok">' + c.unread + '<span class="sr"> unread</span></span>' : c.openPlans ? '<span class="pill">Plan</span>' : c.muted ? '<span class="pill mute">Muted</span>' : '') + '</span></button>';
    }).join('');
    return O.subHeader('', 'Conversations') + (rows ? '<div class="card chat-list">' + rows + '</div>' : '<div class="card"><p class="empty">No conversations yet. Start one from a connection or an accepted introduction.</p></div>');
  };

  function planCard(p, name) {
    var label = p.activity === 'custom' ? p.customLabel : ACT[p.activity] || p.activity;
    var line = p.status === 'accepted' ? (p.met.both ? 'You both said you met.' : 'Confirmed by both of you.')
      : p.status === 'pending' ? (p.waitingForMe ? name + ' suggested this. It is not confirmed until you accept.' : 'Sent to ' + name + '. Not confirmed yet.')
        : p.status === 'declined' ? 'Declined.' : p.status === 'cancelled' ? 'Cancelled.' : 'Expired without an answer.';
    var pill = p.status === 'accepted' ? ['Confirmed', 'ok'] : p.status === 'pending' ? [p.waitingForMe ? 'Your answer' : 'Waiting', ''] : [p.status.charAt(0).toUpperCase() + p.status.slice(1), 'mute'];
    var b = function (act, text, cls) { return '<button type="button" class="small ' + cls + '" data-do="plan" data-act="' + act + '" data-id="' + esc(p.id) + '" data-rev="' + p.revision + '"' + (O.isBusy('plan:' + p.id) ? ' disabled' : '') + '>' + text + '</button>'; };
    var acts = p.can.map(function (a) { return a === 'accept' ? b('accept', 'Accept', '') : a === 'counter' ? b('counter', 'Another time', 'sec') : a === 'decline' ? b('decline', 'Decline', 'sec') : a === 'cancel' ? b('cancel', 'Cancel plan', 'ghost') : a === 'met' ? b('met', 'We met', 'sec') + b('notmet', 'We didn’t', 'ghost') : ''; }).join('');
    var theirs = p.timeZone && p.timeZone !== zone() ? '<p class="meta">' + esc(at(p.startsAt, p.timeZone)) + ' in ' + esc(p.timeZone.replace(/_/g, ' ')) + '</p>' : '';
    return '<div class="plan" data-plan="' + esc(p.id) + '"><div class="row"><strong>' + esc(label) + '</strong><span class="pill ' + pill[1] + '">' + esc(pill[0]) + '</span></div>' +
      '<p>' + esc(at(p.startsAt)) + (p.venue ? ' · ' + esc(p.venue) : '') + '</p>' + theirs + (p.note ? '<p class="meta">“' + esc(p.note) + '”</p>' : '') + '<p class="meta">' + esc(line) + '</p>' +
      (p.status === 'accepted' && p.can.indexOf('cancel') >= 0 ? '<p class="meta">Meeting for the first time? Choose a public place and tell someone you trust where you will be.</p>' : '') + (acts ? '<div class="plan-acts">' + acts + '</div>' : '') + '</div>';
  }
  O.views.chat = function (id) {
    var t = threads[id];
    if (!t) { loadThread(id, ''); return O.subHeader('', 'Conversation') + '<p class="meta" role="status">Loading…</p>'; }
    if (t.error) return O.subHeader('', 'Conversation') + '<div class="card"><p class="empty" role="alert">' + esc(t.error) + '</p><button type="button" class="sec" data-do="chatRetry" data-id="' + esc(id) + '">Try again</button></div>';
    var c = t.conversation, first = c.with.displayName.split(/\s+/)[0];
    var head = '<div class="chat-head"><button type="button" class="ghost back" data-do="back" aria-label="Back">←</button>' + O.avatar(c.with) + '<div class="chat-who"><h1 tabindex="-1" data-heading>' + esc(c.with.displayName) + '</h1><p class="meta">' + esc(contextLine(c)) + (c.muted ? ' · Muted' : '') + '</p></div>' +
      '<button type="button" class="ghost manage" data-do="chatMenu" data-id="' + esc(id) + '" aria-label="Conversation options">⋯</button></div>';
    var live = [], past = [];
    t.proposals.forEach(function (p) { (p.status === 'pending' || (p.status === 'accepted' && p.can.length) ? live : past).push(p); });
    var plans = (live.length ? '<section class="plans" aria-label="Plans">' + live.map(function (p) { return planCard(p, first); }).join('') + '</section>' : '') +
      (past.length ? '<details class="fold" id="past-' + esc(id) + '"><summary>Earlier plans (' + past.length + ')</summary>' + past.map(function (p) { return planCard(p, first); }).join('') + '</details>' : '');
    var msgs = t.messages.map(function (m) {
      var picked = sel === m.id;
      return '<li class="msg-row' + (m.mine ? ' mine' : '') + '">' + (m.mine ? '<p class="bubble">' + esc(m.body) + '</p>' : '<button type="button" class="bubble" data-do="pickMsg" data-id="' + esc(m.id) + '" aria-expanded="' + picked + '">' + esc(m.body) + '</button>') +
        '<small>' + (m.mine ? '' : '<span class="sr">' + esc(first) + ', </span>') + esc(clock(m.at)) + '</small>' + (picked ? '<button type="button" class="link" data-do="reportMsg" data-id="' + esc(id) + '" data-msg="' + esc(m.id) + '">Report this message</button>' : '') + '</li>';
    }).join('') + (pending[id] || []).map(function (m) {
      return '<li class="msg-row mine pending"><p class="bubble">' + esc(m.body) + '</p><small>' + (m.failed ? 'Not sent. ' + esc(m.failed) : 'Sending…') + '</small>' + (m.failed ? '<span><button type="button" class="link" data-do="resend" data-id="' + esc(id) + '" data-msg="' + m.clientId + '">Retry</button> <button type="button" class="link quiet" data-do="unsend" data-id="' + esc(id) + '" data-msg="' + m.clientId + '">Remove</button></span>' : '') + '</li>';
    }).join('');
    var starters = c.canSend && !t.messages.length && !(pending[id] || []).length && t.starters.length && !hidden[id]
      ? '<div class="starters"><p class="meta">A way to begin, if you like. You can change it before sending.</p>' + t.starters.map(function (s, i) { return '<button type="button" class="chip" data-do="starter" data-id="' + esc(id) + '" data-i="' + i + '">' + esc(s.text) + '</button>'; }).join('') + '<button type="button" class="link quiet" data-do="noStarters" data-id="' + esc(id) + '">Dismiss</button></div>' : '';
    var composer = c.canSend ? '<form class="composer" data-form="chatSend" data-id="' + esc(id) + '"><button type="button" class="ghost composer-plan" data-do="suggest" data-id="' + esc(id) + '" aria-label="Suggest an activity">+ Plan</button><label class="sr" for="chat-' + esc(id) + '">Message</label><textarea id="chat-' + esc(id) + '" class="chat-input" rows="1" maxlength="2000" placeholder="Message" enterkeyhint="send"></textarea><button type="submit" class="small">Send</button></form>'
      : '<p class="composer closed meta" role="status">This conversation is closed to new messages.</p>';
    return '<div class="chat">' + head + plans + (t.hasMore ? '<button type="button" class="link" data-do="older" data-id="' + esc(id) + '">Earlier messages</button>' : '') +
      (msgs ? '<ol class="msgs" aria-live="polite">' + msgs + '</ol>' : '<p class="empty chat-empty">No messages yet.</p>') + starters + composer + '</div>';
  };

  // ------------------------------------------------------------------ actions
  function enter(id) { sel = null; delete threads[id]; O.go('chat', id); }
  function open(body, key, then) {
    O.run(function () { return call('POST', '/v1/conversations', body).then(function (j) { var id = j.conversation.id; listAt = 0; enter(id); loadList(); if (then) then(id, j.conversation); }, function (e) { O.toast(why(e)); }); }, key);
  }
  O.DO.openChat = function (el) { enter(el.getAttribute('data-id')); };
  O.DO.msgConn = function (el) { var id = el.getAttribute('data-id'); open({ connectionId: id }, 'chat:' + id); };
  O.DO.msgIntro = function (el) { var id = el.getAttribute('data-id'); open({ introductionId: id }, 'chat:' + id); };
  O.DO.planIntro = function (el) { var id = el.getAttribute('data-id'); open({ introductionId: id }, 'chat:' + id, function (cid, c) { if (c.canSend) planSheet(cid, null); }); };
  O.DO.chatRetry = function (el) { var id = el.getAttribute('data-id'); if (id) { delete threads[id]; loadThread(id, ''); } else { listErr = ''; loadList(); } O.render(); };
  O.DO.older = function (el) { loadThread(el.getAttribute('data-id'), 'older'); };
  O.DO.pickMsg = function (el) { var m = el.getAttribute('data-id'); sel = sel === m ? null : m; O.render(); };
  O.DO.noStarters = function (el) { hidden[el.getAttribute('data-id')] = true; O.render(); };
  O.DO.starter = function (el) {
    var id = el.getAttribute('data-id'), s = threads[id] && threads[id].starters[Number(el.getAttribute('data-i'))]; if (!s) return;
    state.draft['chat-' + id] = s.text; hidden[id] = true; O.render(); var x = document.getElementById('chat-' + id); if (x) { x.value = s.text; grow(x); x.focus(); }
  };
  function push(id, item) {
    item.failed = ''; O.render(); toBottom();
    var owner = state.owner;
    call('POST', '/v1/conversations/' + encodeURIComponent(id) + '/messages', { clientId: item.clientId, body: item.body }).then(function (j) {
      if (state.owner !== owner) return;
      pending[id] = (pending[id] || []).filter(function (m) { return m !== item; });
      var t = threads[id]; if (t && t.messages && !t.messages.some(function (m) { return m.id === j.message.id; })) t.messages.push(j.message);
      listAt = 0; if (current() === id) { O.render(); toBottom(); } loadList();
    }, function (e) {
      if (state.owner !== owner) return;
      item.failed = e && (e.code === 'NETWORK' || e.code === 'TIMEOUT') ? 'Check your connection.' : why(e);
      if (current() === id) { O.render(); if (e && e.code === 'NOT_ELIGIBLE') loadThread(id, ''); }
    });
  }
  O.FORMS.chatSend = function (f) {
    var id = f.getAttribute('data-id'), x = f.querySelector('textarea'), text = x.value.trim(); if (!text) return;
    var item = { clientId: O.uuid(), body: text, failed: '' }; (pending[id] = pending[id] || []).push(item);
    x.value = ''; delete state.draft['chat-' + id]; push(id, item); var again = document.getElementById('chat-' + id); if (again) { again.value = ''; again.focus({ preventScroll: true }); }
  };
  function find(id, cid) { return (pending[id] || []).filter(function (m) { return m.clientId === cid; })[0]; }
  O.DO.resend = function (el) { var id = el.getAttribute('data-id'), m = find(id, el.getAttribute('data-msg')); if (m && m.failed) push(id, m); }; // the same clientId: it can only be stored once
  O.DO.unsend = function (el) { var id = el.getAttribute('data-id'), cid = el.getAttribute('data-msg'); pending[id] = (pending[id] || []).filter(function (m) { return m.clientId !== cid; }); O.render(); };
  function grow(x) { x.style.height = 'auto'; x.style.height = Math.min(x.scrollHeight + 2, 132) + 'px'; }
  O.root.addEventListener('input', function (e) { if (e.target && e.target.classList && e.target.classList.contains('chat-input')) grow(e.target); });
  O.root.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !e.target.classList || !e.target.classList.contains('chat-input') || !window.matchMedia('(pointer:fine)').matches) return;
    e.preventDefault(); O.FORMS.chatSend(e.target.form);
  });

  // ------------------------------------------------------------------ sheets
  function sheet(title, html, onSubmit) {
    if (box) box();
    var from = document.activeElement, d = document.createElement('dialog'), busy = false;
    d.className = 'sheet chat-sheet'; d.setAttribute('aria-labelledby', 'bsT');
    function close() { if (box === close) box = null; O.dropSheet(close); if (d.open) d.close(); d.remove(); if (from && from.isConnected) from.focus({ preventScroll: true }); }
    d.innerHTML = '<h2 id="bsT">' + esc(title) + '</h2><form novalidate>' + html + '<p class="fb-err" role="alert"></p></form><button type="button" class="link quiet" data-x="close">Close</button>';
    d.addEventListener('click', function (e) { var b = e.target.closest('[data-x=close]'); if (b) close(); });
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    d.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault(); if (busy || !onSubmit) return;
      var btn = d.querySelector('button[type=submit]'), say = d.querySelector('.fb-err');
      var p = onSubmit(d, function (msg) { say.textContent = msg; }); if (!p) return;
      busy = true; btn.disabled = true; say.textContent = '';
      p.then(close, function (err) { busy = false; btn.disabled = false; say.textContent = why(err); });
    });
    document.body.appendChild(d); d.showModal(); box = close; O.holdSheet(close);
    return { el: d, close: close };
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function localValue(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function planSheet(id, counter) {
    var soon = new Date(Date.now() + 2 * 86400000); soon.setHours(17, 0, 0, 0);
    var clientId = O.uuid(); // one per sheet: pressing twice, or retrying after a lost reply, makes one plan
    var html = (counter ? '' : '<label for="plA">Activity</label><select id="plA">' + Object.keys(ACT).map(function (k) { return '<option value="' + k + '">' + ACT[k] + '</option>'; }).join('') + '</select><div id="plCw" hidden><label for="plC">What would you like to do?</label><input id="plC" maxlength="60" autocomplete="off"></div>') +
      '<label for="plT">Date and time</label><input id="plT" type="datetime-local" required min="' + localValue(new Date(Date.now() + 600000)) + '" value="' + localValue(soon) + '"><p class="meta">Your time zone: ' + esc(zone().replace(/_/g, ' ')) + '</p>' +
      '<label for="plV">Place or link (optional)</label><input id="plV" maxlength="120" autocomplete="off" placeholder="A public place is best">' +
      (counter ? '' : '<label for="plN">Short note (optional)</label><input id="plN" maxlength="300" autocomplete="off">') +
      '<p class="meta">Nothing is confirmed until the other person accepts. Your location is never shared. First time meeting? Pick a public place.</p><button type="submit">' + (counter ? 'Suggest this time' : 'Send suggestion') + '</button>';
    var s = sheet(counter ? 'Suggest another time' : 'Suggest an activity', html, function (d, say) {
      var when = new Date(d.querySelector('#plT').value), venue = d.querySelector('#plV').value.trim();
      if (isNaN(when) || when.getTime() < Date.now() + 360000) { say('Choose a time a little further ahead.'); return null; }
      var body;
      if (counter) { body = { action: 'counter', revision: counter.revision, startsAt: when.toISOString(), timeZone: zone() }; if (venue) body.venue = venue; return call('POST', '/v1/proposals/' + encodeURIComponent(counter.id) + '/respond', body).then(after(id)); }
      var activity = d.querySelector('#plA').value, custom = d.querySelector('#plC').value.trim(), note = d.querySelector('#plN').value.trim();
      if (activity === 'custom' && !custom) { say('Name the activity.'); return null; }
      body = { clientId: clientId, activity: activity, startsAt: when.toISOString(), timeZone: zone() };
      if (activity === 'custom') body.customLabel = custom; if (venue) body.venue = venue; if (note) body.note = note;
      return call('POST', '/v1/conversations/' + encodeURIComponent(id) + '/proposals', body).then(after(id));
    });
    var sel_ = s.el.querySelector('#plA'); if (sel_) sel_.addEventListener('change', function () { s.el.querySelector('#plCw').hidden = sel_.value !== 'custom'; });
  }
  function after(id) { return function () { busyThread = false; loadThread(id, ''); loadList(); }; }
  O.DO.suggest = function (el) { planSheet(el.getAttribute('data-id'), null); };
  O.DO.plan = function (el) {
    var id = current(), pid = el.getAttribute('data-id'), act = el.getAttribute('data-act'), rev = Number(el.getAttribute('data-rev'));
    if (act === 'counter') return planSheet(id, { id: pid, revision: rev });
    function send() {
      O.run(function () {
        var req = act === 'met' || act === 'notmet' ? call('POST', '/v1/proposals/' + encodeURIComponent(pid) + '/met', { met: act === 'met' }) : call('POST', '/v1/proposals/' + encodeURIComponent(pid) + '/respond', { action: act, revision: rev });
        return req.then(after(id), function (e) { O.toast(why(e)); after(id)(); });
      }, 'plan:' + pid);
    }
    if (act === 'cancel') return O.sure('Cancel this plan?', 'Cancel plan', send);
    send();
  };
  O.DO.chatMenu = function (el) {
    var id = el.getAttribute('data-id'), t = threads[id]; if (!t) return; var c = t.conversation, path = '/v1/conversations/' + encodeURIComponent(id);
    var s = sheet(c.with.displayName, '<button type="button" class="sec" data-m="mute">' + (c.muted ? 'Turn notifications on' : 'Mute notifications') + '</button><button type="button" class="sec" data-m="report">Report</button><button type="button" class="danger" data-m="block">Block</button><button type="button" class="sec" data-m="clear">Delete conversation</button>', null);
    s.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-m]'); if (!b) return; var m = b.getAttribute('data-m'); s.close();
      if (m === 'mute') call('PUT', path + '/mute', { muted: !c.muted }).then(function () { O.toast(c.muted ? 'Notifications on.' : 'Muted.', true); after(id)(); }, function (x) { O.toast(why(x)); });
      else if (m === 'report') reportSheet(id, null);
      else if (m === 'block') O.sure('Block ' + c.with.displayName + '? You will not be able to message each other, plans are cancelled and any connection ends.', 'Block', function () {
        call('POST', '/v1/blocks', { subject: { conversationId: id } }).then(function () { O.toast('Blocked.', true); O.stale('conns', 'blocks', 'inbox'); after(id)(); }, function (x) { O.toast(why(x)); });
      });
      else O.sure('Delete this conversation for you? The other person keeps their copy.', 'Delete', function () {
        call('DELETE', path).then(function () { delete threads[id]; listAt = 0; list = null; O.go('messages'); O.toast('Deleted.', true); }, function (x) { O.toast(why(x)); });
      });
    });
  };
  function reportSheet(id, messageId) {
    var key = O.uuid();
    sheet(messageId ? 'Report this message' : 'Report', '<label for="rpR">Reason</label><select id="rpR">' + Object.keys(REASONS).map(function (k) { return '<option value="' + k + '">' + REASONS[k] + '</option>'; }).join('') + '</select>' +
      '<label for="rpD">Details (optional)</label><textarea id="rpD" rows="3" maxlength="1000"></textarea><label class="switch"><input type="checkbox" id="rpB"> <span>Also block them</span></label>' +
      '<p class="meta">' + (messageId ? 'A reviewer will see this message and what you write here, not the rest of the conversation.' : 'A reviewer sees what you write here. To show them a message, report that message.') + ' They are not told who reported.</p><button type="submit">Send report</button>', function (d) {
      var body = { subject: { conversationId: id }, reason: d.querySelector('#rpR').value }, details = d.querySelector('#rpD').value.replace(/\s+/g, ' ').trim();
      if (details) body.details = details; if (messageId) body.messageId = messageId; if (d.querySelector('#rpB').checked) body.alsoBlock = true;
      return call('POST', '/v1/reports', body, { idem: key }).then(function (j) { sel = null; O.toast('Report sent.', true); if (body.alsoBlock) { O.stale('conns', 'blocks', 'inbox'); after(id)(); } else O.render(); });
    });
  }
  O.DO.reportMsg = function (el) { reportSheet(el.getAttribute('data-id'), el.getAttribute('data-msg')); };
}(window.Olora));
