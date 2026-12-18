// OLOra Living Tree. Your real introduction network as a still tree: you are the root, the people you know who can introduce you are the main branches, and the
// people each of them can introduce you to are the twigs. Every branch is a stored relationship returned by GET /v1/network/tree; nothing is drawn that the server did
// not send, and the server sends nothing that may not be seen (a longer path names nobody, not even the person at the end).
// Drawn as SVG with a small perspective projection (nearer rings are a little larger and clearer). No library, nothing downloaded, no inline styles. Nothing moves on
// its own: the tree only changes when you drag, zoom, select, or press a button. The layout is a pure function of the data, so positions never jump between visits.
(function () {
  'use strict';
  var O = window.Olora; if (!O) return;
  var esc = O.esc, call = O.call, state = O.state;
  var NS = 'http://www.w3.org/2000/svg', VW = 480, VH = 420, D = 900, MIN_K = 0.6, MAX_K = 3;
  var SIZE = { me: 26, intro: 21, dest: 17, priv: 9 }, HIT = 34, DEPTH = { me: 0, intro: 60, dest: 140, priv: 190 };
  var STEP = 7.5, GAP = 0.7, MAX_SPAN = 200, TIE_W = { close: 3.6, established: 2.8, building: 2, 'new': 1.3 }, CH_W = { good: 3.2, fair: 2.1, low: 1.2 };

  // ---------------------------------------------------------------- layout (pure: same data in, same places out)
  function project(x, y, z) { var f = D / (D + z); return { x: x * f, y: y * f, f: f }; }
  function layout(data) {
    var intro = data.introducers || [], dests = data.destinations || [], priv = data.privatePaths || [];
    var out = { nodes: [], edges: [] }, byIntro = {};
    intro.forEach(function (i) { byIntro[i.id] = { i: i, kids: [] }; });
    dests.forEach(function (d) { if (byIntro[d.introducerId]) byIntro[d.introducerId].kids.push({ kind: 'dest', d: d }); });
    priv.forEach(function (p) { if (byIntro[p.introducerId]) byIntro[p.introducerId].kids.push({ kind: 'priv', p: p }); });
    // main branches sit best-in-the-middle, the rest alternate outwards
    var order = []; intro.forEach(function (i, n) { if (n === 0) order.push(i); else if (n % 2) order.push(i); else order.unshift(i); });
    var slots = order.reduce(function (n, i) { return n + Math.max(2.4, byIntro[i.id].kids.length) + GAP; }, 0);
    var span = slots * STEP, grow = span > MAX_SPAN ? span / MAX_SPAN : 1; // too many to fit: the rings grow outwards so spacing is kept
    var step = STEP / grow, a = -(Math.min(span, MAX_SPAN)) / 2 + 0, R1 = 135 * grow, RING = [250 * grow, 312 * grow];
    out.nodes.push({ id: 'me', kind: 'me', depth: 'me', x: 0, y: 0, label: 'You', person: data.me });
    order.forEach(function (i) {
      var b = byIntro[i.id], w = Math.max(2.4, b.kids.length) * step, mid = a + w / 2; a += w + GAP * step;
      var ip = pol(R1, mid); var inode = { id: 'i:' + i.id, kind: 'intro', depth: 'intro', x: ip.x, y: ip.y, label: first(i.displayName), person: i, introducer: i, ang: mid };
      out.nodes.push(inode); out.edges.push({ from: 'me', to: inode.id, w: TIE_W[i.tie.band] || 1.3, cls: 'tie-' + i.tie.band });
      b.kids.forEach(function (k, n) {
        var ang = mid - b.kids.length * step / 2 + (n + 0.5) * step, r = RING[n % 2], p = pol(r, ang);
        if (k.kind === 'dest') {
          var nd = { id: 'd:' + k.d.username, kind: 'dest', depth: 'dest', x: p.x, y: p.y, label: first(k.d.displayName), person: k.d, introducer: i };
          out.nodes.push(nd); out.edges.push({ from: inode.id, to: nd.id, w: CH_W[k.d.chance && k.d.chance.band] || 1.2, cls: 'ch-' + (k.d.chance ? k.d.chance.band : 'low') });
        } else {
          var pn = { id: 'p:' + i.id + ':' + n, kind: 'priv', depth: 'priv', x: p.x, y: p.y, label: 'Private · not shown', introducer: i };
          out.nodes.push(pn); out.edges.push({ from: inode.id, to: pn.id, w: 1.2, cls: 'priv', dashed: true });
        }
      });
    });
    var pos = {}; out.nodes.forEach(function (n) { var q = project(n.x, n.y, DEPTH[n.depth]); n.px = q.x; n.py = q.y; n.f = q.f; n.r = SIZE[n.kind] * q.f; pos[n.id] = n; });
    out.edges.forEach(function (e, n) { e.a = pos[e.from]; e.b = pos[e.to]; e.sign = n % 2 ? 1 : -1; });
    out.pos = pos; return out;
  }
  function pol(r, deg) { var t = deg * Math.PI / 180; return { x: r * Math.sin(t), y: -r * Math.cos(t) }; } // 0° is straight up; the tree grows upwards
  function first(n) { n = String(n || '').trim().split(/\s+/)[0] || 'Someone'; return n.length > 12 ? n.slice(0, 11) + '…' : n; }
  function curve(e) {
    var ax = e.a.px, ay = e.a.py, bx = e.b.px, by = e.b.py, mx = (ax + bx) / 2, my = (ay + by) / 2, dx = bx - ax, dy = by - ay, k = 0.16 * e.sign;
    return 'M' + r1(ax) + ' ' + r1(ay) + 'Q' + r1(mx - dy * k) + ' ' + r1(my + dx * k) + ' ' + r1(bx) + ' ' + r1(by);
  }
  function r1(n) { return Math.round(n * 10) / 10; }
  // The starting view: the whole tree, centred and as large as fits. A pure function of the layout, so it is the same every visit.
  function home(L) {
    var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; L.nodes.forEach(function (n) { x0 = Math.min(x0, n.px - n.r - 22); x1 = Math.max(x1, n.px + n.r + 22); y0 = Math.min(y0, n.py - n.r - 4); y1 = Math.max(y1, n.py + n.r + 22); });
    var k = Math.max(MIN_K, Math.min(1.7, 450 / Math.max(x1 - x0, 1), 390 / Math.max(y1 - y0, 1)));
    return { k: k, tx: -k * (x0 + x1) / 2, ty: -137 - k * (y0 + y1) / 2 };
  }
  O.treeLayout = layout;

  // ---------------------------------------------------------------- state and data
  var T = { data: null, err: '', loading: false, stamp: 0, dirty: false, more: false, sel: null, focus: null, k: 1, tx: 0, ty: 0, touched: false, saved: null, el: null, svg: null, vp: null, say: '' };
  O.resetHooks.push(function () { T.data = null; T.err = ''; T.stamp = 0; T.sel = T.focus = T.saved = null; T.k = 1; T.tx = T.ty = 0; T.touched = false; T.more = false; if (T.el && T.el.parentNode) T.el.parentNode.removeChild(T.el); T.el = T.svg = T.vp = null; });
  function fetchTree() {
    if (T.loading) return; T.loading = true; T.err = '';
    var q = T.focus ? '?focus=' + encodeURIComponent(T.focus) : '?introducers=' + (T.more ? 10 : 6) + '&perIntroducer=' + (T.more ? 5 : 3);
    call('GET', '/v1/network/tree' + q).then(function (j) { T.data = j; T.stamp = Date.now(); T.dirty = false; T.loading = false; if (T.sel && !find(T.sel)) T.sel = null; paint(); }, function (e) {
      T.loading = false; T.err = O.explain ? String(O.explain(e)) : 'The tree could not be loaded.'; paint();
    });
  }
  function find(id) { return T.data && layout(T.data).pos[id]; }

  // ---------------------------------------------------------------- drawing
  function el(tag, attrs, parent) { var n = document.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); }); if (parent) parent.appendChild(n); return n; }
  function bandText(n) {
    if (n.kind === 'dest') return (n.person.chance ? O.CHANCE[n.person.chance.band] : 'Chance not known') + ' through ' + first(n.introducer.displayName);
    if (n.kind === 'intro') return (O.STRENGTH[n.person.tie.band] || '') + ' connection, ' + n.person.reachable + (n.person.reachable === 1 ? ' person' : ' people') + ' they can introduce';
    if (n.kind === 'priv') return 'A longer path through ' + first(n.introducer.displayName) + '. The people in between stay private.';
    return 'This is you';
  }
  function nodeName(n) { return n.kind === 'priv' ? 'Private · not shown' : n.kind === 'me' ? 'You' : n.person.displayName; }
  function pathIds(L, id) { var ids = { me: 1 }, n = L.pos[id]; if (!n) return ids; ids[id] = 1; if (n.kind === 'dest' || n.kind === 'priv') ids['i:' + n.introducer.id] = 1; return ids; }
  function paint() {
    var host = T.el; if (!host) return;
    var body = host.querySelector('.tree-body'); if (!body) return;
    if (!T.data) { body.innerHTML = T.err ? '<p class="empty" role="alert">' + esc(T.err) + '</p><button type="button" class="sec" data-do="treeRetry">Try again</button>' : '<p class="meta" role="status">Loading your network…</p>'; T.svg = null; return; }
    if (!T.data.introducers.length) { body.innerHTML = '<p class="empty">No one you know can introduce you yet. When your connections accept introductions, they appear here.</p>'; T.svg = null; return; }
    var L = layout(T.data), on = T.sel ? pathIds(L, T.sel) : null;
    if (!T.touched) { var hm = home(L); T.k = hm.k; T.tx = hm.tx; T.ty = hm.ty; }
    if (!T.svg) { body.innerHTML = ''; buildSvg(body); }
    var vp = T.vp; while (vp.firstChild) vp.removeChild(vp.firstChild);
    var gE = el('g', { 'class': 'tr-edges' }, vp), gN = el('g', { 'class': 'tr-nodes' }, vp);
    L.edges.forEach(function (e) {
      var live = on && on[e.from] && on[e.to];
      el('path', { d: curve(e), 'class': 'tr-b ' + e.cls + (e.dashed ? ' dash' : '') + (live ? ' on' : on ? ' dim' : ''), 'stroke-width': r1(e.w * e.b.f), fill: 'none', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke', 'data-to': e.to }, gE);
    });
    L.nodes.forEach(function (n) {
      var live = on && on[n.id], sel = T.sel === n.id;
      var g = el('g', { 'class': 'tr-n ' + n.kind + (sel ? ' sel' : '') + (live ? ' on' : on ? ' dim' : ''), 'data-n': n.id, transform: 'translate(' + r1(n.px) + ' ' + r1(n.py) + ')', role: 'button', tabindex: '0', 'aria-pressed': String(sel),
        'aria-label': nodeName(n) + '. ' + bandText(n) + (n.kind === 'dest' && n.person.request ? '. Introduction requested.' : '') }, gN);
      el('circle', { 'class': 'tr-hit', r: HIT }, g);
      el('circle', { 'class': 'tr-ring', r: r1(n.r + 2.5) }, g);
      el('circle', { 'class': 'tr-ph', r: r1(n.r) }, g);
      if (n.kind !== 'priv') {
        var url = n.person && n.person.avatarUrl && O.avatarUrl(n.person.avatarUrl);
        if (url) {
          var cp = el('clipPath', { id: 'tc' + cid(n.id) }, g); el('circle', { r: r1(n.r) }, cp);
          var im = el('image', { href: url, x: -r1(n.r), y: -r1(n.r), width: r1(n.r * 2), height: r1(n.r * 2), 'clip-path': 'url(#tc' + cid(n.id) + ')', preserveAspectRatio: 'xMidYMid slice', 'class': 'tr-img', decoding: 'async' }, g);
          im.addEventListener('error', function () { if (im.parentNode) im.parentNode.removeChild(im); });
        } else el('circle', { 'class': 'tr-sil', r: r1(n.r * 0.32), cy: -r1(n.r * 0.2) }, g), el('path', { 'class': 'tr-sil', d: 'M' + r1(-n.r * 0.62) + ' ' + r1(n.r * 0.7) + 'Q0 ' + r1(-n.r * 0.1) + ' ' + r1(n.r * 0.62) + ' ' + r1(n.r * 0.7) + 'Z' }, g);
      }
      var t = el('text', { 'class': 'tr-t', y: r1(n.r + 13), 'text-anchor': 'middle' }, g); t.textContent = n.label;
    });
    var info = host.querySelector('.tree-detail'); info.innerHTML = detail(L);
    var cnt = host.querySelector('.tree-count');
    if (cnt) cnt.textContent = T.data.introducers.length + (T.data.introducers.length === 1 ? ' introducer' : ' introducers') + ', ' + T.data.destinations.length + (T.data.destinations.length === 1 ? ' person' : ' people') + ' shown' + (T.focus ? ' for ' + first((T.data.introducers[0] || {}).displayName) : '');
    host.querySelector('.tree-say').textContent = T.say; applyView();
    var more = host.querySelector('[data-do="treeMore"]'); if (more) more.hidden = !!T.focus || T.more || !T.data.more;
    var back = host.querySelector('[data-do="treeBack"]'); if (back) back.hidden = !T.focus;
  }
  function cid(s) { return String(s).replace(/[^a-z0-9]/gi, '_'); }
  function photoHtml(p) { var u = p && p.avatarUrl && O.avatarUrl(p.avatarUrl); return u ? '<img class="tree-ph" src="' + esc(u) + '" alt="" width="52" height="52">' : '<span class="tree-ph none" aria-hidden="true"></span>'; }
  function detail(L) {
    var n = T.sel && L.pos[T.sel]; if (!n || n.kind === 'me') return '<p class="meta">Tap a person to see how you could reach them.</p>';
    if (n.kind === 'priv') return '<div class="tree-card"><span class="tree-ph none" aria-hidden="true"></span><div><h3>Private · not shown</h3><p>A longer path through ' + esc(first(n.introducer.displayName)) + '. The people in between stay private. It cannot be requested yet.</p></div></div>';
    var p = n.person, i = n.introducer, nm = first(p.displayName);
    if (n.kind === 'intro') {
      var why = (p.tie.reasons || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('');
      return '<div class="tree-card">' + photoHtml(p) + '<div><h3>' + esc(p.displayName) + '</h3><p>' + esc(O.STRENGTH[p.tie.band] || '') + ' connection. ' + p.reachable + (p.reachable === 1 ? ' person' : ' people') + ' you do not know yet.</p>' + (why ? '<ul>' + why + '</ul>' : '') + '</div></div>' +
        (T.focus ? '' : '<div class="actions"><button type="button" class="sec" data-do="treeFocus" data-id="' + esc(p.id) + '">Show only ' + esc(nm) + '’s people</button></div>');
    }
    var tie = (i.tie.reasons || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join(''), also = (p.alsoVia || []).map(function (id) { var x = (T.data.introducers || []).filter(function (y) { return y.id === id; })[0]; return x ? first(x.displayName) : ''; }).filter(Boolean);
    return '<div class="tree-card">' + photoHtml(p) + '<div><h3>' + esc(p.displayName) + '</h3>' + (p.headline ? '<p class="tree-hl">' + esc(p.headline) + '</p>' : '') +
      '<p><strong>' + esc(p.chance ? O.CHANCE[p.chance.band] : 'Chance not known') + '</strong> through ' + esc(first(i.displayName)) + (also.length ? ', who is one of ' + (also.length + 1) + ' of your connections who know them' : '') + '.</p>' +
      '<p class="meta">Your tie to ' + esc(first(i.displayName)) + ': ' + esc(O.STRENGTH[i.tie.band] || '') + '.</p>' + (tie ? '<ul>' + tie + '</ul>' : '') + '</div></div>' +
      '<div class="actions">' + (p.request ? '<button type="button" disabled>Request pending</button><p class="meta" role="status">' + esc(first(i.displayName)) + (p.request.state === 'pending_target' ? ' agreed. ' + esc(nm) + ' decides next.' : ' has not answered yet.') + '</p>'
        : '<button type="button" data-do="treeAsk" data-id="' + esc(n.id) + '">Ask ' + esc(first(i.displayName)) + ' to introduce you</button>') + '</div>';
  }
  function buildSvg(body) {
    var svg = el('svg', { 'class': 'tree-svg', viewBox: (-VW / 2) + ' ' + (-VH + 70) + ' ' + VW + ' ' + VH, role: 'group', 'aria-label': 'Your introduction tree. You are at the bottom; the people you know are the branches; the people they can introduce you to are at the tips.', focusable: 'false' });
    T.svg = svg; T.vp = el('g', { 'class': 'tr-vp' }, svg); body.appendChild(svg); wire(svg);
  }
  function applyView() { if (T.vp) T.vp.setAttribute('transform', 'translate(' + r1(T.tx) + ' ' + r1(T.ty) + ') scale(' + T.k.toFixed(3) + ')'); }

  // ---------------------------------------------------------------- interaction: drag to pan, wheel / pinch / buttons to zoom, tap to select
  function wire(svg) {
    var pts = {}, down = null, pinch = null;
    function unit() { var r = svg.getBoundingClientRect(); return r.width ? VW / r.width : 1; } // client pixels to drawing units
    svg.addEventListener('pointerdown', function (e) {
      pts[e.pointerId] = { x: e.clientX, y: e.clientY }; try { svg.setPointerCapture(e.pointerId); } catch (x) { /* not capturable */ }
      var ids = Object.keys(pts);
      if (ids.length === 1) down = { x: e.clientX, y: e.clientY, tx: T.tx, ty: T.ty, moved: false, node: e.target.closest ? e.target.closest('[data-n]') : null };
      else if (ids.length === 2) { var a = pts[ids[0]], b = pts[ids[1]]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: T.k }; if (down) down.moved = true; }
    });
    svg.addEventListener('pointermove', function (e) {
      if (!pts[e.pointerId]) return; pts[e.pointerId] = { x: e.clientX, y: e.clientY }; var ids = Object.keys(pts);
      if (ids.length === 2 && pinch) { var a = pts[ids[0]], b = pts[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch.d > 0) { T.k = clamp(pinch.k * d / pinch.d); T.touched = true; applyView(); } return; }
      if (!down) return; var dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!down.moved && Math.hypot(dx, dy) < 6) return; down.moved = true; T.touched = true; var u = unit(); T.tx = down.tx + dx * u; T.ty = down.ty + dy * u; applyView();
    });
    function up(e) {
      delete pts[e.pointerId]; if (Object.keys(pts).length < 2) pinch = null;
      if (Object.keys(pts).length === 0 && down) { var d = down; down = null; if (!d.moved && d.node) select(d.node.getAttribute('data-n')); else if (!d.moved && e.type === 'pointerup') select(null); }
    }
    svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', function (e) { down = null; up(e); });
    svg.addEventListener('wheel', function (e) { e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
    svg.addEventListener('keydown', function (e) {
      var n = e.target.closest ? e.target.closest('[data-n]') : null;
      if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(n.getAttribute('data-n')); }
      else if (e.key === 'Escape') select(null);
      else if (e.key === '+' || e.key === '=') zoomBy(1.2); else if (e.key === '-') zoomBy(1 / 1.2);
      else if (e.key.indexOf('Arrow') === 0 && !n) { var s = 30; if (e.key === 'ArrowLeft') T.tx += s; else if (e.key === 'ArrowRight') T.tx -= s; else if (e.key === 'ArrowUp') T.ty += s; else T.ty -= s; T.touched = true; applyView(); e.preventDefault(); }
    });
  }
  function clamp(k) { return Math.max(MIN_K, Math.min(MAX_K, k)); }
  function zoomAt(cx, cy, f) {
    var r = T.svg.getBoundingClientRect(), u = VW / (r.width || VW), px = (cx - r.left) * u - VW / 2, k = clamp(T.k * f), g = k / T.k;
    // keep the point under the finger fixed: the drawing origin is at (VW/2, VH-70) in view space
    var ox = (cx - r.left) * u - VW / 2, oy = (cy - r.top) * u - (VH - 70); T.tx = ox - (ox - T.tx) * g; T.ty = oy - (oy - T.ty) * g; T.k = k; T.touched = true; applyView();
  }
  function zoomBy(f) { var r = T.svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, f); }
  function select(id) {
    T.sel = id && T.sel !== id ? id : (id ? id : null); // the position of the tree is left alone
    var L = T.data && layout(T.data), n = id && L && L.pos[id]; T.say = n ? nodeName(n) + '. ' + bandText(n) : 'Selection cleared'; paint();
    var b = T.el && T.el.querySelector('[data-n="' + (T.sel || '') + '"]'); if (b && b.focus) try { b.focus({ preventScroll: true }); } catch (x) { /* ignore */ }
  }

  // ---------------------------------------------------------------- buttons
  O.DO.treeRetry = function () { fetchTree(); paint(); };
  O.DO.treeMore = function () { T.more = true; fetchTree(); };
  O.DO.treeZoomIn = function () { if (T.svg) zoomBy(1.25); };
  O.DO.treeZoomOut = function () { if (T.svg) zoomBy(1 / 1.25); };
  O.DO.treeReset = function () { T.touched = false; paint(); };
  O.DO.treeFocus = function (b) { T.saved = { k: T.k, tx: T.tx, ty: T.ty, sel: T.sel, touched: T.touched }; T.focus = b.getAttribute('data-id'); T.touched = false; T.sel = null; T.data = null; paint(); fetchTree(); };
  O.DO.treeBack = function () { var s = T.saved; T.focus = null; T.data = null; T.sel = s ? s.sel : null; if (s) { T.k = s.k; T.tx = s.tx; T.ty = s.ty; T.touched = s.touched; } else T.touched = false; T.saved = null; paint(); fetchTree(); };
  O.DO.treeAsk = function (b) {
    var n = find(b.getAttribute('data-id')); if (!n || n.kind !== 'dest' || n.person.request) return;
    T.dirty = true; state.sub = null; state.introNew = true; state.search = state.found = state.results = null;
    state.compose = { connectorId: n.introducer.id, name: n.introducer.displayName, username: n.person.username, target: n.person.displayName }; O.render();
    var m = document.getElementById('ms'); if (m) m.focus();
  };

  // ---------------------------------------------------------------- mounting (the element is kept between screen redraws, so the view is never lost)
  function build() {
    var h = document.createElement('section'); h.className = 'card tree'; h.setAttribute('aria-labelledby', 'treeH');
    h.innerHTML = '<h2 id="treeH">Your network tree</h2><p class="sub">The people you know, and who they can introduce you to. Thicker branches are better chances.</p>' +
      '<div class="tree-bar"><span class="meta tree-count" role="status"></span><span class="tree-zoom"><button type="button" class="sec" data-do="treeZoomOut" aria-label="Zoom out">−</button><button type="button" class="sec" data-do="treeZoomIn" aria-label="Zoom in">+</button><button type="button" class="sec" data-do="treeReset">Reset</button></span></div>' +
      '<div class="tree-body"></div><p class="tree-say sr-only" role="status" aria-live="polite"></p>' +
      '<div class="tree-detail" aria-live="polite"></div><div class="actions"><button type="button" class="sec" data-do="treeBack" hidden>All introducers</button><button type="button" class="sec" data-do="treeMore" hidden>Show more people</button></div>';
    return h;
  }
  // Not shown beside a search result: a route to one person keeps its middle person private, and this page must not show that person by another name.
  O.addHub('search', function () { return state.found || state.search || state.results ? '' : '<div class="tree-slot"></div>'; });
  O.afterRender.push(function (root) {
    var slot = root.querySelector('.tree-slot'); if (!slot) return;
    if (!T.el) { T.el = build(); paint(); }
    slot.appendChild(T.el);
    if (state.compose) { T.dirty = true; return; } // a request is being written: ask the server again once it is sent or cancelled, not before
    if (!T.data && !T.loading) fetchTree(); else if (T.dirty || Date.now() - T.stamp > 20000) fetchTree();
  });
}());
