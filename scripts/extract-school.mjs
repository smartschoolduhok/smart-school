// Extract one school from a full D1 export (offline). See scripts/lib/school-extract.mjs.
// Usage:
//   node scripts/extract-school.mjs --backup FULL.sql --school 3 --output SCHOOL.sql [--exclude "students:student_number LIKE 'QA%'"]...
// The output is written only outside Git and never over an existing file. Nothing remote is touched.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { externalPath } from './lib/backup-verification.mjs';
import { extractSchool, inspectDump } from './lib/school-extract.mjs';

const { values } = parseArgs({ options: { backup: { type: 'string' }, school: { type: 'string' }, output: { type: 'string' },
  exclude: { type: 'string', multiple: true } }, strict: true });
if (!values.backup || !values.school || !values.output) {
  console.error('Usage: extract-school.mjs --backup FULL.sql --school ID --output SCHOOL.sql [--exclude "table:WHERE clause"]...');
  process.exit(1);
}
const exclude = (values.exclude || []).map(spec => {
  const index = spec.indexOf(':');
  if (index < 1) throw new Error(`Bad --exclude "${spec}" (expected table:WHERE clause)`);
  return { table: spec.slice(0, index).trim(), where: spec.slice(index + 1).trim() };
});
const schoolId = Number(values.school);
const output = externalPath(values.output, { output: true });
const source = readFileSync(externalPath(values.backup), 'utf8');
const { sql, report } = extractSchool(source, { schoolId, exclude });
const check = inspectDump(sql, schoolId);
if (check.fkViolations !== 0) throw new Error(`Extract has ${check.fkViolations} foreign key violations`);
if (check.schools.length !== 1 || check.schools[0] !== schoolId) throw new Error('Extract must contain exactly the target school');
writeFileSync(output, sql, { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ output, ...report, counts: undefined, check: { tables: check.tables, migrations: check.migrations, triggers: check.triggers, fkViolations: check.fkViolations } }, null, 1));
