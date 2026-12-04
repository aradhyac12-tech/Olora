/* Contact scanning, kept apart from the screens so it can be tested on its own.
   What leaves the phone: for each email address or phone number, only sha256 of the normalised value (a fingerprint, not the address).
   That is guessable by anyone who can read the request, so the server never stores it and the app says so plainly. */
(function (W) {
  'use strict';
  var DAILY = 20000, CHUNK = 100;
  function normEmail(raw) {
    var v = String(raw == null ? '' : raw);
    try { v = v.normalize('NFKC'); } catch (e) { /* old engine: use as is */ }
    v = v.trim().toLowerCase();
    return v.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(v) ? v : null;
  }
  /** E.164 only. A number saved without a country code cannot be matched honestly, so it is counted and left out, never guessed. */
  function normPhone(raw) {
    var v = String(raw == null ? '' : raw).replace(/[\s().\-\u00a0]/g, '');
    if (v.indexOf('00') === 0) v = '+' + v.slice(2);
    if (/^\+[1-9][0-9]{6,14}$/.test(v)) return v;
    return /^[0-9]+$/.test(v) ? 'nocode' : null;
  }
  /** contacts: [{emails:[{address}], phones:[{number}]}] as the Contacts plugin returns them. */
  function collect(contacts, opts) {
    var wantPhones = !!(opts && opts.phones), e = {}, p = {}, st = { contacts: 0, emails: 0, invalid: 0, duplicates: 0, noCountry: 0, noDetails: 0 };
    (contacts || []).forEach(function (c) {
      st.contacts++; var had = false;
      ((c && c.emails) || []).forEach(function (x) {
        var a = normEmail(x && x.address); had = true;
        if (!a) st.invalid++; else if (e[a]) st.duplicates++; else { e[a] = 1; st.emails++; }
      });
      if (wantPhones) ((c && c.phones) || []).forEach(function (x) {
        var n = normPhone(x && (x.number || x.normalizedNumber)); had = true;
        if (n === 'nocode') st.noCountry++; else if (!n) st.invalid++; else if (p[n]) st.duplicates++; else p[n] = 1;
      });
      if (!had) st.noDetails++;
    });
    return { emails: Object.keys(e), phones: Object.keys(p), stats: st };
  }
  function sha(text) {
    return W.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (b) { var u = new Uint8Array(b), s = ''; for (var i = 0; i < u.length; i++) s += ('0' + u[i].toString(16)).slice(-2); return s; });
  }
  function hashAll(list) { var out = [], i = 0; return (function next() { if (i >= list.length) return Promise.resolve(out); var part = list.slice(i, i + 500); i += 500; return Promise.all(part.map(sha)).then(function (h) { out = out.concat(h); return next(); }); })(); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  /**
   * items: [{k:'e'|'p', h:'<hex>'}]. post(body) -> Promise<{result:{people:[…]}}>. Resolves { complete, checked, total, people, remaining, error }.
   * It never throws and never loses what it has found: on a failure it returns the people so far and exactly what is left, so the person can continue.
   */
  function run(items, post, o) {
    o = o || {}; var chunk = o.chunk || CHUNK, pace = o.pace === undefined ? 120 : o.pace, seen = {}, people = [], at = 0, total = items.length;
    function step() {
      if (at >= total) return Promise.resolve({ complete: true, checked: total, total: total, people: people, remaining: [], error: null });
      if (o.shouldStop && o.shouldStop()) return Promise.resolve({ complete: false, checked: at, total: total, people: people, remaining: items.slice(at), error: { code: 'CANCELLED' } });
      var part = items.slice(at, at + chunk), body = { hashes: [], phones: [] };
      part.forEach(function (x) { (x.k === 'p' ? body.phones : body.hashes).push(x.h); }); if (!body.phones.length) delete body.phones;
      var tries = 0;
      function send() {
        return post(body).catch(function (e) {
          var code = e && e.code;
          if ((code === 'NETWORK' || code === 'TIMEOUT') && tries++ < (o.retries === undefined ? 2 : o.retries)) return wait(o.retryWait === undefined ? 1200 * tries : o.retryWait).then(send);
          throw e;
        });
      }
      return send().then(function (j) {
        ((j && j.result && j.result.people) || []).forEach(function (p) { if (!seen[p.username]) { seen[p.username] = 1; people.push(p); } });
        at += part.length; if (o.onProgress) o.onProgress(at, total, people.length);
        return pace ? wait(pace).then(step) : step();
      }, function (e) { return { complete: false, checked: at, total: total, people: people, remaining: items.slice(at), error: e || { code: 'NETWORK' } }; });
    }
    return step();
  }
  W.OloraScan = { normEmail: normEmail, normPhone: normPhone, collect: collect, hashAll: hashAll, run: run, DAILY: DAILY, CHUNK: CHUNK };
}(typeof window !== 'undefined' ? window : globalThis));
