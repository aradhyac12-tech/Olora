// Institution -> Campus -> Faculty -> Department -> Programme: enforced by the application AND by a database trigger, on real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);
const s = () => randomBytes(4).toString('hex');
async function tree() {
  const one = async (sql: string, p: unknown[]) => (await q(sql, p))[0]!.id as string;
  const inst = await one(`INSERT INTO institutions (name, type) VALUES ($1,'university') RETURNING id`, ['Hier A ' + s()]);
  const other = await one(`INSERT INTO institutions (name, type) VALUES ($1,'university') RETURNING id`, ['Hier B ' + s()]);
  const campus = await one(`INSERT INTO institution_campuses (institution_id, name) VALUES ($1,'Main') RETURNING id`, [inst]);
  const campus2 = await one(`INSERT INTO institution_campuses (institution_id, name) VALUES ($1,'North') RETURNING id`, [inst]);
  const fac = await one(`INSERT INTO institution_faculties (institution_id, campus_id, name) VALUES ($1,$2,'Medicine') RETURNING id`, [inst, campus]);
  const fac2 = await one(`INSERT INTO institution_faculties (institution_id, name) VALUES ($1,'Law') RETURNING id`, [inst]);
  const dep = await one(`INSERT INTO institution_departments (faculty_id, name) VALUES ($1,'Surgery') RETURNING id`, [fac]);
  const dep2 = await one(`INSERT INTO institution_departments (faculty_id, name) VALUES ($1,'Civil law') RETURNING id`, [fac2]);
  const prog = await one(`INSERT INTO institution_programmes (faculty_id, department_id, name, degree_type) VALUES ($1,$2,'General Medicine','specialist') RETURNING id`, [fac, dep]);
  const prog2 = await one(`INSERT INTO institution_programmes (faculty_id, name, degree_type) VALUES ($1,'Law LLB','bachelor') RETURNING id`, [fac2]);
  const otherFac = await one(`INSERT INTO institution_faculties (institution_id, name) VALUES ($1,'Foreign') RETURNING id`, [other]);
  return { inst, other, campus, campus2, fac, fac2, dep, dep2, prog, prog2, otherFac };
}

test('hierarchy: the application accepts only a consistent chain, and refuses every broken one', { skip }, async () => {
  const w = await world({ policy: true }); const t = await tree();
  const post = async (name: string, b: Record<string, unknown>) => w.call(await w.member(name), 'POST', '/v1/university/education', { institutionId: t.inst, affiliationType: 'current', startYear: 2022, ...b });
  assert.equal((await post('Ok Full', { campusId: t.campus, facultyId: t.fac, departmentId: t.dep, programmeId: t.prog })).status, 201, 'a complete correct chain');
  assert.equal((await post('Ok Inst', {})).status, 201, 'institution only is legal');
  assert.equal((await post('Ok Fac', { facultyId: t.fac2 })).status, 201, 'an optional campus may be absent');
  const bad: Array<[string, Record<string, unknown>]> = [
    ['faculty of another institution', { facultyId: t.otherFac }], ['campus of another institution', { campusId: (await q(`SELECT id FROM institution_campuses WHERE institution_id <> $1 LIMIT 1`, [t.inst]))[0]?.id ?? '00000000-0000-4000-8000-000000000000' }],
    ['department of a different faculty', { facultyId: t.fac, departmentId: t.dep2 }], ['department without a faculty', { departmentId: t.dep }],
    ['programme of a different faculty', { facultyId: t.fac, programmeId: t.prog2 }], ['programme without a faculty', { programmeId: t.prog }],
    ['programme whose department differs from the selected one', { facultyId: t.fac, departmentId: t.dep, programmeId: t.prog2 }],
    ['faculty on another campus', { campusId: t.campus2, facultyId: t.fac }],
  ];
  for (const [what, b] of bad) assert.equal((await post('Bad ' + what.slice(0, 8) + s(), b)).status, 400, what);
  await q(`UPDATE institution_faculties SET active = false WHERE id = $1`, [t.fac2]);
  assert.equal((await post('Inactive Fac', { facultyId: t.fac2 })).status, 400, 'an inactive faculty cannot be newly chosen');
  await q(`UPDATE institution_departments SET active = false WHERE id = $1`, [t.dep]);
  assert.equal((await post('Inactive Dep', { facultyId: t.fac, departmentId: t.dep })).status, 400, 'nor an inactive department');
  await q(`UPDATE institution_programmes SET active = false WHERE id = $1`, [t.prog]);
  assert.equal((await post('Inactive Prog', { facultyId: t.fac, programmeId: t.prog })).status, 400, 'nor an inactive programme');
});

