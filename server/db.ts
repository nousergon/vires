import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { z } from 'zod';

export type Database = DatabaseSync;

/** Opens the file that the Python server made. A missing or empty file stops the start instead of being created. */
export function openDatabase(file: string): Database {
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.prepare('SELECT version_num FROM alembic_version').get();
  } catch (error) {
    db.close();
    throw new Error('The database has no Vires tables. Run the migrations first.', { cause: error });
  }
  return db;
}

/** Every row, checked against its shape. A row that doesn't fit is an error, never a guess. */
export function rows<Shape extends z.ZodType>(
  db: Database,
  shape: Shape,
  sql: string,
  ...values: SQLInputValue[]
): z.output<Shape>[] {
  return db
    .prepare(sql)
    .all(...values)
    .map((row) => shape.parse(row));
}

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
  json: <Shape extends z.ZodType>(shape: Shape) =>
    z
      .string()
      .transform((text): unknown => JSON.parse(text))
      .pipe(shape),
  /** `2028-03-01 07:30:00.000000`, always UTC, becomes `2028-03-01T07:30:00Z`. */
  moment: z
    .string()
    .regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{6}$/)
    .transform((text) => `${text.replace(' ', 'T').replace('.000000', '')}Z`),
};

export function storedMoment(moment: Date): string {
  return moment.toISOString().replace('T', ' ').replace('Z', '000');
}
