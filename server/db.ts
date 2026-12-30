import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

export type Database = DatabaseSync;

/** Opens the file that the Python server made. A missing file is an error. */
export function openDatabase(file: string): Database {
  const address = pathToFileURL(file);
  address.search = 'mode=rw'; // Without it, a missing file would be made.
  return new DatabaseSync(address, { timeout: 5000 });
}

/**
 * A question for one row. Ask for it once, when the server starts: SQLite then looks up every table and column in it,
 * so a server with the wrong database doesn't start. A row that doesn't fit its shape is an error, never a guess.
 */
export function row<Shape extends z.ZodType>(db: Database, shape: Shape, sql: string) {
  const statement = db.prepare(sql);
  return (...values: SQLInputValue[]): z.output<Shape> | undefined => {
    const found = statement.get(...values);
    return found && shape.parse(found);
  };
}

/** Take the write lock before reading anything that decides what to save. Work must be synchronous. */
export function transaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function timestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').replace('Z', '000');
}

/** How SQLite holds what it has no type for, as the Python server writes it. */
export const column = {
  json: z.string().transform((text): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      // A parser error can include several lines of the stored value in its stack.
      throw new SyntaxError('Invalid JSON in database');
    }
  }),
  flag: z.union([z.literal(0), z.literal(1)]).transform((value) => value === 1),
};
