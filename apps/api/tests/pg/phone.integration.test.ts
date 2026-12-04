// Slice 5.6: a one-time code texted to a member's number proves they control it. Real app, real PostgreSQL, a capturing texter.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);

test('phone verification: code sent, wrong guesses count, right code verifies, a new number starts again', { skip }, async () => {
  const w = await world(); const ana = await w.member('Ana');
  await w.refused(400, 'INVALID_INPUT', ana, 'POST', '/v1/contact/phone/code', {}); // no number saved yet
  const saved = await w.expect(200, ana, 'PUT', '/v1/contact/phone', { phone: '+91 98765 43210' });
  assert.equal(saved.contact.verified, false); assert.equal(saved.contact.deliveryAvailable, true);
  await w.expect(201, ana, 'POST', '/v1/contact/phone/code', {});
  assert.equal(w.texts.length, 1); assert.equal(w.texts[0]!.to, '+919876543210'); assert.match(w.texts[0]!.code, /^\d{6}$/);
  assert.equal(await num(`SELECT count(*)::int AS n FROM verification_codes WHERE purpose = 'contact_phone' AND code_hash NOT LIKE 'scrypt$%'`), 0, 'only a salted hash is stored');
  await w.refused(429, 'COOLDOWN', ana, 'POST', '/v1/contact/phone/code', {}); // one code a minute
  const wrong = w.texts[0]!.code === '000000' ? '111111' : '000000';
  await w.refused(422, 'CODE_INVALID', ana, 'POST', '/v1/contact/phone/verify', { code: wrong });
  const ok = await w.expect(200, ana, 'POST', '/v1/contact/phone/verify', { code: w.texts[0]!.code });
  assert.equal(ok.contact.verified, true);
  await w.refused(422, 'CODE_INVALID', ana, 'POST', '/v1/contact/phone/verify', { code: w.texts[0]!.code }); // single use
  assert.equal((await w.expect(200, ana, 'PUT', '/v1/contact/phone', { phone: '+919876543210' })).contact.verified, true, 'saving the same number keeps it verified');
  assert.equal((await w.expect(200, ana, 'PUT', '/v1/contact/phone', { phone: '+996 555 123 456' })).contact.verified, false, 'a different number is not verified');
});

test('phone verification: a code does not verify a number changed after it was sent; five wrong guesses burn it', { skip }, async () => {
  const w = await world(); const bo = await w.member('Bo');
  await w.expect(200, bo, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  await w.expect(201, bo, 'POST', '/v1/contact/phone/code', {});
  const code = w.texts[0]!.code;
  await w.expect(200, bo, 'PUT', '/v1/contact/phone', { phone: '+919876543211' });
  await w.refused(422, 'CODE_INVALID', bo, 'POST', '/v1/contact/phone/verify', { code });
  assert.equal((await w.expect(200, bo, 'GET', '/v1/contact/phone')).contact.verified, false);
  await q(`UPDATE verification_codes SET created_at = now() - interval '2 minutes', expires_at = now() + interval '8 minutes' WHERE user_id = $1`, [bo.id]);
  await w.expect(201, bo, 'POST', '/v1/contact/phone/code', {});
  const fresh = w.texts[1]!.code, bad = fresh === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) await w.refused(422, 'CODE_INVALID', bo, 'POST', '/v1/contact/phone/verify', { code: bad });
  await w.refused(422, 'CODE_INVALID', bo, 'POST', '/v1/contact/phone/verify', { code: fresh }); // burned: even the right code no longer works
});

test('phone verification: with no provider the API says so and nothing is pretended', { skip }, async () => {
  const w = await world({ text: false }); const cy = await w.member('Cy');
  await w.expect(200, cy, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  assert.equal((await w.expect(200, cy, 'GET', '/v1/contact/phone')).contact.deliveryAvailable, false);
  await w.refused(503, 'DELIVERY_UNAVAILABLE', cy, 'POST', '/v1/contact/phone/code', {});
  assert.equal(w.texts.length, 0);
});

const SECRET = { 'x-telegram-bot-api-secret-token': 'test_secret_0123456789' };
const tokenOf = (url: string) => url.split('start=')[1]!;

test('telegram: the member opens the one-time link, shares their own contact, and the saved number is confirmed', { skip }, async () => {
  const w = await world({ tg: true }); const dee = await w.member('Dee');
  await w.refused(400, 'INVALID_INPUT', dee, 'POST', '/v1/contact/phone/telegram', {}); // nothing saved yet
  await w.expect(200, dee, 'PUT', '/v1/contact/phone', { phone: '+996 555 123 456' });
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.telegramAvailable, true);
  const link = (await w.expect(201, dee, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  assert.match(link, /^https:\/\/t\.me\/olora_test_bot\?start=[A-Za-z0-9_-]{20,}$/);
  assert.equal(await num(`SELECT count(*)::int AS n FROM telegram_links WHERE token_hash = '${tokenOf(link)}'`), 0, 'the token itself is not stored');
  await w.refused(401, 'UNAUTHENTICATED', null, 'POST', '/v1/telegram/webhook', { message: {} }); // no secret
  await w.refused(401, 'UNAUTHENTICATED', null, 'POST', '/v1/telegram/webhook', { message: {} }, { 'x-telegram-bot-api-secret-token': 'wrong_secret_0123456789' });
  const chat = { id: 777, type: 'private' }, from = { id: 777 };
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(link) } }, SECRET);
  assert.equal(w.tgCalls.at(-1)!.method, 'sendMessage'); assert.ok(JSON.stringify(w.tgCalls.at(-1)!.body).includes('request_contact'));
  // someone else's contact card proves nothing
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '996555123456', user_id: 999 } } }, SECRET);
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.verified, false);
  // their own, but a different number than the one saved
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '996555999999', user_id: 777 } } }, SECRET);
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.verified, false);
  // their own and the saved number
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '+996555123456', user_id: 777 } } }, SECRET);
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.verified, true);
  assert.equal(await num(`SELECT count(*)::int AS n FROM telegram_links`), 0, 'the link is single use');
});

