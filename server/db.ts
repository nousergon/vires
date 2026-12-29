import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { CannotStart } from './log.ts';

export type Database = DatabaseSync;

/** Opens the file that the Python server made. A missing, empty or older file stops the start. */
export function openDatabase(file: string): Database {
  const address = pathToFileURL(file);
  address.search = 'mode=rw'; // Without it, a missing file would be made.
  try {
    const db = new DatabaseSync(address, { timeout: 5000 });
    // The version, and the newest column that a sign-in needs.
    const ready = db.prepare('SELECT version_num, (SELECT identity_user_id FROM users) FROM alembic_version').get();
    if (ready) return db;
  } catch (cause) {
    throw new CannotStart(NO_TABLES, { cause });
  }
  throw new CannotStart(NO_TABLES);
}
const NO_TABLES = 'The database is missing or has no Vires tables of this version. Run the migrations first.';

/** A row is checked against its shape. One that doesn't fit is an error, never a guess. */
export function row<Shape extends z.ZodType>(
  db: Database,
  shape: Shape,
  sql: string,
  ...values: SQLInputValue[]
): z.output<Shape> | undefined {
  const found = db.prepare(sql).get(...values);
  return found && shape.parse(found);
}

/** All of it is saved, or nothing. */
export function transaction<Result>(db: Database, work: () => Result): Result {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** How SQLite holds what it has no type for, as the Python server writes it. */
export const column = {
  flag: z.union([z.literal(0), z.literal(1)]).transform((value) => value === 1),
};

/** `2028-03-01 07:30:00.000000`, always UTC, as the Python server writes it. */
export function storedMoment(moment: Date): string {
  return moment.toISOString().replace('T', ' ').replace('Z', '000');
}
