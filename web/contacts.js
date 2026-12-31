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
  // ---- Phone numbers. One parser: libphonenumber-js ("max" metadata), loaded as phone-lib.js (the same library the server uses, apps/api/src/phone.ts; parity is tested).
  // National numbers are read ONLY with a region the person chose (never guessed from an IP address).
  // Regions offered in the picker: the library validates every one of them, the list only decides which names are shown.
  var PICK = 'US CA GB IE IN PK BD LK NP KG KZ RU UZ TR AE SA EG NG KE ZA DE FR ES IT PT NL BE CH SE PL BR MX AU NZ JP KR CN SG MY ID PH TH VN'.split(' ');
  var REGIONS = {}; PICK.forEach(function (c) { var n = c; try { n = new Intl.DisplayNames(['en'], { type: 'region' }).of(c) || c; } catch (e) { /* the code is shown */ } REGIONS[c] = { name: n, cc: '' }; });
  /** Calling codes need the phone library. They are filled in (in place, once) whenever the library is present. */
  function fillCodes() { var L = lib(); if (!L) return; PICK.forEach(function (c) { if (REGIONS[c].cc) return; try { REGIONS[c].cc = String(L.getCountryCallingCode(c)); } catch (e) { /* no code shown */ } }); }
  function lib() { return W.libphonenumber || null; }
  /** The phone library is a separate file (about 250 KB) that nothing needs until a phone number is read. Loaded once, however many callers ask at the same time; a failed load can be asked for again. */
  var loading = null;
  function ready() {
    if (lib()) { fillCodes(); return Promise.resolve(lib()); }
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      if (!W.document) { reject(new Error('phone library unavailable')); return; }
      var el = W.document.createElement('script'); el.src = 'phone-lib.js'; el.async = true;
      el.onload = function () { if (lib()) { fillCodes(); resolve(lib()); } else { el.remove(); loading = null; reject(new Error('phone library did not initialise')); } };
      el.onerror = function () { el.remove(); loading = null; reject(new Error('phone library failed to load')); };
      W.document.head.appendChild(el);
    });
    return loading;
  }
  fillCodes();
  /**
   * Returns an E.164 string, or one of: 'nocode' (a national-format number and NO region chosen), 'ambiguous' (could be national or international: not guessed), null (not a valid number).
   * Same rules as apps/api/src/phone.ts readPhone.
   */
  function normPhone(raw, region) {
    var L = lib(); if (!L) return null; // the library failed to load: nothing is guessed
    var v = String(raw == null ? '' : raw).replace(/[\s().\-\u00a0\u2011\u2012\u2013]/g, '');
    if (v.indexOf('00') === 0) v = '+' + v.slice(2);
    if (v.charAt(0) === '+') { var p = L.parsePhoneNumberFromString(v); return p && p.isValid() ? p.number : null; }
    if (!/^[0-9]{4,}$/.test(v)) return null;
    var code = String(region || '').toUpperCase();
    if (!region || L.getCountries().indexOf(code) < 0) return v.length < 6 ? null : 'nocode';
    var nat = L.parsePhoneNumberFromString(v, code), intl = L.parsePhoneNumberFromString('+' + v);
    var natOk = nat && nat.isValid() ? nat.number : null, intlOk = intl && intl.isValid() ? intl.number : null;
    if (natOk && intlOk && natOk !== intlOk) return 'ambiguous';
    if (natOk) return natOk;
    return intlOk ? 'ambiguous' : null;
  }
  /** contacts: [{emails:[{address}], phones:[{number}]}] as the Contacts plugin returns them. */
  function collect(contacts, opts) {
    var wantPhones = !!(opts && opts.phones), e = {}, p = {}, st = { contacts: 0, emails: 0, phones: 0, invalid: 0, duplicates: 0, noCountry: 0, ambiguous: 0, noDetails: 0 }, wantEmails = !(opts && opts.emails === false), region = opts && opts.region;
    (contacts || []).forEach(function (c) {
      st.contacts++; var had = false;
      if (wantEmails) ((c && c.emails) || []).forEach(function (x) {
        var a = normEmail(x && x.address); had = true;
        if (!a) st.invalid++; else if (e[a]) st.duplicates++; else { e[a] = 1; st.emails++; }
      });
      if (wantPhones) ((c && c.phones) || []).forEach(function (x) {
        var n = normPhone(x && (x.number || x.normalizedNumber), region); had = true;
        if (n === 'nocode') st.noCountry++; else if (n === 'ambiguous') st.ambiguous++; else if (!n) st.invalid++; else if (p[n]) st.duplicates++; else { p[n] = 1; st.phones++; }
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
        ((j && j.result && j.result.people) || []).forEach(function (p) {
          var by = p.matchedBy || (p.via ? [p.via] : []);
          if (!seen[p.username]) { seen[p.username] = p; p.matchedBy = by.slice(); people.push(p); }
          else by.forEach(function (ch) { if (seen[p.username].matchedBy.indexOf(ch) < 0) seen[p.username].matchedBy.push(ch); }); // one person, every way they matched
        });
        at += part.length; if (o.onProgress) o.onProgress(at, total, people.length);
        return pace ? wait(pace).then(step) : step();
      }, function (e) { return { complete: false, checked: at, total: total, people: people, remaining: items.slice(at), error: e || { code: 'NETWORK' } }; });
    }
    return step();
  }
  W.OloraScan = { ready: ready, normEmail: normEmail, normPhone: normPhone, REGIONS: REGIONS, collect: collect, hashAll: hashAll, run: run, DAILY: DAILY, CHUNK: CHUNK };
}(typeof window !== 'undefined' ? window : globalThis));
