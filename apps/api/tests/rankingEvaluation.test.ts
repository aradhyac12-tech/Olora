// Reproducible synthetic evaluation of the name-search ranker (pure function, seeded). Not an evaluation of the full recommendation engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankResults, nameMatch, type Signals } from '../src/discovery/ranking.ts';

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }
const FIRST = ['Aida', 'Aidar', 'Aigul', 'Bakyt', 'Cholpon', 'Dastan', 'Emil', 'Farida'], LAST = ['Sadykova', 'Toktogulov', 'Asanov', 'Isaev', 'Kasymov', 'Omurova'];

function dataset(seed: number, n: number, query: string) {
  const r = rng(seed); const people = [];
  for (let i = 0; i < n; i++) {
    const displayName = `${FIRST[Math.floor(r() * FIRST.length)]} ${LAST[Math.floor(r() * LAST.length)]}`;
    const nm = nameMatch(displayName, query);
    const signals: Signals = { exactUsername: false, nameMatch: nm, sharedAffiliation: r() < 0.2 ? 'Osh State University' : null, hasMutualConnection: r() < 0.2, routeAvailable: r() < 0.15, sharedCommunity: null, completeness: Math.floor(r() * 4) };
    // ground truth: relevant = the name matches the query (the only thing the searcher typed)
    people.push({ displayName, username: `u${i}`, signals, relevant: nm !== 'none' });
  }
  return people;
}
const precisionAt = (ranked: Array<{ relevant: boolean }>, k: number) => ranked.slice(0, k).filter((x) => x.relevant).length / Math.min(k, ranked.length);

test('ranking evaluation: deterministic, name matches first, precision@5/10/20 on a seeded dataset, no duplicates, every reason is true', () => {
  const run = () => rankResults(dataset(42, 400, 'aida'));
  const a = run(), b = run();
  assert.deepEqual(a.map((x) => x.username), b.map((x) => x.username), 'same seed, same order');
  assert.equal(new Set(a.map((x) => x.username)).size, a.length, 'no duplicates');
  for (const k of [5, 10, 20]) assert.ok(precisionAt(a, k) >= 0.99, `precision@${k} = ${precisionAt(a, k)}`);
  for (const x of a) {
    const s = x.signals;
    assert.equal(x.reasons.some((t) => /Shares a verified affiliation/.test(t)), s.sharedAffiliation !== null, 'affiliation reason iff it exists');
    assert.equal(x.reasons.some((t) => /connection in common/.test(t)), s.hasMutualConnection, 'mutual reason iff it exists');
    assert.equal(x.reasons.some((t) => /introduction/.test(t)), s.routeAvailable);
  }
});
