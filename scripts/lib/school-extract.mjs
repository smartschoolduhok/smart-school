// Extract one school from a full D1 export into a self-contained D1 SQL dump
// (same statement kinds as `wrangler d1 export`), keeping ids, the migration
// history and shared reference tables. Used to move a school into Production.
//
// A row is kept when:
//   * its table has school_id and the row's school_id is the target (or NULL = shared), or
//   * it is the target row of `schools`, or
//   * its table has no school_id (shared/reference/audit tables),
// and it is not excluded, and every row it references through a declared foreign
// key (including composite keys) is itself kept. The last rule is applied until
// nothing changes, so rows that depend on excluded or other-school rows drop out.
import { DatabaseSync } from 'node:sqlite';

const quoteId = name => `"${String(name).replace(/"/g, '""')}"`;

export function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? (Number.isInteger(value) ? String(value) : String(value)) : 'NULL';
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString('hex').toUpperCase()}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

function foreignKeys(db, table) {
  const rows = db.prepare(`SELECT id, "table" AS parent, "from" AS col, "to" AS pcol FROM pragma_foreign_key_list(${sqlLiteral(table)}) ORDER BY id, seq`).all();
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, { parent: row.parent, pairs: [] });
    byId.get(row.id).pairs.push([row.col, row.pcol || 'id']);
  }
  return [...byId.values()];
}

/**
 * @param {string} exportSql full `wrangler d1 export` SQL
 * @param {{ schoolId: number, exclude?: Array<{ table: string, where: string }> }} options
 * @returns {{ sql: string, report: object }}
 */
export function extractSchool(exportSql, { schoolId, exclude = [] }) {
  if (!Number.isSafeInteger(schoolId) || schoolId <= 0) throw new Error('schoolId must be a positive integer');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=OFF');
    db.exec(exportSql);
    const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY rowid").all();
    const tables = objects.filter(o => o.type === 'table').map(o => o.name);
    if (!tables.includes('schools') || !tables.includes('d1_migrations')) throw new Error('Not a Smart School D1 export');
    if (!db.prepare('SELECT 1 FROM schools WHERE id = ?').get(schoolId)) throw new Error(`School ${schoolId} is not in the export`);
    const columns = new Map(tables.map(t => [t, db.prepare(`SELECT name FROM pragma_table_info(${sqlLiteral(t)})`).all().map(r => r.name)]));
    const fks = new Map(tables.map(t => [t, foreignKeys(db, t)]));

    db.exec('CREATE TEMP TABLE keep(tbl TEXT NOT NULL, rid INTEGER NOT NULL, PRIMARY KEY (tbl, rid)) WITHOUT ROWID');
    const insertKeep = (table, where) => db.exec(`INSERT OR IGNORE INTO keep SELECT ${sqlLiteral(table)}, rowid FROM ${quoteId(table)} ${where}`);
    for (const table of tables) {
      if (table === 'schools') insertKeep(table, `WHERE id = ${schoolId}`);
      else if (columns.get(table).includes('school_id')) insertKeep(table, `WHERE school_id = ${schoolId} OR school_id IS NULL`);
      else insertKeep(table, '');
    }
    const excluded = {};
    for (const { table, where } of exclude) {
      if (!tables.includes(table)) throw new Error(`Unknown exclude table ${table}`);
      const removed = db.prepare(`DELETE FROM keep WHERE tbl = ${sqlLiteral(table)} AND rid IN (SELECT rowid FROM ${quoteId(table)} WHERE ${where})`).run().changes;
      excluded[table] = (excluded[table] || 0) + Number(removed);
    }

    // Drop kept rows whose referenced parent exists but is not kept, until stable.
    const cascaded = {};
    for (let pass = 0, changed = true; changed; pass++) {
      if (pass > 50) throw new Error('Foreign key closure did not converge');
      changed = false;
      for (const table of tables) for (const fk of fks.get(table)) {
        if (!tables.includes(fk.parent)) continue;
        const match = fk.pairs.map(([col, pcol]) => `parent.${quoteId(pcol)} = child.${quoteId(col)}`).join(' AND ');
        const removed = db.prepare(`DELETE FROM keep WHERE tbl = ${sqlLiteral(table)} AND rid IN (
          SELECT child.rowid FROM ${quoteId(table)} child
          JOIN ${quoteId(fk.parent)} parent ON ${match}
          WHERE NOT EXISTS (SELECT 1 FROM keep k WHERE k.tbl = ${sqlLiteral(fk.parent)} AND k.rid = parent.rowid))`).run().changes;
        if (removed) { changed = true; cascaded[table] = (cascaded[table] || 0) + Number(removed); }
      }
    }

    // Build the dump: tables, rows, sequence counters, then indexes, views and triggers.
    const out = ['PRAGMA defer_foreign_keys=TRUE;'];
    for (const o of objects.filter(o => o.type === 'table')) out.push(`${o.sql};`);
    const counts = {};
    for (const table of tables) {
      const cols = columns.get(table);
      const rows = db.prepare(`SELECT t.* FROM ${quoteId(table)} t JOIN keep k ON k.tbl = ${sqlLiteral(table)} AND k.rid = t.rowid ORDER BY t.rowid`).all();
      counts[table] = rows.length;
      for (const row of rows) out.push(`INSERT INTO ${quoteId(table)} (${cols.map(quoteId).join(',')}) VALUES(${cols.map(c => sqlLiteral(row[c])).join(',')});`);
    }
    const hasSequence = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get();
    if (hasSequence) {
      out.push('DELETE FROM sqlite_sequence;');
      for (const s of db.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all()) {
        if (tables.includes(s.name)) out.push(`INSERT INTO sqlite_sequence VALUES(${sqlLiteral(s.name)},${sqlLiteral(s.seq)});`);
      }
    }
    for (const kind of ['index', 'view', 'trigger']) for (const o of objects.filter(o => o.type === kind)) out.push(`${o.sql};`);

    const otherSchoolRows = {};
    for (const table of tables.filter(t => columns.get(t).includes('school_id'))) {
      const n = db.prepare(`SELECT COUNT(*) n FROM ${quoteId(table)} t JOIN keep k ON k.tbl = ${sqlLiteral(table)} AND k.rid = t.rowid WHERE t.school_id <> ${schoolId}`).get().n;
      if (n) otherSchoolRows[table] = n;
    }
    if (Object.keys(otherSchoolRows).length) throw new Error('Extract would contain another school: ' + JSON.stringify(otherSchoolRows));
    return {
      sql: out.join('\n') + '\n',
      report: { schoolId, tables: tables.length, rows: Object.values(counts).reduce((a, b) => a + b, 0), counts, excluded, cascaded },
    };
  } finally { db.close(); }
}

/** Load a dump and return per-table row digests for the given school (and FK violations). */
export function inspectDump(sql, schoolId) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=OFF'); db.exec(sql); db.exec('PRAGMA foreign_keys=ON');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all().map(r => r.name);
    const schools = db.prepare('SELECT id FROM schools').all().map(r => r.id);
    return { tables: tables.length, schools, fkViolations: db.prepare('PRAGMA foreign_key_check').all().length,
      migrations: db.prepare('SELECT COUNT(*) n FROM d1_migrations').get().n,
      triggers: db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger'").get().n,
      schoolRows: Object.fromEntries(tables.filter(t => db.prepare(`SELECT 1 FROM pragma_table_info(${sqlLiteral(t)}) WHERE name='school_id'`).get())
        .map(t => [t, db.prepare(`SELECT COUNT(*) n FROM ${quoteId(t)} WHERE school_id = ?`).get(schoolId).n])) };
  } finally { db.close(); }
}
