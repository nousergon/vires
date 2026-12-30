import { isDeepStrictEqual } from 'node:util';
import { Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import * as shapes from '../../shared/goal.ts';
import { Constraint } from '../../shared/limits.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, row, timestamp, transaction } from '../db.ts';

const Id = z
  .string()
  .regex(/^[+-]?\d+$/)
  .pipe(z.coerce.number<string>().int());
const Time = z
  .string()
  .transform((value) => `${value.replace(' ', 'T').replace(/\.000000$/, '')}Z`)
  .pipe(z.iso.datetime());
const dates = { created_at: Time, updated_at: Time };
const Goal = shapes.Objective.extend({
  ...dates,
  is_primary: column.flag,
  demands_profile: column.json.nullable().pipe(shapes.Objective.shape.demands_profile),
});
const Limit = Constraint.extend({ ...dates, defer_to_professional: column.flag, is_active: column.flag });
type Owner = Signed['Variables'];
type Fields = Omit<shapes.Objective, 'id' | 'created_at' | 'updated_at'>;

async function json(req: HonoRequest) {
  return req.json<unknown>().catch(() => {
    throw new HTTPException(422, { message: 'Invalid JSON' });
  });
}

function chronological(a: shapes.Objective, b: shapes.Objective) {
  return (
    (a.target_date ?? '9999-12-31').localeCompare(b.target_date ?? '9999-12-31') ||
    b.priority - a.priority ||
    a.id - b.id
  );
}

function focus(goals: shapes.Objective[], today: string) {
  const top = goals.filter((g) => g.parent_objective_id === null);
  const isPeak = (g: shapes.Objective) => g.kind === 'dated' && g.target_date !== null;
  const dated = top.filter(isPeak).sort(chronological);
  const standing = top.filter((g) => !isPeak(g)).sort((a, b) => b.priority - a.priority || b.id - a.id);
  const objective =
    top.find((g) => g.is_primary) ??
    dated.find((g) => (g.event_end_date ?? g.target_date ?? '') >= today) ??
    standing.find((g) => g.kind === 'open_ended') ??
    null;
  const milestones = goals.filter((g) => g.parent_objective_id === objective?.id).sort(chronological);
  return { objective, objectives: [...dated, ...standing], milestones };
}

function validateDates({ kind, target_date, event_end_date }: Fields, status: 400 | 422) {
  if (kind === 'dated' && !target_date)
    throw new HTTPException(status, { message: "target_date is required when kind='dated'" });
  if (!event_end_date) return;
  if (!target_date) throw new HTTPException(status, { message: 'event_end_date requires target_date' });
  if (event_end_date < target_date)
    throw new HTTPException(status, { message: 'event_end_date must be on or after target_date' });
}

function values(g: Fields) {
  return [
    g.name,
    g.kind,
    g.target_date,
    g.event_end_date,
    g.sport,
    JSON.stringify(g.demands_profile),
    Number(g.is_primary),
    g.priority,
    g.parent_objective_id,
  ];
}

export function goals({ db, now }: Outside) {
  const select = db.prepare(
    `SELECT id, name, kind, target_date, event_end_date, sport, demands_profile, is_primary,
      priority, parent_objective_id, created_at, updated_at FROM objectives
     WHERE user_id = ? AND tenant_id = ? AND (?3 IS NULL OR id = ?3)
     ORDER BY is_primary DESC, priority DESC, created_at DESC`,
  );
  const constraints = db.prepare(
    `SELECT id, kind, label, directives, defer_to_professional, is_active, created_at, updated_at
     FROM training_constraints WHERE user_id = ? AND tenant_id = ? AND is_active = 1 ORDER BY created_at`,
  );
  const program = row(
    db,
    shapes.ProgramStrategy,
    `SELECT id AS program_id, name, NULLIF(json_extract(spec, '$.coach_summary'), '') AS coach_summary
     FROM programs WHERE user_id = ? AND tenant_id = ? AND status = 'active'
     ORDER BY (objective_id IS ?) DESC, created_at DESC LIMIT 1`,
  );
  const children = db.prepare(
    'SELECT id FROM objectives WHERE user_id = ? AND tenant_id = ? AND parent_objective_id = ?',
  );
  const demote = db.prepare(
    `UPDATE objectives SET is_primary = 0, updated_at = ?
     WHERE user_id = ? AND tenant_id = ? AND is_primary = 1 AND id IS NOT ?`,
  );
  const insert = db.prepare(
    `INSERT INTO objectives (user_id, tenant_id, name, kind, target_date, event_end_date, sport, demands_profile,
       is_primary, priority, parent_objective_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE objectives SET name = ?, kind = ?, target_date = ?, event_end_date = ?, sport = ?, demands_profile = ?,
       is_primary = ?, priority = ?, parent_objective_id = ?, updated_at = ?
     WHERE user_id = ? AND tenant_id = ? AND id = ?`,
  );
  const remove = db.prepare('DELETE FROM objectives WHERE user_id = ? AND tenant_id = ? AND id = ?');

  function list({ user, tenant }: Owner) {
    return Goal.array().parse(select.all(user, tenant, null));
  }

  function get({ user, tenant }: Owner, id: number | bigint, message = 'Objective not found') {
    const found = select.get(user, tenant, id);
    if (!found) throw new HTTPException(404, { message });
    return Goal.parse(found);
  }

  function validateParent(owner: Owner, child: Fields, id?: number) {
    const parentId = child.parent_objective_id;
    if (parentId === null) return;
    if (id !== undefined && children.get(owner.user, owner.tenant, id))
      throw new HTTPException(400, { message: 'An objective with its own milestones cannot become a sub-objective' });
    if (parentId === id) throw new HTTPException(400, { message: 'An objective cannot be its own parent' });
    const parent = get(owner, parentId, 'Parent objective not found');
    if (parent.parent_objective_id !== null)
      throw new HTTPException(400, {
        message: 'Sub-objectives are one level deep — the parent is itself a sub-objective',
      });
    if (parent.kind !== 'dated' || !parent.target_date)
      throw new HTTPException(400, { message: 'A parent objective must be dated (have a target_date)' });
    if (child.kind !== 'dated' || !child.target_date)
      throw new HTTPException(400, { message: 'A sub-objective must be dated (have a target_date)' });
    if (child.is_primary) throw new HTTPException(400, { message: 'A sub-objective cannot be the primary objective' });
    if (child.target_date > (parent.event_end_date ?? parent.target_date))
      throw new HTTPException(400, { message: "A sub-objective's target_date must be on or before the parent's peak" });
  }

  return new Hono<Signed>()
    .get('/objectives', (c) => c.json(list(c.var)))
    .get('/objectives/active', (c) => {
      const { user, tenant } = c.var;
      const context = focus(list(c.var), now().toISOString().slice(0, 10));
      const active: shapes.ActiveObjective = {
        ...context,
        constraints: Limit.array().parse(constraints.all(user, tenant)),
        active_program: context.objective ? (program(user, tenant, context.objective.id) ?? null) : null,
      };
      return c.json(active);
    })
    .get('/objectives/:id', (c) => c.json(get(c.var, Id.parse(c.req.param('id')))))
    .post('/objectives', async (c) => {
      const b = shapes.ObjectiveInput.parse(await json(c.req));
      const goal: Fields = {
        name: b.name,
        kind: b.kind ?? 'dated',
        target_date: b.target_date ?? null,
        event_end_date: b.event_end_date ?? null,
        sport: b.sport ?? null,
        demands_profile:
          b.demands_profile && Object.keys(b.demands_profile).length ? b.demands_profile : profile(b.sport),
        is_primary: b.is_primary ?? false,
        priority: b.priority ?? 0,
        parent_objective_id: b.parent_objective_id ?? null,
      };
      validateDates(goal, 422);
      const { user, tenant } = c.var;
      const saved = transaction(db, () => {
        validateParent(c.var, goal);
        const time = timestamp(now());
        if (goal.is_primary) demote.run(time, user, tenant, null);
        const result = insert.run(user, tenant, ...values(goal), time, time);
        return get(c.var, result.lastInsertRowid);
      });
      return c.json(saved, 201);
    })
    .patch('/objectives/:id', async (c) => {
      const id = Id.parse(c.req.param('id'));
      const b = shapes.ObjectiveUpdate.parse(await json(c.req));
      const { user, tenant } = c.var;
      return c.json(
        transaction(db, () => {
          const old = get(c.var, id);
          const goal = shapes.Objective.parse({
            ...old,
            ...b,
            name: b.name ?? old.name,
            kind: b.kind ?? old.kind,
            priority: b.priority ?? old.priority,
            is_primary: b.is_primary ?? old.is_primary,
          });
          if (b.sport !== undefined && b.demands_profile === undefined) goal.demands_profile = profile(b.sport);
          validateDates(goal, 400);
          if (b.parent_objective_id !== undefined) validateParent(c.var, goal, id);
          if (isDeepStrictEqual(goal, old)) return old;
          const time = timestamp(now());
          if (b.is_primary) demote.run(time, user, tenant, id);
          update.run(...values(goal), time, user, tenant, id);
          return get(c.var, id);
        }),
      );
    })
    .delete('/objectives/:id', (c) => {
      const id = Id.parse(c.req.param('id'));
      transaction(db, () => {
        if (!remove.run(c.var.user, c.var.tenant, id).changes)
          throw new HTTPException(404, { message: 'Objective not found' });
      });
      return c.body(null, 204);
    });
}

function profile(sport: string | null | undefined) {
  return sport?.trim().toLowerCase() === alpine.sport ? alpine : null;
}

// The authored profile from api/services/coach/objective_profiles.py.
const alpine = {
  sport: 'alpine',
  summary:
    'Loaded alpine objective: hours of repeated submaximal effort with a heavy pack, big eccentric/descent load, and steep load carriage. Build a max-strength base, then convert toward strength-endurance, then taper fresh to the summit date.',
  periodization: [
    'base — general strength + work capacity, moderate loads',
    'max strength — heavier loads, lower reps, on the key lower/posterior lifts',
    'muscular-endurance conversion — submaximal loads, higher reps / longer loaded carries (the alpine-specific quality)',
    'taper — shed accumulated fatigue so you arrive fresh on the summit date',
  ],
  bias: 'Bias strength-ENDURANCE over max strength overall (alpinism repeats submaximal efforts for hours), built on a max-strength base block first.',
  exercise_emphasis: [
    'loaded step-ups / high box step-ups (toward real pack weight; scale to heavy carry days)',
    'eccentric / downhill quad durability (step-downs, eccentric-emphasis) — descent under load is the dominant demand and injury vector',
    'posterior chain (RDL, hip thrust, back extension) for load carriage and steep terrain',
    "loaded carries (farmer's, suitcase) — suitcase doubles as trunk anti-lateral-flexion",
    'trunk anti-rotation / anti-lateral-flexion (Pallof, suitcase) for pack carriage and slip control',
    'grip / forearm endurance, pulling, hangs',
    'calf / ankle / foot work (front-pointing on crampons)',
  ],
  de_emphasize: ['bench press and aesthetic hypertrophy that does not transfer to the objective'],
  taper: 'Arrive fresh on the summit date — the final week(s) shed fatigue.',
  search_terms: [
    'step up',
    'step down',
    'bulgarian split squat',
    'goblet squat',
    'romanian deadlift',
    'hip thrust',
    'back extension',
    'farmers walk',
    'suitcase carry',
    'pallof press',
    'calf raise',
    'hanging leg raise',
    'pull up',
    'plank',
    'lunge',
  ],
};
