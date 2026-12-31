// Gate 4-6: request logs keep the path and query parameter NAMES, never their values (OAuth code/state reached the production log before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrubUrl } from '../src/server/app.ts';

test('scrubUrl: values are redacted, names and path are kept, odd input is safe', () => {
  assert.equal(scrubUrl('/v1/identities/instagram/callback?code=SECRET&state=S2'), '/v1/identities/instagram/callback?code=[redacted]&state=[redacted]');
  assert.equal(scrubUrl('/v1/me'), '/v1/me');
  assert.equal(scrubUrl(undefined), '');
  assert.equal(scrubUrl('/x?'), '/x');
  assert.equal(scrubUrl('/x?flag'), '/x?flag=[redacted]');
  assert.ok(!scrubUrl('/x?a=1&b=SECRET%20VALUE&c').includes('SECRET'));
  assert.equal(scrubUrl('/x?%E0%A4%A=1'), '/x?_=[redacted]', 'a malformed name does not throw');
  assert.ok(!scrubUrl('/x?na<me>=v').includes('<'), 'names are reduced to safe characters');
});
