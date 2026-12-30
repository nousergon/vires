import { Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import * as shapes from '../../shared/exercise.ts';
import { SettingsUpdate } from '../../shared/settings.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { movementPattern, substitutes } from '../core/swap.ts';
import { column, row, timestamp, transaction } from '../db.ts';

const Integer = SettingsUpdate.shape.default_sets.unwrap().in;
const SimilarLimit = Integer.pipe(z.int().min(1).max(25));
const HistoryLimit = Integer.pipe(z.int().min(1).max(50));
const Exercise = shapes.Exercise.extend({
  primary_muscles: column.json.pipe(shapes.Exercise.shape.primary_muscles),
  secondary_muscles: column.json.pipe(shapes.Exercise.shape.secondary_muscles),
  aliases: column.json.pipe(shapes.Exercise.shape.aliases),
  is_timed: column.flag,
});
const Performance = shapes.ExercisePerformance.extend({
  date: z
    .string()
    .transform((value) => `${value.replace(' ', 'T').replace(/\.000000$/, '')}Z`)
    .pipe(z.iso.datetime()),
  sets: column.json.pipe(shapes.PerformedSet.extend({ is_warmup: column.flag }).array()),
});

async function json(req: HonoRequest) {
  return req.json<unknown>().catch(() => {
    throw new HTTPException(422, { message: 'Invalid JSON' });
  });
}

type Owner = Signed['Variables'];

export function exercises({ db, now }: Outside) {
  const visible = `SELECT id, name, primary_muscles, secondary_muscles, equipment, mechanic, category,
      description, provenance, movement_pattern, is_timed,
      (SELECT json_group_array(alias_text ORDER BY id) FROM exercise_aliases WHERE exercise_id = e.id) AS aliases
    FROM exercises e WHERE (tenant_id IS NULL OR tenant_id = ?)
      AND (created_by_user_id IS NULL OR created_by_user_id = ?)`;
  const catalog = `${visible} AND canonical_exercise_id IS NULL`;
  const list = db.prepare(`${catalog} ORDER BY id`);
  const byId = row(db, Exercise, `${visible} AND id = ?`);
  const exact = row(db, Exercise, `${catalog} AND canonical_name = ? ORDER BY id LIMIT 1`);
  const insert = db.prepare(
    `INSERT INTO exercises (tenant_id, created_by_user_id, name, canonical_name, primary_muscles, secondary_muscles,
      equipment, mechanic, category, description, movement_pattern, provenance, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', ?)`,
  );
  const addAlias = db.prepare('INSERT INTO exercise_aliases (exercise_id, alias_text) VALUES (?, ?)');
  const index = db.prepare('INSERT OR REPLACE INTO exercises_fts (rowid, name, keywords) VALUES (?, ?, ?)');
  const history = db.prepare(
    `SELECT w.id AS session_id, w.name AS session_name, w.started_at AS date,
       (SELECT json_group_array(json_object('set_number', set_number, 'reps', reps, 'weight', weight,
          'rpe', rpe, 'duration_seconds', duration_seconds, 'is_warmup', is_warmup) ORDER BY set_number)
        FROM set_entries WHERE session_exercise_id = se.id) AS sets
     FROM session_exercises se JOIN workout_sessions w ON w.id = se.session_id
     WHERE w.user_id = ? AND w.tenant_id = ? AND se.exercise_id = ?
     ORDER BY w.started_at DESC LIMIT ?`,
  );

  function exercise({ tenant, user }: Owner, id: number | bigint) {
    const found = byId(tenant, user, id);
    if (!found) throw new HTTPException(404, { message: 'Exercise not found' });
    return found;
  }

  function all({ tenant, user }: Owner) {
    return Exercise.array().parse(list.all(tenant, user));
  }

  function sync(ex: shapes.Exercise) {
    const keywords = [
      ...ex.aliases,
      ...ex.primary_muscles,
      ...ex.secondary_muscles,
      ex.equipment,
      ex.category,
      ex.mechanic,
    ];
    index.run(ex.id, ex.name, keywords.filter(Boolean).join(' '));
    return ex;
  }

  function create(owner: Owner, body: shapes.ExerciseCreate): shapes.CreateResult {
    const { tenant, user } = owner;
    const canonical = body.name.toLowerCase().replace(/\s+/g, ' ');
    const duplicate = body.force ? undefined : exact(tenant, user, canonical);
    const hints = { similar_to: null, similar_to_similarity: null };
    if (duplicate) return { created: false, reason: 'exact', exercise: null, duplicate_of: duplicate, ...hints };
    const result = insert.run(
      tenant,
      user,
      body.name,
      canonical,
      JSON.stringify(body.primary_muscles),
      JSON.stringify(body.secondary_muscles),
      body.equipment,
      body.mechanic,
      body.category,
      body.description,
      movementPattern(body),
      timestamp(now()),
    );
    const saved = sync(exercise(owner, result.lastInsertRowid));
    return { created: true, reason: 'created', exercise: saved, duplicate_of: null, ...hints };
  }

  return new Hono<Signed>()
    .get('/exercises', (c) => c.json(all(c.var)))
    .post('/exercises', async (c) => {
      const body = shapes.ExerciseCreate.parse(await json(c.req));
      return c.json(transaction(db, () => create(c.var, body)));
    })
    .get('/exercises/:id', (c) => {
      if (c.req.param('id') === 'search') return c.notFound();
      return c.json(exercise(c.var, Integer.parse(c.req.param('id'))));
    })
    .get('/exercises/:id/similar', (c) => {
      const limit = SimilarLimit.parse(c.req.query('limit') ?? 8);
      const source = exercise(c.var, Integer.parse(c.req.param('id')));
      return c.json(substitutes(source, all(c.var), limit));
    })
    .get('/exercises/:id/history', (c) => {
      const id = Integer.parse(c.req.param('id'));
      const limit = HistoryLimit.parse(c.req.query('limit') ?? 10);
      return c.json(Performance.array().parse(history.all(c.var.user, c.var.tenant, id, limit)));
    })
    .post('/exercises/:id/aliases', async (c) => {
      const id = Integer.parse(c.req.param('id'));
      const { alias_text: alias } = shapes.AliasCreate.parse(await json(c.req));
      return c.json(
        transaction(db, () => {
          const ex = exercise(c.var, id);
          if (!alias || ex.aliases.some((a) => a.toLowerCase() === alias.toLowerCase())) return ex;
          addAlias.run(id, alias);
          return sync(exercise(c.var, id));
        }),
      );
    });
}
