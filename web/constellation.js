// OLOra Introduction Constellation: the people you know, the people they can introduce you to, and every route between, as one 3D network you can turn.
// Everything drawn as a person or a line between two people is a stored relationship returned by GET /v1/network/tree (which applies the same eligibility, privacy and block rules as search).
// A longer path names nobody: it is a thread that fades out. The points INSIDE a knot and the blurred web far behind are texture: never named, never tappable, and the web is left out when there is no network.
// Plain canvas with a small projection, like the orb and the thread: no library, nothing downloaded, no WebGL needed. Without a canvas the list (same people, same actions) is shown instead.
// It draws only while something moves and only while it is on screen. The element is kept between page redraws, so the view is never lost.
(function () {
  'use strict';
  const O = window.Olora; if (!O) return;
  const esc = O.esc, state = O.state, REST = 'Tap someone to see how.';
  const first = (n) => { n = String(n || '').trim().split(/\s+/)[0] || 'Someone'; return n.length > 14 ? n.slice(0, 13) + '…' : n; };
  const initials = (n) => String(n || '?').trim().split(/\s+/).map((w) => Array.from(w)[0] || '').slice(0, 2).join('').toUpperCase();
  const LIVE = /^pending_/, OVER = /^(declined|expired)$/;

  // ---------------------------------------------------------------- small vector and quaternion maths
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const len = (a) => Math.hypot(a[0], a[1], a[2]), norm = (a) => mul(a, 1 / (len(a) || 1)), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const perp = (d) => norm(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const qMul = (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2], a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
  const qAxis = (x, y, z, t) => { const s = Math.sin(t / 2); return [Math.cos(t / 2), x * s, y * s, z * s]; }, qNorm = (q) => { const l = Math.hypot(...q); return q.map((v) => v / l); };
  const qMix = (a, b, k) => { const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1; return qNorm(a.map((v, i) => v + (s * b[i] - v) * k)); };
  const qRot = ([w, x, y, z]) => [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x), 2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  function qRows(X, Y, Z) { // the turn that brings X, Y, Z onto the screen's right, up and towards-you
    const m = [X, Y, Z], t = X[0] + Y[1] + Z[2]; let q;
    if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [s / 4, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s]; }
    else { let i = 0; if (m[1][1] > m[0][0]) i = 1; if (m[2][2] > m[i][i]) i = 2; const j = (i + 1) % 3, k = (i + 2) % 3, s = Math.sqrt(1 + m[i][i] - m[j][j] - m[k][k]) * 2; q = [(m[k][j] - m[j][k]) / s, 0, 0, 0]; q[i + 1] = s / 4; q[j + 1] = (m[j][i] + m[i][j]) / s; q[k + 1] = (m[k][i] + m[i][k]) / s; }
    return qNorm(q);
  }
  const smooth = (v, a, b) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); }, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

  // ---------------------------------------------------------------- layout: a pure function of the relationships, so the same network always looks the same
  /** You in the middle; people you know on an inner shell, closer when the tie is closer; people you could meet further out, in the direction of whoever can introduce you to them. */
  const RADIUS = { close: 0.95, established: 1.08, building: 1.22, new: 1.36 };
  function routesOf(d) { return d.routes && d.routes.length ? d.routes : [{ introducerId: d.introducerId, chance: d.chance || { band: 'low' } }].concat((d.alsoVia || []).map((id) => ({ introducerId: id, chance: null }))); } // an older server sends no per-route estimate: then none is claimed
  function layout(data) {
    const nodes = [{ id: 'me', kind: 'me', home: [0, 0, 0], person: data.me || {}, label: 'You' }], edges = [], by = {}, intro = data.introducers || [], n = intro.length;
    intro.forEach((p, i) => { const y = n === 1 ? 0.3 : (1 - 2 * (i + 0.5) / n) * 0.86, r = Math.sqrt(1 - y * y), a = i * 2.399963; nodes.push({ id: 'i:' + p.id, kind: 'intro', person: p, label: first(p.displayName), dir: [Math.cos(a) * r, y, Math.sin(a) * r], rad: RADIUS[p.tie && p.tie.band] || 1.36 }); });
    nodes.forEach((o) => { by[o.id] = o; });
    const dest = (data.destinations || []).map((p) => {
      const routes = routesOf(p).filter((r) => by['i:' + r.introducerId]); if (!routes.length) return null;
      let v = [0, 0, 0]; routes.forEach((r, k) => { v = add(v, by['i:' + r.introducerId].dir, k ? 0.7 : 1); }); if (len(v) < 0.25) v = by['i:' + routes[0].introducerId].dir;
      const a = (hash(String(p.username)) % 6283) / 1000;
      return { id: 'd:' + p.username, kind: 'dest', person: p, label: first(p.displayName), routes, dir: norm(add(norm(v), [Math.cos(a), Math.sin(a * 1.7), Math.sin(a)], 0.22)), rad: 2.1 };
    }).filter(Boolean);
    const apart = Math.min(0.8, 3.1 / Math.sqrt(Math.max(dest.length, 1)));
    for (let s = 0; s < 90; s++) dest.forEach((a, i) => { let f = [0, 0, 0]; dest.forEach((b, j) => { if (i === j) return; const v = add(a.dir, b.dir, -1), l = len(v) || 0.01; if (l < apart) f = add(f, v, (apart - l) / l * 0.16); }); a.dir = norm(add(a.dir, f)); });
    dest.forEach((o) => { nodes.push(o); by[o.id] = o; }); nodes.forEach((o) => { if (o.dir) o.home = mul(o.dir, o.rad); });
    const edge = (a, b, band, k) => { const v = norm(add(b.home, a.home, -1)), u = perp(v); edges.push({ a, b, band, u, w: cross(v, u), ph: k * 1.9, j: [0, 1, 2, 3, 4].map((i) => [0.16 + i * 0.17, k * 1.3 + i * 2.4, 0.1 + ((i * 7 + k * 3) % 5) * 0.06]) }); };
    let k = 0; intro.forEach((p) => edge(by.me, by['i:' + p.id], p.tie && p.tie.band === 'close' ? 'good' : p.tie && (p.tie.band === 'established' || p.tie.band === 'building') ? 'fair' : 'low', k++));
    dest.forEach((d) => d.routes.forEach((r) => edge(by['i:' + r.introducerId], d, r.chance ? r.chance.band : 'low', k++)));
    (data.privatePaths || []).forEach((p, i) => { const o = by['i:' + p.introducerId]; if (!o) return; const e = add(mul(o.dir, 1.75), perp(o.dir), i % 2 ? 0.35 : -0.35); edges.push({ a: o, b: { pos: e, home: e, a: 1 }, priv: true, u: perp(o.dir), w: [0, 0, 0], ph: i }); });
    return { nodes, edges, by };
  }

  // ---------------------------------------------------------------- the picture
  const VIO = '128,104,255', LIL = '178,160,255', WHT = '240,236,255', DULL = '150,146,170', LEVEL = { good: 1, fair: 0.55, low: 0.24 }, DIST = 5, HOME = qMul(qAxis(1, 0, 0, 0.32), qAxis(0, 1, 0, -0.5));
  const pad = (n, m) => { const c = document.createElement('canvas'); c.width = n; c.height = m || n; return c; };
  /** Someone's knot: points in a ball tied to their neighbours. Fixed per person, so it is always the same shape. */
  function knot(seed, n) {
    let s = seed % 2147483646 + 1; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, pts = [], ln = [], st = 1 + rnd() * 0.16, turn = rnd() * 6.28;
    for (let i = 0; i < n; i++) { const y = 1 - 2 * (i + 0.5) / n, a = i * 2.399963 + turn, r = Math.sqrt(1 - y * y), k = i % 3 ? 0.86 + rnd() * 0.24 : 0.2 + rnd() * 0.55; pts.push([Math.cos(a) * r * k * st, y * k, Math.sin(a) * r * k / st, i % 9 === 4 ? 1.9 : 0.8 + rnd() * 0.5]); }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]); if (d < 0.42 || rnd() < (n > 50 ? 0.17 : 0.24)) ln.push([i, j]); }
    return { pts, ln };
  }
  let art = null; // the light, the out-of-focus knots and the far web: painted once, on first use
  function makeArt() {
    if (art) return art;
    const glow = pad(96), x = glow.getContext('2d'), l = x.createRadialGradient(48, 48, 0, 48, 48, 48); l.addColorStop(0, `rgba(${WHT},1)`); l.addColorStop(0.1, `rgba(${LIL},.75)`); l.addColorStop(0.35, `rgba(${VIO},.22)`); l.addColorStop(1, `rgba(${VIO},0)`); x.fillStyle = l; x.fillRect(0, 0, 96, 96);
    const blur = (c, px) => { const o = pad(c.width, c.height), y = o.getContext('2d'); if ('filter' in y) { y.filter = `blur(${px}px)`; y.drawImage(c, 0, 0); } else { const t = pad(Math.ceil(c.width / px / 1.4), Math.ceil(c.height / px / 1.4)); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); y.drawImage(t, 0, 0, c.width, c.height); } return o; };
    const web = (g, k, cx, cy, r, la, da, d) => { const at = (i) => [cx + k.pts[i][0] * r, cy + k.pts[i][1] * r]; g.strokeStyle = `rgba(${VIO},${la})`; g.beginPath(); k.ln.forEach(([a, b], i) => { if (i % 2) return; g.moveTo(...at(a)); g.lineTo(...at(b)); }); g.stroke(); g.fillStyle = `rgba(${LIL},${da})`; g.beginPath(); k.pts.forEach((p, i) => { const v = at(i); g.moveTo(v[0] + d, v[1]); g.arc(v[0], v[1], d * (0.8 + p[3] * 0.25), 0, 7); }); g.fill(); };
    const soft = [1, 2, 3].map((sd) => { const c = pad(220), g = c.getContext('2d'); g.lineWidth = 1.2; web(g, knot(sd * 7919, 34), 110, 110, 70, 0.3, 0.95, 3.2); return blur(c, 4); });
    const c = pad(560, 820), g = c.getContext('2d'), C = [[70, 250, 62], [165, 120, 46], [300, 60, 40], [95, 470, 74], [250, 380, 50], [470, 300, 56], [505, 520, 70], [330, 620, 60], [160, 720, 66], [440, 745, 50]];
    g.globalCompositeOperation = 'lighter'; g.lineWidth = 2.2; g.strokeStyle = `rgba(${VIO},.3)`; g.beginPath();
    C.forEach((a, i) => [1, 2, 3].forEach((n) => { const b = C[(i + n) % C.length]; if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 330) return; for (let k = 0; k < 4; k++) { const o = (k - 1.5) * 34; g.moveTo(a[0] + o * 0.5, a[1]); g.quadraticCurveTo((a[0] + b[0]) / 2 + o * 2, (a[1] + b[1]) / 2 - o, b[0], b[1] + o * 0.5); } })); g.stroke();
    g.lineWidth = 1.4; C.forEach((v, i) => web(g, knot((i + 40) * 7919, 32), v[0], v[1], v[2], 0.26, 0.8, 4));
    return (art = { glow, soft, back: blur(c, 5) });
  }

  /** One picture: kept for as long as the person stays signed in. `on.pick(id)` when a person is tapped, `on.miss()` when nothing is. */
  function create(cv, on) {
    const g = cv.getContext && cv.getContext('2d'); if (!g) return null;
    const A = makeArt();
    let W = 0, H = 0, S = 80, KY = 1, L = { nodes: [], edges: [], by: {} }, sel = null, via = null, phase = '', raf = 0, last = 0, seen = true, frames = 0, slow = 0, fine = true, M = qRot(HOME);
    let q = HOME, qT = null, cen = [0, 0, 0], cenT = [0, 0, 0], zoom = 1, zT = 1, spin = [0, 0], grow = 0, fw = 0, fwT = 0, aim = null, light = null, drag = null, pinch = null, touched = false;
    const me = () => L.by.me, shine = (x, y, r, a) => { g.globalAlpha = Math.min(1, a); g.drawImage(A.glow, x - r, y - r, r * 2, r * 2); g.globalAlpha = 1; };
    const P = (p) => { const x = p[0] - cen[0], y = p[1] - cen[1], z = p[2] - cen[2], Z = M[6] * x + M[7] * y + M[8] * z, f = DIST / Math.max(DIST - Z * Math.min(zoom, 1.6), 1.5) * zoom; return [W / 2 + (M[0] * x + M[1] * y + M[2] * z) * S * f, H / 2 - (M[3] * x + M[4] * y + M[5] * z) * S * KY * f, Z, f]; };
    const rv = (v) => [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];

    // ---- data and selection
    function setData(data) {
      const N = layout(data), was = L.by, size = { me: 60, intro: 46, dest: 36 };
      N.nodes.forEach((o, i) => { const w = was[o.id]; o.n = i; o.goal = o.home; o.pos = w ? w.pos : o.home.slice(); o.a = w ? w.a : 1; o.aT = 1; o.knot = w ? w.knot : knot(hash(o.id), size[o.kind]); }); // people already on screen glide to a new place, nothing jumps
      N.edges.forEach((e) => { e.on = e.onT = 0; e.al = e.alT = 1; }); L = N; if (sel && !L.by[sel]) sel = null; wake();
    }
    const face = (d, tilt) => { const Z = norm(d), X = norm(cross([0, 1, 0], Math.abs(Z[1]) > 0.95 ? [0, 0, 1] : Z)), Y = cross(Z, X); return qMul(qAxis(1, 0, 0, -tilt), qRows(X, Y, Z)); };
    /** Bring a person forward (null = the whole network). `route` is the introducer in use; `st` the state of your request to them. `keep` leaves the camera alone. */
    function select(id, route, st, keep) {
      const o = id && L.by[id]; sel = o ? id : null; via = o && o.kind === 'dest' ? 'i:' + route : null; phase = st || ''; if (!keep) { spin = [0, 0]; touched = false; }
      L.nodes.forEach((n) => { n.goal = n.home; n.aT = o ? 0.13 : 1; }); L.edges.forEach((e) => { e.onT = 0; e.alT = o ? 0.12 : 1; e.alt = false; }); fwT = o && o.kind === 'dest' ? 1 : 0; if (me()) me().aT = 1;
      let turn = HOME;
      if (!o) { cenT = L.nodes.some((n) => n.kind === 'dest') ? [0, 0, 0] : [0, -0.85, 0]; if (!keep) zT = 1; } // with nobody to show yet, you sit higher and leave room for the words
      else if (o.kind === 'intro') { o.aT = 1; L.edges.forEach((e) => { if (e.a === o || e.b === o) { e.onT = e.b === o ? 1 : 0.45; e.alT = 1; if (e.b.id) e.b.aT = 1; } }); turn = face(o.dir, 0.5); cenT = mul(o.dir, 0.8); if (!keep) zT = 1.18; }
      else {
        aim = o; const ms = o.routes.map((r) => L.by['i:' + r.introducerId]), d = o.dir; let ex = ms.length > 1 ? add(ms[0].home, ms[ms.length - 1].home, -1) : perp(d); ex = add(ex, d, -dot(ex, d)); ex = len(ex) < 0.1 ? perp(d) : norm(ex); const ez = cross(ex, d);
        const ord = ms.slice().sort((a, b) => dot(a.home, ex) - dot(b.home, ex)), n = ord.length; // side by side between you and them, so every route can be told apart and tapped
        ord.forEach((m, i) => { const t = n === 1 ? 0.36 : (i / (n - 1) - 0.5) * 2; m.goal = add(add(mul(d, 1.02 + (n > 3 ? (i % 2 ? 0.2 : -0.2) : 0)), ex, t * (n === 1 ? 1 : n === 2 ? 0.62 : n === 3 ? 0.84 : 1)), ez, n === 1 ? 0.1 : (1 - Math.abs(t)) * 0.55 - 0.15); m.aT = 1; });
        o.goal = mul(d, 2.04); o.aT = 1;
        L.edges.forEach((e) => { const m = e.priv ? null : e.a === me() ? e.b : e.b === o ? e.a : null; if (m && ms.includes(m)) { e.alT = 1; e.alt = true; e.onT = m.id === via ? 1 : 0; } });
        turn = qMul(qAxis(0, 0, 1, n > 1 ? -0.14 : -0.42), qMul(qAxis(0, 1, 0, -0.3), qMul(qAxis(1, 0, 0, 0.16), qRows(ex, d, ez)))); cenT = mul(d, 1); if (!keep) zT = clamp(Math.min(H * 0.6 / (2.04 * S * KY), W * 0.36 / ((n > 3 ? 1 : 0.84) * S)), 0.7, 4);
      }
      if (!keep) qT = turn; if (O.calm()) settle(); wake();
    }
    /** How far your request has really gone: 0 nowhere, 1 with the introducer, 2 with the person (or answered). `move` lets the light travel there from where it was. */
    function reach(to, move) { light = to ? { t: move ? (light ? Math.min(light.t, to) : 0) : to, to } : null; wake(); }
    function settle() { if (qT) { q = qT; qT = null; } cen = cenT.slice(); zoom = zT; grow = 1; fw = fwT; if (light) light.t = light.to; L.nodes.forEach((n) => { n.pos = n.goal.slice(); n.a = n.aT; }); L.edges.forEach((e) => { e.on = e.onT; e.al = e.alT; }); }

    // ---- the loop: runs only while something changes
    function wake() { if (!raf && seen && !document.hidden && cv.isConnected && W) { last = 0; raf = requestAnimationFrame(tick); } }
    function tick(now) {
      raf = 0; if (!cv.isConnected || !seen || document.hidden) return; frames++;
      const gap = last ? now - last : 16, dt = Math.min(gap / 1000, 0.05), k = 1 - Math.exp(-dt * 5.2); last = now; let busy = !!drag;
      slow = gap > 28 && gap < 200 ? slow + 1 : Math.max(0, slow - 1); if (fine && slow > 24) { fine = false; size(); } // a phone that cannot keep up gets fewer threads and a smaller surface
      const ease = (a, b) => { const d = b - a; if (Math.abs(d) < 0.0015) return b; busy = true; return a + d * k; };
      if (qT) { if (Math.abs(q[0] * qT[0] + q[1] * qT[1] + q[2] * qT[2] + q[3] * qT[3]) > 0.999998) { q = qT; qT = null; } else { q = qMix(q, qT, k); busy = true; } }
      else if (!drag && Math.hypot(...spin) > 0.02) { turnBy(spin[0] * dt, spin[1] * dt); const f = Math.exp(-dt * 2.6); spin = [spin[0] * f, spin[1] * f]; busy = true; }
      zoom = ease(zoom, zT); fw = ease(fw, fwT); cen = cen.map((v, i) => ease(v, cenT[i]));
      if (grow < 1 && L.nodes.length > 1) { grow = O.calm() ? 1 : Math.min(1, grow + dt / 1.9); busy = true; }
      L.nodes.forEach((n) => { n.pos = n.pos.map((v, i) => ease(v, n.goal[i])); n.a = ease(n.a, n.aT); }); L.edges.forEach((e) => { e.on = ease(e.on, e.onT); e.al = ease(e.al, e.alT); });
      if (light && light.t < light.to) { light.t = O.calm() ? light.to : Math.min(light.to, light.t + dt / 1.15); busy = true; }
      paint(); if (busy) raf = requestAnimationFrame(tick);
    }
    const turnBy = (x, y) => { q = qNorm(qMul(qMul(qAxis(0, 1, 0, x), qAxis(1, 0, 0, y)), q)); };
    function size() { const d = Math.min(window.devicePixelRatio || 1, fine ? 2.5 : 1.5), w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return; const moved = w !== W || h !== H; W = w; H = h; cv.width = Math.round(w * d); cv.height = Math.round(h * d); g.setTransform(d, 0, 0, d, 0, 0); S = Math.min(W / 2, H / 2) / 2.62; KY = clamp(H / W * 0.98, 1, 1.4); if (moved && sel && !touched) select(sel, via && via.slice(2), phase); if (!raf) { M = qRot(q); paint(); } wake(); }

    // ---- drawing
    const cut = (c, t) => { if (t >= 1) return c; const m = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], a = m(c[0], c[1]), b = m(c[1], c[2]), d = m(c[2], c[3]), e = m(a, b), f = m(b, d); return [c[0], a, e, m(e, f)]; };
    const along = (c, t) => { const u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]; return [0, 1].map((i) => k[0] * c[0][i] + k[1] * c[1][i] + k[2] * c[2][i] + k[3] * c[3][i]); };
    const unit = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; }, bow = (a, b, k) => { g.moveTo(a[0], a[1]); g.quadraticCurveTo((a[0] + b[0]) / 2 - (b[1] - a[1]) * k, (a[1] + b[1]) / 2 + (b[0] - a[0]) * k, b[0], b[1]); };
    // A route is one smooth line: it enters and leaves an introducer in the same direction, so two steps read as one path that can branch.
    function lean(n) { const m = me().p, a = unit(n.p[0] - m[0], n.p[1] - m[1]); if (!aim || !aim.p || fw < 0.01) return a; const b = unit(aim.p[0] - m[0], aim.p[1] - m[1]); return unit(a[0] + (b[0] - a[0]) * fw, a[1] + (b[1] - a[1]) * fw); }
    function spine(e) { const a = e.a.p, b = e.b.p, dx = b[0] - a[0], dy = b[1] - a[1], h = Math.hypot(dx, dy) * 0.42, s = e.ph % 2 > 1 ? 1 : -1, F = e.a.kind === 'intro' ? lean(e.a) : unit(dx - dy * 0.38 * s, dy + dx * 0.38 * s), T = e.b.kind === 'intro' ? lean(e.b) : unit(dx - dy * 0.3 * s, dy + dx * 0.3 * s); return [[a[0], a[1]], [a[0] + F[0] * h, a[1] + F[1] * h], [b[0] - T[0] * h, b[1] - T[1] * h], [b[0], b[1]]]; }
    function threads(e) {
      const base = e.a === me() ? 0 : 0.42, gr = (e.gr = smooth(grow, base, base + 0.4)); if (gr <= 0) return;
      const F = e.a, T = e.b, b = Math.max(F.b, T.b || 0, e.al < 0.5 ? 1 : 0), far = b > 0.5, a = F.p, z = T.p;
      if (e.priv) { const l = g.createLinearGradient(a[0], a[1], z[0], z[1]); l.addColorStop(0, `rgba(${LIL},${0.4 * (1 - b * 0.6) * e.al * gr})`); l.addColorStop(1, `rgba(${VIO},0)`); g.strokeStyle = l; g.lineWidth = 0.7; g.beginPath(); for (let i = 0; i < 3; i++) bow(a, [z[0] + (i - 1) * 14, z[1] + (i - 1) * 9], (i - 1) * 0.22); g.stroke(); return; }
      const D = add(T.pos, F.pos, -1), l = len(D), J = e.j.map(([t, an, am]) => { const c = Math.cos(an) * am * l, d = Math.sin(an) * am * l, m = add(F.pos, D, t); return P([m[0] + e.u[0] * c + e.w[0] * d, m[1] + e.u[1] * c + e.w[1] * d, m[2] + e.u[2] * c + e.w[2] * d]); });
      const end = (n, i) => { const r = rv(n.knot.pts[i % n.knot.pts.length]); return [n.p[0] + r[0] * n.R, n.p[1] - r[1] * n.R]; };
      g.lineWidth = 0.5 + b * 1.9; g.strokeStyle = `rgba(${far ? VIO : LIL},${(0.3 - 0.2 * b) * gr * (0.35 + 0.65 * Math.min(1, e.al))})`; g.beginPath();
      for (let i = 0, n = far ? 4 : fine ? 9 : 5; i < n; i++) { const j = J[i % 5], k = ((i % 4) - 1.5) * 0.11; bow(end(F, i * 5 + 3), j, k); bow(j, end(T, i * 7 + 2), k); }
      for (let i = 0, n = far ? 1 : fine ? 4 : 2; i < n; i++) bow(end(F, i * 11 + 1), end(T, i * 9 + 4), (i - 1.5) * 0.2);
      if (!far) { bow(J[0], J[2], 0.2); bow(J[1], J[3], -0.2); bow(J[2], J[4], 0.15); } g.stroke(); if (far) return;
      g.fillStyle = `rgba(${LIL},${0.85 * (1 - b) * gr})`; g.beginPath(); J.forEach((p, i) => { const r = (i % 2 ? 1.2 : 1.8) * Math.min(1.5, p[3]); g.moveTo(p[0] + r, p[1]); g.arc(p[0], p[1], r, 0, 7); }); g.fill();
    }
    function route(e) { // brighter = a better chance (the server's estimate); the chosen route is the brightest
      if (e.priv || e.gr <= 0 || e.al < 0.5) return; const over = OVER.test(phase) && e.on > 0.3, b = Math.max(e.a.b, e.b.b), v = LEVEL[e.band] || 0.24, lv = (sel ? e.alt ? 0.3 * v : 0.35 : 0.72 * v * (v > 0.9 ? 1 : 0.7)) * (1 - b * 0.92) * (1 - e.on) + e.on * (over ? 0.35 : 1); if (lv < 0.04) return;
      const c = cut(spine(e), e.gr), V = over ? DULL : VIO, I = over ? DULL : LIL, X = over ? DULL : WHT, big = 1 + e.on * 0.45; g.lineCap = 'round'; g.beginPath(); g.moveTo(...c[0]); g.bezierCurveTo(...c[1], ...c[2], ...c[3]);
      for (const [col, al, w] of [[V, 0.1, 17], [V, 0.2, 8], [I, 0.35, 3.4], [X, 0.95, 1.3]]) { g.strokeStyle = `rgba(${col},${al * lv})`; g.lineWidth = w * big; g.stroke(); }
      if (e.gr === 1) for (const t of [0.27, 0.5, 0.74]) { const p = along(c, t), r = (1.6 + 0.7 * e.on) * Math.min(1.4, (e.a.p[3] + e.b.p[3]) / 2); shine(p[0], p[1], r * 4.5, lv * 0.8); g.fillStyle = `rgba(${X},${lv})`; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill(); }
    }
    function person(o) {
      const { p, R, b, v } = o; if (v < 0.02) return;
      if (b > 0.03) { const r = R * 1.57; g.globalAlpha = v * b * (o.a < 0.5 ? 0.5 : 0.62); g.drawImage(A.soft[o.n % 3], p[0] - r, p[1] - r, r * 2, r * 2); g.globalAlpha = 1; } if (b > 0.97) return;
      const c = v * (1 - b), hot = o.kind === 'me' || o.id === sel || o.id === via, pt = o.knot.pts.map((s) => { const r = rv(s); return [p[0] + r[0] * R, p[1] - r[1] * R, r[2], s[3]]; });
      shine(p[0], p[1], R * 2.1, c * (hot ? 0.3 : 0.17)); g.strokeStyle = `rgba(${VIO},${(hot ? 0.36 : 0.34) * c})`; g.lineWidth = 0.5; g.beginPath();
      for (let i = 0, ln = o.knot.ln, st = fine ? 1 : 2; i < ln.length; i += st) { const s = pt[ln[i][0]], t = pt[ln[i][1]]; g.moveTo(s[0], s[1]); g.lineTo(t[0], t[1]); } g.stroke();
      const u = clamp(R / 32, 0.75, 1.12); for (const front of [false, true]) { g.fillStyle = `rgba(${front ? LIL : VIO},${(front ? 1 : 0.75) * c})`; g.beginPath(); for (const s of pt) if (s[2] > 0 === front) { const r = s[3] * u * (front ? 1.1 : 0.85); g.moveTo(s[0] + r, s[1]); g.arc(s[0], s[1], r, 0, 7); } g.fill(); }
      if (hot) shine(p[0], p[1], R * 0.42, c * 0.6); g.fillStyle = `rgba(${WHT},${c})`; g.beginPath(); g.arc(p[0], p[1], (hot ? 3.2 : 2.2) * u, 0, 7); g.fill();
    }
    function beam() { // the light goes only as far as the request really has: to the introducer first, and on to the person once they agree
      const a = L.edges.find((e) => e.a === me() && e.b.id === via), b = L.edges.find((e) => e.a.id === via && e.b.id === sel); if (!a || !b) return; const ca = spine(a), cb = spine(b), ez = (x) => x * x * (3 - 2 * x), at = (t) => (t < 1 ? along(ca, ez(Math.max(t, 0))) : along(cb, ez(Math.min(t - 1, 1))));
      if (light.t < light.to) for (let i = 0; i < 14; i++) { const p = at(light.t - i * 0.02); shine(p[0], p[1], 17 - i, 1 - i / 14); } else { const o = L.by[light.to >= 2 ? sel : via]; shine(o.p[0], o.p[1], o.R * 1.7, 0.9); }
    }
    function paint() {
      g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, W, H); M = qRot(q); if (!L.nodes.length) return;
      for (const o of L.nodes) o.p = P(o.pos);
      for (const o of L.nodes) {
        const mine = o.kind === 'me'; o.R = (mine ? 0.4 : o.kind === 'intro' ? 0.32 : 0.27) * (o.id === sel && o.kind === 'dest' ? 1.25 : 1) * S * o.p[3] * (sel ? 1.08 : 1);
        o.v = mine ? 1 : smooth(grow, o.kind === 'intro' ? 0.3 : 0.72, o.kind === 'intro' ? 0.5 : 1); o.b = mine ? 0 : Math.max(1 - smooth(o.a, 0.2, 0.95), (sel && o.a > 0.5 ? 0.25 : 1) * smooth(-o.p[2], -0.25, 0.85) * 0.97);
        o.s = !mine && o.a > 0.5 && o.v > 0.6 ? [o.p[0], o.p[1], o.R, o.p[2]] : null; // only what can be seen can be tapped
      }
      L.edges.forEach((e) => { if (e.priv) { e.b.p = P(e.b.pos); e.b.b = 0; } });
      g.globalCompositeOperation = 'lighter';
      if (L.nodes.length > 1) { const k = Math.max(W / 560, H / 820) * 1.22, w = 560 * k, h = 820 * k; g.globalAlpha = 0.5 * smooth(grow, 0, 0.5); g.drawImage(A.back, (W - w) / 2 + M[2] * w * 0.07, (H - h) / 2 + M[5] * h * 0.07, w, h); g.globalAlpha = 1; }
      const es = L.edges.slice().sort((a, b) => a.on - b.on || a.al - b.al); es.forEach(threads); L.nodes.slice().sort((a, b) => b.b - a.b || a.p[2] - b.p[2]).forEach(person); es.forEach(route); if (light && via && sel) beam();
      g.globalCompositeOperation = 'source-over'; const boxes = [];
      L.nodes.filter((o) => (o.s || o.kind === 'me') && o.v > 0.9).sort((a, b) => (b.id === sel) - (a.id === sel) || (b.id === via) - (a.id === via) || (b.kind === 'me') - (a.kind === 'me') || b.p[2] - a.p[2]).forEach((o) => {
        const main = o.id === sel, strong = main || o.id === via || o.kind === 'me', near = 1 - o.b; if (!sel && o.kind !== 'me' && (near < 0.8 || boxes.length > 7)) return;
        g.font = `${strong ? 600 : 500} ${main ? 16 : 12.5}px Figtree,system-ui,sans-serif`; const w = g.measureText(o.label).width / 2 + 4, y = o.p[1] + o.R * 1.12 + (main ? 20 : 15), b = [o.p[0] - w, y - 12, o.p[0] + w, y + 4];
        if (b[0] < 2 || b[2] > W - 2 || b[3] > H || boxes.some((c) => b[0] < c[2] && b[2] > c[0] && b[1] < c[3] && b[3] > c[1])) return; boxes.push(b);
        g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.lineWidth = 5; g.lineJoin = 'round'; g.strokeStyle = 'rgba(6,5,14,.85)'; g.strokeText(o.label, o.p[0], y); g.fillStyle = `rgba(240,238,250,${strong ? 1 : sel ? 0.8 : 0.4 + 0.6 * near})`; g.fillText(o.label, o.p[0], y);
      });
    }

    // ---- touch, mouse and keys
    const ptr = new Map(), gap = () => { const [a, b] = [...ptr.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); }, zoomTo = (z) => { zT = clamp(z, 0.7, 4); touched = true; if (O.calm()) zoom = zT; wake(); };
    cv.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button) return; try { cv.setPointerCapture(e.pointerId); } catch (x) { /* not capturable */ } ptr.set(e.pointerId, [e.offsetX, e.offsetY]); if (ptr.size === 2) { pinch = { d: gap(), z: zT }; drag = null; } else if (ptr.size === 1) { drag = { x: e.offsetX, y: e.offsetY, sx: e.offsetX, sy: e.offsetY, moved: false, h: [] }; spin = [0, 0]; } });
    cv.addEventListener('pointermove', (e) => {
      if (!ptr.has(e.pointerId)) return; ptr.set(e.pointerId, [e.offsetX, e.offsetY]); if (pinch) { if (ptr.size > 1) zoomTo(pinch.z * gap() / Math.max(pinch.d, 1)); return; } if (!drag) return;
      if (!drag.moved) { if (Math.hypot(e.offsetX - drag.sx, e.offsetY - drag.sy) < 8) return; drag.moved = touched = true; drag.x = e.offsetX; drag.y = e.offsetY; qT = null; }
      const k = 1 / (S * 1.9), dx = (e.offsetX - drag.x) * k, dy = (e.offsetY - drag.y) * k, t = performance.now(); turnBy(dx, dy); drag.h.push([t, dx, dy]); while (t - drag.h[0][0] > 90) drag.h.shift(); drag.x = e.offsetX; drag.y = e.offsetY; wake();
    });
    const lift = (e) => {
      if (!ptr.delete(e.pointerId)) return; if (pinch) { if (!ptr.size) pinch = null; drag = null; return; } const d = drag; drag = null; if (!d) return; if (e.type !== 'pointerup') { wake(); return; } // a second finger never counts as a tap
      if (!d.moved) { const id = hit(e.offsetX, e.offsetY); if (id) on.pick(id); else on.miss(); return; }
      const h = d.h; if (h.length > 1 && performance.now() - h[h.length - 1][0] < 60 && !O.calm()) { const s = Math.max((h[h.length - 1][0] - h[0][0]) / 1000, 0.016); spin = [1, 2].map((i) => clamp(h.reduce((a, v) => a + v[i], 0) / s, -6, 6)); } wake();
    };
    cv.addEventListener('pointerup', lift); cv.addEventListener('pointercancel', lift);
    cv.addEventListener('wheel', (e) => { e.preventDefault(); zoomTo(zT * Math.exp(-e.deltaY * 0.0014)); }, { passive: false });
    cv.addEventListener('keydown', (e) => { const k = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2] }[e.key]; if (k) { e.preventDefault(); qT = null; touched = true; turnBy(...k); wake(); } else if (e.key === '+' || e.key === '=') zoomTo(zT * 1.2); else if (e.key === '-') zoomTo(zT / 1.2); else if (e.key === 'Escape') on.miss(); });
    /** Who is under a finger: the nearest person; where two overlap, the one in front. */
    function hit(x, y) { const c = L.nodes.filter((o) => o.s).map((o) => ({ o, d: Math.hypot(o.s[0] - x, o.s[1] - y) })).filter((v) => v.d < Math.max(v.o.s[2] + 8, 24)).sort((a, b) => a.d - b.d); if (!c.length) return null; return (c[1] && c[1].d - c[0].d < 8 && c[1].o.s[3] > c[0].o.s[3] ? c[1] : c[0]).o.id; }

    const ro = window.ResizeObserver ? new ResizeObserver(size) : null; if (ro) ro.observe(cv); else window.addEventListener('resize', size);
    const io = window.IntersectionObserver ? new IntersectionObserver((l) => { seen = l[l.length - 1].isIntersecting; if (seen) wake(); }) : null; if (io) io.observe(cv);
    const vis = () => { if (!document.hidden) wake(); }; document.addEventListener('visibilitychange', vis); cv.addEventListener('contextrestored', () => { size(); wake(); });
    return { setData, select, reach, wake, hit, size, restart: () => { grow = 0; q = HOME; qT = null; },
      destroy() { if (raf) cancelAnimationFrame(raf); raf = 0; if (ro) ro.disconnect(); else window.removeEventListener('resize', size); if (io) io.disconnect(); document.removeEventListener('visibilitychange', vis); },
      info: () => ({ frames, running: !!raf, sel, via, phase, zoom, zoomTo: zT, turn: q.slice(), light: light ? { t: light.t, to: light.to } : null, fine, w: W, h: H, people: L.nodes.map((o) => ({ id: o.id, at: o.s ? o.s.slice(0, 2) : null, lit: o.a > 0.5 })), lit: L.edges.filter((e) => e.onT === 1).map((e) => [e.a.id, e.b.id]) }) };
  }

  // ---------------------------------------------------------------- state and data
  const T = { data: null, err: '', loading: false, stamp: 0, dirty: false, more: false, focus: null, sel: null, via: null, list: false, el: null, pic: null, keys: Object.create(null), fail: null, busy: null, turn: 0, since: 0, kept: false, start: null };
  O.resetHooks.push(() => { if (T.pic) T.pic.destroy(); if (T.el && T.el.parentNode) T.el.parentNode.removeChild(T.el); Object.assign(T, { data: null, err: '', loading: false, stamp: 0, dirty: false, more: false, focus: null, sel: null, via: null, list: false, el: null, pic: null, keys: Object.create(null), fail: null, busy: null, turn: T.turn + 1, since: 0, kept: false, start: null }); });
  function load() {
    if (T.loading) return; T.loading = true; T.err = ''; T.since = Date.now(); setTimeout(show, 6200); const turn = T.turn; // an answer that comes after signing out belongs to nobody
    const q = T.focus ? '?focus=' + encodeURIComponent(T.focus) : '?introducers=' + (T.more ? 12 : 8) + '&perIntroducer=' + (T.more ? 6 : 4), asked = q;
    O.call('GET', '/v1/network/tree' + q).then((j) => { if (turn !== T.turn) return; T.loading = false; T.asked = asked; take(j); }, (e) => { if (turn !== T.turn) return; T.loading = false; T.stamp = Date.now(); T.err = O.explain(e) || 'The network could not be loaded.'; show(); });
  }
  function take(j) {
    const before = T.sel && latest(T.sel); T.data = j; T.stamp = Date.now(); T.dirty = false; if (!T.focus && !T.more) O.warmSet('tree', { me: j.me, introducers: j.introducers, destinations: [] }); // only your own connections stay on the phone: whether someone else may still be shown to you is the server's to say, every time
    if (T.sel && !who(T.sel)) { T.sel = T.via = null; T.fail = null; }
    if (T.pic) { T.pic.setData(j); if (T.sel) { const l = latest(T.sel), moved = (before && before.state) !== (l && l.state); if (l && LIVE.test(l.state)) T.via = l.introducerId; aimAt(true, moved); } else T.pic.select(null, null, '', true); }
    show();
  }
  function who(id) { if (!T.data || !id) return null; const k = id.slice(2); return id[0] === 'i' ? T.data.introducers.find((i) => i.id === k) || null : T.data.destinations.find((d) => d.username === k) || null; }
  const intro = (id) => who('i:' + id), ways = (d) => routesOf(d).filter((r) => intro(r.introducerId));
  /** Your own newest request to this person, as the server records it (an older server only says whether one is open). */
  function latest(id) { const d = id && id[0] === 'd' && who(id); if (!d) return null; const l = d.latest !== undefined ? d.latest : d.request ? { id: null, state: d.request.state, introducerId: d.introducerId } : null; return l && intro(l.introducerId) ? l : null; }
  const reachOf = (st) => (st === 'pending_connector' ? 1 : st === 'pending_target' || st === 'accepted' ? 2 : 0);
  function stateNow() { const l = latest(T.sel); return l && l.introducerId === T.via ? l.state : ''; }
  function aimAt(keep, move) { if (!T.pic) return; const st = stateNow(); T.pic.select(T.sel, T.via, st, keep); T.pic.reach(reachOf(st), move); }
  function choose(id, via) {
    const w = who(id); T.fail = null; T.sel = w ? id : null; T.via = null;
    if (w && id[0] === 'd') { const l = latest(id); T.via = l && (LIVE.test(l.state) || l.state === 'accepted') ? l.introducerId : via || (ways(w)[0] || {}).introducerId; }
    aimAt(false, false); show(); if (T.sel) reveal();
  }
  /** Someone was chosen: what you can do about them comes into view by itself, if it is behind the bottom bar. */
  function reveal() {
    const p = T.el && T.el.querySelector('.cs-panel'), bar = document.querySelector('nav.tabs'); if (!p || p.hidden || !p.offsetHeight) return;
    const b = bar && bar.getBoundingClientRect(), edge = b && b.top > innerHeight / 2 ? b.top : innerHeight, over = p.getBoundingClientRect().bottom - edge + 8;
    if (over > 0) window.scrollBy({ top: over, behavior: O.calm() ? 'auto' : 'smooth' });
  }

  // ---------------------------------------------------------------- words around the picture
  const photo = (p, big) => { const u = p && p.avatarUrl && O.avatarUrl(p.avatarUrl), c = 'cs-av' + (big ? ' big' : ''); return u ? '<img class="' + c + '" src="' + esc(u) + '" alt="" referrerpolicy="no-referrer" decoding="async" data-in="' + esc(initials(p.displayName)) + '">' : '<span class="' + c + '" aria-hidden="true">' + esc(initials(p && p.displayName)) + '</span>'; };
  const people = (n) => n + (n === 1 ? ' person' : ' people'), chance = (r) => (r && r.chance && O.CHANCE[r.chance.band]) || '';
  const button = (label, act, attrs, cls) => '<button type="button" class="' + (cls || 'cs-go') + '" data-do="' + act + '"' + Object.keys(attrs || {}).map((k) => ' data-' + k + '="' + esc(attrs[k]) + '"').join('') + (T.busy ? ' disabled' : '') + '>' + label + '</button>';
  function panel() {
    const d = T.data; if (!d || !d.introducers.length || !d.destinations.length) return '';
    const p = who(T.sel);
    if (!p) { const n = d.introducers.filter((i) => i.reachable > 0).length, more = d.more && !T.more && !T.focus; return '<p class="cs-line">' + (T.focus ? '<b>' + esc(first(d.introducers[0].displayName)) + '</b> can introduce you to ' + people(d.destinations.length) + '. ' : d.more ? '<b>' + people(d.destinations.length) + '</b> your connections can introduce you to. ' : '<b>' + people(n) + ' you know</b> can introduce you to ' + (d.destinations.length === 1 ? 'one other' : d.destinations.length + ' others') + '. ') + REST + '</p>' + (more ? button('Show more people', 'conMore', {}, 'cs-quiet') : ''); }
    const here = d.destinations.filter((x) => ways(x).some((r) => r.introducerId === p.id)).length, nm = esc(first(p.displayName)), top = (sub) => '<div class="cs-who">' + photo(p, true) + '<div><h2>' + esc(p.displayName) + '</h2>' + (sub ? '<p>' + esc(sub) + '</p>' : '') + '</div></div>';
    if (T.sel[0] === 'i') return top((O.STRENGTH[p.tie.band] || '') + (p.tie.band === 'new' ? '' : ' connection')) + '<p class="cs-line">' + (p.reachable ? nm + ' can introduce you to <b>' + people(p.reachable) + '</b>.' + (here ? ' Tap one of them.' : '') : nm + ' has no one new to introduce you to right now.') + '</p>' + (p.reachable > here && !T.focus ? button('Show all ' + p.reachable, 'conFocus', { id: p.id }, 'cs-quiet') : '');
    const rs = ways(p), r = rs.find((x) => x.introducerId === T.via) || rs[0], i = intro(r.introducerId), f = esc(first(i.displayName)), l = latest(T.sel), st = stateNow(), locked = l && (LIVE.test(l.state) || l.state === 'accepted');
    const say = { pending_connector: '<b>Request sent.</b> ' + f + ' decides first.', pending_target: '<b>' + f + ' agreed.</b> ' + nm + ' decides next.', accepted: '<b>You are introduced.</b> Everyone agreed.', declined: '<b>This ended with a decline.</b> Nothing was shared.', expired: '<b>No answer arrived in time.</b> Nothing was shared.' }[st];
    const pick = rs.length > 1 && !locked;
    return top(p.headline) + (say ? '<p class="cs-line">' + say + '</p>' : pick ? '<p class="cs-line">' + rs.length + ' people you know can introduce you.</p>' : '<p class="cs-line">' + (chance(r) ? '<b>' + esc(chance(r)) + '</b> through ' : 'Through ') + esc(i.displayName) + '.</p>') +
      (pick ? '<div class="cs-routes" role="group" aria-label="Choose who to ask">' + rs.map((x) => '<button type="button" data-do="conRoute" data-id="' + esc(x.introducerId) + '" aria-pressed="' + (x.introducerId === T.via) + '">' + esc(first(intro(x.introducerId).displayName)) + '<small>' + esc(chance(x) || 'Route') + '</small></button>').join('') + '</div>' : '') +
      (T.fail && T.fail.id === T.sel ? '<p class="cs-line cs-err" role="alert">' + esc(T.fail.text) + '</p>' : '') +
      (T.busy === 'ask' ? '<button type="button" class="cs-go" disabled>Sending…</button>' : !st || st === 'expired' ? button(T.fail && T.fail.id === T.sel ? 'Try again' : st ? 'Ask again' : 'Ask for introduction', 'conAsk') : LIVE.test(st) && l.id ? button('Cancel request', 'conCancel', {}, 'cs-quiet') : '');
  }
  function rows() {
    const row = (id, p, sub) => '<button type="button" class="cs-row" data-do="conPick" data-id="' + esc(id) + '">' + photo(p) + '<span>' + esc(p.displayName) + '<small>' + esc(sub) + '</small></span></button>', d = T.data;
    return '<h2>People you could meet</h2>' + d.destinations.map((p) => { const rs = ways(p), l = latest('d:' + p.username), r = rs[0]; if (!r) return ''; return row('d:' + p.username, p, l && LIVE.test(l.state) ? 'Request sent' : (chance(r) ? chance(r) + ' through ' : 'Through ') + first(intro(r.introducerId).displayName) + (rs.length > 1 ? ', ' + rs.length + ' routes' : '')); }).join('') +
      '<h2>People who can introduce you</h2>' + d.introducers.map((p) => row('i:' + p.id, p, p.reachable ? 'Can introduce you to ' + people(p.reachable) : 'No one new right now')).join('');
  }
  /** What to say instead of the picture: loading, nothing yet, or a failure. */
  function note() {
    if (!T.data && (!T.err || O.waking())) return ['', T.loading && Date.now() - T.since > 6000 || T.err ? 'Olora is waking up. Your network appears here in a moment.' : 'Finding who can introduce you…', ''];
    if (!T.data) return T.err ? ['Can’t reach your network', T.err, button('Try again', 'conRetry')] : ['', 'Finding who can introduce you…', ''];
    if (T.data.destinations.length) return null;
    const known = (state.conns || []).some((c) => c.status === 'confirmed');
    return known || T.data.introducers.length ? ['No introductions yet', 'The people you know can’t introduce you to anyone new right now. New routes appear here by themselves.', ''] : ['Start with one connection', 'Once someone you know confirms you, the people they can introduce you to appear here.', button('Find people', 'tab', { k: 'search' })];
  }
  const put = (e, html) => { if (e._html !== html) { const a = document.activeElement, key = a && e.contains(a) && a.getAttribute('data-do') ? [a.getAttribute('data-do'), a.getAttribute('data-id')] : null; e._html = html; e.innerHTML = html; if (key) { const n = [].find.call(e.querySelectorAll('[data-do]'), (b) => b.getAttribute('data-do') === key[0] && b.getAttribute('data-id') === key[1]); if (n) n.focus({ preventScroll: true }); } } };
  function show() {
    const h = T.el; if (!h) return; const $ = (s) => h.querySelector(s), n = note(), list = T.list || !T.pic, ready = !n;
    h.classList.toggle('picked', ready && !list && !!T.sel);
    put($('.cs-panel'), panel()); $('.cs-panel').hidden = !ready; put($('.cs-list'), ready && list ? rows() : ''); $('.cs-list').hidden = !(ready && list); $('canvas').hidden = !T.pic || (ready && list);
    put($('.cs-note'), n ? (n[0] ? '<h2>' + esc(n[0]) + '</h2>' : '') + '<p>' + esc(n[1]) + '</p>' + n[2] : ''); $('.cs-note').hidden = !n; $('.cs-note').setAttribute('role', T.err && !T.data ? 'alert' : 'status');
    $('.cs-back').hidden = !ready || (list && !T.focus) || !(T.sel || T.focus); $('.cs-listb').hidden = !ready || !T.pic; $('.cs-listb').setAttribute('aria-pressed', String(T.list));
    if (T.data) $('canvas').setAttribute('aria-label', 'Your introduction network: ' + people(T.data.introducers.length) + ' you know and ' + people(T.data.destinations.length) + ' they can introduce you to. Arrow keys turn it, plus and minus zoom. The list button shows the same people as text.');
  }
  const ICON = (d) => '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="' + d + '"/></svg>';
  function build() {
    const h = document.createElement('section'); h.className = 'constel'; h.setAttribute('aria-label', 'Your introduction network');
    h.innerHTML = '<div class="cs-stage"><canvas tabindex="0" role="img" aria-label="Your introduction network"></canvas><button type="button" class="cs-back" data-do="conBack" hidden>← Whole network</button><div class="cs-tools"><button type="button" data-do="introStart">' + ICON('M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13m5 11.500 4.500 4.500') + '<span class="sr">Start an introduction: search for a person</span></button><button type="button" class="cs-listb" data-do="conList" aria-pressed="false">' + ICON('M8 6.500h12M8 12h12M8 17.500h12M4 6.500h.01M4 12h.01M4 17.500h.01') + '<span class="sr">Show as a list</span></button></div><div class="cs-list" hidden></div><div class="cs-note" role="status"></div></div><div class="cs-panel" aria-live="polite" hidden></div>';
    h.addEventListener('error', (e) => { const im = e.target; if (im.tagName !== 'IMG') return; const s = document.createElement('span'); s.className = im.className; s.setAttribute('aria-hidden', 'true'); s.textContent = im.getAttribute('data-in'); im.replaceWith(s); }, true); // a photo that does not load falls back to initials
    T.el = h; let pic = null; try { pic = create(h.querySelector('canvas'), { pick, miss: () => { if (T.sel) choose(null); } }); } catch (x) { pic = null; } T.pic = pic; if (pic) { pic.setData(T.data || T.start || { introducers: [], destinations: [] }); if (!T.data) pic.select(null, null, '', true); } // before the first answer: you, alone, never an empty stage
  }
  function pick(id) {
    O.haptic('select');
    if (T.sel && T.sel[0] === 'd' && id[0] === 'i' && ways(who(T.sel)).some((r) => 'i:' + r.introducerId === id)) { const l = latest(T.sel); if (!(l && (LIVE.test(l.state) || l.state === 'accepted'))) O.DO.conRoute({ getAttribute: () => id.slice(2) }); return; } // on someone's routes, tapping an introducer picks that route
    if (id !== T.sel) choose(id);
  }

  // ---------------------------------------------------------------- buttons
  const DO = O.DO;
  DO.conRetry = () => { load(); show(); };
  DO.conMore = () => { T.more = true; load(); };
  DO.conList = () => { T.list = !T.list; show(); if (!T.list && T.pic) T.pic.size(); };
  DO.conPick = (b) => { T.list = false; pick(b.getAttribute('data-id')); show(); if (T.pic) T.pic.size(); const p = T.el.querySelector('.cs-panel h2'); if (p) { p.tabIndex = -1; p.focus({ preventScroll: true }); } if (!T.pic) T.el.querySelector('.cs-panel').scrollIntoView({ block: 'nearest' }); };
  DO.conRoute = (b) => { T.via = b.getAttribute('data-id'); T.fail = null; aimAt(true, false); show(); };
  DO.conFocus = (b) => { T.focus = b.getAttribute('data-id'); choose(null); load(); };
  DO.conBack = () => { if (T.sel) choose(null); else if (T.focus) { T.focus = null; load(); } };
  /** Ask, through the existing request endpoint. Nothing is shown as sent until the server says so; a retry repeats the same key, so it can never send twice. */
  DO.conAsk = () => {
    const id = T.sel, p = who(id), via = T.via; if (T.busy || !p || id[0] !== 'd' || !via) return; const k = id + '|' + via, key = T.keys[k] || (T.keys[k] = O.uuid()); T.busy = 'ask'; T.fail = null; show();
    O.run(() => O.call('POST', '/v1/introductions', { connectorId: via, targetUsername: p.username, message: 'I would like to meet ' + p.displayName + '. Could you introduce us?' }, { idem: key }).then((j) => {
      delete T.keys[k]; T.busy = null; const i = j.introduction, d = who(id); if (d) { d.latest = { id: i.id, state: i.status, introducerId: via }; d.request = LIVE.test(i.status) ? { state: i.status } : null; }
      T.dirty = true; O.stale('intros', 'inbox'); O.haptic('success'); if (T.sel === id) aimAt(true, true); show();
    }, (e) => { T.busy = null; if (e && /^(INVALID_INPUT|NOT_ELIGIBLE|DUPLICATE_OPEN|COOLDOWN|TOO_MANY_OPEN|IDEMPOTENCY_CONFLICT)$/.test(e.code)) { delete T.keys[k]; T.dirty = true; } T.fail = { id, text: O.explain(e) || 'Not sent. Try again.' }; O.haptic('warning'); show(); }), 'conAsk');
  };
  DO.conCancel = () => {
    const id = T.sel, l = latest(id); if (T.busy || !l || !l.id) return; T.busy = 'cancel'; show();
    O.run(() => O.call('POST', '/v1/introductions/' + encodeURIComponent(l.id) + '/transitions', { action: 'requester_cancel' }, { idem: O.uuid() }).then(() => { T.busy = null; const d = who(id); if (d) { d.latest = null; d.request = null; } T.dirty = true; O.stale('intros', 'inbox'); if (T.sel === id) aimAt(true, false); O.toast('Request cancelled.', true); show(); },
      (e) => { T.busy = null; T.dirty = true; T.fail = { id, text: O.explain(e) || 'Not cancelled. Try again.' }; show(); }), 'conCancel');
  };

  // ---------------------------------------------------------------- mounting (the element is kept between page redraws, so the view is never lost)
  let seenList = null;
  O.afterRender.push((root) => {
    const slot = root.querySelector('.constel-slot'); if (!slot) return;
    if (!T.data && !T.kept) { T.kept = true; const k = O.warmGet('tree'); if (k && Array.isArray(k.introducers)) T.start = k; } // you and the people you know, at once; who they can introduce you to follows from the server
    if (!T.el) build(); slot.appendChild(T.el); show(); if (T.pic) T.pic.wake();
    if (state.list !== seenList) { if (seenList && T.data) T.dirty = true; seenList = state.list; } // someone answered: ask the server where the request is now
    if (!T.loading && !T.busy && (T.dirty || (!T.data && !T.err) || Date.now() - T.stamp > 60000)) load();
  });
  O.constellation = { layout, info: () => (T.pic ? T.pic.info() : null), hit: (x, y) => (T.pic ? T.pic.hit(x, y) : null) };
  // the moment the server answers again, a failed picture is asked for once more
  const again = O.discoverRetry; O.discoverRetry = () => { if (again) again(); if (!T.data || T.err) T.stamp = 0; T.err = ''; };
}());
