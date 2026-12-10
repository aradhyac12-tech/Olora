// Reproducible discovery benchmark on DISPOSABLE PostgreSQL data (run through database/run-discovery-bench.sh, which applies the same local-only safety guard as the other PG tests).
// Measures the real routes in-process (fastify inject: service + SQL time, NOT network or TLS) and the real candidate query under EXPLAIN (ANALYZE, BUFFERS). Nothing here is asserted against a made-up target
// except the correctness checks (hidden people never appear, rotation, diversity). Results are written to docs/benchmarks/discovery-<size>.json.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { skip, q, closeDb, world } from './../pg/trustHarness.ts';

after(closeDb);
const SIZES = (process.env.BENCH_SIZES ?? '100,320,1000,5000').split(',').map(Number);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!.toFixed(2); };
const TOPICS = Array.from({ length: 30 }, (_, i) => ['startups', 'design', 'music', 'cycling', 'cooking', 'photography', 'robotics', 'writing', 'finance', 'teaching', 'hiking', 'film', 'gardening', 'chess', 'running', 'data', 'climate', 'health', 'law', 'travel', 'poetry', 'sailing', 'baking', 'pottery', 'coding', 'maths', 'history', 'languages', 'theatre', 'yoga'][i]!);
const SKILLS = ['welding', 'carpentry', 'accounting', 'copywriting', 'illustration', 'python', 'nursing', 'plumbing', 'tutoring', 'translation', 'video editing', 'sales', 'research', 'electronics', 'surveying', 'event planning'];

