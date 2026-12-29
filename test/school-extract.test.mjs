import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { migrationFiles, migrationSQL } from './helpers/teaching-load-matrix-fixture.mjs';
import { baseFixtureSQL, schoolWorkflowFixtureSQL } from './helpers/school-workflow-fixture.mjs';
import { extractSchool, inspectDump, sqlLiteral } from '../scripts/lib/school-extract.mjs';

// Build a two-school database from the real migrations and dump it like `wrangler d1 export`.
function exportFixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
  for (const file of migrationFiles) { db.exec(migrationSQL(file)); db.prepare('INSERT INTO d1_migrations(name) VALUES (?)').run(file); }
  db.exec(baseFixtureSQL + schoolWorkflowFixtureSQL);
  // A QA student in school 1 with dependent rows, to prove exclusions cascade.
  db.exec("INSERT INTO students(id,school_id,student_number,full_name,gender,class_id,section_id,status) VALUES (190,1,'QA-1','QA student','male',1,2,'active')");
  db.exec("INSERT INTO student_enrollments(school_id,student_id,academic_year_id,class_id,section_id,status,promotion_status,created_by_user_id) VALUES (1,190,1,1,2,'active','pending',1)");
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  const out = ['PRAGMA defer_foreign_keys=TRUE;'];
  for (const o of objects.filter(o => o.type === 'table')) {
    out.push(o.sql + ';');
    const cols = db.prepare(`SELECT name FROM pragma_table_info('${o.name}')`).all().map(r => r.name);
    for (const row of db.prepare(`SELECT * FROM "${o.name}"`).all()) out.push(`INSERT INTO "${o.name}" VALUES(${cols.map(c => sqlLiteral(row[c])).join(',')});`);
  }
  for (const o of objects.filter(o => o.type !== 'table')) out.push(o.sql + ';');
  db.close();
  return { sql: out.join('\n') };
}

test('extracting a school keeps only its rows, shared tables and the migration history', () => {
  const { sql } = exportFixture();
  const { sql: dump, report } = extractSchool(sql, { schoolId: 1 });
  const check = inspectDump(dump, 1);
  assert.deepEqual(check.schools, [1]);
  assert.equal(check.fkViolations, 0);
  assert.equal(check.migrations, migrationFiles.length);
  assert.ok(check.triggers > 50, 'triggers are recreated');
  assert.equal(check.schoolRows.students, 3, '101, 102 and the QA student');
  assert.equal(check.schoolRows.subjects, 5);
  assert.ok(report.rows > 0);
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys=OFF'); db.exec(dump);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM students WHERE school_id = 2').get().n, 0, 'no other-school students');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE school_id = 2').get().n, 0, 'no other-school users');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE school_id IS NULL').get().n, 1, 'the system admin stays');
  assert.ok(db.prepare('SELECT COUNT(*) n FROM roles').get().n > 0, 'shared reference tables stay');
  assert.equal(db.prepare("SELECT full_name FROM students WHERE id = 101").get().full_name, 'Student A', 'ids are preserved');
  db.close();
});

test('excluded rows and everything that references them are left out', () => {
  const { sql } = exportFixture();
  const { sql: dump, report } = extractSchool(sql, { schoolId: 1, exclude: [{ table: 'students', where: "student_number LIKE 'QA%'" }] });
  assert.equal(report.excluded.students, 1);
  assert.equal(report.cascaded.student_enrollments, 1, 'the QA enrollment follows its student out');
  const check = inspectDump(dump, 1);
  assert.equal(check.schoolRows.students, 2); assert.equal(check.fkViolations, 0);
});

