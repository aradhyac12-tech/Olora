/* Browser notifications. Asked only after the person taps, with the explanation first; every message is generic (no names, no text from people). */
(function () {
  'use strict';
  var O = window.Olora; if (!O) return;
  var esc = O.esc, call = O.call;
  var wp = { st: 'unknown', key: '', explain: false, busy: false, started: false };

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
      if (p !== 'granted') { wp.explain = false; return set(p === 'denied' ? 'blocked' : 'off'); } // dismissed: nothing is stored, asking again stays possible
      return reg().then(function (r) { return r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key2bytes(wp.key) }); }).then(function (s) {
        var j = s.toJSON(), k = j.keys || {};
        return call('PUT', '/v1/devices/web-push', { endpoint: j.endpoint, p256dh: k.p256dh, auth: k.auth }).then(function () { wp.explain = false; O.toast('Notifications are on', true); set('on'); }, function (e) { return s.unsubscribe().then(function () { throw e; }); });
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

  O.DO.wpAsk = function () { wp.explain = true; O.render(); };
  O.DO.wpNotNow = function () { wp.explain = false; O.render(); };
  O.DO.wpAllow = function () { subscribe(); };
  O.DO.wpOff = function () { unsubscribe(); };

  /** The card for this browser; empty where it cannot apply (the phone app has its own). */
  O.pushCard = function () {
    init();
    if (O.cap() || wp.st === 'unknown' || wp.st === 'unavailable') return '';
    var h = '<h3>Browser notifications</h3>';
    if (wp.st === 'unsupported') return '<p class="meta">This browser cannot show notifications from Olora.</p>';
    if (wp.st === 'blocked') return h + '<p class="meta" role="status">Notifications are blocked for Olora in this browser. To turn them on, allow notifications for this site in the browser\'s site settings, then come back.</p>';
    if (wp.st === 'on') return h + '<label class="switch"><input type="checkbox" data-do="wpOff" checked' + (wp.busy ? ' disabled' : '') + '> <span><strong>On in this browser</strong><br><span class="meta">A short notice when something needs your answer, even when Olora is closed.</span></span></label>';
    if (!wp.explain) return h + '<p class="meta">Get a short notice in this browser when something needs your answer.</p><button type="button" class="sec" data-do="wpAsk">Turn on</button>';
    return h + '<div class="card inset" role="region" aria-label="About browser notifications"><p><strong>What you will get</strong></p><ul class="plain"><li>A notice when an introduction needs your answer.</li><li>A notice when one you started is answered.</li></ul><p class="meta">Notices never show names or messages. You can set quiet hours below and turn this off any time. Your browser will ask for permission next.</p>' +
      '<div class="row"><button type="button" data-do="wpAllow"' + (wp.busy ? ' disabled' : '') + '>Continue</button><button type="button" class="sec" data-do="wpNotNow">Not now</button></div></div>';
  };

  /* Quiet hours: updates wait and are sent afterwards; nothing is dropped. */
  function hours(sel) { var o = ''; for (var m = 0; m < 1440; m += 60) { var h = m / 60; o += '<option value="' + m + '"' + (sel === m ? ' selected' : '') + '>' + (h < 10 ? '0' : '') + h + ':00</option>'; } return o; }
  O.quietCard = function (pr) {
    var q = pr.quietHours, on = !!q;
    return '<h3>Quiet hours</h3><label class="switch"><input type="checkbox" data-do="quietToggle"' + (on ? ' checked' : '') + '> <span><strong>Hold notifications at night</strong><br><span class="meta">Phone and browser notices wait until quiet hours end. Nothing is lost; everything still appears in the app.</span></span></label>' +
      (on ? '<div class="row"><label>From <select id="qhStart" data-do="quietSave">' + hours(q.start) + '</select></label><label>Until <select id="qhEnd" data-do="quietSave">' + hours(q.end) + '</select></label></div>' : '');
  };
  function offset() { return -new Date().getTimezoneOffset(); }
  function save(q) { return call('PUT', '/v1/notifications/preferences', { quietHours: q }).then(function () { O.stale('notifprefs'); O.render(); }, function () { O.toast('Could not save quiet hours.', false); }); }
  O.DO.quietToggle = function (el) { save(el.checked ? { start: 22 * 60, end: 7 * 60, offset: offset() } : null); };
  O.DO.quietSave = function () { var s = document.getElementById('qhStart'), e = document.getElementById('qhEnd'); if (s && e) save({ start: +s.value, end: +e.value, offset: offset() }); };
})();
