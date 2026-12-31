// Slice 5.5: purpose on introductions, self-declared discovery information, "people worth knowing" with reasons, weekly summary. Real app, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);

test('discovery information: optional, self-declared, hidden until shown, and a reason is given for every suggestion', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), mid = await w.member('Meera'), bio = await w.member('Bela'), far = await w.member('Faraz'), hid = await w.member('Hana'), plain = await w.member('Pia');
  await w.connect(me, mid); await w.connect(mid, bio);
  for (const m of [bio, far, hid]) await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true });
  await w.expect(200, bio, 'PUT', '/v1/profile/discovery', { skills: ['Biotechnology', 'Grant writing'], interests: ['startups'], canHelp: 'Early-stage biotech strategy', showSkills: true, showInterests: true, showCanHelp: true });
  await w.expect(200, far, 'PUT', '/v1/profile/discovery', { skills: ['Biotechnology'], showSkills: false }); // hidden: must never match
  await w.expect(200, hid, 'PUT', '/v1/profile/discovery', { skills: ['Biotechnology'], showSkills: true });
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [hid.id]); // private profile: never listed
  assert.deepEqual((await w.expect(200, bio, 'GET', '/v1/profile/discovery')).discovery.skills, ['Biotechnology', 'Grant writing']);
  const find = async (who: any, body: object) => (await w.expect(200, who, 'POST', '/v1/discover/people', body)).result;
  const r = await find(me, { q: 'I am looking for someone experienced in biotechnology startups' });
  assert.deepEqual(r.people.map((p: any) => p.username), [bio.username], 'only the person who published a matching skill and is findable');
  assert.ok(r.people[0].reasons.every((x: any) => x.text.length > 0) && r.people[0].reasons.some((x: any) => x.kind === 'skill' && x.selfDeclared === true), 'self-declared is labelled');
  assert.ok(r.people[0].reasons.some((x: any) => x.kind === 'path' && x.selfDeclared === false), 'a confirmed path is a reason');
  const raw = JSON.stringify(r); for (const secret of [mid.username, 'Meera', bio.email, bio.id]) assert.ok(!raw.includes(secret), `no intermediary or private detail: ${secret}`);
  const open = await find(me, {}); assert.deepEqual(open.people.map((p: any) => p.username), [bio.username], 'without a query: only people with a real reason');
  assert.equal((await find(plain, {})).people.length, 0, 'nothing is invented for someone with no network');
  await q(`UPDATE profile_discovery SET show_skills = false WHERE user_id = $1`, [bio.id]);
  assert.equal((await find(me, { need: 'career', q: 'biotechnology' })).people.length, 0, 'hiding a field removes the match at once');
  assert.ok(await num(`SELECT coalesce(sum(n),0)::int AS n FROM metric_daily WHERE metric = 'discovery_search_performed'`) >= 1, 'an aggregate count, not the query');
  await w.refused(400, 'INVALID_INPUT', me, 'PUT', '/v1/profile/discovery', { skills: Array(11).fill('x') });
});

test('introduction purpose is stored, shown to the parties and nobody else; weekly summary counts only real events', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'), c = await w.member('Carl'), t = await w.member('Tara'), x = await w.member('Xan');
  await w.connect(a, c); await w.connect(c, t);
  const made = await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'Would love advice on grants', purpose: 'mentorship' });
  assert.equal(made.introduction.purpose, 'mentorship'); assert.equal(made.introduction.connectorAcceptedAt, null);
  await w.refused(400, 'INVALID_INPUT', a, 'POST', '/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'x', purpose: 'dating' });
  const week = async (m: any) => (await w.expect(200, m, 'GET', '/v1/insights/week')).week;
  assert.equal((await week(c)).introductionsWaiting, 1);
  await w.expect(200, c, 'POST', `/v1/introductions/${made.introduction.id}/transitions`, { action: 'connector_accept' });
  const listed = (await w.expect(200, t, 'GET', '/v1/introductions')).introductions[0]; assert.ok(listed.connectorAcceptedAt, 'the connector stage is server-authoritative'); assert.equal(listed.purpose, 'mentorship');
  await w.expect(200, t, 'POST', `/v1/introductions/${made.introduction.id}/transitions`, { action: 'target_accept' });
  assert.equal((await week(a)).introductionsCompleted, 1); assert.equal((await week(x)).introductionsCompleted, 0, 'a stranger counts nothing');
  assert.equal(await num(`SELECT coalesce(sum(n),0)::int AS n FROM metric_daily WHERE metric = 'introduction_completed'`), 1);
  assert.equal((await w.expect(200, x, 'GET', '/v1/introductions')).introductions.length, 0, 'purpose and message are private to the parties');
});

