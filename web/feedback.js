// Stars for the app and bug reports, in one small sheet. A tap on a star saves at once; words are optional.
(function (O) {
  'use strict';
  var call = O.call, WORD = ['', 'Bad', 'Not good', 'Okay', 'Good', 'Great'], box = null;
  function device() { var u = navigator.userAgent, a = /Android [\d.]+; [^;)]+/.exec(u) || /\((?:iPhone|iPad|Macintosh|Windows|X11)[^)]*\)/.exec(u); return ((window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() ? 'App' : 'Web') + ' · ' + (a ? a[0] : 'Unknown') + ' · ' + window.innerWidth + '×' + window.innerHeight).slice(0, 160); }
  function place() { var s = O.state.sub; return String(s && s.name ? s.name : O.state.tab || '').slice(0, 40); }
  function star(i, n) { return '<button type="button" class="fb-star' + (i <= n ? ' on' : '') + '" data-star="' + i + '" role="radio" aria-checked="' + (i === n) + '" aria-label="' + i + ' of 5, ' + WORD[i] + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.2 2.7 5.6 6.1.8-4.5 4.3 1.1 6.1-5.4-3-5.4 3 1.1-6.1L3.2 9.6l6.1-.8z"/></svg></button>'; }
  function open(mode) {
    var from = document.activeElement, where = place(), d = box = document.createElement('dialog'), mine = null, n = mine && mine.stars || 0, words = mode === 'bug', busy = false, last = 0;
    d.className = 'sheet fb'; d.setAttribute('aria-labelledby', 'fbT');
    function close() { if (box === d) box = null; O.dropSheet(close); if (d.open) d.close(); d.remove(); if (from && from.isConnected) from.focus({ preventScroll: true }); }
    function say(t) { var p = d.querySelector('.fb-err'); if (p) p.textContent = t; } // a message behind an open sheet would not be seen
    function draw() {
      var bug = mode === 'bug', t = d.querySelector('textarea'), typed = t ? t.value : bug ? '' : mine && mine.text || '';
      d.innerHTML = '<h2 id="fbT">' + (bug ? 'Report a bug' : 'How is Olora?') + '</h2>' + (bug ? '' : '<div class="fb-stars" role="radiogroup" aria-label="Stars">' + [1, 2, 3, 4, 5].map(function (i) { return star(i, n); }).join('') + '</div><p class="meta fb-word" role="status">' + (n ? WORD[n] : 'Tap a star') + '</p>') +
        (words ? '<label for="fbText">' + (bug ? 'What went wrong?' : 'Tell us more (optional)') + '</label><textarea id="fbText" rows="4" maxlength="1000" placeholder="' + (bug ? 'What did you do, and what happened?' : '') + '"></textarea>' + (bug ? '<p class="meta">The screen you were on and your phone model are added. Please leave out passwords and codes.</p>' : '') + '<button type="button" data-fb="send">Send</button>' : '<button type="button" class="sec" data-fb="more">Details</button>') +
        '<p class="fb-err" role="alert"></p><button type="button" class="link" data-fb="' + (bug ? 'rate' : 'bug') + '">' + (bug ? 'Rate Olora instead' : 'Report a bug') + '</button><button type="button" class="link quiet" data-fb="close">Close</button>';
      var x = d.querySelector('textarea'); if (x) x.value = typed;
    }
    function save(text, done) { var id = ++last, b = { stars: n, device: device() }; if (text !== undefined) b.text = text; return call('PUT', '/v1/feedback/rating', b).then(function () { if (id === last && done) done(); }); }
    function fail(e) { busy = false; var b = d.querySelector('[data-fb=send]'); if (b) b.disabled = false; say(e && e.status === 429 ? 'That is enough for today. Thank you.' : O.explain(e)); }
    d.addEventListener('click', function (e) {
      if (e.target === d) { var r = d.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) close(); return; } var b = e.target.closest('button'); if (!b) return; var s = Number(b.getAttribute('data-star')), k = b.getAttribute('data-fb');
      if (s) { n = s; if (O.haptic) O.haptic(); draw(); var f = d.querySelector('[data-star="' + s + '"]'); if (f) f.focus({ preventScroll: true }); save().catch(fail); return; }
      if (k === 'close') close();
      else if (k === 'more') { words = true; draw(); d.querySelector('textarea').focus(); }
      else if (k === 'bug') { mode = 'bug'; words = true; var o = d.querySelector('textarea'); if (o) o.remove(); draw(); }
      else if (k === 'rate') { mode = 'rate'; words = false; var p = d.querySelector('textarea'); if (p) p.remove(); draw(); }
      else if (k === 'send' && !busy) {
        var text = d.querySelector('textarea').value.trim(); if (mode === 'bug' && text.length < 5) return say('Write a few words about what happened.'); if (mode !== 'bug' && !n) return say('Tap a star first.');
        busy = true; b.disabled = true; (mode === 'bug' ? call('POST', '/v1/feedback/bug', { text: text, place: where, device: device() }) : save(text)).then(function () { close(); O.toast(mode === 'bug' ? 'Sent. Thank you for reporting it.' : 'Thank you.', true); }, fail);
      }
    });
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    document.body.appendChild(d); draw(); d.showModal(); O.holdSheet(close);
    if (!mine && mode !== 'bug') call('GET', '/v1/feedback').then(function (j) { if (box !== d || n || !j.feedback) return; mine = j.feedback; n = mine.stars || 0; if (n && mode !== 'bug') draw(); }).catch(function () {});
  }
  O.DO.feedback = function (el) { open(el.getAttribute('data-k') === 'bug' ? 'bug' : 'rate'); };
  O.feedbackRows = function () { return ['<button type="button" class="rowlink" data-do="feedback" data-k="rate"><span class="rl">Rate Olora</span></button>', '<button type="button" class="rowlink" data-do="feedback" data-k="bug"><span class="rl">Report a bug</span></button>']; };
  O.feedbackStars = function (n) { return '<span class="fb-mini" role="img" aria-label="' + n + ' of 5 stars">' + '★★★★★'.slice(0, n) + '<i>' + '★★★★★'.slice(n) + '</i></span>'; };
}(window.Olora));
