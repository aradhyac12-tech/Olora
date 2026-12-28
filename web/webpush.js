/* Browser notifications. Asked only after the person taps, with the explanation first; every message is generic (no names, no text from people). */
(function () {
  'use strict';
  var O = window.Olora; if (!O) return;
  var esc = O.esc, call = O.call;
  var wp = { st: 'unknown', key: '', busy: false, started: false };

  function supported() { return !O.cap() && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function key2bytes(k) { var p = (k + '===='.slice(k.length % 4 || 4)).replace(/-/g, '+').replace(/_/g, '/'), r = atob(p), a = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i); return a; }
  function reg() { return navigator.serviceWorker.getRegistration().then(function (r) { return r || navigator.serviceWorker.register('sw.js').then(function () { return navigator.serviceWorker.ready; }); }); }
  function set(st) { wp.st = st; wp.busy = false; O.render(); }

  function init() {
    if (wp.started) return; wp.started = true;
    if (!supported()) { wp.st = 'unsupported'; return; }
    call('GET', '/v1/devices/web-push/key').then(function (j) {
      wp.key = j.result.publicKey;
      if (Notification.permission === 'denied') return set('blocked');
      return navigator.serviceWorker.getRegistration().then(function (r) { return r ? r.pushManager.getSubscription() : null; }).then(function (s) { set(s && Notification.permission === 'granted' ? 'on' : 'off'); });
    }, function () { set('unavailable'); });
  }

  function subscribe() {
    wp.busy = true; O.render();
    return Notification.requestPermission().then(function (p) {
      if (p !== 'granted') { return set(p === 'denied' ? 'blocked' : 'off'); } // dismissed: nothing is stored, asking again stays possible
      return reg().then(function (r) { return r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key2bytes(wp.key) }); }).then(function (s) {
        var j = s.toJSON(), k = j.keys || {};
        return call('PUT', '/v1/devices/web-push', { endpoint: j.endpoint, p256dh: k.p256dh, auth: k.auth }).then(function () { O.toast('Notifications are on', true); set('on'); }, function (e) { return s.unsubscribe().then(function () { throw e; }); });
      });
    }).catch(function () { wp.busy = false; O.toast('Could not turn notifications on in this browser.', false); O.render(); });
  }
  function unsubscribe() {
    wp.busy = true; O.render();
    return navigator.serviceWorker.getRegistration().then(function (r) { return r ? r.pushManager.getSubscription() : null; }).then(function (s) {
      if (!s) return;
      var ep = s.endpoint; return call('POST', '/v1/devices/web-push/remove', { endpoint: ep }).catch(function () {}).then(function () { return s.unsubscribe(); });
    }).then(function () { O.toast('Notifications are off', true); set('off'); }, function () { wp.busy = false; O.render(); });
  }

  O.DO.wpAllow = function () { subscribe(); };
  O.DO.wpOff = function () { unsubscribe(); };

  /** The card for this browser; empty where it cannot apply (the phone app has its own). */
  O.pushCard = function () {
    init();
    if (O.cap() || wp.st === 'unknown') return '';
    var h = '<h3>Browser notifications</h3>';
    if (wp.st === 'unavailable') return h + '<p class="meta" role="status">Olora\'s server is not set up to send browser notices yet, so this browser cannot be signed up. Updates still show here when Olora is open.</p>'; // it used to hide, which looked as if notices were simply missing
    if (wp.st === 'unsupported') return '';
    if (wp.st === 'blocked') return h + '<p class="meta" role="status">Notifications are blocked for Olora in this browser. To turn them on, allow notifications for this site in the browser\'s site settings, then come back.</p>';
    if (wp.st === 'on') return h + '<label class="switch"><input type="checkbox" data-do="wpOff" checked' + (wp.busy ? ' disabled' : '') + '> <span><strong>On in this browser</strong><br><span class="meta">A short notice when something needs your answer, even when Olora is closed.</span></span></label>';
    return h + '<p class="meta">A short notice when something needs your answer or someone answers you. Never a name or a message. Your browser will ask you next.</p><button type="button" class="sec" data-do="wpAllow"' + (wp.busy ? ' disabled' : '') + '>Turn on</button>';
  };

  /** The one time this browser asks by itself: after the person has asked someone something. "Not now" is remembered and it never comes back; Settings always has it. */
  O.pushAsk = function () {
    init(); if (wp.st !== 'off') return '';
    return '<section class="card" role="region" aria-label="Browser notifications"><h2>Know when they answer?</h2><p class="sub">Olora can tell you when your request is answered, even when it is closed. Your browser will ask you next.</p><div class="actions"><button type="button" data-do="wpYes"' + (wp.busy ? ' disabled' : '') + '>Turn on</button><button type="button" class="sec" data-do="wpNo">Not now</button></div></section>';
  };
  O.DO.wpYes = function () { subscribe().then(function () { O.notifyLater(); }); };
  O.DO.wpNo = function () { O.notifyLater(); };

  /* Quiet hours: updates wait and are sent afterwards; nothing is dropped. */
  function hours(sel) { var o = ''; for (var m = 0; m < 1440; m += 60) { var h = m / 60; o += '<option value="' + m + '"' + (sel === m ? ' selected' : '') + '>' + (h < 10 ? '0' : '') + h + ':00</option>'; } return o; }
  O.quietCard = function (pr) {
    var q = pr.quietHours, on = !!q;
    return '<label class="switch"><input type="checkbox" data-do="quietToggle"' + (on ? ' checked' : '') + '> <span><strong>Quiet at night</strong><br><span class="meta">Notices wait until morning.</span></span></label>' +
      (on ? '<div class="row"><label>From <select id="qhStart" data-do="quietSave">' + hours(q.start) + '</select></label><label>Until <select id="qhEnd" data-do="quietSave">' + hours(q.end) + '</select></label></div>' : '');
  };
  function offset() { return -new Date().getTimezoneOffset(); }
  function save(q) { return call('PUT', '/v1/notifications/preferences', { quietHours: q }).then(function () { O.stale('notifprefs'); O.render(); }, function () { O.toast('Could not save quiet hours.', false); }); }
  O.DO.quietToggle = function (el) { save(el.checked ? { start: 22 * 60, end: 7 * 60, offset: offset() } : null); };
  O.DO.quietSave = function () { var s = document.getElementById('qhStart'), e = document.getElementById('qhEnd'); if (s && e) save({ start: +s.value, end: +e.value, offset: offset() }); };
})();