test('notification preference: progress updates can be hidden, requests needing an answer cannot; dashboard rates come from real rows', { skip }, async () => {
  const w = await world(); const a = await w.member('Ana'), c = await w.member('Carl'), t = await w.member('Tara'), analyst = await w.staff('Ann Analyst', 'analyst');
  await w.connect(a, c); await w.connect(c, t);
  const made = (await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'Hello there' })).introduction;
  const events = async (m: any) => (await w.expect(200, m, 'GET', '/v1/notifications')).items.map((i: any) => i.event).sort();
  assert.deepEqual((await w.expect(200, c, 'GET', '/v1/notifications/preferences')).preferences, { progressUpdates: true, quietHours: null, emailUpdates: true }, 'on by default, no quiet hours');
  await w.expect(200, c, 'PUT', '/v1/notifications/preferences', { progressUpdates: false });
  assert.deepEqual(await events(c), ['introduction_requested'], 'a request needing an answer is never hidden');
  await w.expect(200, c, 'POST', `/v1/introductions/${made.id}/transitions`, { action: 'connector_accept' });
  await w.expect(200, a, 'PUT', '/v1/notifications/preferences', { progressUpdates: false });
  assert.equal((await events(t)).includes('introduction_consent_needed'), true, 'the recipient still sees what needs their answer');
  await w.expect(200, t, 'POST', `/v1/introductions/${made.id}/transitions`, { action: 'target_accept' });
  assert.equal((await events(a)).includes('introduction_accepted'), false, 'progress updates hidden on request');
  await w.expect(200, a, 'PUT', '/v1/notifications/preferences', { progressUpdates: true });
  assert.equal((await events(a)).includes('introduction_accepted'), true, 'and back again; nothing was deleted');
  await w.refused(400, 'INVALID_INPUT', a, 'PUT', '/v1/notifications/preferences', { progressUpdates: 'yes' });
  const dash = await w.expect(200, analyst, 'GET', '/v1/analytics');
  assert.ok('connectorResponsePercent' in dash.analytics.rates && 'medianHoursToComplete' in dash.analytics.rates);
  assert.equal(dash.analytics.rates.medianHoursToComplete, null, 'no figure from a tiny sample');
});

test('background details are optional, self-declared and hidden until shown', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), mid = await w.member('Meera'), b = await w.member('Bela');
  await w.connect(me, mid); await w.connect(mid, b); await w.expect(200, b, 'PUT', '/v1/trust/privacy', { findableByName: true });
  await w.expect(200, b, 'PUT', '/v1/profile/discovery', { industry: 'Biotechnology', education: 'MSc Molecular Biology', experience: '5 years in a lab', showBackground: false });
  const find = async () => (await w.expect(200, me, 'POST', '/v1/discover/people', { q: 'molecular biology' })).result.people;
  assert.equal((await find()).length, 0, 'hidden by default');
  await w.expect(200, b, 'PUT', '/v1/profile/discovery', { showBackground: true });
  const r = await find(); assert.equal(r.length, 1); assert.ok(r[0].reasons.some((x: any) => x.kind === 'background' && x.selfDeclared === true));
  assert.ok(!JSON.stringify(r).includes('MSc Molecular'), 'the details themselves are not sent, only that they match');
});