test('the dump is restorable as plain SQL and rejects unknown schools', () => {
  const { sql } = exportFixture();
  assert.throws(() => extractSchool(sql, { schoolId: 99 }), /not in the export/);
  assert.throws(() => extractSchool(sql, { schoolId: 0 }), /positive integer/);
  const { sql: dump } = extractSchool(sql, { schoolId: 2 });
  for (const line of dump.trim().split('\n')) assert.match(line, /^(PRAGMA defer_foreign_keys=TRUE;|CREATE |INSERT INTO |DELETE FROM sqlite_sequence;|[^]*)/);
  assert.deepEqual(inspectDump(dump, 2).schools, [2]);
  assert.equal(sqlLiteral("O'Brien"), "'O''Brien'"); assert.equal(sqlLiteral(null), 'NULL'); assert.equal(sqlLiteral(new Uint8Array([0, 255])), "X'00FF'");
});

test('the Production config is isolated from STAGING and the deploy script runs from it', async () => {
  const { readFileSync } = await import('node:fs');
  const strip = text => text.replace(/^\s*\/\/.*$/gm, '');
  const production = JSON.parse(strip(readFileSync(new URL('../deploy/production/wrangler.jsonc', import.meta.url), 'utf8')));
  const staging = JSON.parse(strip(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  assert.equal(production.name, 'smart-school');
  assert.equal(production.vars.APP_ENV, 'production');
  assert.notEqual(production.d1_databases[0].database_id, staging.d1_databases[0].database_id);
  assert.notEqual(production.r2_buckets[0].bucket_name, staging.r2_buckets[0].bucket_name);
  assert.ok(!JSON.stringify(production).includes('staging'), 'no staging resource names in the Production config');
  const deploy = readFileSync(new URL('../scripts/deploy-production.mjs', import.meta.url), 'utf8');
  assert.match(deploy, /cwd: productionDir/);
  assert.match(deploy, /--confirm production/);
  assert.match(deploy, /No migrations to apply/);
  assert.match(deploy, /check-runs\?check_name=validate/, 'CI is looked up by name, not on the first page of all runs');
  assert.match(deploy, /checks\.stdout\.trim\(\) !== 'success'/, 'the latest validate run must have succeeded');
});

test('the D1 load file keeps every statement under the D1 limit, loads parents first and round-trips exactly', async () => {
  const { d1LoadSql } = await import('../scripts/lib/school-extract.mjs');
  const { sql } = exportFixture();
  const { sql: dump } = extractSchool(sql, { schoolId: 1 });
  // A large JSON snapshot, like a timetable version, must survive splitting and its json_valid CHECK.
  // created_at is explicit, as in a real export: its default is the clock, which can tick between the two loads.
  const big = JSON.stringify({ entries: Array.from({ length: 4000 }, (_, i) => ({ i, name: 'حصة رياضيات ' + i })) });
  const withBig = dump + `\nINSERT INTO import_jobs (id, school_id, import_type, status, summary_json, created_at) VALUES (9001, 1, 'students', 'completed', ${sqlLiteral(big)}, 1700000000);\n`;
  const { sql: load, report } = d1LoadSql(withBig, { maxStatementBytes: 20000 });
  assert.ok(report.chunkedValues >= 1, 'the big value is split');
  assert.ok(report.longestStatement <= 20000);
  assert.ok(report.order.indexOf('schools') < report.order.indexOf('students'), 'parents before children');
  assert.ok(report.order.indexOf('students') < report.order.indexOf('student_enrollments'));
  const a = new DatabaseSync(':memory:'), b = new DatabaseSync(':memory:');
  a.exec('PRAGMA foreign_keys=OFF'); a.exec(withBig);
  b.exec('PRAGMA foreign_keys=ON'); b.exec(load);   // enforced foreign keys: parents really come first
  assert.equal(b.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = '_load_chunks'").get().n, 0, 'the helper table is dropped');
  assert.equal(b.prepare('SELECT summary_json FROM import_jobs WHERE id = 9001').get().summary_json, big);
  for (const { name } of a.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    assert.deepEqual(b.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(), a.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(), name);
  }
  assert.equal(b.prepare('PRAGMA foreign_key_check').all().length, 0);
});
