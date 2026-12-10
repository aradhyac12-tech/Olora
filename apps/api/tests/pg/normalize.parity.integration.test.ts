// SQL / JavaScript parity for search text normalisation (migration 0037). Runs the SAME fixture as terms.unit.test.ts against real PostgreSQL.
// NOT EXECUTED in the authoring sandbox (no PostgreSQL): a failure here on non-ASCII cases most likely means the database locale does not fold non-ASCII case; see the note in 0037.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skip, q, closeDb } from './trustHarness.ts';
import { normText, hasTerm } from '../../src/discovery/terms.ts';

after(closeDb);
const cases = JSON.parse(readFileSync(new URL('../fixtures/norm-cases.json', import.meta.url), 'utf8')) as Array<[string, string]>;

test('wcim_norm_text equals normText for every fixture case (padded with one space on each side)', { skip }, async () => {
  const enc = (await q(`SHOW server_encoding`))[0]!.server_encoding; assert.equal(enc, 'UTF8');
  const bad: string[] = [];
  for (const [input, expected] of cases) {
    const got = (await q(`SELECT wcim_norm_text($1) AS t`, [input]))[0]!.t as string;
    if (got !== ` ${expected} `) bad.push(`${JSON.stringify(input)}: SQL ${JSON.stringify(got)} vs JS ${JSON.stringify(` ${expected} `)}`);
  }
  assert.deepEqual(bad, [], 'SQL and JavaScript normalisation differ');
});

test('whole-token matching gives the same answer in SQL and JavaScript', { skip }, async () => {
  const pairs: Array<[string, string, boolean]> = [['Cartography and maps', 'art', false], ['Art, design', 'art', true], ['I teach C++ at university', 'c++', true], ['Learning Go.', 'go', true], ['Going places', 'go', false],
    ['machine-learning engineer', 'machine learning', true], ['Said hello', 'ai', false], ['.NET developer', '.net', true], ['Internet', '.net', false], ['CAF\u00c9 owner', 'caf\u00e9', true]];
  for (const [text, term, want] of pairs) {
    const sql = (await q(`SELECT (wcim_norm_text($1) LIKE '% ' || $2::text || ' %') AS hit`, [text, term]))[0]!.hit;
    assert.equal(hasTerm(text, term), want, `JS ${text}/${term}`); assert.equal(sql, want, `SQL ${text}/${term}`);
  }
});

test('the function is IMMUTABLE and a NULL input is safe', { skip }, async () => {
  assert.equal((await q(`SELECT provolatile FROM pg_proc WHERE proname = 'wcim_norm_text'`))[0]!.provolatile, 'i');
  assert.equal((await q(`SELECT wcim_norm_text(NULL) AS t`))[0]!.t, '  ');
});
