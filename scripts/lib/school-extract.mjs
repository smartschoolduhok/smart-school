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

/**
 * Rewrite a dump so `wrangler d1 execute --remote --file` can load it into an empty D1:
 *  - every CREATE TABLE first, then rows parent tables before child tables (foreign
 *    keys stay valid even if D1 commits the import in several parts), rows by rowid;
 *  - no statement above `maxStatementBytes` (D1 rejects SQL longer than 100 KB): a long
 *    TEXT value is stored in parts in a temporary table and reassembled inside SQLite,
 *    so CHECK constraints (e.g. json_valid) only ever see the complete value;
 *  - sequence counters, then indexes, views and triggers after all rows.
 */
export function d1LoadSql(dumpSql, { maxStatementBytes = 90000 } = {}) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=OFF'); db.exec(dumpSql);
    const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY rowid").all();
    const tables = objects.filter(o => o.type === 'table').map(o => o.name);
    // Parents before children (self-references ignored; rowid order handles them).
    const parents = new Map(tables.map(t => [t, new Set(foreignKeys(db, t).map(fk => fk.parent).filter(p => p !== t && tables.includes(p)))]));
    const order = [], placed = new Set();
    while (order.length < tables.length) {
      const ready = tables.filter(t => !placed.has(t) && [...parents.get(t)].every(p => placed.has(p)));
      if (!ready.length) throw new Error('Foreign key cycle between tables: ' + tables.filter(t => !placed.has(t)).join(', '));
      for (const t of ready) { order.push(t); placed.add(t); }
    }
    const bytes = text => Buffer.byteLength(text);
    const out = ['PRAGMA defer_foreign_keys=TRUE;'];
    for (const o of objects.filter(o => o.type === 'table')) out.push(`${o.sql};`);
    const CHUNKS = '_load_chunks';
    let usedChunks = false, chunkedValues = 0;
    const partSize = Math.floor((maxStatementBytes - 200) / 4);   // characters; UTF-8 is at most 4 bytes each
    for (const table of order) {
      const cols = db.prepare(`SELECT name FROM pragma_table_info(${sqlLiteral(table)})`).all().map(r => r.name);
      for (const row of db.prepare(`SELECT * FROM ${quoteId(table)} ORDER BY rowid`).all()) {
        const literals = cols.map(c => sqlLiteral(row[c]));
        let statement = `INSERT INTO ${quoteId(table)} (${cols.map(quoteId).join(',')}) VALUES(${literals.join(',')});`;
        if (bytes(statement) > maxStatementBytes) {
          if (!usedChunks) { out.push(`CREATE TABLE ${CHUNKS}(k TEXT NOT NULL, seq INTEGER NOT NULL, part TEXT NOT NULL);`); usedChunks = true; }
          const values = cols.map((c, i) => {
            const value = row[c];
            if (value instanceof Uint8Array && bytes(literals[i]) > 1000) throw new Error(`Oversized BLOB in ${table}.${c} is not supported`);
            if (typeof value !== 'string' || bytes(literals[i]) <= 1000) return literals[i];
            const key = `${table}:${chunkedValues++}`;
            const chars = Array.from(value);   // never split a surrogate pair
            for (let start = 0, seq = 0; start < chars.length; start += partSize, seq++) {
              out.push(`INSERT INTO ${CHUNKS} VALUES(${sqlLiteral(key)},${seq},${sqlLiteral(chars.slice(start, start + partSize).join(''))});`);
            }
            return `(SELECT group_concat(part, '' ORDER BY seq) FROM ${CHUNKS} WHERE k = ${sqlLiteral(key)})`;
          });
          statement = `INSERT INTO ${quoteId(table)} (${cols.map(quoteId).join(',')}) VALUES(${values.join(',')});`;
          if (bytes(statement) > maxStatementBytes) throw new Error(`Row in ${table} is still too long after splitting`);
        }
        out.push(statement);
      }
    }
    if (usedChunks) out.push(`DROP TABLE ${CHUNKS};`);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()) {
      out.push('DELETE FROM sqlite_sequence;');
      for (const s of db.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all()) if (tables.includes(s.name)) out.push(`INSERT INTO sqlite_sequence VALUES(${sqlLiteral(s.name)},${sqlLiteral(s.seq)});`);
    }
    for (const kind of ['index', 'view', 'trigger']) for (const o of objects.filter(o => o.type === kind)) out.push(`${o.sql};`);
    const longest = Math.max(...out.map(bytes));
    if (longest > maxStatementBytes) throw new Error(`A statement is ${longest} bytes`);
    return { sql: out.join('\n') + '\n', report: { tables: tables.length, chunkedValues, longestStatement: longest, order } };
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
