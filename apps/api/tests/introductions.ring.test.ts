// The two rings of the Introduction page: pure geometry, run from the real file. Nobody may ever sit on top of somebody else, however many there are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
type Ring = { loop: boolean; off(i: number, pos: number): number; at(o: number): number; size(o: number): number };
const box: any = { Olora: { esc: String, state: {}, DO: {}, resetHooks: [], afterRender: [], haptic() {}, calm: () => false } }; box.window = box; vm.createContext(box);
vm.runInContext(readFileSync(new URL('../../../web/introductions.js', import.meta.url), 'utf8'), box);
const ring = box.Olora.introductions.ring as (n: number, R: number, front: number, near: number, room: number, wide: number) => Ring, arrange = box.Olora.introductions.arrange as <T>(l: T[]) => T[];
const outer = (n: number, R = 143) => ring(n, R, 64, 38 * R / 150, 84 * R / 150, 46 * R / 150), inner = (n: number, R = 66) => ring(n, R, 35, 21, 40, 26);

for (const [name, make, R] of [['outer', outer, 143], ['inner', inner, 66]] as const) test(`${name} ring: no two people overlap, from one to four hundred, at rest and while turning`, () => {
  for (const n of [1, 2, 3, 5, 8, 13, 14, 15, 16, 20, 33, 60, 120, 400]) for (const pos of [0, 0.3, 0.5, (n - 1) / 2, n - 1]) {
    const r = make(n, R), p = Array.from({ length: n }, (_, i) => { const o = r.off(i, pos), a = r.at(o); return { x: R * Math.sin(a), y: R * Math.cos(a), r: r.size(o) / 2, a }; });
    for (let i = 0; i < n; i++) { assert.ok(Number.isFinite(p[i]!.x) && p[i]!.r > 0); assert.ok(Math.abs(p[i]!.a) < Math.PI * 2 - 0.2, `n=${n}: the end does not run into the beginning`); for (let j = i + 1; j < n; j++) { const d = Math.hypot(p[i]!.x - p[j]!.x, p[i]!.y - p[j]!.y) - p[i]!.r - p[j]!.r; assert.ok(d > -0.6, `n=${n} pos=${pos}: ${i} and ${j} overlap by ${-d}`); } }
  }
});
test('the person in front is exactly at the front, the largest, and readable on the smallest phone', () => { for (const n of [1, 7, 60]) { const r = outer(n, 90); assert.equal(r.at(r.off(2 % n, 2 % n)), 0); assert.ok(r.size(0) >= 52); assert.ok(r.size(0) > r.size(1)); } });
test('the best person starts in front, and both ways lead to the next best', () => {
  const a = arrange([1, 2, 3, 4, 5, 6, 7]), m = a.indexOf(1); assert.deepEqual([a[m - 1], a[m + 1]].sort(), [2, 3]); assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5, 6, 7]); for (let i = m; i < a.length - 1; i++) assert.ok(a[i]! < a[i + 1]!); for (let i = m; i > 0; i--) assert.ok(a[i]! < a[i - 1]!); assert.equal(arrange([]).length, 0);
});
test('a full ring closes; a small group does not wrap around', () => { assert.equal(outer(60).loop, true); assert.equal(outer(5).loop, false); const r = outer(60); assert.equal(r.off(59, 0), -1, 'the last is next to the first'); });
