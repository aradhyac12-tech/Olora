/* Two touch gestures, each with a tap you can feel at the point of no return:
   drag a question sheet down to close it, and pull a screen down to ask the server again. */
(function () {
  'use strict';
  var O = window.Olora, state = O.state, haptic = O.haptic;
  var EASE = 'cubic-bezier(.2,.8,.2,1)', SLOP = 8, THROW = 0.18; // seconds of the finger's speed added to the distance, to read a flick
  /** Past a limit things still follow the finger, less and less. */
  function rubber(d, room) { return room * (1 - 1 / (d * 0.55 / room + 1)); }
  function speedOf(trail, now) {
    var last = trail[trail.length - 1], first = trail[0];
    return !last || now - last.t > 90 || last.t - first.t < 8 ? 0 : (last.y - first.y) / (last.t - first.t) * 1000;
  }
  function track(trail, e) { trail.push({ y: e.clientY, t: e.timeStamp }); while (trail.length > 2 && e.timeStamp - trail[0].t > 90) trail.shift(); }

  // ---------------------------------------------------------------- the sheet: drag it down to cancel
  var sheet = null;
  /** After a drag, the click that follows must not press the button the finger started on. */
  function swallowClick() {
    function stop(e) { e.stopPropagation(); e.preventDefault(); }
    document.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(function () { document.removeEventListener('click', stop, { capture: true }); }, 60);
  }
  document.addEventListener('pointerdown', function (e) {
    var d = e.target.closest && e.target.closest('dialog.sheet');
    if (!d || sheet || e.button || !e.isPrimary || window.innerWidth >= 720) return;
    var r = d.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom) return; // the dimmed area around it
    sheet = { el: d, id: e.pointerId, x: e.clientX, y: e.clientY, on: false, armed: false, far: Math.min(96, r.height * 0.35), height: r.height, dy: 0, trail: [] };
  });
  document.addEventListener('pointermove', function (e) {
    var s = sheet; if (!s || e.pointerId !== s.id) return;
    var dy = e.clientY - s.y;
    if (!s.on) {
      if (Math.abs(dy) < SLOP || Math.abs(dy) < Math.abs(e.clientX - s.x)) return;
      s.on = true; s.from = e.clientY - (dy > 0 ? SLOP : -SLOP); if (s.el.setPointerCapture) s.el.setPointerCapture(s.id);
      s.el.classList.add('dragging');
    }
    var pull = e.clientY - s.from; s.dy = pull > 0 ? pull : -rubber(-pull, 40);
    s.el.style.transform = 'translateY(' + s.dy + 'px)'; track(s.trail, e);
    var armed = s.dy > s.far; if (armed !== s.armed) { s.armed = armed; haptic(armed ? 'threshold' : 'thresholdOff'); }
  });
  function endSheet(e, cancelled) {
    var s = sheet; if (!s || e.pointerId !== s.id) return; sheet = null;
    if (!s.on) return;
    swallowClick();
    var v = speedOf(s.trail, e.timeStamp), away = !cancelled && s.dy > 0 && v > -200 && s.dy + v * THROW > s.far;
    s.el.classList.remove('dragging');
    var to = away ? s.height + 40 : 0, from = s.dy;
    function finish() { if (!away) return; var no = s.el.querySelector('[data-sheet=no]'); if (no && s.el.isConnected) no.click(); }
    s.el.style.transform = away ? 'translateY(' + to + 'px)' : '';
    if (O.calm() || !s.el.animate) { finish(); return; }
    var ms = away ? Math.max(120, Math.min(260, (to - from) / Math.max(v, 600) * 1000)) : 320;
    var a = s.el.animate([{ transform: 'translateY(' + from + 'px)' }, { transform: 'translateY(' + to + 'px)' }], { duration: ms, easing: away ? 'ease-out' : EASE });
    a.onfinish = finish;
  }
  document.addEventListener('pointerup', function (e) { endSheet(e, false); });
  document.addEventListener('pointercancel', function (e) { endSheet(e, true); });

  // ---------------------------------------------------------------- pull to refresh
  // Touch events, not pointer events: the browser keeps scrolling in charge unless this says otherwise, which it only does at the top.
  var FAR = 72, ROOM = 130, pull = null, working = false;
  var dial = document.createElement('div'); dial.className = 'ptr'; dial.setAttribute('aria-hidden', 'true'); dial.innerHTML = '<span></span>';
  var said = document.createElement('p'); said.className = 'sr'; said.setAttribute('role', 'status');
  document.body.appendChild(dial); document.body.appendChild(said);
  function place(y, turn, show) { dial.style.transform = 'translate(-50%,' + y + 'px) rotate(' + turn + 'deg)'; dial.style.opacity = show; }
  function away() {
    dial.classList.remove('on', 'armed', 'busy'); place(0, 0, 0);
  }
  /** Only on the app's own screens, from the very top, and not where a downward drag already means something. */
  function allowed(target) {
    if (working || state.owner === null || state.step || window.scrollY > 0 || document.querySelector('dialog[open]')) return false;
    if (!O.root.querySelector('.tabs') || !target.closest || target.closest('input,textarea,select,canvas,dialog,.tabs')) return false;
    return !O.root.querySelector('[data-loading]');
  }
  document.addEventListener('touchstart', function (e) {
    pull = e.touches.length === 1 && allowed(e.target) ? { x: e.touches[0].clientX, y: e.touches[0].clientY, on: false, armed: false, d: 0 } : null;
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    // A sheet being dragged owns the finger: otherwise a flick can leave the browser "scrolling", and it eats the next tap.
    if (sheet && sheet.on) { if (e.cancelable) e.preventDefault(); return; }
    var p = pull; if (!p) return;
    if (e.touches.length !== 1) { pull = null; away(); return; }
    var dy = e.touches[0].clientY - p.y;
    if (!p.on) {
      if (Math.abs(dy) < SLOP && Math.abs(e.touches[0].clientX - p.x) < SLOP) return;
      if (dy <= 0 || dy < Math.abs(e.touches[0].clientX - p.x) * 1.4 || window.scrollY > 0 || !e.cancelable) { pull = null; return; }
      p.on = true; dial.classList.add('on');
    }
    if (e.cancelable) e.preventDefault();
    p.d = dy > 0 ? rubber(dy, ROOM) : 0;
    var done = Math.min(1, p.d / FAR), armed = p.d >= FAR;
    place(p.d, p.d * 3, done);
    if (armed !== p.armed) { p.armed = armed; dial.classList.toggle('armed', armed); haptic(armed ? 'threshold' : 'thresholdOff'); }
  }, { passive: false });
  function release(cancelled) {
    var p = pull; pull = null; if (!p || !p.on) return;
    if (cancelled || !p.armed) { dial.classList.add('back'); away(); setTimeout(function () { dial.classList.remove('back'); }, 320); return; }
    working = true; dial.classList.add('back', 'busy'); place(FAR * 0.8, 0, 1); said.textContent = 'Refreshing';
    var began = Date.now();
    O.refresh().then(function (ok) {
      // long enough to be seen, so that a quick answer does not look like nothing happened
      setTimeout(function () {
        working = false; away(); setTimeout(function () { dial.classList.remove('back'); }, 320);
        said.textContent = ok ? 'Up to date' : 'Could not refresh'; if (!ok) O.toast('Could not refresh. Showing what was here before.');
      }, Math.max(0, 450 - (Date.now() - began)));
    });
  }
  document.addEventListener('touchend', function () { release(false); }, { passive: true });
  document.addEventListener('touchcancel', function () { release(true); }, { passive: true });
})();
