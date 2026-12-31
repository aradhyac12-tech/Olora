/* The inviter's page: puts the private half of the link (after the #, never sent to a server) behind the buttons. */
(function () {
  'use strict';
  var t = (/^#([A-Za-z0-9_-]{43})$/.exec(location.hash || '') || [])[1], go = document.getElementById('accept'), app = document.getElementById('app');
  if (t && go) go.href = '/#/join/' + t;
  if (go && !t) go.textContent = 'Open Olora'; // the private half was lost on the way: the website still opens
  if (t && app && /Android/i.test(navigator.userAgent)) { app.href = 'olora://join/' + t; app.hidden = false; }
  var face = document.querySelector('img.face'); if (face) face.addEventListener('error', function () { face.remove(); });
}());
