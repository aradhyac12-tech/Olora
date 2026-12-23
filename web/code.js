/* The page behind "Copy code" in an email. The code is after the # of the address: it is read here and sent nowhere. */
(function () {
  'use strict';
  var code = (/^#([0-9]{6})$/.exec(location.hash || '') || [])[1]; if (!code) return;
  history.replaceState(null, '', location.pathname); // not left in the address bar or the history
  var digits = document.getElementById('digits'), hint = document.getElementById('hint'), go = document.getElementById('copy');
  digits.textContent = code; digits.hidden = false; go.hidden = false; hint.textContent = 'Tap to copy, then paste it in Olora.';
  function done() { go.textContent = 'Copied'; hint.textContent = 'Now go back to Olora and paste it.'; }
  function select() { var r = document.createRange(); r.selectNodeContents(digits); var s = getSelection(); s.removeAllRanges(); s.addRange(r); return r; }
  function old() { select(); var ok = false; try { ok = document.execCommand('copy'); } catch (e) { /* not allowed */ } if (ok) done(); else hint.textContent = 'Press and hold the code to copy it.'; }
  go.addEventListener('click', function () { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, old); else old(); });
}());
