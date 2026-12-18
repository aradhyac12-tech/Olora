import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageOn, MIN_ADULT_AGE } from '../src/trust/identity.ts';

test('age is worked out on the server from a real date, to the day', () => {
  const now = new Date(Date.UTC(2026, 11, 17));
  assert.equal(ageOn('2008-12-17', now), 18); assert.equal(ageOn('2008-12-18', now), 17); assert.equal(ageOn('1990-02-28', now), 36);
  assert.equal(MIN_ADULT_AGE, 18);
});
test('a date that does not exist, or is in the future, is refused rather than guessed', () => {
  const now = new Date(Date.UTC(2026, 11, 17));
  for (const bad of ['2026-02-30', '2027-01-01', '1990-13-01', '90-01-01', '1990/01/01', '', '1990-1-1']) assert.equal(ageOn(bad, now), null, bad);
});
