// The Living Thread (Home and the signed-out screens). A ribbon of fine lines, drawn in real 3D (perspective projection) on one canvas.
// Plain canvas, no libraries, nothing downloaded: the same approach as the orb (orb.js), so both draw from the same design language (porcelain-on-theme strokes,
// damped springs, the same reduced-motion rule, frames only while visible).
//
//  GEOMETRY   one ribbon made of evenly ordered lines. Across the ribbon each line is a step further round a slow turn, so where the ribbon turns over the lines gather into a fold and a firm edge,
//             and between folds they open out again. It is wide on the left, dips, lifts, and opens again on the right. A slow wave turns it. Every position is a pure function of (line, position along it,
//             time): no randomness, nothing to jump.
//             Around the ribbon run loose fibres, each with its own fixed place, wiggle and pace, so it reads as thread and not as a printed pattern. Everything draws in towards both edges, so it
//             always joins left to right. A few fine specks ride the fibres (texture, no meaning).
//  DEPTH      nearer lines are drawn a little darker (the theme's thread inks); every few lines one is heavier, as in a pen drawing.
//  DATA       the dots are the person's own confirmed connections (one per connection, up to 40) and nothing else. The strands carry no meaning. Activity is only ever the mood the
//             page already computes from real counts (waiting / active / quiet / empty / loading) and a ripple when the number of confirmed connections actually goes up.
//  LIFECYCLE  exactly one instance exists. It draws only while on screen and the page is visible; with "reduce motion" it draws still frames on demand. Redraws of the page hand over to
//             the same state (clock, camera, smoothed mood) so nothing restarts or jumps.
(function (O) {
  'use strict';
  var TAU = Math.PI * 2, PI = Math.PI;
  var LEVELS = [{ K: 96, R: 60, P: 60, N: 26, dpr: 1.5, fps: 30 }, { K: 128, R: 80, P: 72, N: 40, dpr: 2, fps: 45 }, { K: 156, R: 98, P: 84, N: 54, dpr: 2.5, fps: 60 }];
  var MOODS = { loading: { amp: 0, speed: 0, alpha: 0.4 }, empty: { amp: 0.55, speed: 0.5, alpha: 0.8 }, quiet: { amp: 0.65, speed: 0.6, alpha: 1 }, active: { amp: 0.9, speed: 0.95, alpha: 1 }, waiting: { amp: 1, speed: 1, alpha: 1 }, error: { amp: 0, speed: 0, alpha: 0.4 } };
  var MAX_DOTS = 40, DEPTH = 3.4;

  // What survives a redraw of the page (the page replaces its markup often): time, camera, smoothed mood, what we last knew.
  var memo = { owner: null, known: -1, phase: 0, amp: 0.65, speed: 0.6, alpha: 1, yaw: 0, pitch: 0, level: -1, born: Object.create(null) };
  var cur = null, stats = { mounts: 0, destroys: 0, frames: 0, loops: 0, contextLost: 0, fallback: 0, drawMs: 0 };

  function calm() { try { if (localStorage.getItem('olora.motion') === 'reduce') return true; } catch (e) { /* storage unavailable */ } return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  // The ribbon's course, read off a drawing: how high its middle runs (c, down is positive) and how wide it can open (w) at seven places along it, joined smoothly.
  var WAY = [[0, -0.12, 0.3], [0.15, -0.2, 0.6], [0.3, 0.08, 0.46], [0.46, 0.36, 0.32], [0.65, 0.06, 0.5], [0.83, 0.2, 0.4], [1, 0.16, 0.24]], SPREAD = 1.22, TURNS = 2.5;
  function way(s, n) {
    var i = 1; while (i < WAY.length - 1 && s > WAY[i][0]) i++; var a = WAY[i - 1], b = WAY[i], p = WAY[Math.max(0, i - 2)], q = WAY[Math.min(WAY.length - 1, i + 1)], h = b[0] - a[0], t = (s - a[0]) / h;
    var m0 = i > 1 ? (b[n] - p[n]) / (b[0] - p[0]) * h : b[n] - a[n], m1 = i < WAY.length - 1 ? (q[n] - a[n]) / (q[0] - a[0]) * h : b[n] - a[n], t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * a[n] + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * b[n] + (t3 - t2) * m1;
  }
  function hash(k, n) { return frac(Math.sin(k * 12.9898 + n * 78.233) * 43758.5453); }
  /** The ribbon at line u (-1 to 1 across it), position s (0 to 1 along it) and time t: x, y, z before the camera. `c` and `w` are way(s) worked out once per place. */
  function ribbon(u, s, c, w, t, amp, out) {
    var a = TAU * TURNS * 0.5 * s - 0.1 + 0.34 * Math.sin(TAU * 0.9 * s + t * 0.11) * (0.5 + 0.5 * amp) + 0.3 * Math.sin(t * 0.07), v = a + SPREAD * u;
    out[0] = (s - 0.5) * 2.3; out[1] = c + 0.05 * amp * Math.sin(TAU * 0.75 * s - 0.9 + t * 0.09) - w * Math.sin(v) * (1 + 0.05 * amp * Math.sin(t * 0.08 + s * 5)); out[2] = 0.5 * w * Math.cos(v);
  }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function frac(v) { return v - Math.floor(v); }
  function startLevel() {
    var mem = navigator.deviceMemory || 4, cores = navigator.hardwareConcurrency || 4;
    return mem >= 6 && cores >= 6 ? 2 : mem >= 3 && cores >= 4 ? 1 : 0;
  }

  function create(host) {
    var canvas = document.createElement('canvas'); canvas.className = 'thread-canvas'; canvas.setAttribute('aria-hidden', 'true');
    var g = canvas.getContext ? canvas.getContext('2d') : null; if (!g) { stats.fallback++; return null; }
    host.insertBefore(canvas, host.firstChild);
    var tip = document.createElement('div'); tip.className = 'thread-tip'; tip.hidden = true; tip.setAttribute('role', 'status'); host.appendChild(tip);
    var stat = host.querySelector('.thread-static');

    var level = memo.level >= 0 ? memo.level : startLevel(), L = LEVELS[level], K = 0, P = 0;
    var mood = 'quiet', people = [], dots = 0, reduced = calm(), visible = true, frame = 0, last = 0, alive = true, dirty = true;
    var w = 0, h = 0, dpr = 1, scaleX = 1, scaleY = 1, cx = 0, cy = 0;
    var yawT = 0, pitchT = 0, touched = 0, press = null, drag = false, pointerIn = false;
    var sel = -1, selAmt = 0, ripple = 0, knotT = 0;
    var cost = 0, costFrames = 0, lowFrames = 0, ink = ['', '', '', ''], accent = '', colorsAt = 0, stale = true;
    // buffers: allocated once per quality level, never inside the frame loop
    var R = 0, sArr, cArr, wArr, fb, N = 0, spK, spS, spR, sx, sy, sn, dotK, dotS, dotX, dotY, dotN;

    function alloc() {
      L = LEVELS[level]; K = L.K; R = L.R; P = L.P;
      sArr = new Float32Array(P); cArr = new Float32Array(P); wArr = new Float32Array(P);
      sx = new Float32Array(K * P); sy = new Float32Array(K * P); sn = new Float32Array(K * P);
      for (var i = 0; i < P; i++) { var s = i / (P - 1); sArr[i] = s; cArr[i] = way(s, 1); wArr[i] = way(s, 2); }
      // lines 0..R-1 are the ribbon; the rest are loose fibres: a place across (bunched to the middle), a depth, two wiggles and a pace, all pure functions of the line's number
      fb = new Float32Array(K * 7); for (var k = 0; k < K; k++) { var f = k * 7; fb[f] = (hash(k, 1) + hash(k, 2) + hash(k, 3)) / 1.5 - 1; fb[f + 1] = (hash(k, 4) + hash(k, 5) + hash(k, 6)) / 1.5 - 1; fb[f + 2] = 0.8 + 1.6 * hash(k, 7); fb[f + 3] = TAU * hash(k, 8); fb[f + 4] = 1.6 + 2 * hash(k, 9); fb[f + 5] = TAU * hash(k, 10); fb[f + 6] = 0.5 + hash(k, 11); }
      N = L.N; spK = new Uint8Array(N); spS = new Float32Array(N); spR = new Float32Array(N); for (var q = 0; q < N; q++) { spK[q] = Math.floor(hash(q, 21) * K); spS[q] = 0.05 + 0.9 * hash(q, 22); spR[q] = 0.4 + 1.1 * hash(q, 23) * hash(q, 24); }
      dotK = new Uint8Array(MAX_DOTS); dotS = new Float32Array(MAX_DOTS); dotX = new Float32Array(MAX_DOTS); dotY = new Float32Array(MAX_DOTS); dotN = new Float32Array(MAX_DOTS);
      for (var j = 0; j < MAX_DOTS; j++) { dotK[j] = Math.round((0.18 + 0.64 * frac((j + 1) * 0.7548776662)) * (R - 1)); dotS[j] = 0.12 + 0.76 * frac((j + 1) * 0.6180339887); }
    }
    alloc();

    function colors() {
      var cs = getComputedStyle(host);
      // the thread has its own inks (warm taupe on paper, white on dark); the text colours are the fallback
      ink[0] = cs.getPropertyValue('--thread-1').trim() || cs.getPropertyValue('--text-3').trim() || '#928e84'; ink[1] = cs.getPropertyValue('--thread-2').trim() || cs.getPropertyValue('--text-2').trim() || '#b4b0a6';
      ink[2] = cs.getPropertyValue('--thread-3').trim() || cs.getPropertyValue('--text').trim() || '#f2f0ea'; ink[3] = cs.getPropertyValue('--thread-dot').trim() || ink[2];
      accent = cs.getPropertyValue('--accent-mark').trim() || cs.getPropertyValue('--accent').trim() || '#8ea2ff'; stale = false;
    }
    function resize() {
      var r = host.getBoundingClientRect(); if (!r.width || !r.height) return;
      dpr = Math.min(window.devicePixelRatio || 1, L.dpr); w = r.width; h = r.height;
      var pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      cx = w / 2; cy = h / 2; scaleX = w / 2 * 1.06; scaleY = Math.min(h * 0.5, w * 0.3); // the ends run just past both edges, so the thread joins left to right
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.lineCap = 'round'; g.lineJoin = 'round'; dirty = true; wake();
    }

    /** Where line k is at position s (0..1) and time phase t, before the camera. */
    var one = [0, 0, 0];
    function place(k, s, c, w, t, amp, out) {
      var f = k * 7;
      if (k < R) { ribbon(k / (R - 1) * 2 - 1, s, c, w, t, amp, out); out[1] += 0.03 * w * (0.4 + amp) * Math.sin(TAU * fb[f + 2] * s + fb[f + 3] + t * 0.05 * fb[f + 6]); return; }
      out[0] = (s - 0.5) * 2.3; out[2] = 0.5 * w * fb[f + 1];
      out[1] = c + 0.05 * amp * Math.sin(TAU * 0.75 * s - 0.9 + t * 0.09) + w * (0.95 * fb[f] + 0.34 * Math.sin(TAU * fb[f + 2] * s + fb[f + 3] + t * 0.07 * fb[f + 6]) + 0.07 * amp * Math.sin(TAU * fb[f + 4] * s + fb[f + 5] - t * 0.09 * fb[f + 6]));
    }
    function pointAt(k, s, t, amp, out) { place(k, s, way(s, 1), way(s, 2), t, amp, out); }
    function project(x, y, z, cs, sn_, cp, sp_, out) { // camera: yaw about the vertical, pitch about the horizontal, then perspective
      var x1 = x * cs + z * sn_, z1 = -x * sn_ + z * cs, y1 = y * cp - z1 * sp_, z2 = y * sp_ + z1 * cp, f = DEPTH / (DEPTH + z2);
      out[0] = cx + x1 * f * scaleX; out[1] = cy + y1 * f * scaleY; out[2] = clamp((f - 0.82) / 0.42, 0, 1);
    }
    var pr = [0, 0, 0];

    function step(now) {
      frame = 0; if (!alive || !host.isConnected) return;
      var dtMs = last ? Math.min(64, now - last) : 16; var dt = dtMs / 1000; last = now;
      var rest = mood === 'quiet' || mood === 'empty'; // nothing is waiting and nothing is new: the thread holds still until it is touched
      var still = reduced || mood === 'loading' || mood === 'error';
      var t0 = performance.now();
      var m = MOODS[mood] || MOODS.quiet, since = now - touched, act = pointerIn || press || since < 1800 ? 1 : 0;
      var k1 = 1 - Math.exp(-dt * 2.2), k2 = 1 - Math.exp(-dt * 5.5);
      memo.amp += (m.amp * (1 + 0.22 * act) - memo.amp) * k1; memo.speed += ((rest ? (act ? 0.5 : 0) : m.speed * (1 + 0.7 * act)) - memo.speed) * k1; memo.alpha += (m.alpha - memo.alpha) * k1;
      if (reduced) { memo.amp = m.amp; memo.speed = m.speed; memo.alpha = m.alpha; yawT = 0; pitchT = 0; } // reduce motion: states change at once, never gradually
      else memo.phase += dt * memo.speed * 2;
      // the camera follows its goal; with nobody touching it, the goal is the resting composition
      if (!press && !pointerIn && since > 2200) { yawT = 0; pitchT = 0; }
      if (reduced) { memo.yaw = 0; memo.pitch = 0; } else { memo.yaw += (yawT - memo.yaw) * k2; memo.pitch += (pitchT - memo.pitch) * k2; }
      selAmt = reduced ? (sel >= 0 ? 1 : 0) : selAmt + ((sel >= 0 ? 1 : 0) - selAmt) * k1;
      if (stale || now - colorsAt > 4000) { colors(); colorsAt = now; }
      draw(now);
      // adaptive quality from what drawing really costs on this device
      var spent = performance.now() - t0; cost += spent; costFrames++; stats.frames++; stats.drawMs = stats.drawMs ? stats.drawMs * 0.95 + spent * 0.05 : spent;
      if (costFrames === 90) { var avg = cost / 90; cost = 0; costFrames = 0; if (avg > 7 && level > 0) { lowFrames = 0; setLevel(level - 1); } else if (avg < 2 && level < startLevel()) { if (++lowFrames > 4) { lowFrames = 0; setLevel(level + 1); } } else lowFrames = 0; }
      var settling = Math.abs(yawT - memo.yaw) > 0.002 || Math.abs(pitchT - memo.pitch) > 0.002 || Math.abs(selAmt - (sel >= 0 ? 1 : 0)) > 0.01 || ripple > 0 || (rest && !reduced && memo.speed > 0.01) || Math.abs(m.amp - memo.amp) > 0.01 || Math.abs(m.alpha - memo.alpha) > 0.01;
      dirty = false;
      if ((!(still || (rest && !act)) || settling) && visible && !document.hidden) frame = requestAnimationFrame(tick);
      else if (loopOn) { loopOn = false; if (stats.loops > 0) stats.loops--; }
    }
    var loopOn = false;
    function tick(now) {
      // frame cap by quality; fast (display rate) while a finger or pointer is involved
      var interactive = press || pointerIn || now - touched < 400, cap = interactive ? 16 : 1000 / L.fps;
      if (last && now - last < cap - 2) { frame = requestAnimationFrame(tick); return; }
      step(now);
    }
    function wake() {
      if (!alive || frame || !visible || document.hidden || !host.isConnected) return;
      if (!loopOn) { loopOn = true; stats.loops++; }
      last = 0; frame = requestAnimationFrame(step);
    }
    function setLevel(n) { level = memo.level = n; alloc(); resize(); }

    function draw(now) {
      if (!w) return;
      var t = memo.phase, amp = memo.amp, a = memo.alpha, i, k, b, o;
      var cs = Math.cos(memo.yaw), sn_ = Math.sin(memo.yaw), cp = Math.cos(memo.pitch), sp_ = Math.sin(memo.pitch);
      g.clearRect(0, 0, w, h);
      for (k = 0; k < K; k++) for (i = 0; i < P; i++) {
        place(k, sArr[i], cArr[i], wArr[i], t, amp, one); project(one[0], one[1], one[2], cs, sn_, cp, sp_, pr); o = k * P + i; sx[o] = pr[0]; sy[o] = pr[1]; sn[o] = pr[2];
      }
      // the lines, far ones first is not needed: they are thin and never hide each other. A focused line lifts; the rest settle back.
      var dim = 1 - 0.45 * selAmt, selK = sel >= 0 ? dotK[sel] : -1;
      for (k = 0; k < K; k++) {
        var loose = k >= R, heavy = !loose && (k % 9 === 4 || k === 0 || k === R - 1); b = sn[k * P + (P >> 1)];
        g.strokeStyle = ink[1]; g.lineWidth = heavy ? 1 : loose ? 0.45 : 0.5 + 0.2 * b; g.globalAlpha = (heavy ? 0.85 : loose ? 0.34 + 0.22 * b : 0.5 + 0.25 * b) * a * (k === selK ? 1 : dim); g.beginPath(); trace(k, 0, P - 1); g.stroke();
      }
      // the focused strand, once more in the accent colour (restrained)
      if (selK >= 0 && selAmt > 0.02) {
        g.strokeStyle = accent; g.lineWidth = 1.5; g.globalAlpha = 0.7 * selAmt; g.beginPath();
        trace(selK, 0, P - 1);
        g.stroke();
      }
      // a light that travels along some strands while something is waiting for an answer: slow, soft, never flashing
      if (mood === 'waiting' && !reduced) {
        var pu = frac(t * 0.028); g.strokeStyle = accent; g.lineWidth = 1.7;
        for (k = 0; k < K; k += 2) { sweep(k, pu, 0.09, 0.8 * a); }
        // the knot at the right-hand end breathes (about one breath in three seconds)
        pointAt(0, 0.985, t, amp, one); project(one[0], one[1], one[2], cs, sn_, cp, sp_, pr);
        g.globalAlpha = 0.55 + 0.35 * (0.5 + 0.5 * Math.sin(now / 3200 * TAU)); g.fillStyle = accent; g.beginPath(); g.arc(pr[0], pr[1], 2.6, 0, TAU); g.fill();
      }
      // a confirmed connection was just added: one soft ripple along the whole structure, once
      if (ripple > 0) {
        var rp = (now - ripple) / 2200; if (rp >= 1) ripple = 0; else { g.strokeStyle = accent; g.lineWidth = 1.6; for (k = 0; k < K; k++) sweep(k, -0.1 + 1.2 * rp, 0.14, 0.6 * Math.sin(PI * rp) * a); }
      }
      // texture: fine specks riding the lines and a few soft out-of-focus discs (fixed places, no meaning, not tappable). The larger accent dots below are the real connections.
      g.fillStyle = ink[3];
      for (var q = 0; q < N; q++) {
        pointAt(spK[q], spS[q], t, amp, one); project(one[0], one[1], one[2], cs, sn_, cp, sp_, pr);
        g.globalAlpha = (0.35 + 0.45 * pr[2]) * a * dim; g.beginPath(); g.arc(pr[0], pr[1], spR[q] * (0.7 + 0.6 * pr[2]), 0, TAU); g.fill();
        if (q % 11 === 0) { g.globalAlpha = 0.05 * a * dim; g.beginPath(); g.arc(pr[0], pr[1], 7, 0, TAU); g.fill(); g.beginPath(); g.arc(pr[0], pr[1], 12, 0, TAU); g.fill(); }
      }
      // one dot per confirmed connection
      g.fillStyle = accent;
      for (var j = 0; j < dots; j++) {
        pointAt(dotK[j], dotS[j], t, amp, one); project(one[0], one[1], one[2], cs, sn_, cp, sp_, pr);
        dotX[j] = pr[0]; dotY[j] = pr[1]; dotN[j] = pr[2];
        var born = memo.born[j] ? clamp((now - memo.born[j]) / 900, 0, 1) : 1, hot = j === sel ? selAmt : 0, r = (1.6 + 1.7 * pr[2]) * (0.4 + 0.6 * born) + 1.6 * hot;
        g.globalAlpha = (0.7 + 0.3 * pr[2]) * born * a * (sel >= 0 && j !== sel ? dim : 1);
        g.beginPath(); g.arc(pr[0], pr[1], r, 0, TAU); g.fill();
        if (hot > 0.02) { g.globalAlpha = 0.5 * hot; g.strokeStyle = accent; g.lineWidth = 1.2; g.beginPath(); g.arc(pr[0], pr[1], r + 3.5, 0, TAU); g.stroke(); }
      }
      g.globalAlpha = 1;
    }
    /** Strokes the part of strand k that lies within `width` of position `at` along it. */
    function sweep(k, at, width, alpha) {
      var i0 = Math.max(0, Math.floor((at - width) * (P - 1))), i1 = Math.min(P - 1, Math.ceil((at + width) * (P - 1))); if (i1 - i0 < 1) return;
      g.globalAlpha = alpha; g.beginPath();
      trace(k, i0, i1); g.stroke();
    }
    /** Line k from sample i0 to i1 as one smooth curve through the midpoints. */
    function trace(k, i0, i1) { var o = k * P + i0, e = k * P + i1; g.moveTo(sx[o], sy[o]); for (o++; o < e; o++) g.quadraticCurveTo(sx[o], sy[o], (sx[o] + sx[o + 1]) / 2, (sy[o] + sy[o + 1]) / 2); g.lineTo(sx[e], sy[e]); }

    // ---------------------------------------------------------------- interaction
    function local(e) { var r = host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, r]; }
    function nearest(x, y, tol) { var best = -1, bd = tol * tol; for (var j = 0; j < dots; j++) { var dx = dotX[j] - x, dy = dotY[j] - y, d = dx * dx + dy * dy; if (d <= bd) { bd = d; best = j; } } return best; }
    function select(j) {
      sel = j; touched = performance.now();
      if (j < 0) { tip.hidden = true; tip.textContent = ''; }
      else {
        var p = people[j]; tip.textContent = ''; var name = document.createElement('span'); name.className = 'tt-name'; name.textContent = p ? p.name : 'Confirmed connection';
        tip.appendChild(name); if (p && p.since) { var s = document.createElement('span'); s.className = 'tt-meta'; s.textContent = 'Connected ' + p.since; tip.appendChild(s); }
        if (p && p.id) { var o = document.createElement('button'); o.type = 'button'; o.className = 'tt-go'; o.textContent = 'Open'; o.setAttribute('aria-label', 'Open ' + p.name); o.addEventListener('click', function (ev) { ev.stopPropagation(); if (O.openConnection) O.openConnection(p.id); }); tip.appendChild(o); }
        var x = document.createElement('button'); x.type = 'button'; x.className = 'tt-x'; x.textContent = 'Clear'; x.addEventListener('click', function (ev) { ev.stopPropagation(); select(-1); }); tip.appendChild(x); tip.hidden = false;
      }
      dirty = true; wake();
    }
    function onDown(e) { if (e.pointerType === 'mouse' && e.button !== 0) return; var p = local(e); press = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, lx: p[0], ly: p[1] }; drag = false; touched = performance.now(); wake(); }
    function onMove(e) {
      touched = performance.now();
      if (press && press.id === e.pointerId) {
        var dx = e.clientX - press.x, dy = e.clientY - press.y;
        if (!drag && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) { drag = true; press.moved = true; try { host.setPointerCapture(e.pointerId); } catch (x) { /* not capturable */ } }
        if (Math.abs(dx) > 8 || Math.abs(dy) > 8) press.moved = true;
        if (drag && !reduced) { yawT = clamp(dx * 0.006, -0.9, 0.9); pitchT = clamp(dy * 0.002, -0.12, 0.12); }
      } else if (e.pointerType === 'mouse' && !reduced) {
        var p = local(e), nx = (p[0] / p[2].width - 0.5) * 2, ny = (p[1] / p[2].height - 0.5) * 2; pointerIn = true; yawT = clamp(nx, -1, 1) * 0.3; pitchT = clamp(ny, -1, 1) * 0.14;
        host.style.cursor = nearest(p[0], p[1], 14) >= 0 ? 'pointer' : '';
      }
      wake();
    }
    function onUp(e) {
      if (!press || press.id !== e.pointerId) return; var was = press; press = null; touched = performance.now();
      try { host.releasePointerCapture(e.pointerId); } catch (x) { /* none held */ }
      if (!was.moved) { var p = local(e), j = nearest(p[0], p[1], e.pointerType === 'mouse' ? 14 : 22); select(j === sel ? -1 : j); }
      if (drag) { drag = false; } wake();
    }
    function onCancel() { press = null; drag = false; wake(); }
    function onLeave(e) { if (e.pointerType === 'mouse') { pointerIn = false; host.style.cursor = ''; touched = performance.now(); wake(); } }
    host.addEventListener('pointerdown', onDown); host.addEventListener('pointermove', onMove); host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onCancel); host.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('contextlost', function (e) { e.preventDefault(); stats.contextLost++; cancelFrame(); });
    canvas.addEventListener('contextrestored', function () { g = canvas.getContext('2d'); resize(); dirty = true; wake(); });
    function cancelFrame() { if (frame) { cancelAnimationFrame(frame); frame = 0; } if (loopOn) { loopOn = false; if (stats.loops > 0) stats.loops--; } }

    var io = window.IntersectionObserver ? new IntersectionObserver(function (l) { visible = l[l.length - 1].isIntersecting; if (visible) wake(); else cancelFrame(); }) : null; if (io) io.observe(host);
    var ro = window.ResizeObserver ? new ResizeObserver(function () { resize(); }) : null; if (ro) ro.observe(host);
    var mo = window.MutationObserver ? new MutationObserver(function () { stale = true; dirty = true; wake(); }) : null; if (mo) mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-motion', 'class'] });
    var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null, onMq = function () { stale = true; dirty = true; wake(); }; if (mq && mq.addEventListener) mq.addEventListener('change', onMq);

    var inst = {
      host: host,
      /** New facts from the page (the same instance keeps running). */
      update: function (o) {
        mood = o.mood; people = o.people || []; dots = Math.min(o.known, MAX_DOTS); reduced = calm();
        if (sel >= dots) select(-1);
        dirty = true; stale = true; wake();
      },
      ripple: function (now) { if (!reduced) ripple = now; },
      destroy: function () {
        alive = false; cancelFrame(); if (io) io.disconnect(); if (ro) ro.disconnect(); if (mo) mo.disconnect(); if (mq && mq.removeEventListener) mq.removeEventListener('change', onMq);
        host.removeEventListener('pointerdown', onDown); host.removeEventListener('pointermove', onMove); host.removeEventListener('pointerup', onUp); host.removeEventListener('pointercancel', onCancel); host.removeEventListener('pointerleave', onLeave);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas); if (tip.parentNode) tip.parentNode.removeChild(tip); stats.destroys++;
      },
      sleep: cancelFrame, wake: wake, select: select, clear: function () { select(-1); yawT = 0; pitchT = 0; wake(); },
      dot: function (j) { var r = host.getBoundingClientRect(); return j < dots ? [r.left + dotX[j], r.top + dotY[j]] : null; },
      info: function () { return { yaw: memo.yaw, born: Object.keys(memo.born).length, ripple: ripple > 0, level: level, strands: K, samples: P, dots: dots, selected: sel, mood: mood, running: !!frame, reduced: reduced, w: w, h: h }; }
    };
    if (stat && stat.parentNode) stat.parentNode.removeChild(stat); // the canvas takes over from the static drawing
    resize();
    return inst;
  }

  // ---------------------------------------------------------------- mounting: called after every page draw
  /** The person's own confirmed connections, in the order they were confirmed (so a dot keeps its place and a new connection becomes the last dot). */
  function people() {
    var list = ((O.state && O.state.conns) || []).filter(function (c) { return c.status === 'confirmed'; });
    list.sort(function (a, b) { return (Date.parse(a.confirmedAt) || 0) - (Date.parse(b.confirmedAt) || 0) || String(a.id).localeCompare(String(b.id)); });
    return list.map(function (c) { return { id: c.id, name: c.other && c.other.displayName ? String(c.other.displayName) : 'Connection', since: c.confirmedAt ? new Date(c.confirmedAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '' }; });
  }
  function mount(root) {
    var host = root.querySelector('.thread');
    if (!host) { if (cur) { cur.destroy(); cur = null; } return; }
    var moodHost = host.closest('[data-mood]'), mood = (moodHost && moodHost.getAttribute('data-mood')) || 'quiet';
    var known = Number(host.getAttribute('data-known')) || 0, auth = host.closest('.auth-thread') !== null;
    if (!cur || cur.host !== host || !host.isConnected) {
      if (cur) cur.destroy();
      cur = create(host); stats.mounts++;
      if (!cur) return; // no canvas: the static drawing stays
    }
    var owner = O.state && O.state.owner; if (owner !== memo.owner) { memo.owner = owner; memo.known = -1; memo.born = Object.create(null); }
    // a real increase in confirmed connections (not the first time we learn the number): one ripple and the new dot grows in
    if (!auth && mood !== 'loading' && mood !== 'error') {
      if (memo.known >= 0 && known > memo.known) { var now = performance.now(); for (var j = memo.known; j < Math.min(known, MAX_DOTS); j++) memo.born[j] = now; cur.ripple(now); }
      memo.known = known;
    }
    cur.update({ mood: mood, known: known, people: auth ? [] : people() });
  }
  function release() { if (cur) { cur.destroy(); cur = null; } }
  document.addEventListener('visibilitychange', function () { if (!cur) return; if (document.hidden) cur.sleep(); else cur.wake(); });

  O.threadRibbon = function (u, s) { var o = [0, 0, 0]; ribbon(u, s, way(s, 1), way(s, 2), 0, 0.65, o); return o; }; // the still drawing in app.js uses the same shape
  O.threadMount = mount; O.threadRelease = release;
  O.threadStats = function () { var i = cur ? cur.info() : null; return { mounts: stats.mounts, destroys: stats.destroys, frames: stats.frames, loops: stats.loops, contextLost: stats.contextLost, fallback: stats.fallback, drawMs: stats.drawMs, live: i }; };
  O.threadDot = function (j) { return cur ? cur.dot(j) : null; };
  O.threadSelect = function (j) { if (cur) cur.select(j); };
}(window.Olora));
