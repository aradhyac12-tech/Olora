import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClaims, claimSummary, type ClaimParts } from '../src/trust/overview.ts';

const base = (): ClaimParts => ({ contact: { verified: false, method: null, verifiedAt: null, deliveryAvailable: true }, phone: null, identity: { status: 'none', available: false, method: null, verifiedAt: null, expiresAt: null },
  community: { signalActive: false, shownToOthers: false }, privacy: { showContactVerified: false, showIdentityCheck: false } });
const by = (p: ClaimParts, id: string) => buildClaims(p).find((c) => c.id === id)!;

test('unavailable is never shown as pending, and statuses are not merged', () => {
  assert.equal(by(base(), 'identity').status, 'unavailable');
  const p = base(); p.identity = { status: 'in_review', available: true, method: null, verifiedAt: null, expiresAt: null };
  assert.equal(by(p, 'identity').status, 'pending');
  for (const s of ['expired', 'revoked', 'rejected']) { p.identity.status = s; assert.equal(by(p, 'identity').status, s); }
});
test('phone is control of a number only, never public; email is not identity', () => {
  const p = base(); p.phone = { verified: true, deliveryAvailable: true, hasNumber: true }; p.contact.verified = true;
  assert.equal(by(p, 'phone').visibility, 'never_public'); assert.match(by(p, 'phone').scope, /does not show who you are/);
  assert.notEqual(by(p, 'email').status === 'verified' ? by(p, 'identity').status : '', 'verified');
});
test('no university or education claim exists: a listed university never becomes a claim', () => {
  const ids = buildClaims(base()).map((c) => c.id + ':' + c.type).join(',');
  assert.ok(!/aff|edu|univers|student/i.test(ids));
});
test('summary is two counts only', () => { assert.deepEqual(Object.keys(claimSummary(buildClaims(base()))).sort(), ['pending', 'verified']); });
