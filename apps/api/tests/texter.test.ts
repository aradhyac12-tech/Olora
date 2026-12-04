import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webhookTexter, whatsappTexter, noTexter } from '../src/trust/texter.ts';
import { loadTrustConfig } from '../src/trust/config.ts';

test('whatsapp texter posts the approved template with the code and no leading plus', async () => {
  let url = '', init: any;
  const t = whatsappTexter({ token: 'tok_0123456789', phoneId: '1234567890', template: 'olora_code', language: 'en', fetchImpl: (async (u: any, i: any) => { url = String(u); init = i; return new Response('{}', { status: 200 }); }) as typeof fetch });
  await t.send('+919876543210', '123456');
  assert.match(url, /graph\.facebook\.com\/v21\.0\/1234567890\/messages$/);
  assert.equal(init.headers.Authorization, 'Bearer tok_0123456789');
  const b = JSON.parse(init.body); assert.equal(b.to, '919876543210'); assert.equal(b.template.name, 'olora_code'); assert.equal(b.template.components[0].parameters[0].text, '123456');
});

test('whatsapp and webhook failures throw without echoing the response body', async () => {
  const bad = (async () => new Response('number +919876543210 invalid', { status: 400 })) as typeof fetch;
  for (const t of [whatsappTexter({ token: 'tok_0123456789', phoneId: '1234567890', template: 'x', language: 'en', fetchImpl: bad }), webhookTexter({ url: 'https://relay.example/send', token: 'tok_0123456789', fetchImpl: bad })])
    await assert.rejects(() => t.send('+919876543210', '123456'), (e: Error) => /text_http_400/.test(e.message) && !e.message.includes('9876'));
  await assert.rejects(() => noTexter.send('+91', '1'));
});

test('webhook texter sends to, code and text as JSON with a bearer token', async () => {
  let init: any;
  await webhookTexter({ url: 'https://relay.example/send', token: 'tok_0123456789', fetchImpl: (async (_u: any, i: any) => { init = i; return new Response('', { status: 202 }); }) as typeof fetch }).send('+996555123456', '654321');
  const b = JSON.parse(init.body); assert.deepEqual([b.to, b.code], ['+996555123456', '654321']); assert.match(b.text, /654321/);
});

test('text provider configuration is checked at start-up', () => {
  assert.equal(loadTrustConfig({}).texter.configured, false);
  assert.equal(loadTrustConfig({ TEXT_PROVIDER: 'whatsapp', WHATSAPP_TOKEN: 'tok_0123456789', WHATSAPP_PHONE_ID: '1234567890' }).texter.name, 'whatsapp');
  assert.throws(() => loadTrustConfig({ TEXT_PROVIDER: 'whatsapp' }), /WHATSAPP_TOKEN/);
  assert.throws(() => loadTrustConfig({ TEXT_PROVIDER: 'webhook', TEXT_WEBHOOK_URL: 'http://insecure.example', TEXT_WEBHOOK_TOKEN: 'tok_0123456789' }), /https/);
  assert.throws(() => loadTrustConfig({ TEXT_PROVIDER: 'console', NODE_ENV: 'production' }), /refused/);
  assert.throws(() => loadTrustConfig({ TEXT_PROVIDER: 'sms' }), /TEXT_PROVIDER/);
});
