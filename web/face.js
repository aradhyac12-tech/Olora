// Finds a face in the camera picture, on the phone, so that the screen can say what to do before a picture is taken. Runs as a worker. Nothing is stored or sent from here, and nothing is decided:
// the server looks at the pictures again with its own copy. It finds a face and five points; it does not know who it is.
// The model is YuNet (Shiqi Yu, OpenCV Zoo, MIT licence), the same as on the server; the calculation is written out below, without a library.
(function () {
  'use strict';
  var W = null, at = 0;
  function take(n) { var s = W.subarray(at, at + n); at += n; return s; }
  // One layer: pictures are lists of planes, one after the other.
  function relu(d) { for (var i = 0; i < d.length; i++) if (d[i] < 0) d[i] = 0; }
  function first(x, k, b) { // 3 x 3, every second pixel, 3 planes in, 16 out
    var w = x.w >> 1, h = x.h >> 1, o = new Float32Array(16 * w * h);
    for (var c = 0; c < 16; c++) for (var p = 0; p < 3; p++) for (var j = 0; j < 3; j++) for (var i = 0; i < 3; i++) { var v = k[c * 27 + p * 9 + j * 3 + i]; for (var y = 0; y < h; y++) { var Y = y * 2 + j - 1; if (Y < 0 || Y >= x.h) continue; var r = (p * x.h + Y) * x.w, q = (c * h + y) * w; for (var X = 0; X < w; X++) { var s = X * 2 + i - 1; if (s >= 0 && s < x.w) o[q + X] += v * x.d[r + s]; } } }
    for (c = 0; c < 16; c++) for (i = c * w * h; i < (c + 1) * w * h; i++) o[i] += b[c]; return { w: w, h: h, c: 16, d: o };
  }
  function mix(x, n, k, b) { // 1 x 1: every plane out is a mixture of all planes in
    var s = x.w * x.h, o = new Float32Array(n * s); for (var c = 0; c < n; c++) { var q = c * s, i; for (i = 0; i < s; i++) o[q + i] = b[c]; for (var p = 0; p < x.c; p += 4) { var a = k[c * x.c + p], e = k[c * x.c + p + 1], f = k[c * x.c + p + 2], g = k[c * x.c + p + 3], r = p * s, r1 = r + s, r2 = r1 + s, r3 = r2 + s, d = x.d; for (i = 0; i < s; i++) o[q + i] += a * d[r + i] + e * d[r1 + i] + f * d[r2 + i] + g * d[r3 + i]; } } return { w: x.w, h: x.h, c: n, d: o };
  }
  function near(x, k, b) { // 3 x 3 inside each plane, the outside counts as nothing
    var w = x.w, h = x.h, o = new Float32Array(x.d.length), d = x.d;
    for (var c = 0; c < x.c; c++) { var K = c * 9, a = k[K], e = k[K + 1], f = k[K + 2], g = k[K + 3], m = k[K + 4], n = k[K + 5], p = k[K + 6], q = k[K + 7], r = k[K + 8], z = c * w * h;
      for (var y = 0; y < h; y++) for (var i = 0; i < w; i++) { var t = z + y * w + i, up = y > 0, dn = y < h - 1, lf = i > 0, rt = i < w - 1, v = m * d[t] + b[c]; if (lf) v += g * d[t - 1]; if (rt) v += n * d[t + 1]; if (up) { v += e * d[t - w]; if (lf) v += a * d[t - w - 1]; if (rt) v += f * d[t - w + 1]; } if (dn) { v += q * d[t + w]; if (lf) v += p * d[t + w - 1]; if (rt) v += r * d[t + w + 1]; } o[t] = v; } }
    return { w: w, h: h, c: x.c, d: o };
  }
  function unit(x, n, plain) { var y = mix(x, n, take(n * x.c), take(n)); y = near(y, take(n * 9), take(n)); if (!plain) relu(y.d); return y; }
  function half(x) { var w = x.w >> 1, h = x.h >> 1, o = new Float32Array(x.c * w * h), n = 0; for (var c = 0; c < x.c; c++) for (var y = 0; y < h; y++) { var r = (c * x.h + y * 2) * x.w; for (var i = 0; i < w; i++) { var t = r + i * 2; o[n++] = Math.max(x.d[t], x.d[t + 1], x.d[t + x.w], x.d[t + x.w + 1]); } } return { w: w, h: h, c: x.c, d: o }; }
  function plus(a, b) { var o = new Float32Array(a.d), n = 0; for (var c = 0; c < a.c; c++) for (var y = 0; y < a.h; y++) for (var i = 0; i < a.w; i++) o[n++] += b.d[(c * b.h + (y >> 1)) * b.w + (i >> 1)]; return { w: a.w, h: a.h, c: a.c, d: o }; }
  var sig = function (v) { return 1 / (1 + Math.exp(-v)); };
  /** RGBA, both sides a multiple of 32. Faces with the same numbers as on the server: box, score, eye, eye, nose, mouth, mouth. */
  function faces(px, w, h) {
    var s = w * h, x = { w: w, h: h, c: 3, d: new Float32Array(3 * s) }, i, p, lv, found = [], keep = []; for (i = 0; i < s; i++) { x.d[i] = px[i * 4 + 2]; x.d[s + i] = px[i * 4 + 1]; x.d[2 * s + i] = px[i * 4]; }
    at = 0; x = first(x, take(432), take(16)); relu(x.d); x = half(unit(x, 16)); x = unit(unit(x, 16), 32); x = half(unit(unit(x, 32), 64));
    var a = unit(unit(x, 64), 64), b = unit(unit(half(a), 64), 64), c = unit(unit(half(b), 64), 64); c = unit(c, 64); b = unit(plus(b, c), 64); a = unit(plus(a, b), 64); lv = [a, b, c];
    var head = function (n) { return lv.map(function (l) { return unit(l, n, true); }); }, cls = head(1), box = head(4), obj = head(1), pts = head(10);
    for (var l = 0; l < 3; l++) { var st = 8 << l, cw = lv[l].w, n = cw * lv[l].h; for (i = 0; i < n; i++) { var score = Math.sqrt(sig(cls[l].d[i]) * sig(obj[l].d[i])); if (score < 0.6) continue; var col = i % cw, row = Math.floor(i / cw), bw = Math.exp(box[l].d[2 * n + i]) * st, bh = Math.exp(box[l].d[3 * n + i]) * st, f = { x: (col + box[l].d[i]) * st - bw / 2, y: (row + box[l].d[n + i]) * st - bh / 2, w: bw, h: bh, score: score, points: [] }; for (p = 0; p < 5; p++) f.points.push([(pts[l].d[p * 2 * n + i] + col) * st, (pts[l].d[(p * 2 + 1) * n + i] + row) * st]); found.push(f); } }
    found.sort(function (q, r) { return r.score - q.score; }); found.forEach(function (q) { if (keep.every(function (r) { var X = Math.min(q.x + q.w, r.x + r.w) - Math.max(q.x, r.x), Y = Math.min(q.y + q.h, r.y + r.h) - Math.max(q.y, r.y); return X <= 0 || Y <= 0 || X * Y / (q.w * q.h + r.w * r.h - X * Y) < 0.3; })) keep.push(q); }); return keep;
  }
  /** Weights are saved as 16-bit floats to keep the file small. */
  function open(buf) { var u = new Uint16Array(buf), o = new Float32Array(u.length); for (var i = 0; i < u.length; i++) { var v = u[i], e = v >> 10 & 31, f = v & 1023, m = e ? (1 + f / 1024) * Math.pow(2, e - 15) : f / 16777216; o[i] = v & 32768 ? -m : m; } W = o; }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { open: open, faces: faces }; return; }
  self.onmessage = function (ev) {
    var m = ev.data; if (m.w) { if (!W) return self.postMessage({ n: m.n, faces: null }); return self.postMessage({ n: m.n, faces: faces(new Uint8ClampedArray(m.px), m.w, m.h) }); }
    fetch('face-net.bin').then(function (r) { if (!r.ok) throw new Error('missing'); return r.arrayBuffer(); }).then(function (b) { open(b); faces(new Uint8ClampedArray(64 * 64 * 4), 64, 64); self.postMessage({ ready: true }); }).catch(function () { self.postMessage({ ready: false }); });
  };
}());
