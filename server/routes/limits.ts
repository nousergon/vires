import { type Context, Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import * as shapes from '../../shared/limits.ts';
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
const Limit = shapes.Constraint.extend({ ...dates, defer_to_professional: column.flag, is_active: column.flag });
const Episode = shapes.EpisodeFields.extend(dates);
const CheckIn = shapes.AilmentCheckIn.extend({ created_at: Time });

async function json(req: HonoRequest) {
  return req.json<unknown>().catch(() => {
    throw new HTTPException(422, { message: 'Invalid JSON' });
  });
}

export function limits({ db, now }: Outside) {
  function write<T>(c: Context<Signed>, status: 200 | 201, work: () => T) {
    return c.json(transaction(db, work), status);
  }
  const today = () => now().toISOString().slice(0, 10);
  const constraints = db.prepare(
    `SELECT id, kind, label, directives, defer_to_professional, is_active, created_at, updated_at
     FROM training_constraints WHERE user_id = ? AND tenant_id = ? AND (?3 IS NULL OR id = ?3)
     ORDER BY is_active DESC, created_at DESC`,
  );
  const createLimit = db.prepare(
    `INSERT INTO training_constraints (user_id, tenant_id, kind, label, directives, defer_to_professional,
      is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateLimit = db.prepare(
    `UPDATE training_constraints SET kind = ?, label = ?, directives = ?, defer_to_professional = ?,
      is_active = ?, updated_at = ? WHERE user_id = ? AND tenant_id = ? AND id = ?`,
  );
  const deleteLimit = db.prepare('DELETE FROM training_constraints WHERE user_id = ? AND tenant_id = ? AND id = ?');

  const episodes = db.prepare(
    `SELECT id, label, onset_date, notes, status, resolved_at, created_at, updated_at
     FROM ailment_episodes WHERE user_id = ? AND tenant_id = ? AND (?3 IS NULL OR id = ?3)
       AND (?4 = 'all' OR (?4 = 'open' AND status IN ('active', 'improving')) OR status = ?4)
     ORDER BY onset_date DESC, id DESC`,
  );
  const createEpisode = db.prepare(
    `INSERT INTO ailment_episodes (user_id, tenant_id, label, onset_date, notes, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
  );
  const updateEpisode = db.prepare(
    `UPDATE ailment_episodes SET label = ?, notes = ?, status = ?, resolved_at = ?, updated_at = ?
     WHERE user_id = ? AND tenant_id = ? AND id = ?`,
  );
  const deleteEpisode = db.prepare('DELETE FROM ailment_episodes WHERE user_id = ? AND tenant_id = ? AND id = ?');
  const checkIns = db.prepare(
    `SELECT c.id, ailment_id, check_in_date, severity, note, c.created_at FROM ailment_check_ins c
     JOIN ailment_episodes e ON e.id = ailment_id WHERE user_id = ? AND tenant_id = ? AND e.id = ?
     ORDER BY check_in_date DESC`,
  );
  const upsert = row(
    db,
    CheckIn,
    `INSERT INTO ailment_check_ins (ailment_id, check_in_date, severity, note, created_at)
     SELECT id, ?, ?, ?, ? FROM ailment_episodes WHERE user_id = ? AND tenant_id = ? AND id = ?
     ON CONFLICT (ailment_id, check_in_date) DO UPDATE SET severity = excluded.severity, note = excluded.note
     RETURNING id, ailment_id, check_in_date, severity, note, created_at`,
  );
  function saveCheckIn(...values: Parameters<typeof upsert>) {
    const saved = upsert(...values);
    if (!saved) throw new Error('Missing check-in');
    return saved;
  }

  type Owner = Signed['Variables'];
  function constraint({ user, tenant }: Owner, id: number | bigint) {
    const found = constraints.get(user, tenant, id);
    if (!found) throw new HTTPException(404, { message: 'Constraint not found' });
    return Limit.parse(found);
  }

  function withHistory({ user, tenant }: Owner, ep: z.infer<typeof Episode>): shapes.AilmentEpisode {
    const history = CheckIn.array().parse(checkIns.all(user, tenant, ep.id));
    return {
      ...ep,
      check_ins: history,
      latest_severity: history[0]?.severity ?? null,
      latest_check_in_date: history[0]?.check_in_date ?? null,
    };
  }

  function episode(owner: Owner, id: number | bigint) {
    const found = episodes.get(owner.user, owner.tenant, id, 'all');
    if (!found) throw new HTTPException(404, { message: 'Ailment not found' });
    return withHistory(owner, Episode.parse(found));
  }

  function list(owner: Owner, status = 'open') {
    const rows = Episode.array().parse(episodes.all(owner.user, owner.tenant, null, status));
    return rows.map((ep) => withHistory(owner, ep));
  }

  function change({ user, tenant }: Owner, ep: shapes.AilmentEpisode, body: shapes.AilmentUpdate) {
    const label = body.label ?? ep.label;
    const notes = body.notes === undefined ? ep.notes : body.notes;
    const status = body.status ?? ep.status;
    const resolved = !body.status ? ep.resolved_at : status === 'resolved' ? today() : null;
    if (label !== ep.label || notes !== ep.notes || status !== ep.status || resolved !== ep.resolved_at)
      updateEpisode.run(label, notes, status, resolved, timestamp(now()), user, tenant, ep.id);
  }

  return new Hono<Signed>()
    .get('/constraints', (c) => c.json(Limit.array().parse(constraints.all(c.var.user, c.var.tenant, null))))
    .post('/constraints', async (c) => {
      const b = shapes.ConstraintInput.parse(await json(c.req));
      const time = timestamp(now());
      const defer = b.defer_to_professional ?? b.kind === 'injury';
      return write(c, 201, () => {
        const { user, tenant } = c.var;
        const flags = [Number(defer), Number(b.is_active ?? true)];
        const result = createLimit.run(user, tenant, b.kind, b.label, b.directives ?? null, ...flags, time, time);
        return constraint(c.var, result.lastInsertRowid);
      });
    })
    .patch('/constraints/:id', async (c) => {
      const id = Id.parse(c.req.param('id'));
      const b = shapes.ConstraintUpdate.parse(await json(c.req));
      return write(c, 200, () => {
        const old = constraint(c.var, id);
        const kind = b.kind ?? old.kind;
        const label = b.label ?? old.label;
        const directives = b.directives === undefined ? old.directives : b.directives;
        const defer = b.defer_to_professional ?? old.defer_to_professional;
        const active = b.is_active ?? old.is_active;
        const { user, tenant } = c.var;
        const time = timestamp(now());
        const changed = kind !== old.kind || label !== old.label || directives !== old.directives;
        if (changed || defer !== old.defer_to_professional || active !== old.is_active)
          updateLimit.run(kind, label, directives, Number(defer), Number(active), time, user, tenant, id);
        return constraint(c.var, id);
      });
    })
    .delete('/constraints/:id', (c) => {
      if (!deleteLimit.run(c.var.user, c.var.tenant, Id.parse(c.req.param('id'))).changes)
        throw new HTTPException(404, { message: 'Constraint not found' });
      return c.body(null, 204);
    })
    .get('/ailments', (c) => c.json(list(c.var, c.req.query('status'))))
    .get('/ailments/pending-check-ins', (c) => {
      const day = shapes.AilmentEpisode.shape.onset_date.parse(c.req.query('date') ?? today());
      return c.json(
        list(c.var)
          .filter((ep) => !ep.check_ins.some((check) => check.check_in_date === day))
          .map(
            (ep): shapes.PendingAilmentCheckIn => ({
              ailment: { ...ep, check_ins: [] },
              last_severity: ep.latest_severity,
              last_check_in_date: ep.latest_check_in_date,
            }),
          ),
      );
    })
    .post('/ailments', async (c) => {
      const b = shapes.AilmentInput.parse(await json(c.req));
      const day = b.onset_date ?? today();
      const time = timestamp(now());
      const { user, tenant } = c.var;
      return write(c, 201, () => {
        const { lastInsertRowid: id } = createEpisode.run(user, tenant, b.label, day, b.notes ?? null, time, time);
        if (b.initial_severity != null) saveCheckIn(day, b.initial_severity, b.notes ?? null, time, user, tenant, id);
        return episode(c.var, id);
      });
    })
    .patch('/ailments/:id', async (c) => {
      const id = Id.parse(c.req.param('id'));
      const body = shapes.AilmentUpdate.parse(await json(c.req));
      return write(c, 200, () => {
        change(c.var, episode(c.var, id), body);
        return episode(c.var, id);
      });
    })
    .post('/ailments/:id/check-ins', async (c) => {
      const id = Id.parse(c.req.param('id'));
      const { severity, note, check_in_date } = shapes.CheckInInput.parse(await json(c.req));
      const day = check_in_date ?? today();
      return write(c, 201, () => {
        const ep = episode(c.var, id);
        if (ep.status === 'resolved')
          throw new HTTPException(400, { message: 'Cannot check in on a resolved ailment' });
        if (!ep.check_ins.some((check) => check.check_in_date === day)) {
          if (severity <= 2) change(c.var, ep, { status: 'improving' });
          else if (severity >= 6) change(c.var, ep, { status: 'active' });
        }
        return saveCheckIn(day, severity, note ?? null, timestamp(now()), c.var.user, c.var.tenant, id);
      });
    })
    .delete('/ailments/:id', (c) => {
      transaction(db, () => {
        if (!deleteEpisode.run(c.var.user, c.var.tenant, Id.parse(c.req.param('id'))).changes)
          throw new HTTPException(404, { message: 'Ailment not found' });
      });
      return c.body(null, 204);
    });
}
