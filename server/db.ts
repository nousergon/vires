import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { CannotStart } from './log.ts';

export type Database = DatabaseSync;

/** The migration of Alembic that this server is written for. A change that adds a migration writes its number here. */
const TABLES = 'e5f6a7b8c9d0';

/** Opens the file that the Python server made. A missing file, or one with other tables, stops the start. */
export function openDatabase(file: string): Database {
  const address = pathToFileURL(file);
  address.search = 'mode=rw'; // Without it, a missing file would be made.
  try {
    const db = new DatabaseSync(address, { timeout: 5000 });
    const versions = db.prepare('SELECT version_num FROM alembic_version').all();
    if (versions.length === 1 && versions[0]?.version_num === TABLES) return db;
    db.close();
  } catch (cause) {
    throw new CannotStart(WRONG_TABLES, { cause });
  }
  throw new CannotStart(WRONG_TABLES);
}
const WRONG_TABLES = `The database is missing, or its tables are not of version ${TABLES}. Run the migrations first.`;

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
