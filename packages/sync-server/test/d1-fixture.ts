import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const statementsByName = new Map<string, { sql: string; statements: string[] }>();

function migrationStatements(name: string): string[] {
  const sql = readFileSync(fileURLToPath(new URL(`../migrations/${name}`, import.meta.url).href), 'utf8');
  const cached = statementsByName.get(name);
  if (cached?.sql === sql) return cached.statements;
  const statements = sql.split(/(?<=;)\s*(?=CREATE|$)/).filter((statement) => statement.trim());
  statementsByName.set(name, { sql, statements });
  return statements;
}

export async function applyMigrations(db: Pick<D1Database, 'prepare' | 'batch'>, names: string[]): Promise<void> {
  const statements = names.flatMap(migrationStatements);
  if (statements.length) await db.batch(statements.map((statement) => db.prepare(statement)));
}