test('telegram: an expired or unknown link confirms nothing, and a contact without opening a link is ignored', { skip }, async () => {
  const w = await world({ tg: true }); const eli = await w.member('Eli');
  await w.expect(200, eli, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  const link = (await w.expect(201, eli, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  await q(`UPDATE telegram_links SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [eli.id]);
  const chat = { id: 5, type: 'private' }, from = { id: 5 };
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(link) } }, SECRET);
  assert.match(JSON.stringify(w.tgCalls.at(-1)!.body), /expired/);
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '919876543210', user_id: 5 } } }, SECRET);
  assert.equal((await w.expect(200, eli, 'GET', '/v1/contact/phone')).contact.verified, false);
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat: { id: 5, type: 'group' }, from, text: '/start x' } }, SECRET); // groups are ignored
});

test('telegram: with no bot configured the link is refused and the webhook does not exist', { skip }, async () => {
  const w = await world(); const fay = await w.member('Fay');
  await w.expect(200, fay, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  assert.equal((await w.expect(200, fay, 'GET', '/v1/contact/phone')).contact.telegramAvailable, false);
  await w.refused(503, 'DELIVERY_UNAVAILABLE', fay, 'POST', '/v1/contact/phone/telegram', {});
  await w.refused(404, 'NOT_FOUND', null, 'POST', '/v1/telegram/webhook', {}, SECRET);
});

test('telegram: a link is claimed by one Telegram account only; replay, concurrent starts and a stolen link do not confirm anything', { skip }, async () => {
  const w = await world({ tg: true }); const gus = await w.member('Gus');
  await w.expect(200, gus, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  const link = (await w.expect(201, gus, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  const start = (id: number) => w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat: { id, type: 'private' }, from: { id }, text: '/start ' + tokenOf(link) } }, SECRET);
  await Promise.all([start(11), start(12), start(13), start(14)]); // four accounts race for one link
  const owners = await q(`SELECT telegram_user_id FROM telegram_links WHERE user_id = $1`, [gus.id]);
  assert.equal(owners.length, 1); const winner = Number(owners[0]!.telegram_user_id);
  assert.ok([11, 12, 13, 14].includes(winner), 'exactly one account holds the link');
  const losers = [11, 12, 13, 14].filter((x) => x !== winner);
  await start(losers[0]!); // replay by another account: it does not take the link over
  assert.equal(Number((await q(`SELECT telegram_user_id FROM telegram_links WHERE user_id = $1`, [gus.id]))[0]!.telegram_user_id), winner);
  const share = (id: number) => w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat: { id, type: 'private' }, from: { id }, contact: { phone_number: '919876543210', user_id: id } } }, SECRET);
  await share(losers[0]!); // a loser who owns the same number still confirms nothing for this link
  assert.equal((await w.expect(200, gus, 'GET', '/v1/contact/phone')).contact.verified, false);
  await share(winner);
  assert.equal((await w.expect(200, gus, 'GET', '/v1/contact/phone')).contact.verified, true);
  await start(winner); // replay after success: the link is gone
  assert.match(JSON.stringify(w.tgCalls.at(-1)!.body), /expired/);
});

test('telegram: an old expired claim does not block the same Telegram account from a new link', { skip }, async () => {
  const w = await world({ tg: true }); const hal = await w.member('Hal'); const ida = await w.member('Ida');
  for (const m of [hal, ida]) await w.expect(200, m, 'PUT', '/v1/contact/phone', { phone: m === hal ? '+919876543210' : '+919876543211' });
  const a = (await w.expect(201, hal, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  const from = { id: 21 }, chat = { id: 21, type: 'private' };
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(a) } }, SECRET);
  await q(`UPDATE telegram_links SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [hal.id]);
  const b = (await w.expect(201, ida, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(b) } }, SECRET);
  assert.equal(await num(`SELECT count(*)::int AS n FROM telegram_links WHERE user_id = '${ida.id}' AND telegram_user_id = 21`), 1);
  assert.match(JSON.stringify(w.tgCalls.at(-1)!.body), /Share my number/);
});

test('telegram_links: the database refuses a second open link for one Telegram account', { skip }, async () => {
  const w = await world({ tg: true }); const jo = await w.member('Jo'); const kit = await w.member('Kit');
  await q(`INSERT INTO telegram_links (token_hash, user_id, telegram_user_id, expires_at) VALUES ('h1', $1, 31, now() + interval '5 minutes')`, [jo.id]);
  await assert.rejects(q(`INSERT INTO telegram_links (token_hash, user_id, telegram_user_id, expires_at) VALUES ('h2', $1, 31, now() + interval '5 minutes')`, [kit.id]), /telegram_links_one_account/);
});