async function seed(n: number, viewerId: string) {
  await q(`SELECT setseed(0.42)`); // same data every run (the viewer's id is random, the shape is not)
  await q(`INSERT INTO users (id, email, display_name, username, discoverable, findable_by_name, account_status, created_at, updated_at)
    SELECT gen_random_uuid(), 'bench' || g || '@example.test', 'Bench ' || g, 'bench' || g, random() < 0.85, random() < 0.90, CASE WHEN random() < 0.02 THEN 'suspended' ELSE 'active' END, now() - (g || ' minutes')::interval, now() FROM generate_series(1, $1::int) g`, [n - 1]);
  const topics = TOPICS, skills = SKILLS;
  await q(`INSERT INTO profile_discovery (user_id, skills, interests, can_help, wants_to_meet, show_skills, show_interests, show_can_help, show_wants)
    SELECT id,
      ARRAY(SELECT ($2::text[])[1 + floor(random() * 16)::int] FROM generate_series(1, 1 + floor(random() * 3)::int)),
      ARRAY(SELECT ($1::text[])[1 + floor(power(random(), 2) * 30)::int] FROM generate_series(1, 1 + floor(random() * 4)::int)),
      CASE WHEN random() < 0.3 THEN 'Happy to help with ' || ($2::text[])[1 + floor(random() * 16)::int] END, CASE WHEN random() < 0.2 THEN 'someone who does ' || ($1::text[])[1 + floor(random() * 30)::int] END,
      random() < 0.6, random() < 0.7, random() < 0.5, random() < 0.5
    FROM users WHERE username LIKE 'bench%' AND random() < 0.8`, [topics, skills]);
  await q(`INSERT INTO profile_discovery (user_id, skills, interests, wants_to_meet, show_skills, show_interests, show_wants) VALUES ($1, '{}', '{startups,design,music,cooking}', 'someone who does design', true, true, true)`, [viewerId]);
  // confirmed relationships: about 2 per person among the others, and 12 for the viewer
  await q(`DROP TABLE IF EXISTS pairs`); await q(`CREATE TEMP TABLE pairs AS WITH u AS (SELECT id, row_number() OVER (ORDER BY id) rn FROM users WHERE username LIKE 'bench%'), cnt AS (SELECT count(*) c FROM u),
      raw AS (SELECT (1 + floor(random() * c))::int a, (1 + floor(random() * c))::int b FROM cnt, generate_series(1, $1::int * 2)) 
    SELECT DISTINCT least(ua.id, ub.id) s, greatest(ua.id, ub.id) t FROM raw JOIN u ua ON ua.rn = raw.a JOIN u ub ON ub.rn = raw.b WHERE ua.id <> ub.id`, [n]);
  await q(`INSERT INTO pairs SELECT $1, id FROM (SELECT id FROM users WHERE username LIKE 'bench%' AND discoverable ORDER BY random() LIMIT 12) x`, [viewerId]);
  // the database refuses a confirmed relationship without both confirmations, so: insert pending, add the confirmations, then confirm (the same order the service uses)
  await q(`INSERT INTO relationships (source_user_id, target_user_id, relationship_type, direction, verification_status, permission_status, initiated_by, confirm_by)
      SELECT s, t, 'colleague', 'mutual', 'unverified', 'denied', s, now() + interval '7 days' FROM pairs ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO relationship_confirmations (relationship_id, confirming_user_id, confirmation_status, confirmed_at, allows_traversal)
      SELECT r.id, v.u, 'confirmed', now(), true FROM relationships r JOIN pairs p ON p.s = r.source_user_id AND p.t = r.target_user_id, LATERAL (VALUES (r.source_user_id), (r.target_user_id)) v(u) WHERE r.verification_status = 'unverified'`);
  await q(`UPDATE relationships SET verification_status = 'confirmed', confirmed_at = now(), permission_status = 'granted' WHERE verification_status = 'unverified' AND source_user_id IS NOT NULL`);
  // communities: 20, each person in 0-2, the viewer in 3
  await q(`INSERT INTO communities (name, type, description, status, join_method) SELECT 'Bench community ' || g, 'local_community', 'A community created only for the benchmark', 'approved', 'open' FROM generate_series(1, 20) g`);
  await q(`INSERT INTO community_members (community_id, user_id, status, show_membership, joined_at)
    SELECT c.id, u.id, 'active', random() < 0.7, now() FROM users u JOIN communities c ON c.name LIKE 'Bench community%' WHERE u.username LIKE 'bench%' AND random() < 0.07 ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO community_members (community_id, user_id, status, show_membership, joined_at) SELECT id, $1, 'active', true, now() FROM communities WHERE name LIKE 'Bench community%' ORDER BY name LIMIT 3`, [viewerId]);
  // memory: exposure for 30%, dismissals 3% (half of them expired), feedback 4% (mixed kinds, some expired)
  await q(`INSERT INTO recommendation_exposure (user_id, other_user_id, shown_count, first_shown_at, last_shown_at) SELECT $1, id, 1 + floor(random() * 5)::int, now() - interval '40 days', now() - (random() * 30 || ' days')::interval FROM users WHERE username LIKE 'bench%' AND random() < 0.3`, [viewerId]);
  await q(`INSERT INTO recommendation_dismissals (user_id, other_user_id, created_at) SELECT $1, id, now() - (random() * 180 || ' days')::interval FROM users WHERE username LIKE 'bench%' AND random() < 0.03`, [viewerId]);
  await q(`INSERT INTO recommendation_feedback (user_id, other_user_id, kind, created_at) SELECT $1, id, (ARRAY['hide','not_interested','know_them','not_relevant','relevant'])[1 + floor(random() * 5)::int], now() - (random() * 200 || ' days')::interval FROM users WHERE username LIKE 'bench%' AND random() < 0.04 ON CONFLICT DO NOTHING`, [viewerId]);
  await q(`ANALYZE`);
}

const walk = (n: any, f: (x: any) => void) => { f(n); for (const c of n.Plans ?? []) walk(c, f); };