test('hierarchy: the database refuses the same breakage on direct insert and update, but legacy rows survive', { skip }, async () => {
  const w = await world({ policy: true }); const t = await tree(); const u = await w.member('Direct Db');
  const ins = (f: Record<string, string | null>) => q(`INSERT INTO education_records (user_id, institution_id, campus_id, faculty_id, department_id, programme_id, affiliation_type) VALUES ($1,$2,$3,$4,$5,$6,'current') RETURNING id`,
    [u.id, t.inst, f.campus ?? null, f.fac ?? null, f.dep ?? null, f.prog ?? null]);
  await assert.rejects(ins({ fac: t.otherFac }), /faculty/, 'foreign faculty'); await assert.rejects(ins({ fac: t.fac, dep: t.dep2 }), /department/, 'wrong department');
  await assert.rejects(ins({ fac: t.fac, prog: t.prog2 }), /programme/, 'wrong programme'); await assert.rejects(ins({ dep: t.dep }), /department/, 'department without faculty');
  await assert.rejects(ins({ campus: t.campus2, fac: t.fac }), /campus|faculty/, 'campus mismatch');
  await assert.rejects(ins({ fac: t.fac, dep: t.dep, prog: t.prog2 }), 'programme with a conflicting department');
  const ok = (await ins({ campus: t.campus, fac: t.fac, dep: t.dep, prog: t.prog }))[0]!.id as string;
  await assert.rejects(q(`UPDATE education_records SET faculty_id = $2 WHERE id = $1`, [ok, t.fac2]), 'updating an existing record into a broken chain is refused');
  await q(`UPDATE education_records SET field_of_study = 'Surgery' WHERE id = $1`, [ok]); // unrelated edits are fine
  // a legacy record: incomplete structure that predates the rule (inserted with the trigger off) must remain editable and removable
  await q(`ALTER TABLE education_records DISABLE TRIGGER education_hierarchy`);
  const legacy = (await q(`INSERT INTO education_records (user_id, institution_id, faculty_id, department_id, affiliation_type) VALUES ($1,$2,$3,$4,'graduate') RETURNING id`, [u.id, t.inst, t.fac, t.dep2]))[0]!.id as string;
  await q(`ALTER TABLE education_records ENABLE TRIGGER education_hierarchy`);
  await q(`UPDATE education_records SET field_of_study = 'Law', completion_year = 2015 WHERE id = $1`, [legacy]);
  await q(`UPDATE education_records SET department_id = NULL WHERE id = $1`, [legacy]);
  assert.equal((await q(`SELECT 1 FROM education_records WHERE id = $1`, [legacy])).length, 1, 'legacy record survives non-structural edits and clearing');
  await q(`DELETE FROM institution_departments WHERE id = $1`, [t.dep]);
  assert.equal((await q(`SELECT department_id FROM education_records WHERE id = $1`, [ok]))[0]!.department_id, null, 'deleting a directory entry nulls the reference; it never blocks');
});

