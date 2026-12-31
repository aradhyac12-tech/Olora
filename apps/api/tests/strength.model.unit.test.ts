import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeStrength, reliability, openness, routeChance, strengthBand, chanceBand, responsiveness, type TieSignals, type NodeSignals } from '../src/strength/model.ts';

const none: TieSignals = { ageDays: 0, type: 'acquaintance', identityLink: false, metInPerson: false, mutuals: 0, sharedContexts: 0, introAccepted: 0, introConnected: 0 };
const rich: TieSignals = { ageDays: 1200, type: 'family', identityLink: true, metInPerson: true, mutuals: 8, sharedContexts: 3, introAccepted: 3, introConnected: 2 };
const quiet: NodeSignals = { received: 0, agreed: 0, medianHours: null, decided: 0, accepted: 0, identityChecked: false, emailConfirmed: true };
const good: NodeSignals = { received: 12, agreed: 11, medianHours: 6, decided: 10, accepted: 9, identityChecked: true, emailConfirmed: true };
const bad: NodeSignals = { received: 12, agreed: 2, medianHours: 300, decided: 10, accepted: 1, identityChecked: false, emailConfirmed: false };

test('a brand-new acquaintance is "new", a long close tie with history is "close"', () => {
  assert.equal(edgeStrength(none).band, 'new'); assert.equal(edgeStrength(rich).band, 'close');
  assert.ok(edgeStrength(rich).score > edgeStrength(none).score);
});
test('each signal only ever helps, and the score stays within 0..1', () => {
  const base = edgeStrength({ ...none, ageDays: 100 }).score;
  for (const patch of [{ ageDays: 400 }, { type: 'family' }, { mutuals: 3 }, { metInPerson: true }, { identityLink: true }, { sharedContexts: 2 }, { introAccepted: 2 }, { introConnected: 1 }] as Partial<TieSignals>[])
    assert.ok(edgeStrength({ ...none, ageDays: 100, ...patch }).score > base, JSON.stringify(patch));
  const huge = edgeStrength({ ageDays: 1e6, type: 'family', identityLink: true, metInPerson: true, mutuals: 1e6, sharedContexts: 1e6, introAccepted: 1e6, introConnected: 1e6 }).score; assert.ok(huge <= 1 && huge > 0.95);
});
test('more of the same signal counts less each time (saturation)', () => {
  const a = edgeStrength({ ...none, mutuals: 1 }).score, b = edgeStrength({ ...none, mutuals: 2 }).score, c = edgeStrength({ ...none, mutuals: 3 }).score; assert.ok(b - a >= c - b);
});
test('reasons only describe things that are true', () => {
  const r = edgeStrength({ ...none, ageDays: 400, type: 'colleague', mutuals: 2 }).reasons.join(' | ');
  assert.match(r, /months ago/); assert.match(r, /colleague/); assert.match(r, /2 people in common/); assert.ok(!/Tap|verified|introduction/.test(r));
});
test('bands are ordered', () => { assert.deepEqual([0, 0.2, 0.45, 0.7, 1].map(strengthBand), ['new', 'building', 'established', 'close', 'close']); });
test('a small record is pulled towards neutral; a long good record beats a long bad one', () => {
  assert.ok(Math.abs(reliability(quiet) - reliability({ ...quiet, received: 1, agreed: 1 })) < 0.15, 'one answer does not decide');
  assert.ok(reliability(good) > reliability(quiet) && reliability(quiet) > reliability(bad));
  assert.ok(openness(good) > openness({ ...quiet }) && openness({ ...quiet }) > openness(bad));
  assert.equal(responsiveness(quiet), 'Has not handled introductions yet'); assert.equal(responsiveness(good), 'Usually answers within a day');
});
test('route chance rises with every ingredient and is bounded', () => {
  const base = { you: 0.2, connector: quiet, connectorTarget: 0.2, target: quiet, youTargetMutuals: 0 };
  const s0 = routeChance(base).score;
  for (const p of [{ you: 0.8 }, { connector: good }, { connectorTarget: 0.8 }, { target: good }, { youTargetMutuals: 4 }]) assert.ok(routeChance({ ...base, ...p }).score > s0, JSON.stringify(Object.keys(p)));
  const best = routeChance({ you: 1, connector: good, connectorTarget: 1, target: good, youTargetMutuals: 99 }).score, worst = routeChance({ you: 0, connector: bad, connectorTarget: 0, target: bad, youTargetMutuals: 0 }).score;
  assert.ok(best <= 1 && best > 0.8 && worst >= 0 && worst < 0.2);
  assert.equal(chanceBand(best), 'good'); assert.equal(chanceBand(worst), 'low');
});
test('a typical brand-new network is honestly "lower chance"; a solid one is "good chance"', () => {
  assert.equal(routeChance({ you: 0.1, connector: quiet, connectorTarget: 0.1, target: quiet, youTargetMutuals: 0 }).band, 'low');
  assert.equal(routeChance({ you: 0.7, connector: good, connectorTarget: 0.7, target: good, youTargetMutuals: 2 }).band, 'good');
});
