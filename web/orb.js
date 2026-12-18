// The connection orb: a precise, faceted 3D globe of you and the people you are connected to, or of the
// paths from you to one person. It draws only what the screen around it already says in words. People further than one step away
// are never named: they are unnamed dots. A small projection engine on a plain canvas: no libraries, nothing downloaded.
//
// Geometry, not atmosphere: a faceted graphite shell with flat, restrained lighting and a little violet. It rests perfectly still.
// It moves only when you touch it or when the list of people really changes: no idle spin, no breathing, no travelling lights.
// Frames are drawn only while the orb is on screen and something is moving.
(function (O) {
  'use strict';
  var esc = O.esc, state = O.state;
  var MAX_NODES = 48, SPIN = 0.16, TAU = Math.PI * 2, GOLDEN = 2.399963229, LENS = 3.2, STEPS = 22;
  // How a thrown orb behaves. FRICTION is the time (s) in which its speed falls to about a third, close to a phone's own scrolling.
  var FRICTION = 0.5, TOP = 9, WINDOW = 90, HOLD = 1600, POP = 200; // TOP rad/s; WINDOW ms of finger movement give the throw its speed
  var STAGGER = 45, SETTLE = 750; // entrance: each person arrives a moment after the one before
  var INK = '244,242,238', STAGE = '23,23,26'; // porcelain on graphite, in both themes
  var still = { get matches() { return (function () { try { if (localStorage.getItem('olora.motion') === 'reduce') return true; } catch (e) { /* storage unavailable */ } return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); })(); } }; // the device setting, or Profile → Settings → Reduce motion
  var wanted = Object.create(null), orbs = Object.create(null), images = Object.create(null), globes = Object.create(null);

  function wakeAll() { Object.keys(orbs).forEach(function (k) { orbs[k].wake(); }); }
  function picture(url) {
    var src = O.avatarUrl(url); if (!src) return null;
    var i = images[src];
    if (!i) { i = images[src] = new Image(); i.referrerPolicy = 'no-referrer'; i.onload = wakeAll; i.src = src; }
    return i.complete && i.naturalWidth ? i : null;
  }
  function short(name) { var first = String(name).trim().split(/\s+/)[0] || '?'; return first.length > 12 ? first.slice(0, 11) + '…' : first; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function ink(alpha) { return 'rgba(' + INK + ',' + alpha + ')'; }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  /** An angle brought to between half a turn left and half a turn right. */
  function wrap(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
  /** The speed of a finger over its last few moments, in pixels a second. A finger that rested before lifting throws nothing. */
  function flick(trail, now) {
    var last = trail[trail.length - 1], first = last, i;
    if (!last || now - last.t > WINDOW) return 0;
    for (i = trail.length - 2; i >= 0 && last.t - trail[i].t <= WINDOW; i--) first = trail[i];
    return last.t - first.t < 8 ? 0 : (last.x - first.x) / (last.t - first.t) * 1000;
  }
  /** 0 → 1 with a small overshoot, like something light settling into place. */
  function settle(t) { return t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.exp(-6.2 * t) * Math.cos(6.4 * t); }

  /** Evenly spread points on the unit sphere: the surface of the globe. */
  function globe(count) {
    if (globes[count]) return globes[count];
    var out = [];
    for (var i = 0; i < count; i++) { var y = 1 - 2 * (i + 0.5) / count, r = Math.sqrt(1 - y * y), a = i * GOLDEN; out.push(r * Math.sin(a), y, r * Math.cos(a)); }
    return (globes[count] = out);
  }
  /** An icosahedron divided once: 42 points and 80 flat triangles, built once and shared. */
  var shellMesh = null;
  function shell() {
    if (shellMesh) return shellMesh;
    var t = (1 + Math.sqrt(5)) / 2, v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(function (q) { var l = Math.hypot(q[0], q[1], q[2]); return [q[0] / l, q[1] / l, q[2] / l]; });
    var f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]], cache = {}, out = [];
    function half(i, j) { var key = i < j ? i + '_' + j : j + '_' + i; if (cache[key] !== undefined) return cache[key]; var a = v[i], b = v[j], x = a[0] + b[0], y = a[1] + b[1], z = a[2] + b[2], l = Math.hypot(x, y, z); v.push([x / l, y / l, z / l]); return (cache[key] = v.length - 1); }
    f.forEach(function (q) { var a = half(q[0], q[1]), b = half(q[1], q[2]), c = half(q[2], q[0]); out.push(q[0], a, c, q[1], b, a, q[2], c, b, a, b, c); });
    var flat = []; v.forEach(function (q) { flat.push(q[0], q[1], q[2]); });
    return (shellMesh = { v: flat, f: out });
  }
  /** A soft round light, drawn once and reused for every travelling pulse. */
  var glowSprite = null;
  function glow() {
    if (glowSprite) return glowSprite;
    var c = document.createElement('canvas'); c.width = c.height = 48;
    var g = c.getContext('2d'), f = g.createRadialGradient(24, 24, 0, 24, 24, 24);
    f.addColorStop(0, ink(1)); f.addColorStop(0.16, ink(0.9)); f.addColorStop(0.42, ink(0.22)); f.addColorStop(1, ink(0));
    g.fillStyle = f; g.fillRect(0, 0, 48, 48);
    return (glowSprite = c);
  }

  // ---------------------------------------------------------------- layouts, in a sphere of radius 1
  /** A curve from a to b that bows through c, sampled once in 3D so that it turns with the globe. */
  function curve(a, b, c) {
    var out = [];
    for (var i = 0; i <= STEPS; i++) {
      var t = i / STEPS, u = 1 - t;
      out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1], u * u * a[2] + 2 * u * t * c[2] + t * t * b[2]]);
    }
    return out;
  }
  function mid(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]; }
  /** You in the middle, your connections spread evenly over the sphere. */
  function around(data) {
    var people = data.people.slice(0, MAX_NODES), n = people.length;
    var nodes = [{ at: [0, 0, 0], name: 'You', avatar: data.me.avatar, size: 1.3, you: true }], links = [];
    people.forEach(function (p, i) {
      var y = n === 1 ? 0.45 : (1 - 2 * (i + 0.5) / n) * 0.82;
      if (n < 8 && Math.abs(y) < 0.45) y = i % 2 ? -0.45 : 0.45; // with few people, nobody passes straight behind "You"
      var r = Math.sqrt(1 - y * y), a = i * (n < 8 ? TAU / n : GOLDEN);
      var near = p.active === true ? 0.9 : 1; // people you have switched introductions on for sit a little closer to you (a real setting, nothing more)
      var at = [r * Math.sin(a) * near, y * near, r * Math.cos(a) * near], m = mid(nodes[0].at, at);
      nodes.push({ at: at, name: p.name, avatar: p.avatar, size: p.active === true ? 1.06 : 0.94, person: p });
      links.push({ a: 0, b: nodes.length - 1, known: true, step: 0, path: curve(nodes[0].at, at, [m[0] - at[2] * 0.3, m[1] + 0.06, m[2] + at[0] * 0.3]) });
    });
    return { nodes: nodes, links: links, steps: 1 };
  }
  /** You on the left, the person on the right, the people who lead to them on rings in between. */
  function between(data) {
    var nodes = [{ at: [-0.98, 0, 0], name: 'You', avatar: data.me.avatar, size: 1.3, you: true }, { at: [0.98, 0, 0], name: data.target.name, avatar: data.target.avatar, size: 1.3, target: true }], links = [], steps = 1;
    var via = data.people.filter(function (p) { return p.hops > 1; });
    function join(a, b, known, step) {
      var A = nodes[a].at, B = nodes[b].at, m = mid(A, B), lift = a === 0 && b === 1 ? 0.55 : 0;
      links.push({ a: a, b: b, known: known, step: step, path: curve(A, B, [m[0], m[1] * 1.35 - lift, m[2] * 1.35]) });
      steps = Math.max(steps, step + 1);
    }
    if (data.people.some(function (p) { return p.hops === 1; })) join(0, 1, true, 0);
    via.forEach(function (p, i) {
      var a = via.length === 1 ? 0.5 : i / via.length * TAU + 0.5, far = p.hops > 2, ring = via.length === 1 ? 0.46 : 0.74, x = far ? -0.38 : 0;
      var me = nodes.push({ at: [x, ring * Math.sin(a), ring * Math.cos(a)], name: p.name, avatar: p.avatar, size: 1, person: p }) - 1;
      join(0, me, true, 0);
      if (far) {
        var hidden = nodes.push({ at: [0.42, ring * 0.8 * Math.sin(a), ring * 0.8 * Math.cos(a)], hidden: true, size: 0.36 }) - 1;
        join(me, hidden, false, 1); join(hidden, 1, false, 2);
      } else join(me, 1, true, 1);
    });
    return { nodes: nodes, links: links, steps: steps };
  }

  // ---------------------------------------------------------------- one orb: kept across screen redraws so it never jumps
  function create() {
    var el = document.createElement('div'); el.className = 'orb';
    el.innerHTML = '<canvas class="orb-canvas" tabindex="0" role="img"></canvas><button type="button" class="orb-pause"></button><div class="orb-foot"><div class="orb-info" aria-live="polite"></div></div>';
    var canvas = el.querySelector('canvas'), info = el.querySelector('.orb-info'), pause = el.querySelector('.orb-pause'), g = canvas.getContext('2d');
    var data = null, scene = null, signature = '', selected = -1, hover = -1;
    // The camera: it turns (yaw), tips (pitch) and leans in (zoom). Each follows its goal like a damped spring.
    var angle = 0.6, speed = 0, tilt = -0.2, restTilt = -0.2, goal = null, turn = 0, zoom = 1, zoomSpeed = 0;
    var paused = still.matches, born = 0, last = 0, clock = 0, frame = 0, visible = true, drag = null, frames = 0, shown = [];
    var ripple = null, landing = false, pending = false, lastA = null, front = -1, lastDetent = 0, touched = performance.now(), userTurning = false, slow = 0, quality = 1, font = 'sans-serif';
    // coast: gliding to a chosen resting place after a throw. pop: the small swell that goes with each tick.
    var coast = null, pop = null, restUntil = 0, spinUp = 1, radius = 140;
    // live changes: when the list of people changes while the orb is open, new people grow in, others glide to their new places, leavers fade.
    var liveUntil = 0, ghosts = [];

    function moving(now) {
      return drag !== null || goal !== null || coast !== null || pop !== null || Math.abs(speed) > 0.004 || Math.abs(zoom - zoomGoal()) > 0.002 || Math.abs(zoomSpeed) > 0.004 ||
        now - born < SETTLE + STAGGER * 14 + 100 || ripple !== null || now < liveUntil || ghosts.length > 0;
    }
    function zoomGoal() { return selected >= 0 ? 1.07 : drag && drag.moved ? 1.03 : 1; }
    function touch() { touched = performance.now(); }
    function wake() { if (!frame && el.isConnected && visible && !document.hidden) { last = 0; frame = requestAnimationFrame(step); } }
    function step(now) {
      frame = 0; if (!el.isConnected || !visible || document.hidden || !scene) return;
      // Under a finger, or still moving from one, it draws on every refresh of the screen (90 or 120 a second on many phones).
      // Turning by itself, 60 is enough, and half that once nobody has touched it for a while, to spare the battery.
      var held = drag !== null || goal !== null || coast !== null || userTurning;
      var calm = !held && now - touched > 30000;
      if (!held && last && now - last < (calm ? 30 : 13)) { frame = requestAnimationFrame(step); return; }
      var gap = last ? now - last : 16, dt = Math.min(0.05, gap / 1000); last = now;
      // A phone that cannot keep up gets a lighter globe and a smaller drawing surface.
      slow = !calm && gap > 28 && gap < 200 ? slow + 1 : Math.max(0, slow - 1);
      if (quality === 1 && slow > 30) quality = 0.55;
      if (!born) born = still.matches ? now - 10000 : now;
      if (!paused) clock += dt;
      if (coast !== null) {
        // Gliding after a throw: it starts at the finger's speed and eases into place without turning back.
        angle += (coast.to - angle) * (1 - Math.exp(-dt / coast.tau));
        if (Math.abs(coast.to - angle) < 0.006) { angle = coast.to; coast = null; landing = true; }
      } else if (goal !== null) {
        var d = goal - angle;
        if (still.matches) { angle = goal; goal = null; turn = 0; }
        else {
          turn += (d * 70 - turn * 15) * dt; angle += turn * dt;
          if (Math.abs(d) < 0.006 && Math.abs(turn) < 0.05) { angle = goal; goal = null; turn = 0; if (userTurning) landing = true; }
        }
      } else if (!drag) {
        angle += speed * dt; speed *= Math.exp(-dt / FRICTION); if (Math.abs(speed) <= 0.02) { speed = 0; userTurning = false; }
        tilt += (restTilt - tilt) * Math.min(1, dt * 2.5);
      }
      if (still.matches) { zoom = zoomGoal(); zoomSpeed = 0; }
      else { zoomSpeed += ((zoomGoal() - zoom) * 90 - zoomSpeed * 16) * dt; zoom += zoomSpeed * dt; }
      draw(now);
      // The landing frame is still checked for a person reaching the front, and the landing tap comes after that tick (it used to be skipped: a throw that settles in one slow frame gave no tick at all).
      if (userTurning || landing) detent(now);
      if (landing) { landing = false; land(now); }
      if (moving(now)) frame = requestAnimationFrame(step);
    }
    /** While you turn it, a very light tick each time another person comes to the front. */
    function frontNow() { var best = -1, z = -9; shown.forEach(function (p, n) { if (p.node.person && p.z > z) { z = p.z; best = n; } }); return best; }
    // People passed between two frames, counted from the angle travelled (each person is in front at yaw atan2(-x, z)),
    // so a slow frame or a whole turn between samples still counts: sampling who is in front alone missed those.
    function passed(a0, a1) {
      if (a0 === null || data.kind !== 'mine' || a0 === a1) return 0;
      var lo = Math.min(a0, a1), hi = Math.max(a0, a1), c = 0;
      scene.nodes.forEach(function (nd) { if (!nd.person) return; var t = Math.atan2(-nd.at[0], nd.at[2]); c += Math.floor((hi - t) / TAU) - Math.floor((lo - t) / TAU); });
      return c;
    }
    function detent(now) {
      var best = frontNow(), crossed = passed(lastA, angle); lastA = angle;
      if (front < 0) { front = best; pending = false; return; }
      if (best !== front || crossed > 0) pending = true;
      front = best;
      // Never closer together than a hand can tell apart: a fast throw gives a light rattle, not a buzz.
      // A crossing inside the 70 ms gap is deferred (pending), not dropped.
      if (!pending || now - lastDetent <= 70) return;
      pending = false; lastDetent = now; O.haptic('detent'); if (!still.matches) pop = { n: best, at: now };
    }
    /** It has come to rest where your throw took it: one firmer tap, and the person in front swells with it. */
    function land(now) {
      userTurning = false; speed = 0; spinUp = 0; restUntil = now + HOLD; pending = false; lastA = null;
      O.haptic('select'); if (front >= 0 && !still.matches) pop = { n: front, at: now };
    }
    /** The turn that shows a person: beside "You" rather than behind it. */
    function facing(n) { var at = scene.nodes[n].at; return Math.atan2(-at[0], at[2]) + 0.55; }
    /** The finger has left. With people to stop at, the throw ends with one of them in front; otherwise it just runs down. */
    function release(v) {
      speed = clamp(v, -TOP, TOP);
      if (still.matches || paused) { speed = 0; userTurning = false; return; } // stopped means stopped
      var ids = []; scene.nodes.forEach(function (n, i) { if (n.person) ids.push(i); });
      if (data.kind !== 'mine' || ids.length < 3) { if (Math.abs(speed) <= 0.02) { speed = 0; userTurning = false; } return; }
      var end = angle + speed * FRICTION, miss = Math.PI; // where it would stop by itself
      ids.forEach(function (n) { var off = wrap(facing(n) - end); if (Math.abs(off) < Math.abs(miss)) miss = off; });
      var to = end + miss, way = to - angle;
      if (Math.abs(speed) > 0.8 && way * speed > 0) coast = { to: to, tau: clamp(way / speed, 0.18, 0.75) };
      else { goal = to; turn = speed; } // a slow release, or a stop just behind: a spring settles it
      speed = 0;
    }
    /** Rotates a point and projects it. Your own connections turn upright; a route turns about the line to the person. */
    function projector(w, h) {
      var mine = data.kind === 'mine'; // the clock stands still while the orb is paused, so nothing jumps
      var yaw = mine ? angle : Math.sin(clock * 0.45) * 0.24, roll = mine ? 0 : angle, pitch = tilt + Math.sin(clock * 0.33) * 0.05;
      var cr = Math.cos(roll), sr = Math.sin(roll), cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      var R = Math.max(40, Math.min(w / 2 - 30, h / 2 - 34)) * zoom;
      return { R: R, cx: w / 2, cy: h / 2, at: function (x, y, z, out) {
        var a = y * cr - z * sr, b = y * sr + z * cr; y = a; z = b;
        a = x * cy + z * sy; b = -x * sy + z * cy; x = a; z = b;
        a = y * cp - z * sp; b = y * sp + z * cp; y = a; z = b;
        var k = LENS / (LENS - z);
        out.x = w / 2 + x * R * k * 0.88; out.y = h / 2 + y * R * k * 0.88; out.z = z; out.k = k;
        return out;
      } };
    }
    /** The shell: an icosphere of 80 flat facets. Back facets show only as faint edges; front facets are lit flat from the upper left, graphite with a violet cast, edges crisp. */
    function sphere(cam, appear) {
      var cx = cam.cx, cy = cam.cy, R = cam.R * 0.98, mesh = shell(), V = mesh.v, F = mesh.f, P = [], i, p;
      for (i = 0; i < V.length; i += 3) P.push(cam.at(V[i], V[i + 1], V[i + 2], {}));
      g.lineJoin = 'round'; g.lineWidth = 1;
      var front = [];
      for (i = 0; i < F.length; i += 3) {
        var a = P[F[i]], b = P[F[i + 1]], c = P[F[i + 2]], z = (a.z + b.z + c.z) / 3;
        if (z >= 0) { front.push(i, z); continue; }
        g.strokeStyle = ink(0.045 * appear); g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(c.x, c.y); g.closePath(); g.stroke();
      }
      for (var k = 0; k < front.length; k += 2) {
        i = front[k]; var A = P[F[i]], B = P[F[i + 1]], C = P[F[i + 2]], m = cam.R * 0.88 * ((A.k + B.k + C.k) / 3);
        var nx = ((A.x + B.x + C.x) / 3 - cx) / m, ny = ((A.y + B.y + C.y) / 3 - cy) / m, nz = front[k + 1], n = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        var lit = Math.max(0, (nx * -0.42 + ny * -0.52 + nz * 0.74) / n), t = lit * lit;
        g.fillStyle = 'rgba(' + Math.round(26 + t * 62) + ',' + Math.round(26 + t * 54) + ',' + Math.round(34 + t * 112) + ',' + (0.9 * appear) + ')';
        g.strokeStyle = 'rgba(' + (t > 0.35 ? '196,186,255' : INK) + ',' + ((0.07 + t * 0.2) * appear) + ')';
        g.beginPath(); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); g.lineTo(C.x, C.y); g.closePath(); g.fill(); g.stroke();
      }
      g.strokeStyle = 'rgba(150,134,255,' + 0.34 * appear + ')'; g.lineWidth = 1.25; g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.stroke(); // a crisp rim
    }
    /** Two thin orbits crossing the globe, with a small bead travelling on each. */
    function orbits(cam, appear, behind) {
      [[1.16, 0.38, 0.22, 0.0], [1.09, -0.62, -0.17, 2.6]].forEach(function (o, n) {
        var prev = null, p;
        g.lineWidth = 1;
        for (var i = 0; i <= 64; i++) {
          var a = i / 64 * TAU, x = Math.cos(a) * o[0], z = Math.sin(a) * o[0];
          p = cam.at(x * Math.cos(o[1]), x * Math.sin(o[1]) + z * 0.16 * (n ? -1 : 1), z, {});
          if (prev && (p.z + prev.z < 0) === behind) { g.strokeStyle = ink((behind ? 0.05 : 0.14) * appear); g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(p.x, p.y); g.stroke(); }
          prev = p;
        }
        return;
        var at = clock * o[2] * 2 + o[3], bx = Math.cos(at) * o[0], bz = Math.sin(at) * o[0];
        p = cam.at(bx * Math.cos(o[1]), bx * Math.sin(o[1]) + bz * 0.16 * (n ? -1 : 1), bz, {});
        if ((p.z < 0) === behind) { var s = 11 * p.k; g.globalAlpha = (behind ? 0.3 : 0.8) * appear; g.drawImage(glow(), p.x - s / 2, p.y - s / 2, s, s); g.globalAlpha = 1; }
      });
    }
    /** Where the travelling lights are on a link right now: positions from 0 to 1 along the curve. */
    function beads(l, index, lit) {
      return []; // no travelling lights: a link is drawn, not animated
      if (paused) return [];
      if (lit) return [(clock * 0.7) % 1, (clock * 0.7 + 0.5) % 1];
      if (data.kind === 'route') { var wave = (clock * 0.95) % (scene.steps + 0.6) - l.step; return wave >= 0 && wave <= 1 ? [wave] : []; } // one wave: from you, step by step, to them
      if (scene.links.length > 24 && index % 3) return [];
      var u = ((clock * 0.3 + index * 0.618) % 1) * 2.4; return u <= 1 ? [u] : [];
    }
    function link(l, index, path, focus, grown) {
      var lit = focus >= 0 && (l.a === focus || l.b === focus), dim = focus >= 0 && !lit, upto = grown * STEPS, i, a, b;
      if (data.kind === 'route' && focus >= 0 && scene.nodes[focus].person) { // the whole path through the chosen person
        var chain = Object.create(null); chain[focus] = true;
        scene.links.forEach(function (x) { if (chain[x.a] && x.b !== 1) chain[x.b] = true; });
        lit = l.b === focus || !!chain[l.a]; dim = !lit;
      }
      g.lineCap = 'round'; g.setLineDash(l.known ? [] : [2, 5]);
      for (i = 0; i < upto; i++) {
        a = path[i]; b = path[Math.min(STEPS, i + 1)];
        var depth = clamp(0.62 + (a.z + b.z) * 0.3, 0.2, 1);
        g.strokeStyle = ink(depth * (lit ? 0.95 : dim ? 0.16 : 0.42)); g.lineWidth = (lit ? 2.2 : 1.15) * (a.k + b.k) / 2;
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      }
      g.setLineDash([]);
      if (grown < 1 || dim) return;
      beads(l, index, lit).forEach(function (u) {
        for (var tail = 4; tail >= 0; tail--) {
          var v = u - tail * 0.035; if (v < 0 || v > 1) continue;
          var f = v * STEPS, n = Math.min(STEPS - 1, Math.floor(f)), m = f - n; a = path[n]; b = path[n + 1];
          var size = (lit ? 17 : 13) * (1 - tail * 0.14) * (a.k + b.k) / 2;
          g.globalAlpha = clamp(0.6 + (a.z + b.z) * 0.3, 0.2, 1) * (1 - tail * 0.2) * Math.min(1, Math.min(u, 1 - u) * 8 + 0.15);
          g.drawImage(glow(), a.x + (b.x - a.x) * m - size / 2, a.y + (b.y - a.y) * m - size / 2, size, size);
        }
        g.globalAlpha = 1;
      });
    }
    function person(p, n, focus, now) {
      var node = p.node, main = node.you || node.target, chosen = n === focus, r = p.r * (chosen ? 1.2 : 1), f;
      if (pop && pop.n === n) { var q = (now - pop.at) / POP; if (q >= 1) pop = null; else r *= 1 + 0.16 * Math.sin(Math.PI * Math.max(0, q)); }
      if (r < 0.5) return;
      var fade = main || chosen ? 1 : clamp(0.72 + p.z * 0.42, 0.34, 1) * (focus >= 0 ? 0.62 : 1);
      if ((node.you || chosen) && !node.hidden) { // a slow breath around you, and around the person you chose
        var reach = r * 1.62; // a fixed halo: it marks you or the chosen person, it does not breathe
        f = g.createRadialGradient(p.x, p.y, r, p.x, p.y, reach); f.addColorStop(0, 'rgba(150,134,255,' + (chosen ? 0.45 : 0.3) + ')'); f.addColorStop(1, 'rgba(150,134,255,0)');
        g.fillStyle = f; g.beginPath(); g.arc(p.x, p.y, reach, 0, TAU); g.fill();
      }
      g.globalAlpha = fade;
      g.beginPath(); g.arc(p.x, p.y, r, 0, TAU);
      f = g.createRadialGradient(p.x - r * 0.4, p.y - r * 0.5, r * 0.1, p.x, p.y, r * 1.1);
      if (node.you) { f.addColorStop(0, '#ffffff'); f.addColorStop(1, '#d9d5cd'); }
      else if (node.hidden) { f.addColorStop(0, '#8d8a85'); f.addColorStop(1, '#55534f'); }
      else { f.addColorStop(0, '#4d4b5c'); f.addColorStop(1, '#25242d'); }
      g.fillStyle = f; g.fill();
      if (!node.hidden && !node.you) { f = g.createRadialGradient(p.x - r * 0.38, p.y - r * 0.45, 0, p.x - r * 0.38, p.y - r * 0.45, r * 0.8); f.addColorStop(0, 'rgba(255,255,255,0.28)'); f.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = f; g.beginPath(); g.arc(p.x, p.y, r, 0, TAU); g.fill(); }
      var img = node.avatar ? picture(node.avatar) : null;
      if (img) {
        var side = Math.min(img.naturalWidth, img.naturalHeight);
        g.save(); g.clip(); g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, p.x - r, p.y - r, r * 2, r * 2); g.restore();
      } else if (node.you) { g.fillStyle = 'rgb(' + STAGE + ')'; g.beginPath(); g.arc(p.x, p.y, r * 0.3, 0, TAU); g.fill(); }
      else if (!node.hidden) {
        g.fillStyle = ink(1); g.font = '600 ' + Math.round(r * 0.92) + 'px ' + font; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(String(node.name).trim().charAt(0).toUpperCase(), p.x, p.y + 0.5);
      }
      if (!node.hidden) { g.lineWidth = chosen || node.target || node.you ? 2.4 : 1.2; g.strokeStyle = chosen || node.you ? 'rgba(190,178,255,1)' : node.target ? ink(1) : data && data.mode === 'new' ? 'rgba(120,214,170,0.95)' : data && data.mode === 'history' ? 'rgba(236,190,110,0.9)' : ink(0.5); g.beginPath(); g.arc(p.x, p.y, r + g.lineWidth / 2, 0, TAU); g.stroke(); }
      if (ripple && ripple.n === n) {
        var t = (now - ripple.at) / 620;
        if (t >= 1) ripple = null; else if (t >= 0) { g.lineWidth = 2 * (1 - t); g.strokeStyle = ink(0.8 * (1 - t)); g.beginPath(); g.arc(p.x, p.y, r + 3 + 30 * (1 - Math.pow(1 - t, 3)), 0, TAU); g.stroke(); }
      }
      g.globalAlpha = 1;
    }
    /** Names: the people nearest to you first, and never one name on top of another. */
    function names(focus, w, appear, h) {
      var taken = shown.filter(function (q) { return !q.node.hidden; }).map(function (q) { return [q.x - q.r, q.y - q.r, q.x + q.r, q.y + q.r]; }); // other people's discs are in the way too
      function rank(n) { var p = shown[n]; return n === focus ? 4 : p.node.you || p.node.target ? 3 : p.z; }
      shown.map(function (p, n) { return n; }).filter(function (n) { return !shown[n].node.hidden; }).sort(function (a, b) { return rank(b) - rank(a); }).forEach(function (n) {
        var p = shown[n], main = n === focus || p.node.you || p.node.target;
        if (!main && scene.nodes.length > 12 && p.z < 0.3) return;
        var label = short(p.node.name); g.font = (main ? '600 12.5px ' : '500 12px ') + font; g.textAlign = 'center'; g.textBaseline = 'top';
        var cap = Math.min(96, w - 16); if (g.measureText(label).width > cap) { while (label.length > 2 && g.measureText(label + '…').width > cap) label = label.slice(0, -1); label = label.replace(/\s+$/, '') + '…'; }
        var half = g.measureText(label).width / 2 + 3, x = clamp(p.x, half, w - half), y = p.y + p.r * (n === focus ? 1.2 : 1) + 5; if (y + 15 > h - 4) y = Math.max(4, p.y - p.r * (n === focus ? 1.2 : 1) - 19); y = clamp(y, 4, h - 19);
        var box = [x - half, y - 1, x + half, y + 14];
        if (!main && taken.some(function (t) { return box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1]; })) return;
        taken.push(box);
        g.globalAlpha = appear * (main ? 1 : clamp(0.55 + p.z * 0.5, 0.35, 0.95));
        var pw = g.measureText(label).width + 12, ph = 18; g.fillStyle = 'rgba(' + STAGE + ',.62)'; g.beginPath(); if (g.roundRect) g.roundRect(x - pw / 2, y - 2, pw, ph, 9); else g.rect(x - pw / 2, y - 2, pw, ph); g.fill(); g.fillStyle = ink(1); g.fillText(label, x, y + 0.5);
      });
      g.globalAlpha = 1;
    }
    function draw(now) {
      var w = canvas.clientWidth, h = canvas.clientHeight, ratio = Math.min(quality === 1 ? 2 : 1.35, window.devicePixelRatio || 1);
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
      g.setTransform(ratio, 0, 0, ratio, 0, 0); g.clearRect(0, 0, w, h);
      var age = now - born, appear = Math.min(1, age / 500), cam = projector(w, h);
      radius = cam.R; if (pop && now - pop.at >= POP) pop = null;
      sphere(cam, appear); orbits(cam, appear, true);
      var many = scene.nodes.length > 24 ? 0.72 : scene.nodes.length > 12 ? 0.86 : 1, base = clamp(cam.R * 0.128, 13, 25);
      shown = scene.nodes.map(function (n, i) {
        var t = still.matches ? 1 : (age - Math.min(14, i) * STAGGER) / SETTLE, grow = settle(t), at = n.at;
        if (n.t0 !== undefined && !still.matches) { // arriving or moving because the list changed
          var u = (now - n.t0) / (n.from ? 520 : SETTLE);
          if (n.from) { var e = 1 - Math.pow(1 - clamp(u, 0, 1), 3); at = [n.from[0] + (n.at[0] - n.from[0]) * e, n.from[1] + (n.at[1] - n.from[1]) * e, n.from[2] + (n.at[2] - n.from[2]) * e]; grow = 1; } else grow = settle(u);
        }
        var p = cam.at(at[0] * grow, at[1] * grow, at[2] * grow, { node: n });
        p.r = base * n.size * p.k * (n.you || n.target ? 1 : many) * clamp(grow, 0, 1.15);
        return p;
      });
      var focus = selected >= 0 ? selected : hover;
      var lines = scene.links.map(function (l, i) {
        var grown = still.matches ? 1 : clamp((age - Math.min(14, l.b) * STAGGER - 160) / 520, 0, 1);
        if (l.t0 !== undefined && !still.matches) {
          if (l.fromPath) { var m = 1 - Math.pow(1 - clamp((now - l.t0) / 520, 0, 1), 3), fp = l.fromPath; var path0 = l.path.map(function (q, k) { var o = fp[k] || q; return cam.at(o[0] + (q[0] - o[0]) * m, o[1] + (q[1] - o[1]) * m, o[2] + (q[2] - o[2]) * m, {}); }); return { l: l, i: i, path: path0, grown: 1, z: path0[STEPS >> 1].z }; }
          grown = clamp((now - l.t0 - 160) / 520, 0, 1);
        }
        var path = l.path.map(function (q) { return cam.at(q[0], q[1], q[2], {}); });
        return { l: l, i: i, path: path, grown: grown, z: path[STEPS >> 1].z };
      });
      // back to front: lines and people interleaved by depth
      var stack = lines.map(function (x) { return { z: x.z - 0.04, line: x }; }).concat(shown.map(function (p, n) { return { z: p.z, n: n }; }));
      stack.sort(function (a, b) { return a.z - b.z; });
      stack.forEach(function (s) { if (s.line) link(s.line.l, s.line.i, s.line.path, focus, s.line.grown); else person(shown[s.n], s.n, focus, now); });
      if (ghosts.length) { // people who just left: a soft dot that shrinks away
        ghosts = ghosts.filter(function (x) { return now - x.t0 < 420; });
        ghosts.forEach(function (x) { var k = 1 - (now - x.t0) / 420, q = cam.at(x.node.at[0], x.node.at[1], x.node.at[2], {}); g.fillStyle = ink(0.5 * k); g.beginPath(); g.arc(q.x, q.y, Math.max(0.5, base * 0.5 * k), 0, TAU); g.fill(); });
      }
      orbits(cam, appear, false);
      names(focus, w, appear, h);
      frames++;
      // Test instrumentation only: the browser tests set window.__OLORA_PROBE to read what is drawn. Normal use writes nothing to the page here, so a frame costs no DOM work.
      if (window.__OLORA_PROBE) {
        canvas.setAttribute('data-frames', String(frames));
        canvas.setAttribute('data-points', JSON.stringify(shown.filter(function (p) { return p.node.person; }).map(function (p) { return [Math.round(p.x), Math.round(p.y), Math.round(p.z * 100)]; })));
      }
    }

    // ---- what the words under the orb say
    function describe() {
      var n = selected >= 0 ? scene.nodes[selected] : null, p = n && n.person, html;
      if (p && data.kind === 'mine') html = '<div class="orb-person">' + O.avatar({ displayName: p.name, avatarUrl: p.avatar }) + '<div><strong>' + esc(p.name) + '</strong><p class="meta">' + esc(p.type) + (p.since ? ' · connected since ' + esc(p.since) : '') + '</p><p class="meta">' + esc(p.intro) + '</p></div></div><button type="button" class="sec" data-do="orbManage" data-id="' + esc(p.id) + '">Open connection details</button>';
      else if (p) html = '<div><strong>' + esc(p.name) + '</strong><p class="meta">' + (p.hops === 2 ? 'You both know ' + esc(p.name) + ', who can introduce you.' : 'Knows someone who knows ' + esc(data.target.name) + '. That person stays private, so you cannot ask through this path yet.') + '</p></div>' +
        (p.canRequest ? '<button type="button" class="sec" data-do="ask" data-c="' + esc(p.id) + '" data-name="' + esc(p.name) + '">Ask ' + esc(short(p.name)) + '</button>' : '');
      else html = '<div><strong>' + esc(data.title) + '</strong><p class="meta">' + esc(data.hint) + '</p></div>' +
        (data.action ? (data.action.tab ? '<button type="button" class="sec" data-do="tab" data-k="' + esc(data.action.tab) + '">' : '<button type="button" class="sec" data-do="go" data-to="' + esc(data.action.to) + '">') + ''  + esc(data.action.label) + '</button>' : '');
      if (info.innerHTML !== html) {
        info.innerHTML = html;
        if (info.animate && !still.matches) info.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
    function select(n, bring) {
      var before = selected;
      selected = n >= 0 && scene.nodes[n].person ? n : -1; speed = 0; coast = null; userTurning = false;
      if (selected >= 0 && selected !== before) { O.haptic('select'); ripple = still.matches ? null : { n: selected, at: performance.now() }; }
      else if (before >= 0 && selected < 0) O.haptic('tick');
      if (selected >= 0 && bring) { var at = scene.nodes[selected].at; goal = angle + wrap((data.kind === 'mine' ? facing(selected) : Math.atan2(at[1], at[2])) - angle); turn = 0; }
      describe(); wake();
    }
    function paint() {
      pause.textContent = paused ? 'Play' : 'Pause'; pause.setAttribute('aria-label', paused ? 'Start the orb moving' : 'Stop the orb moving');
      pause.classList.toggle('stopped', paused);
    }
    pause.addEventListener('click', function () { paused = !paused; if (!paused) { selected = hover = -1; describe(); } paint(); O.haptic('tick'); wake(); });

    function hit(e) {
      var r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, best = -1, bestZ = -9;
      shown.forEach(function (p, n) { if (p.node.person && Math.hypot(p.x - x, p.y - y) <= Math.max(24, p.r + 7) && p.z > bestZ) { best = n; bestZ = p.z; } });
      return best;
    }
    ['pointerdown', 'keydown'].forEach(function (kind) { el.addEventListener(kind, touch); });
    function letGo() { canvas.classList.remove('held'); drag = null; }
    canvas.addEventListener('pointerdown', function (e) {
      if (e.button || drag) return;
      // Putting a finger on a spinning orb catches it. That touch stops it; it does not also choose someone.
      var caught = coast !== null || Math.abs(speed) > 0.6 || (goal !== null && Math.abs(turn) > 0.6);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: e.clientX, fromY: e.clientY, moved: false, caught: caught, trail: [{ x: e.clientX, t: e.timeStamp }] };
      speed = 0; goal = null; coast = null; front = -1; canvas.classList.add('held'); if (caught) O.haptic('grab');
      if (canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId); wake();
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!drag) { if (e.pointerType === 'mouse') { var n = hit(e); if (n !== hover) { hover = n; canvas.classList.toggle('over', n >= 0); wake(); } } return; }
      if (e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(e.clientX - drag.from, e.clientY - drag.fromY) > 6) { drag.moved = true; front = frontNow(); lastA = angle; pending = false; if (!drag.caught) O.haptic('grab'); } // front known before the turn starts: the first person passed ticks even when frames are slow; a catch without a turn stays silent
      if (drag.moved) {
        userTurning = true; angle += dx / (radius * 0.88); // the surface stays under the finger
        if (e.pointerType === 'mouse') tilt = clamp(tilt - dy * 0.006, -0.75, 0.75);
      }
      drag.trail.push({ x: e.clientX, t: e.timeStamp }); if (drag.trail.length > 12) drag.trail.shift();
      drag.x = e.clientX; drag.y = e.clientY; wake();
    });
    canvas.addEventListener('pointerup', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var d = drag; letGo();
      if (d.moved) release(flick(d.trail, e.timeStamp) / (radius * 0.88));
      else if (!d.caught) { select(hit(e), false); return; }
      wake();
    });
    // The page took the touch to scroll: the orb is left as it is.
    canvas.addEventListener('pointercancel', function () { letGo(); speed = 0; userTurning = false; wake(); });
    canvas.addEventListener('pointerleave', function () { if (hover >= 0 && !drag) { hover = -1; wake(); } });
    canvas.addEventListener('keydown', function (e) {
      var ids = []; scene.nodes.forEach(function (n, i) { if (n.person) ids.push(i); });
      if (e.key === 'Escape') { e.preventDefault(); select(-1); return; }
      var way = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!way || !ids.length) return;
      e.preventDefault(); var at = ids.indexOf(selected); select(ids[at < 0 ? (way > 0 ? 0 : ids.length - 1) : (at + way + ids.length) % ids.length], true);
    });
    if (window.IntersectionObserver) new IntersectionObserver(function (list) { visible = list[list.length - 1].isIntersecting; if (visible) wake(); }).observe(canvas);
    if (window.ResizeObserver) new ResizeObserver(function () { wake(); }).observe(canvas);

    /** Carries the old picture into the new one: people who stay glide, people who arrive grow out of You (with one ring), people who leave fade. */
    function transition(before, after, stamp) {
      var old = Object.create(null); before.nodes.forEach(function (n, i) { if (n.person) old[n.person.id] = { node: n, index: i }; });
      var fresh = -1;
      after.nodes.forEach(function (n, i) {
        if (!n.person) return;
        var was = old[n.person.id];
        if (was) { n.from = was.node.at.slice(); n.t0 = stamp; delete old[n.person.id]; } else { n.t0 = stamp; if (fresh < 0) fresh = i; }
      });
      after.links.forEach(function (l) { var b = after.nodes[l.b]; if (!b.person) return; var was = before.links.filter(function (x) { return before.nodes[x.b].person && before.nodes[x.b].person.id === b.person.id; })[0]; if (was) { l.fromPath = was.path; l.t0 = stamp; } else l.t0 = stamp; });
      ghosts = Object.keys(old).map(function (k) { return { node: old[k].node, t0: stamp }; });
      if (fresh >= 0) ripple = { n: fresh, at: stamp + SETTLE * 0.55 }; // a ring when a new person has arrived
      liveUntil = stamp + SETTLE + 200;
    }

    return {
      el: el, wake: wake,
      focus: function (id) { for (var i = 0; i < scene.nodes.length; i++) if (scene.nodes[i].person && scene.nodes[i].person.id === id) { select(i, true); wake(); return true; } return false; },
      update: function (next) {
        var sig = JSON.stringify(next);
        font = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || font;
        if (sig !== signature) {
          var keep = selected >= 0 && scene && !(data && data.mode !== next.mode) && scene.nodes[selected].person.id, first = !scene, before = scene, stamp = performance.now(), live = !first && before && next.kind === 'mine' && data.kind === 'mine' && !still.matches;
          signature = sig; data = next; scene = next.kind === 'mine' ? around(next) : between(next); selected = hover = -1; ripple = pop = coast = goal = null; speed = 0;
          if (live) transition(before, scene, stamp);
          restTilt = next.kind === 'mine' ? -0.24 : -0.12; if (first) tilt = restTilt;
          if (next.kind === 'route' && first) angle = 0;
          scene.nodes.forEach(function (n, i) { if (keep && n.person && n.person.id === keep) selected = i; });
          if (!keep && !live) born = 0;
          canvas.setAttribute('aria-label', next.title + '. ' + next.people.map(function (p) { return p.name; }).join(', ') + (next.people.length ? '. Use the arrow keys to choose a person.' : ''));
          describe(); paint();
        }
        wake();
      },
    };
  }

  // ---------------------------------------------------------------- placing orbs into screens
  O.orbSlot = function (key, data) { wanted[key] = data; return '<div class="orb-slot" data-orb="' + key + '"></div>'; };
  O.afterRender.push(function (root) {
    Array.prototype.forEach.call(root.querySelectorAll('.orb-slot'), function (slot) {
      var key = slot.getAttribute('data-orb'), data = wanted[key]; if (!data) return;
      var o = orbs[key] || (orbs[key] = create());
      slot.appendChild(o.el); o.update(data);
    });
  });
  O.resetHooks.push(function () { orbs = Object.create(null); wanted = Object.create(null); images = Object.create(null); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) wakeAll(); });

  // ---- the two things the app shows as an orb
  function me() { return { avatar: state.profile && state.profile.avatarUrl || null }; }
  /** Your own network, at the top of the first screen. Shows nothing until the list of connections is known. */
  /** The same orb, read three ways from real confirmation dates: everyone, only the newly confirmed (last 30 days), or oldest to newest. */
  /** The people an orb mode shows, in the order they are placed. Shared by the canvas and the written list, so both always hold exactly the same people. */
  function orbPeople(connections, mode) {
    var DAY = 86400000, now = Date.now(), list = connections.filter(function (c) { return c.status === 'confirmed'; });
    if (mode === 'new') list = list.filter(function (c) { return c.confirmedAt && now - Date.parse(c.confirmedAt) < 30 * DAY; }); // the existing 30-day window
    if (mode === 'history') list = list.slice().sort(function (a, b) { return (Date.parse(a.confirmedAt) || 0) - (Date.parse(b.confirmedAt) || 0); }); // the orb fills in the order the connections were made
    return list.map(function (c) {
      var type = O.TYPES[c.relationshipType] || c.relationshipType, since = c.confirmedAt ? new Date(c.confirmedAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '';
      return { id: c.id, name: c.other.displayName, avatar: c.other.avatarUrl, active: c.introductionsActive === true, since: since, type: type,
        intro: c.introductionsActive ? 'Open to introductions through this connection' : 'Not used for introductions right now',
        detail: type + ' · ' + (c.introductionsActive ? 'introductions on' : 'introductions off') };
    });
  }
  /** The same orb, read three ways from real confirmation dates: All connections, Recently connected (the last 30 days), or Connection timeline (oldest first).
   *  Choosing a person only shows details. It never introduces anyone and grants no permission. */
  /** Find someone on the orb: turns it to them and shows their details. Returns false when that person is not on this orb. */
  O.orbFocus = function (key, id) { var o = orbs[key]; return !!(o && o.focus(id)); };
  O.myOrb = function (connections, mode) {
    if (!connections) return '';
    var people = orbPeople(connections, mode);
    var waiting = connections.filter(function (c) { return c.status === 'pending' && c.awaiting === 'you'; }).length;
    var data = people.length
      ? { kind: 'mine', me: me(), people: people, title: mode === 'new' ? plural(people.length, 'person', 'people') + ' confirmed in the last 30 days' : mode === 'history' ? 'Connection timeline: oldest connection first' : plural(people.length, 'person', 'people') + ' connected to you', hint: (people.length > MAX_NODES ? 'Showing ' + MAX_NODES + '. ' : '') + 'Drag to turn. Tap a person for details.' }
      : mode === 'new' ? { kind: 'mine', me: me(), people: [], title: 'No new connections in the last 30 days', hint: 'People you confirm will appear here for 30 days.' }
      : { kind: 'mine', me: me(), people: [], title: waiting ? plural(waiting, 'person is', 'people are') + ' waiting for your answer' : 'Your orb starts with one person',
        hint: waiting ? 'Open Connections to confirm.' : 'Only people who confirm you appear here.', action: waiting ? null : { tab: 'search', label: 'Find people' } };
    data.mode = mode || 'all'; // a different mode never inherits the previous selection (see update)
    return '<section class="orb-hero" aria-label="Your connection orb">' + O.orbSlot('mine', data) + '<div class="actions"><button type="button" class="sec" data-do="tapOpen">Meet someone in person</button></div></section>';
  };
  /** The written alternative to the canvas: the same people, in the same order, each with the same action. */
  O.orbList = function (connections, mode) {
    if (!connections) return '';
    var people = orbPeople(connections, mode).slice(0, MAX_NODES); if (!people.length) return '';
    return '<details class="fold orblist" id="orbList"' + (O.orbListOpen && O.orbListOpen() ? ' open' : '') + '><summary>List of these ' + plural(people.length, 'person', 'people') + '</summary><label class="orb-find"><span class="sr">Find a person</span><input type="search" id="orbQ" data-do="orbFind" placeholder="Find a person" autocomplete="off" maxlength="60"></label><p class="meta" id="orbQn" role="status"></p><ul class="orb-items">' + people.map(function (p) {
      return '<li class="orb-item" data-name="' + esc(String(p.name).toLowerCase()) + '" data-pid="' + esc(p.id) + '">' + O.avatar({ displayName: p.name, avatarUrl: p.avatar }) + '<div><strong>' + esc(p.name) + '</strong><p class="meta">' + esc(p.type) + (p.since ? ' · connected since ' + esc(p.since) : '') + '</p><p class="meta">' + esc(p.intro) + '</p></div>' +
        '<button type="button" class="sec" data-do="orbManage" data-id="' + esc(p.id) + '" aria-label="Open connection details for ' + esc(p.name) + '">Open details</button></li>';
    }).join('') + '</ul><p class="meta">Choosing a person only shows details. It never introduces anyone.</p></details>';
  };
  O.routeOrb = function (result, found) {
    // A picture is borrowed from your own connection list only when exactly one connection has that name.
    var mine = (state.conns || []).filter(function (c) { return c.status === 'confirmed'; });
    var people = result.routes.map(function (r) {
      var same = mine.filter(function (c) { return c.other.displayName === r.connector.displayName; });
      return { id: r.connector.id, name: r.connector.displayName || 'Someone you know', avatar: same.length === 1 ? same[0].other.avatarUrl : null, hops: r.hops, canRequest: r.canRequest };
    });
    var mutual = people.filter(function (p) { return p.hops === 2; }).length, longer = people.filter(function (p) { return p.hops > 2; }).length;
    var more = !result.complete || result.routes.length >= 10, name = result.target.displayName;
    var title = people.some(function (p) { return p.hops === 1; }) ? 'You are connected to ' + name
      : mutual ? (more ? 'At least ' : '') + plural(mutual, 'mutual connection', 'mutual connections') + ' can introduce you'
      : plural(longer, 'longer path', 'longer paths') + ' to ' + name;
    var hint = (mutual && longer ? plural(longer, 'longer path', 'longer paths') + ' too. ' : '') + 'Drag to turn. Tap a person.';
    return O.orbSlot('route', { kind: 'route', me: me(), target: { name: name, avatar: found && found.username === (state.search && state.search.username) ? found.avatarUrl : null }, people: people, title: title, hint: hint });
  };
}(window.Olora));