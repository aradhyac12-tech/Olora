// Introduction: two rings that turn until someone you know lines up between you and the person you want to meet. A straight line is an introduction that can happen.
//
//   centre        you
//   inner ring    people you know who can introduce you
//   outer ring    people you could meet, the most relevant one in front (at the bottom, next to their name) and the rest falling away on both sides
//   fine lines    who knows whom, exactly as POST /v1/introductions/people returned it. Nothing here is invented and nothing decorative stands for a person.
//   accent        only how far a request has really gone: to the person in the middle, and on to the other one once they agreed
//
// One thumb is enough: swipe to turn, tap anyone to bring them forward. No pinch, no zoom, nothing to get lost in. The search field shows the same people as a list, and is all there is where a canvas is
// not available. Plain 2D canvas, no library; it draws only while something moves. The element is kept between page redraws, so a note being written or a turned ring is never lost.
(function () {
  'use strict';
  const O = window.Olora; if (!O) return;
  const esc = O.esc, state = O.state, TAU = Math.PI * 2, OPEN = /^pending_/, PLAIN = 'Could you introduce us?';
  const first = (n) => { n = String(n || '').trim().split(/\s+/)[0] || 'Someone'; return n.length > 14 ? n.slice(0, 13) + '…' : n; };
  const initials = (n) => String(n || '?').trim().split(/\s+/).map((w) => Array.from(w)[0] || '').slice(0, 2).join('').toUpperCase();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), mod = (v, n) => ((v % n) + n) % n;

  // ---------------------------------------------------------------- the rings: where everyone sits (pure, tested)
  /** One ring of n places. `at(o)` = angle from the front for someone o places away; `size(o)` = how large they are. Those near the front get room; hundreds further round become fine marks, never a pile. */
  function ring(n, R, front, near, room, wide) {
    const k = 0.62, half = n / 2, sum = (o) => (1 - Math.exp(-k * o)) / k, free = (Math.PI * R - room * sum(half)) / Math.max(half, 1), loop = n > 2 && free < wide, base = loop ? Math.max(free, 0) : wide, scale = loop && free < 0 ? Math.PI * R / (room * sum(half)) : 1;
    return { loop, off: (i, pos) => { const o = i - pos; return loop ? mod(o + half, n) - half : o; }, at: (o) => { const a = Math.abs(o); return Math.sign(o) * (base * a + room * sum(a)) * scale / R; },
      size: (o) => { const a = Math.abs(o), here = Math.min(near, (base + room * Math.exp(-k * a)) * scale * 0.8), t = Math.min(a, 1); return a >= 1 ? here : front + (Math.min(near, here) - front) * (t * t * (3 - 2 * t)); } };
  }
  /** The best person in front, the next ones to the right and left in turn: swiping either way always leads to the next most relevant. */
  function arrange(list) { const out = []; list.forEach((p, i) => { if (i % 2) out.push(p); else out.unshift(p); }); return out; }

  function create(cv, on) {
    const g = cv.getContext && cv.getContext('2d'); if (!g) return null;
    const LINE = '214,218,230', ACC = '170,182,255', pics = Object.create(null);
    let W = 0, H = 0, cx = 0, cy = 0, R = 120, Ri = 60, big = 64, A = null, B = null, raf = 0, last = 0, seen = true, frames = 0;
    let me = {}, people = [], mids = [], pos = 0, vel = 0, goal = 0, ipos = 0, ivel = 0, igoal = 0, via = null, open = 0, prog = 0, progT = 0, over = false, drag = null, tick = 0, spots = [];
    const pic = (p) => { const u = p && p.avatarUrl && O.avatarUrl(p.avatarUrl); if (!u) return null; let i = pics[u]; if (!i) { i = pics[u] = new Image(); i.referrerPolicy = 'no-referrer'; i.decoding = 'async'; i.onload = wake; i.src = u; } return i.complete && i.naturalWidth ? i : null; };
    const front = () => (people.length ? people[A && A.loop ? mod(Math.round(goal), people.length) : clamp(Math.round(goal), 0, people.length - 1)] : null);
    const mid = (id) => mids.findIndex((m) => m.id === id);
    function plan() { A = ring(people.length, R, big, 38 * R / 150, 84 * R / 150, 46 * R / 150); B = ring(mids.length, Ri, 37 * R / 150, 22 * R / 150, 42 * R / 150, 27 * R / 150); }
    function size() {
      const w = cv.clientWidth, h = cv.clientHeight, d = Math.min(window.devicePixelRatio || 1, 3); if (!w || !h) return; W = w; H = h; cv.width = Math.round(w * d); cv.height = Math.round(h * d); g.setTransform(d, 0, 0, d, 0, 0);
      big = clamp(H * 0.19, 52, 74); R = Math.min(W / 2 - 24, (H - big / 2 - 32) / 2, 190); Ri = R * 0.46; cx = W / 2; cy = (H - (2 * R + big / 2 + 28)) / 2 + R + 22; plan(); paint(); wake();
    }
    /** Turn a ring to a place by the shorter way. */
    const toward = (ringOf, n, from, i) => (ringOf && ringOf.loop ? from + (mod(i - from + n / 2, n) - n / 2) : i);
    function set(data) { const f = front(); me = data.me; people = data.people; mids = data.mids; plan(); const i = f ? people.findIndex((p) => p.username === f.username) : -1; pos = goal = i >= 0 ? i : data.start; vel = 0; wake(); }
    function go(i) { goal = toward(A, people.length, pos, i); if (O.calm()) { pos = goal; vel = 0; } wake(); }
    /** The person in the middle, and how far a request has gone (0 none, 1 with them, 2 with the other person or finished). */
    function line(id, reach, ended, move) { via = id; const i = mid(id); if (i >= 0) igoal = toward(B, mids.length, ipos, i); progT = reach; over = !!ended; if (!move || O.calm()) prog = reach; if (O.calm()) { ipos = igoal; ivel = 0; } wake(); }

    function wake() { if (!raf && seen && !document.hidden && cv.isConnected && W) { last = 0; raf = requestAnimationFrame(step); } }
    function step(now) {
      raf = 0; if (!cv.isConnected || !seen || document.hidden) return; frames++; const dt = Math.min(last ? (now - last) / 1000 : 0.016, 0.04); last = now; let busy = !!drag;
      const spring = (x, v, to, k, c) => { v += ((to - x) * k - v * c) * dt; x += v * dt; if (Math.abs(to - x) < 0.002 && Math.abs(v) < 0.02) return [to, 0]; busy = true; return [x, v]; };
      if (!drag) [pos, vel] = spring(pos, vel, goal, 150, 22); [ipos, ivel] = spring(ipos, ivel, igoal, 110, 20);
      if (open < 1) { open = O.calm() ? 1 : Math.min(1, open + dt / 0.7); busy = true; } if (prog !== progT) { const d = dt / 0.9; prog = Math.abs(progT - prog) < d ? progT : prog + Math.sign(progT - prog) * d; busy = true; }
      const near = Math.round(pos); if (near !== tick) { tick = near; if (drag || Math.abs(vel) > 0.5) O.haptic('detent'); }
      paint(); if (busy) raf = requestAnimationFrame(step);
    }
    const spot = (r, a) => [cx + r * Math.sin(a), cy + r * Math.cos(a)];
    function face(p, x, y, d, a, hot, me_) {
      if (d < 9) { const s = Math.atan2(x - cx, y - cy), q = spot(R - 3.5, s), t = spot(R + 3.5, s); g.strokeStyle = `rgba(${LINE},${0.5 * a})`; g.lineWidth = 1; g.beginPath(); g.moveTo(q[0], q[1]); g.lineTo(t[0], t[1]); g.stroke(); return; }
      const r = d / 2, im = pic(p); g.globalAlpha = 1; g.fillStyle = '#0e0f13'; g.beginPath(); g.arc(x, y, r + 2.5, 0, TAU); g.fill(); g.globalAlpha = a;
      g.fillStyle = hot ? '#2a2d36' : '#1c1e24'; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
      if (im) { g.save(); g.beginPath(); g.arc(x, y, r, 0, TAU); g.clip(); const s = Math.max(d / im.naturalWidth, d / im.naturalHeight), w = im.naturalWidth * s, h = im.naturalHeight * s; g.drawImage(im, x - w / 2, y - h / 2, w, h); g.restore(); }
      else if (d >= 17) { g.fillStyle = hot ? '#f1f2f6' : '#b9bdc9'; g.font = `600 ${(me_ ? d * 0.32 : d * 0.36).toFixed(1)}px Figtree,system-ui,sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(me_ ? 'You' : initials(p.displayName), x, y + 0.5); }
      g.strokeStyle = hot ? 'rgba(240,242,250,.85)' : `rgba(${LINE},.26)`; g.lineWidth = hot ? 1.5 : 1; g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke(); g.globalAlpha = 1;
    }
    const seg = (a, b, col, w) => { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }, part = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    function paint() {
      g.clearRect(0, 0, W, H); if (!W) return; const e = open * open * (3 - 2 * open), c = [cx, cy], f = front(); spots = [];
      g.strokeStyle = `rgba(${LINE},.1)`; g.lineWidth = 1; for (const r of [R, Ri]) { g.beginPath(); g.arc(cx, cy, r, Math.PI / 2, Math.PI / 2 + TAU * e); g.stroke(); }
      const ins = mids.map((m, i) => { const o = B.off(i, ipos), a = B.at(o); return { m, o, p: spot(Ri, a), d: B.size(o) }; }), by = new Map(ins.map((x) => [x.m.id, x]));
      const outs = people.map((p, i) => { const o = A.off(i, pos), a = A.at(o); return { p, i, o, p2: spot(R, a), d: A.size(o) * (0.6 + 0.4 * e) }; });
      const f2 = f && outs.find((x) => x.p === f), ways = new Set(f ? f.routes.map((r) => r.introducerId) : []);
      // who knows whom: hairlines, a little clearer towards the front
      for (const x of outs) { if (x.p === f) continue; const al = (0.035 + 0.1 * Math.exp(-Math.abs(x.o) * 0.55)) * e; for (const r of x.p.routes) { const m = by.get(r.introducerId); if (m) seg(m.p, x.p2, `rgba(${LINE},${al})`, 0.75); } }
      for (const m of ins) seg(c, m.p, `rgba(${LINE},${(ways.has(m.m.id) ? 0.3 : 0.1) * e})`, 0.75);
      if (f2) {
        for (const r of f.routes) { const m = by.get(r.introducerId); if (m && r.introducerId !== via) seg(m.p, f2.p2, `rgba(${LINE},${0.32 * e})`, 0.75); }
        const m = by.get(via), set_ = Math.max(0, 1 - Math.abs(f2.o) * 2.2) * e;
        if (f.link === 'direct') seg(c, f2.p2, `rgba(240,242,250,${0.8 * set_})`, 1.5);
        else if (m) { const tone = over ? 0.3 : 0.85; seg(c, m.p, `rgba(240,242,250,${tone * set_})`, 1.5); seg(m.p, f2.p2, `rgba(240,242,250,${tone * set_})`, 1.5); if (prog > 0) { seg(c, part(c, m.p, Math.min(prog, 1)), `rgb(${ACC})`, 2.5); if (prog > 1) seg(m.p, part(m.p, f2.p2, prog - 1), `rgb(${ACC})`, 2.5); } }
        else { g.setLineDash([2, 6]); seg(c, f2.p2, `rgba(${LINE},${0.35 * set_})`, 1); g.setLineDash([]); } // nobody in between: the line is honestly broken
      }
      ins.slice().sort((a, b) => Math.abs(b.o) - Math.abs(a.o)).forEach((x) => { const hot = x.m.id === via && f && f.link === 'route', way = ways.has(x.m.id), al = (hot ? 1 : way ? 0.95 : 0.42) * e; face(x.m, x.p[0], x.p[1], x.d < 9 ? 9 : x.d, al, hot); spots.push({ id: x.m.id, mid: true, x: x.p[0], y: x.p[1], r: x.d / 2 }); });
      outs.slice().sort((a, b) => Math.abs(b.o) - Math.abs(a.o)).forEach((x) => { const hot = x.p === f; face(x.p, x.p2[0], x.p2[1], x.d, (hot ? 1 : 0.55 + 0.4 * Math.exp(-Math.abs(x.o) * 0.4)) * e, hot); if (x.d >= 9) spots.push({ i: x.i, id: x.p.username, x: x.p2[0], y: x.p2[1], r: x.d / 2 }); });
      face(me, cx, cy, clamp(R * 0.27, 32, 46), 1, true, true);
      if (f && f.link === 'route' && by.get(via)) { const m = by.get(via), t = first(m.m.displayName), y = m.p[1] + 5, x = m.p[0] + m.d / 2 + 9, a = Math.max(0, 1 - Math.abs(m.o) * 2) * e; g.font = '500 13px Figtree,system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.lineJoin = 'round'; g.lineWidth = 6; g.strokeStyle = `rgba(14,15,19,${0.92 * a})`; g.strokeText(t, x, y); g.fillStyle = `rgba(226,228,236,${a})`; g.fillText(t, x, y); }
    }
    // ---- touch: sideways turns the ring, up and down still scrolls the page
    const lift = (e) => {
      const d = drag; if (!d || e.pointerId !== d.id) return; drag = null; if (e.type === 'pointercancel') { goal = snap(pos); on.turn(front()); wake(); return; }
      if (!d.on) { const s = hit(e.offsetX, e.offsetY); if (s) { O.haptic('select'); if (s.mid) on.mid(s.id); else { go(s.i); on.turn(front()); } } wake(); return; }
      const h = d.h, a = h[0], b = h[h.length - 1], v = b && b[0] - a[0] > 8 && performance.now() - b[0] < 70 ? (b[1] - a[1]) / (b[0] - a[0]) * 1000 : 0; vel = clamp(v, -30, 30); goal = snap(pos + clamp(v * 0.16, -6, 6)); if (O.calm()) { pos = goal; vel = 0; } on.turn(front()); wake();
    };
    const snap = (p) => (A.loop ? Math.round(p) : clamp(Math.round(p), 0, people.length - 1));
    cv.addEventListener('pointerdown', (e) => { if (drag || (e.pointerType === 'mouse' && e.button) || !people.length) return; drag = { id: e.pointerId, x: e.offsetX, y: e.offsetY, from: pos, on: false, h: [] }; });
    cv.addEventListener('pointermove', (e) => {
      const d = drag; if (!d || e.pointerId !== d.id) return; const dx = e.offsetX - d.x; if (!d.on) { if (Math.abs(dx) < 9 || Math.abs(dx) < Math.abs(e.offsetY - d.y)) return; d.on = true; d.x = e.offsetX; d.from = pos; vel = 0; try { cv.setPointerCapture(e.pointerId); } catch (x) { /* not capturable */ } return; }
      let p = d.from - dx / (62 * R / 150); if (!A.loop) { const n = people.length - 1; p = p < 0 ? p * 0.3 : p > n ? n + (p - n) * 0.3 : p; } pos = p; const t = performance.now(); d.h.push([t, p]); while (t - d.h[0][0] > 90) d.h.shift(); goal = snap(p); on.turn(front()); wake();
    });
    cv.addEventListener('pointerup', lift); cv.addEventListener('pointercancel', lift);
    cv.addEventListener('keydown', (e) => { const k = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (!k || !people.length) return; e.preventDefault(); goal = snap(goal + k); if (O.calm()) pos = goal; on.turn(front()); wake(); });
    /** The nearest face under a finger; small ones get a fair target, and two that are equally near never fight: the one in front wins. */
    function hit(x, y) { let best = null, bd = 1e9; spots.forEach((s) => { const d = Math.hypot(s.x - x, s.y - y); if (d <= Math.max(s.r + 6, 20) && d - (s.r > 24 ? 6 : 0) < bd) { bd = d; best = s; } }); return best; }
    const ro = window.ResizeObserver ? new ResizeObserver(size) : null; if (ro) ro.observe(cv); else window.addEventListener('resize', size);
    const io = window.IntersectionObserver ? new IntersectionObserver((l) => { seen = l[l.length - 1].isIntersecting; if (seen) wake(); }) : null; if (io) io.observe(cv);
    const vis = () => { if (!document.hidden) wake(); }; document.addEventListener('visibilitychange', vis); cv.addEventListener('contextrestored', size);
    return { set, go, line, front, size, wake, hit, destroy() { if (raf) cancelAnimationFrame(raf); raf = 0; if (ro) ro.disconnect(); else window.removeEventListener('resize', size); if (io) io.disconnect(); document.removeEventListener('visibilitychange', vis); },
      info: () => ({ frames, running: !!raf || Math.abs(goal - pos) > 0.002, front: front() && front().username, via, reach: progT, shown: prog, ended: over, order: people.map((p) => p.username), spots: spots.map((s) => ({ id: s.id, mid: !!s.mid, x: s.x, y: s.y, r: s.r })), w: W, h: H, loop: !!(A && A.loop) }) };
  }

  // ---------------------------------------------------------------- state and data
  const fresh = () => ({ data: null, err: '', loading: false, stamp: 0, dirty: false, sel: null, via: null, guest: null, q: '', found: null, finding: false, findErr: '', listing: false, notes: Object.create(null), keys: Object.create(null), fail: null, busy: '', el: null, dial: null });
  let T = fresh(), turn = 0, timer = 0, ask = 0;
  O.resetHooks.push(() => { if (T.dial) T.dial.destroy(); if (T.el && T.el.parentNode) T.el.parentNode.removeChild(T.el); T = fresh(); turn++; clearTimeout(timer); });
  const fetchPeople = (q) => O.call('POST', '/v1/introductions/people', q === undefined ? {} : { q });
  const wrong = (e) => (e && (e.status === 404 || e.code === 'NOT_FOUND') ? 'The server is being updated. Try again in a minute.' : O.explain(e) || 'Check your connection.');
  function load() {
    if (T.loading) return; T.loading = true; T.err = ''; const mine = turn; // an answer that arrives after signing out belongs to nobody
    fetchPeople().then((j) => { if (mine !== turn) return; T.loading = false; T.dirty = false; T.stamp = Date.now(); const was = T.sel && person(T.sel), before = was && was.latest && was.latest.state; T.data = j; spread(before); show(); }, (e) => { if (mine !== turn) return; T.loading = false; T.stamp = Date.now(); T.err = wrong(e); show(); });
  }
  const everyone = () => { const l = T.data ? T.data.people : []; return T.guest && !l.some((p) => p.username === T.guest.p.username) ? [T.guest.p].concat(l) : l; };
  const person = (u) => everyone().find((p) => p.username === u) || null;
  const mids = () => { const l = T.data ? T.data.introducers.slice() : []; if (T.guest) T.guest.mids.forEach((m) => { if (!l.some((x) => x.id === m.id)) l.push(m); }); return l; };
  const mid = (id) => mids().find((m) => m.id === id) || null, best = (p) => (p.routes[0] || {}).introducerId || null;
  /** Hand the rings the current people. The person in front stays in front; if they are gone, the most relevant one comes forward. */
  function spread(before) {
    const all = everyone(); if (!all.some((p) => p.username === T.sel)) { T.sel = all.length ? all[0].username : null; T.via = null; T.fail = null; }
    if (T.dial) { const order = arrange(all); T.dial.set({ me: T.data.me, people: order, mids: mids(), start: order.findIndex((p) => p.username === T.sel) }); } settle(before);
  }
  const reachOf = (s) => (s === 'pending_connector' ? 1 : s === 'pending_target' || s === 'accepted' ? 2 : 0);
  const now = () => { const p = person(T.sel), l = p && p.latest; return l && (l.introducerId === T.via || l.state === 'accepted' || OPEN.test(l.state)) ? l.state : ''; };
  /** Choose who is in the middle (a live request decides it, then your own choice, then the best way) and draw how far things are. */
  function settle(before) {
    const p = person(T.sel); if (!p) return; const l = p.latest; if (l && (OPEN.test(l.state) || l.state === 'accepted') && mid(l.introducerId)) T.via = l.introducerId; else if (!p.routes.some((r) => r.introducerId === T.via)) T.via = best(p);
    const s = now(); if (T.dial) T.dial.line(T.via, reachOf(s), /declined|expired/.test(s), before !== undefined && before !== s);
  }
  function choose(u, via) { if (u !== T.sel) { T.sel = u; T.via = via || null; T.fail = null; } else if (via) T.via = via; settle(); show(); }
  /** Someone picked from the list or a search. A person outside the suggestions joins the ring until the next one is picked. */
  function bring(p, found) {
    if (T.data && !T.data.people.some((x) => x.username === p.username)) T.guest = { p, mids: found ? found.introducers : [] }; else T.guest = null;
    T.sel = p.username; T.via = null; T.fail = null; closeList(); if (T.data) { spread(); if (T.dial) T.dial.go(arrange(everyone()).findIndex((x) => x.username === p.username)); } show(); const h = T.el.querySelector('.in-panel h2'); if (h) h.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- words
  const photo = (p) => { const u = p && p.avatarUrl && O.avatarUrl(p.avatarUrl); return u ? '<img class="in-av" src="' + esc(u) + '" alt="" referrerpolicy="no-referrer" decoding="async" data-in="' + esc(initials(p.displayName)) + '">' : '<span class="in-av" aria-hidden="true">' + esc(initials(p.displayName)) + '</span>'; };
  const CHANCE = { good: 'good chance', fair: 'fair chance' }; // a rough estimate (strength/model.ts): said when it helps, never to discourage
  function panel() {
    const p = person(T.sel); if (!p) return ''; const nm = esc(first(p.displayName)), m = mid(T.via), f = m && esc(first(m.displayName)), s = now(), l = p.latest, head = '<h2 tabindex="-1" id="inname">' + esc(p.displayName) + '</h2>' + (p.why.length ? '<p class="in-why">' + p.why.map(esc).join(' · ') + '</p>' : '');
    if (p.link === 'direct') return head + '<p class="in-say">You already know ' + nm + '.</p>';
    if (p.link === 'none' || !m) return head + '<p class="in-say">No one you know can introduce you yet.</p><button type="button" class="in-quiet" data-do="openProfile" data-id="' + esc(p.username) + '">Ask to connect instead</button>';
    const r = p.routes.find((x) => x.introducerId === T.via), others = p.routes.filter((x) => x.introducerId !== T.via).slice(0, 3), live = OPEN.test(s) || s === 'accepted';
    const say = { pending_connector: '<b>Sent.</b> ' + f + ' decides first.', pending_target: '<b>' + f + ' said yes.</b> Now it’s up to ' + nm + '.', accepted: '<b>You’re introduced.</b> Everyone said yes.', declined: 'This one didn’t go ahead. Nothing was shared.', expired: 'No answer came in time. Nothing was shared.' }[s];
    const way = '<p class="in-say"' + (say ? ' role="status"' : '') + '>' + (say || '<b>' + esc(m.displayName) + '</b> knows you both' + (r && CHANCE[r.chance] ? '<span class="in-ch"> · ' + CHANCE[r.chance] + '</span>' : '')) + '</p>' + (others.length && !live ? '<p class="in-or">' + (say ? 'Someone else who knows you both: ' : 'or through ') + others.map((o) => '<button type="button" data-do="inWay" data-id="' + esc(o.introducerId) + '">' + esc(first((mid(o.introducerId) || {}).displayName)) + '</button>').join('') + '</p>' : '');
    if (T.data.paused && !live) return head + way + '<p class="in-say">Introductions are paused for your account.</p><button type="button" class="in-quiet" data-do="go" data-to="trust">See why</button>';
    if (OPEN.test(s)) return head + way + (T.fail ? '<p class="in-err" role="alert">' + esc(T.fail) + '</p>' : '') + '<button type="button" class="in-quiet" data-do="inCancel"' + (T.busy ? ' disabled' : '') + '>Cancel request</button>';
    if (s === 'accepted' || s === 'declined') return head + way;
    return head + way + '<label class="sr" for="innote">Note for ' + f + ' and ' + nm + ', optional</label><input id="innote" type="text" maxlength="300" autocomplete="off" enterkeyhint="done" placeholder="Note for ' + f + ' and ' + nm + ' (optional)">' + (T.fail ? '<p class="in-err" role="alert">' + esc(T.fail) + '</p>' : '') +
      '<button type="button" class="in-go" data-do="inAsk"' + (T.busy ? ' disabled' : '') + '>' + (T.busy === 'ask' ? 'Sending…' : T.fail ? 'Try again' : l && s === 'expired' ? 'Ask again' : 'Introduce me') + '</button>';
  }
  function row(p, i, from) {
    const m = (from || mids()).find((x) => x.id === best(p)), l = p.latest, way = l && OPEN.test(l.state) ? 'Request sent' : p.link === 'direct' ? 'You know them' : p.link === 'route' && m ? 'Through ' + first(m.displayName) : 'No introduction possible yet';
    return '<button type="button" class="in-row" data-do="inPick" data-i="' + i + '">' + photo(p) + '<span><b>' + esc(p.displayName) + '</b><small>' + esc((p.why[0] ? p.why[0] + ' · ' : '') + way) + '</small></span></button>';
  }
  function list() {
    const q = T.q.trim(), off = '<button type="button" class="in-quiet" data-do="go" data-to="offnet">Not on Olora? Ask through someone you know</button>';
    if (q.length >= 2) {
      if (T.findErr) return '<p class="in-say" role="alert">' + esc(T.findErr) + '</p>'; if (!T.found) return '<p class="in-say" role="status">Searching…</p>';
      return (T.found.people.length ? T.found.people.map((p, i) => row(p, i, T.found.introducers)).join('') : '<p class="in-say" role="status">No one found for “' + esc(q) + '”.</p>') + off;
    }
    const all = T.data ? T.data.people : []; return all.length ? all.map((p, i) => row(p, i)).join('') : '<p class="in-say">Type a name, a university or an interest.</p>';
  }
  /** Instead of the rings: loading, nothing yet, or a failure. Each says what happens next. */
  function note() {
    if (!T.data) return T.err ? ['Can’t load this right now', T.err, '<button type="button" class="in-go" data-do="inRetry">Try again</button>'] : ['', 'Looking at who you know…', ''];
    if (everyone().length) return null;
    return T.data.connections ? ['No introductions yet', 'No one you know can introduce you to someone new right now. When that changes, they appear here.', ''] : ['It starts with one person', 'Connect with someone you know. The people they can introduce you to appear here.', '<button type="button" class="in-go" data-do="tab" data-k="search">Find people you know</button>'];
  }
  const put = (e, html) => { if (e._h === html) return false; const a = document.activeElement, k = a && e.contains(a) ? a.id ? '#' + a.id : a.getAttribute('data-do') ? '[data-do="' + a.getAttribute('data-do') + '"]' : '' : ''; e._h = html; e.innerHTML = html; if (k) { const n = e.querySelector(k); if (n) n.focus({ preventScroll: true }); } return true; };
  function show() {
    const h = T.el; if (!h) return; const $ = (s) => h.querySelector(s), n = note(), listing = T.listing || (!T.dial && !n), sel = person(T.sel);
    h.classList.toggle('listing', T.listing); h.classList.toggle('empty', !!n && !!(T.data || T.err)); $('.in-stage').hidden = listing; $('.in-list').hidden = !listing; if (listing) put($('.in-list'), list());
    $('.in-panel').hidden = T.listing || !!n || !sel; if (put($('.in-panel'), n ? '' : panel())) { const i = $('#innote'); if (i) i.value = T.notes[T.sel] || ''; }
    $('.in-note').hidden = !n || listing; put($('.in-note'), n ? (n[0] ? '<h2>' + n[0] + '</h2>' : '') + '<p>' + esc(n[1]) + '</p>' + n[2] : ''); $('.in-note').setAttribute('role', T.err && !T.data ? 'alert' : 'status'); $('.in-x').hidden = !T.listing;
    const c = $('canvas'), all = everyone(); c.hidden = !T.dial; if (sel) { const m = mid(T.via); c.setAttribute('role', 'slider'); c.tabIndex = 0; c.setAttribute('aria-label', 'People you could meet'); c.setAttribute('aria-valuemin', '1'); c.setAttribute('aria-valuemax', String(all.length)); c.setAttribute('aria-valuenow', String(all.indexOf(sel) + 1)); c.setAttribute('aria-valuetext', sel.displayName + (sel.link === 'route' && m ? ', through ' + m.displayName : '')); } else { c.setAttribute('role', 'img'); c.tabIndex = -1; c.setAttribute('aria-label', 'You, with nobody around you yet'); ['min', 'max', 'now', 'text'].forEach((x) => c.removeAttribute('aria-value' + x)); }
  }
  function build() {
    const h = document.createElement('section'); h.className = 'intro-one'; h.setAttribute('aria-label', 'Who you could meet');
    h.innerHTML = '<div class="in-find" role="search"><label class="sr" for="inq">Find someone by name, university or interest</label><input id="inq" type="search" maxlength="80" placeholder="Find someone" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"><button type="button" class="in-x" data-do="inClose" hidden>Close</button></div><div class="in-stage"><canvas role="img" aria-label="People you could meet"></canvas><div class="in-note" role="status"></div></div><div class="in-list" hidden></div><div class="in-panel" hidden></div>';
    h.addEventListener('error', (e) => { const im = e.target; if (im.tagName !== 'IMG') return; const s = document.createElement('span'); s.className = im.className; s.setAttribute('aria-hidden', 'true'); s.textContent = im.getAttribute('data-in'); im.replaceWith(s); }, true); // a photo that does not load falls back to initials
    h.addEventListener('input', (e) => { e.stopPropagation(); if (e.target.id === 'innote') T.notes[T.sel] = e.target.value; else if (e.target.id === 'inq') typed(e.target.value); }); // kept here, per person; never in the page's saved drafts
    h.addEventListener('focusin', (e) => { if (e.target.id === 'inq' && !T.listing) { T.listing = true; show(); } });
    h.addEventListener('keydown', (e) => { if (e.key === 'Escape' && T.listing) { O.DO.inClose(); } else if (e.key === 'Enter' && e.target.id === 'innote') e.target.blur(); });
    T.el = h; try { T.dial = create(h.querySelector('canvas'), { turn: (p) => { if (p && p.username !== T.sel) choose(p.username); }, mid: (id) => { const p = person(T.sel); if (p && p.routes.some((r) => r.introducerId === id)) { if (!OPEN.test(now()) && now() !== 'accepted') O.DO.inWay({ getAttribute: () => id }); return; } const q = everyone().find((x) => x.routes.some((r) => r.introducerId === id)); if (q) { choose(q.username, id); T.dial.go(arrange(everyone()).indexOf(q)); } } }); } catch (x) { T.dial = null; }
    if (T.data) spread();
  }
  function typed(v) {
    T.q = v; clearTimeout(timer); const q = v.trim(), mine = ++ask, who = turn; T.found = null; T.findErr = ''; show(); if (q.length < 2) return;
    timer = setTimeout(() => { fetchPeople(q).then((j) => { if (mine !== ask || who !== turn) return; T.found = j; show(); }, (e) => { if (mine !== ask || who !== turn) return; if (e && e.code === 'INVALID_INPUT') T.found = { people: [], introducers: [] }; else T.findErr = wrong(e); show(); }); }, 320);
  }
  function closeList() { clearTimeout(timer); ask++; T.listing = false; T.q = ''; T.found = null; T.findErr = ''; const i = T.el.querySelector('#inq'); i.value = ''; i.blur(); }

  // ---------------------------------------------------------------- what the buttons do
  const DO = O.DO;
  DO.inRetry = () => { load(); show(); };
  DO.inClose = () => { closeList(); show(); };
  DO.inPick = (b) => { const i = Number(b.getAttribute('data-i')), found = T.q.trim().length >= 2 ? T.found : null, p = (found || T.data).people[i]; if (p) bring(p, found); };
  DO.inWay = (b) => { T.via = b.getAttribute('data-id'); T.fail = null; O.haptic('select'); settle(); show(); };
  /** Ask through the existing request endpoint. Nothing is shown as sent before the server says so. Until it has answered, every retry carries the same key, so it can never be sent twice. */
  DO.inAsk = () => {
    const p = person(T.sel), via = T.via; if (T.busy || !p || !via || now() === 'accepted' || OPEN.test(now())) return; const note = (T.notes[p.username] || '').trim(), k = p.username + '|' + via + '|' + note, key = T.keys[k] || (T.keys[k] = O.uuid()); T.busy = 'ask'; T.fail = null; show(); const mine = turn;
    O.run(() => O.call('POST', '/v1/introductions', { connectorId: via, targetUsername: p.username, message: note || PLAIN }, { idem: key }).then((j) => {
      if (mine !== turn) return; T.busy = ''; delete T.keys[k]; delete T.notes[p.username]; const q = person(p.username); if (q) q.latest = { id: j.introduction.id, state: j.introduction.status, introducerId: via }; T.dirty = true; O.stale('intros', 'inbox'); O.haptic('success'); settle(''); show();
    }, (e) => { if (mine !== turn) return; T.busy = ''; const c = e && e.code; if (/^(INVALID_INPUT|NOT_ELIGIBLE|DUPLICATE_OPEN|COOLDOWN|TOO_MANY_OPEN|IDEMPOTENCY_CONFLICT)$/.test(c)) { delete T.keys[k]; T.dirty = true; O.stale('intros'); } T.fail = { NOT_ELIGIBLE: 'This introduction isn’t possible any more. Something changed between you.', COOLDOWN: 'You asked recently and it didn’t go ahead. Give it a few weeks.', DUPLICATE_OPEN: 'You’ve already asked. It’s waiting for an answer.', TOO_MANY_OPEN: 'You have many requests waiting. Let some be answered first.' }[c] || 'Not sent. ' + (O.explain(e) || 'Check your connection.'); O.haptic('warning'); show(); }), 'inAsk');
  };
  DO.inCancel = () => {
    const p = person(T.sel), l = p && p.latest; if (T.busy || !l) return; T.busy = 'cancel'; T.fail = null; show();
    O.run(() => O.call('POST', '/v1/introductions/' + encodeURIComponent(l.id) + '/transitions', { action: 'requester_cancel' }, { idem: O.uuid() }).then(() => { T.busy = ''; p.latest = null; T.dirty = true; O.stale('intros', 'inbox'); settle(); O.toast('Request cancelled', true); show(); }, (e) => { T.busy = ''; T.dirty = true; O.stale('intros'); T.fail = O.explain(e) || 'Not cancelled. Try again.'; show(); }), 'inCancel');
  };

  // ---------------------------------------------------------------- mounting
  let list0 = null;
  O.afterRender.push((root) => {
    const slot = root.querySelector('.intro-slot'); if (!slot) return; if (!T.el) build(); slot.appendChild(T.el); show(); if (T.dial) T.dial.wake();
    if (state.list !== list0) { if (list0 && T.data) T.dirty = true; list0 = state.list; } // something was answered: ask where things stand now
    if (!T.loading && !T.busy && (T.dirty || (!T.data && !T.err) || Date.now() - T.stamp > 60000)) load();
  });
  O.introductions = { ring, arrange, PLAIN, info: () => (T.dial ? T.dial.info() : null) };
}());
