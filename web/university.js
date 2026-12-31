// Universities on your profile. Pick a country, search, choose, save. This is only something you say about yourself:
// there is no badge, no pending state, no upload and no university email. Search reads OLOra's own directory, never another website.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, val = O.val;
  var U = { open: false, country: '', q: '', results: null, next: null, loading: false, picked: null, req: false, err: '', t: 0, seq: 0 };
  function reset() { U.open = false; U.country = ''; U.q = ''; U.results = null; U.next = null; U.loading = false; U.picked = null; U.req = false; U.err = ''; clearTimeout(U.t); }
  function place(i) { return [i.city, i.countryName || i.country].filter(Boolean).join(', '); }
  function yearOpts(sel) { var o = '<option value="">Year</option>', y = new Date().getFullYear() + 8; for (; y >= 1950; y--) o += '<option value="' + y + '"' + (String(sel) === String(y) ? ' selected' : '') + '>' + y + '</option>'; return o; }
  function resultsHtml() {
    if (U.loading && !U.results) return '<p class="meta" role="status">Searching…</p>';
    if (!U.results) return '<p class="meta">Choose a country, then type part of the name.</p>';
    if (!U.results.length) return '<p class="empty">No match in our list yet.</p><button type="button" class="link" data-do="uniRequest">My university is not listed</button>';
    return '<ul class="list" role="listbox" aria-label="Universities">' + U.results.map(function (i) {
      return '<li><button type="button" class="rowlink" role="option" data-do="uniPick" data-id="' + esc(i.id) + '"><strong>' + esc(i.name) + '</strong><span class="meta">' + esc(place(i)) + '</span></button></li>'; }).join('') + '</ul>' +
      (U.next ? '<button type="button" class="ghost" data-do="uniMore">Show more</button>' : '') + '<button type="button" class="link" data-do="uniRequest">My university is not listed</button>';
  }
  function panel() {
    if (U.req) return '<form class="card" id="uniReqForm" novalidate><h2>Ask us to add it</h2><p class="sub">An administrator checks the name and website before it can be chosen. Nothing is added automatically.</p>' +
      '<label for="rqN">University name</label><input id="rqN" maxlength="160" required value="' + esc(U.q) + '"><label for="rqW">Official website</label><input id="rqW" maxlength="300" inputmode="url" autocapitalize="off" placeholder="https://" required>' +
      (U.err ? '<p class="err" role="alert">' + esc(U.err) + '</p>' : '') + '<div class="actions"><button type="submit">Send request</button><button type="button" class="ghost" data-do="uniBack">Back</button></div></form>';
    if (U.picked) { var p = U.picked; return '<form class="card" id="uniForm" novalidate><h2>' + esc(p.name) + '</h2><p class="meta">' + esc(place(p)) + '</p>' +
      '<label for="uP">Programme (optional)</label><input id="uP" maxlength="120" placeholder="e.g. Computer Science"><label for="uF">Faculty (optional)</label><input id="uF" maxlength="120"><label for="uD">Department (optional)</label><input id="uD" maxlength="120">' +
      '<div class="two"><div><label for="uS">Started</label><select id="uS">' + yearOpts('') + '</select></div><div><label for="uE">Finished</label><select id="uE">' + yearOpts('') + '</select></div></div>' +
      '<label class="check"><input type="checkbox" id="uC"> I am studying here now</label><label class="check"><input type="checkbox" id="uV" checked> Show on my profile</label>' +
      '<p class="meta">Your own words. OLOra does not check it.</p>' + (U.err ? '<p class="err" role="alert">' + esc(U.err) + '</p>' : '') +
      '<div class="actions"><button type="submit">Save</button><button type="button" class="ghost" data-do="uniBack">Back</button></div></form>'; }
    return O.loaded('Countries', [['uniCountries', '/v1/directory/countries', 'countries']], function (cs) {
      if (!cs.length) return '<div class="card"><p class="empty">The university list has not been loaded on this server yet.</p><button type="button" class="ghost" data-do="uniClose">Close</button></div>';
      return '<div class="card"><h2>Add a university</h2><label for="uniC">Country</label><select id="uniC" data-do="uniCountry"><option value="">Choose a country</option>' +
        cs.map(function (c) { return '<option value="' + esc(c.code) + '"' + (U.country === c.code ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('') + '</select>' +
        '<label for="uniQ">Search</label><input id="uniQ" maxlength="80" autocomplete="off" value="' + esc(U.q) + '"' + (U.country ? '' : ' disabled') + ' placeholder="Start typing the name">' +
        '<div id="uniResults" aria-live="polite">' + resultsHtml() + '</div><div class="actions"><button type="button" class="ghost" data-do="uniClose">Close</button></div></div>';
    });
  }
  function paint() { var r = document.getElementById('uniResults'); if (r) r.innerHTML = resultsHtml(); }
  function search(more) {
    if (!U.country) return; var mine = ++U.seq; U.loading = true; if (!more) { U.results = null; } paint();
    var path = '/v1/directory/universities?country=' + encodeURIComponent(U.country) + '&q=' + encodeURIComponent(U.q) + (more && U.next ? '&after=' + encodeURIComponent(U.next) : '');
    call('GET', path).then(function (j) { if (mine !== U.seq) return; U.loading = false; U.results = (more && U.results ? U.results : []).concat(j.universities || []); U.next = j.next || null; paint(); },
      function () { if (mine !== U.seq) return; U.loading = false; U.results = []; paint(); });
  }
  function mineBlock() {
    return O.loaded('Universities', [['uniMine', '/v1/me/universities', 'universities']], function (list) {
      var rows = list.map(function (u) {
        var sub = [u.programme, u.faculty].filter(Boolean).join(' · '), yrs = u.current ? (u.startYear ? u.startYear + ' – now' : 'Now') : [u.startYear, u.endYear].filter(Boolean).join(' – ');
        return '<div class="route"><div><strong>' + esc(u.institution.name) + '</strong><p class="meta">' + esc(u.institution.countryName || u.institution.country) + (sub ? ' · ' + esc(sub) : '') + (yrs ? ' · ' + esc(yrs) : '') + (u.visible ? '' : ' · hidden') + '</p></div>' +
          '<button type="button" class="ghost" data-do="uniRemove" data-id="' + esc(u.id) + '" aria-label="Remove ' + esc(u.institution.name) + '">Remove</button></div>'; }).join('');
      return '<div class="card"><h2>Universities</h2><p class="sub">Where you study or studied. Your own words: nothing is checked and nobody is told it is confirmed.</p>' + (rows || '<p class="empty">None added.</p>') +
        (U.open ? '' : '<button type="button" class="sec" data-do="uniOpen">Add a university</button>') + '</div>' + (U.open ? panel() : '');
    });
  }
  O.universityBlock = mineBlock;
  function done() { reset(); O.staleLike('uniMine'); O.render(); }
  O.DO.uniOpen = function () { U.open = true; O.render(); };
  O.DO.uniClose = function () { reset(); O.render(); };
  O.DO.uniBack = function () { U.picked = null; U.req = false; U.err = ''; O.render(); };
  O.DO.uniCountry = function (el) { U.country = el.value; U.results = null; U.next = null; O.render(); if (U.country) setTimeout(function () { var q = document.getElementById('uniQ'); if (q) q.focus(); search(false); }, 0); };
  O.DO.uniMore = function () { search(true); };
  O.DO.uniRequest = function () { U.req = true; U.err = ''; O.render(); };
  O.DO.uniPick = function (el) { var id = el.getAttribute('data-id'), hit = (U.results || []).filter(function (x) { return x.id === id; })[0]; if (!hit) return; U.picked = hit; U.err = ''; O.render(); };
  O.DO.uniRemove = function (el) { var id = el.getAttribute('data-id'); call('DELETE', '/v1/me/universities/' + id).then(function () { O.staleLike('uniMine'); O.toast('Removed', true); O.render(); }, function (e) { O.toast(O.explain(e)); }); };
  O.FORMS.uniForm = function () {
    var cur = !!document.getElementById('uC').checked, b = { institutionId: U.picked.id, programme: val('uP').trim() || null, faculty: val('uF').trim() || null, department: val('uD').trim() || null,
      startYear: val('uS') ? +val('uS') : null, endYear: !cur && val('uE') ? +val('uE') : null, current: cur, visible: !!document.getElementById('uV').checked };
    if (b.startYear && b.endYear && b.endYear < b.startYear) { U.err = 'The finish year is before the start year.'; return O.render(); }
    call('POST', '/v1/me/universities', b).then(function () { O.toast('Saved', true); done(); }, function (e) { U.err = e && e.code === 'ALREADY_EXISTS' ? 'You already listed this one.' : e && e.code === 'QUOTA_EXCEEDED' ? 'You can list up to five.' : O.explain(e); O.render(); });
  };
  O.FORMS.uniReqForm = function () {
    call('POST', '/v1/directory/submissions', { name: val('rqN').trim(), country: U.country, website: val('rqW').trim() }).then(function () { O.toast('Sent. We will look at it.', true); done(); },
      function (e) { U.err = e && e.code === 'ALREADY_EXISTS' ? 'That university is already listed or already requested.' : e && e.code === 'INVALID_INPUT' ? 'Enter the name and the official website, for example https://example.edu.' : O.explain(e); O.render(); });
  };
  document.addEventListener('input', function (ev) { var t = ev.target; if (t && t.id === 'uniQ') { U.q = t.value; clearTimeout(U.t); U.t = setTimeout(function () { search(false); }, 250); } });
  O.resetHooks.push(reset);
}(window.Olora));