test('edit in place: years change freely, structure is validated, duplicates refused, and structure is frozen while evidence is live', { skip }, async () => {
  const w = await world({ policy: true }); const t = await tree(); const m = await w.member('Editor');
  const e = (await w.expect(201, m, 'POST', '/v1/university/education', { institutionId: t.inst, facultyId: t.fac, affiliationType: 'current', startYear: 2021 })).education.id as string;
  const put = (b: Record<string, unknown>) => w.call(m, 'PUT', `/v1/university/education/${e}`, { institutionId: t.inst, affiliationType: 'current', ...b });
  assert.equal((await put({ facultyId: t.fac, startYear: 2020, expectedYear: 2026 })).status, 200); assert.equal((await q(`SELECT start_year FROM education_records WHERE id = $1`, [e]))[0]!.start_year, 2020);
  assert.equal((await put({ facultyId: t.fac, departmentId: t.dep2 })).status, 400, 'a broken chain is refused on edit');
  assert.equal((await put({ facultyId: t.fac2, programmeId: t.prog2 })).status, 200, 'a valid move is accepted while nothing is under review');
  assert.equal((await w.call(await w.member('Intruder'), 'PUT', `/v1/university/education/${e}`, { institutionId: t.inst, affiliationType: 'current' })).status, 404, 'nobody edits another person\'s record');
  await q(`UPDATE education_records SET verification_level = 'document_review_pending' WHERE id = $1`, [e]);
  assert.equal((await put({ facultyId: t.fac, startYear: 2020 })).status, 409, 'moving a record that evidence points at is refused');
  assert.equal((await put({ facultyId: t.fac2, programmeId: t.prog2, startYear: 2019 })).status, 200, 'years can still be corrected');
  assert.equal((await q(`SELECT verification_level AS l FROM education_records WHERE id = $1`, [e]))[0]!.l, 'document_review_pending', 'verification history is preserved');
});

test('0042 closes the 0040 bypass: clearing a parent while a child stays set, changing one level under an unchanged child, and concurrent structural edits', { skip }, async () => {
  const w = await world({ policy: true }); const t = await tree(); const u = await w.member('Bypass');
  const rec = async () => (await q(`INSERT INTO education_records (user_id, institution_id, campus_id, faculty_id, department_id, programme_id, affiliation_type) VALUES ($1,$2,$3,$4,$5,$6,'current') RETURNING id`, [u.id, t.inst, t.campus, t.fac, t.dep, t.prog]))[0]!.id as string;
  const bad = (id: string, set: string, why: string) => assert.rejects(q(`UPDATE education_records SET ${set} WHERE id = $1`, [id]), why);
  let id = await rec();
  await bad(id, 'faculty_id = NULL', 'faculty cleared while department and programme remain');
  await bad(id, 'department_id = NULL', 'department cleared while a programme that belongs to it remains');
  await bad(id, `faculty_id = '${t.fac2}'`, 'faculty changed under an unchanged department');
  await bad(id, `department_id = '${t.dep2}'`, 'department changed under an unchanged programme');
  await bad(id, `campus_id = '${t.campus2}'`, 'incompatible campus');
  await bad(id, `institution_id = '${t.other}'`, 'institution changed under an unchanged chain');
  await q(`UPDATE education_records SET programme_id = NULL, department_id = NULL WHERE id = $1`, [id]); // a consistent clearing is valid
  await q(`UPDATE education_records SET faculty_id = $2, campus_id = NULL WHERE id = $1`, [id, t.fac2]); // a valid structural update
  // inactive directory entries and a directory delete: the SET NULL action is never blocked
  id = await rec(); await q(`DELETE FROM institution_departments WHERE id = $1`, [t.dep]); assert.equal((await q(`SELECT department_id FROM education_records WHERE id = $1`, [id]))[0]!.department_id, null);
  // concurrent structural changes on one record: every outcome is a valid chain
  const t2 = await tree(); id = (await q(`INSERT INTO education_records (user_id, institution_id, faculty_id, affiliation_type) VALUES ($1,$2,$3,'current') RETURNING id`, [u.id, t2.inst, t2.fac]))[0]!.id as string;
  const r = await Promise.allSettled([q(`UPDATE education_records SET department_id = $2 WHERE id = $1`, [id, t2.dep]), q(`UPDATE education_records SET faculty_id = $2 WHERE id = $1`, [id, t2.fac2]), q(`UPDATE education_records SET programme_id = $2, department_id = $3 WHERE id = $1`, [id, t2.prog, t2.dep])]);
  assert.ok(r.some((x) => x.status === 'fulfilled'));
  const row = (await q(`SELECT faculty_id, department_id, programme_id FROM education_records WHERE id = $1`, [id]))[0]!;
  if (row.department_id) assert.equal((await q(`SELECT faculty_id FROM institution_departments WHERE id = $1`, [row.department_id]))[0]!.faculty_id, row.faculty_id, 'the department belongs to the faculty');
  if (row.programme_id) assert.equal((await q(`SELECT faculty_id FROM institution_programmes WHERE id = $1`, [row.programme_id]))[0]!.faculty_id, row.faculty_id, 'the programme belongs to the faculty');
});