for (const size of SIZES) {
  test(`discovery benchmark: ${size} users`, { skip, timeout: 900000 }, async () => {
    const w = await world({ policy: true }); const me = await w.member('Vera');
    await w.expect(200, me, 'PUT', '/v1/trust/privacy', { findableByName: true });
    await seed(size, me.id);
    const stats = (await q(`SELECT (SELECT count(*)::int FROM users) users, (SELECT count(*)::int FROM users WHERE discoverable AND findable_by_name AND account_status='active') visible,
      (SELECT count(*)::int FROM relationships) rels, (SELECT count(*)::int FROM profile_discovery WHERE show_interests) pub_interests, (SELECT count(*)::int FROM profile_discovery WHERE NOT show_interests) priv_interests,
      (SELECT count(*)::int FROM profile_discovery WHERE show_skills) pub_skills, (SELECT count(*)::int FROM profile_discovery WHERE NOT show_skills) priv_skills, (SELECT count(*)::int FROM community_members) memberships,
      (SELECT count(*)::int FROM recommendation_exposure) exposures, (SELECT count(*)::int FROM recommendation_dismissals) dismissals, (SELECT count(*)::int FROM recommendation_feedback) feedback`))[0]!;

    // capture the exact candidate query and its parameters from the real service
    const hold: { v: { text: string; values: unknown[] } | null } = { v: null }; const p: any = w.p; const orig = p.query.bind(p);
    p.query = (t: any, v?: unknown[]) => { if (typeof t === 'string' && t.includes('c AS (') && t.includes('recommendation_exposure ex')) hold.v = { text: t, values: v ?? [] }; return orig(t, v); };
    const people = async (body: object = {}) => (await w.expect(200, me, 'POST', '/v1/discover/people', body)).result as { people: Array<{ username: string; reasons: Array<{ kind: string; text: string }> }> };
    await people(); p.query = orig; assert.ok(hold.v, 'captured the candidate query'); const cap = hold.v!;
    await q(`DELETE FROM recommendation_exposure WHERE user_id = $1 AND last_shown_at > now() - interval '1 minute'`, [me.id]); // undo the capture call's own exposure so the plan sees the seeded history

    // EXPLAIN (ANALYZE, BUFFERS) of the real query, 5 runs; keep the median-time plan
    const plans: any[] = [];
    for (let i = 0; i < 5; i++) plans.push(((await q(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cap.text}`, cap.values))[0] as any)['QUERY PLAN'][0]);
    plans.sort((a, b) => a['Execution Time'] - b['Execution Time']); const plan = plans[2];
    const nodes: any[] = []; walk(plan.Plan, (x) => nodes.push(x));
    const scans = nodes.filter((x) => /Scan/.test(x['Node Type'])).map((x) => ({ type: x['Node Type'], relation: x['Relation Name'] ?? x['Index Name'] ?? null, index: x['Index Name'] ?? null, actualRows: x['Actual Rows'], loops: x['Actual Loops'], removed: x['Rows Removed by Filter'] ?? 0 }));
    const rowsReturned = plan.Plan['Actual Rows'] as number;

    // endpoint latency (in-process): browse and search, 40 calls each. Browse records exposure, so it also rotates.
    const lat = async (body: object, n = 40) => { const xs: number[] = []; for (let i = 0; i < n; i++) { await q('DELETE FROM rate_limit_buckets'); /* per-user limits are a product rule; the benchmark measures the work behind them */ const t = process.hrtime.bigint(); await w.expect(200, me, 'POST', '/v1/discover/people', body); xs.push(Number(process.hrtime.bigint() - t) / 1e6); } return { p50: pct(xs, 0.5), p95: pct(xs, 0.95), max: +Math.max(...xs).toFixed(2), n }; };
    const rssBefore = process.memoryUsage().rss; const browse = await lat({}); const search = await lat({ q: 'design' });
    const dirT: number[] = []; for (let i = 0; i < 30; i++) { await q('DELETE FROM rate_limit_buckets'); const t = process.hrtime.bigint(); await w.expect(200, me, 'POST', '/v1/discover/directory', {}); dirT.push(Number(process.hrtime.bigint() - t) / 1e6); }
    const directory = { p50: pct(dirT, 0.5), p95: pct(dirT, 0.95), max: +Math.max(...dirT).toFixed(2), n: 30 };
    const rss = { beforeMB: +(rssBefore / 1048576).toFixed(0), afterMB: +(process.memoryUsage().rss / 1048576).toFixed(0), note: 'Node test process incl. the API, not the database server' };

    // correctness: hidden people never appear; rotation covers more than one page; diversity cap (4 of one reason kind, community counted per community) holds
    const hidden = new Set((await q(`SELECT username FROM users WHERE username LIKE 'bench%' AND (NOT discoverable OR NOT findable_by_name OR account_status <> 'active')`)).map((r: any) => r.username as string));
    await q(`DELETE FROM recommendation_exposure WHERE user_id = $1`, [me.id]);
    const seen = new Set<string>(); const pages: string[][] = []; let maxKind = 0; const pageKeys: Array<{ keys: Set<string>; max: number }> = [], allKeys = new Set<string>();
    for (let i = 0; i < 10; i++) { await q('DELETE FROM rate_limit_buckets'); const r = await people(); pages.push(r.people.map((x) => x.username)); const kinds = new Map<string, number>();
      for (const x of r.people) { assert.ok(!hidden.has(x.username), `${x.username} is hidden but was suggested`); seen.add(x.username); const k = x.reasons[0]!.kind + (x.reasons[0]!.kind === 'community' ? x.reasons[0]!.text : ''); kinds.set(k, (kinds.get(k) ?? 0) + 1); }
      assert.equal(new Set(r.people.map((x) => x.username)).size, r.people.length, 'no duplicates on a page'); maxKind = Math.max(maxKind, ...kinds.values()); pageKeys.push({ keys: new Set(kinds.keys()), max: Math.max(...kinds.values()) }); for (const k of kinds.keys()) allKeys.add(k); }
    const candidates = Number((await q(`SELECT count(*)::int AS n FROM (${cap.text.replace(/LIMIT 300\s*$/, '')}) z`, cap.values).catch(() => [{ n: -1 }]))[0]!.n);
    const out = { size, generated: new Date().toISOString(), dataset: stats, candidateRowsBeforeLimit: candidates, limit: 300, rowsReturnedByQuery: rowsReturned,
      sql: { executionMs: +plan['Execution Time'].toFixed(2), planningMs: +plan['Planning Time'].toFixed(2), allRunsMs: plans.map((x) => +x['Execution Time'].toFixed(1)), sharedHit: plan.Plan['Shared Hit Blocks'], sharedRead: plan.Plan['Shared Read Blocks'], tempWritten: plan.Plan['Temp Written Blocks'] ?? 0, scans },
      endpoint: { browse, search, directory }, rss, rotation: { pagesChecked: pages.length, distinctPeopleSeen: seen.size, maxPerReasonKindOnAPage: maxKind }, planText: JSON.stringify(plan.Plan).length };
    writeFileSync(new URL(`../../../../docs/benchmarks/discovery-${size}.json`, import.meta.url), JSON.stringify(out, null, 2));
    writeFileSync(new URL(`../../../../docs/benchmarks/discovery-${size}.plan.json`, import.meta.url), JSON.stringify(plan, null, 2));
    console.log('BENCH', JSON.stringify({ size, sqlMs: out.sql.executionMs, browse, search, directory, candidates, distinct: seen.size, maxKind }));
    // The service caps one kind of reason (or one community) at 4 per page while others are available, then fills spare places with the best of the rest. So a page may hold more than 4 of a kind only if it already shows every kind seen in any page.
    for (const pk of pageKeys) if (pk.max > 4) assert.ok(pk.keys.size >= allKeys.size, 'diversity: a page with more than 4 of one kind must contain every other available kind');
    if (candidates > 12 * 2) assert.ok(seen.size > 12, 'rotation shows more than one page of different people over ten calls');
  });
}
