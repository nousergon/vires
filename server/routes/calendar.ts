import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { CalendarEntry as Entry } from '../../shared/calendar.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { timestamp } from '../db.ts';

export function calendar({ db, now }: Outside) {
  const Day = Entry.shape.date
    .refine((date) => !date.startsWith('0000-'), 'Invalid year')
    .pipe(
      // Date can roll an impossible day into the next month.
      z.string().refine((date) => new Date(date).toJSON()?.slice(0, 10) === date, 'Invalid ISO date'),
    );
  const range = z.object({ start: Day, end: Day });
  // A local day can include starts from either neighboring UTC day.
  const window = "BETWEEN date(?, '-1 day') AND coalesce(date(?, '+1 day'), '9999-12-31')";
  const sessions = db.prepare(
    `SELECT 'session' AS kind, started_at, id, name, template_id, session_type, recurrence_source_id,
       CASE WHEN ended_at IS NOT NULL THEN 'completed' WHEN started_at > ? THEN 'upcoming' ELSE 'in_progress' END AS status,
       (SELECT count(*) FROM session_exercises WHERE session_id = s.id) AS exercise_count
     FROM workout_sessions s WHERE user_id = ? AND tenant_id = ? AND substr(started_at, 1, 10) ${window}
     ORDER BY started_at`,
  );
  const planned = db.prepare(
    `SELECT 'planned' AS kind, p.scheduled_date AS date,
       p.id, p.name, p.status, p.program_id, p.template_id, p.objective_id, o.name AS objective_name,
       p.session_id, p.rescheduled_from, (SELECT count(*) FROM planned_exercises WHERE planned_workout_id = p.id) AS exercise_count
     FROM planned_workouts p
     LEFT JOIN workout_sessions s ON s.id = p.session_id AND s.user_id = p.user_id AND s.tenant_id = p.tenant_id
     LEFT JOIN objectives o ON o.id = p.objective_id AND o.user_id = p.user_id AND o.tenant_id = p.tenant_id
     WHERE p.user_id = ? AND p.tenant_id = ? AND coalesce(substr(s.started_at, 1, 10), p.scheduled_date) ${window}
     ORDER BY p.scheduled_date`,
  );
  const weekly = db.prepare(
    `SELECT s.id, s.name, substr(s.started_at, 1, 10) AS first FROM workout_sessions s
     JOIN activity_details a ON a.session_id = s.id WHERE s.user_id = ? AND s.tenant_id = ?
       AND s.session_type = 'activity' AND a.recurrence = 'weekly'`,
  );
  const objectives = db.prepare(
    `SELECT o.id, o.name, o.target_date, o.event_end_date, min(p.scheduled_date) AS first
     FROM objectives o LEFT JOIN planned_workouts p
       ON p.objective_id = o.id AND p.user_id = o.user_id AND p.tenant_id = o.tenant_id
     WHERE o.user_id = ? AND o.tenant_id = ? AND o.kind = 'dated' AND o.target_date IS NOT NULL
     GROUP BY o.id ORDER BY o.target_date`,
  );
  const ailments = db.prepare(
    `SELECT id, label AS name, status, onset_date, resolved_at FROM ailment_episodes
     WHERE user_id = ? AND tenant_id = ? AND onset_date <= ? AND (resolved_at IS NULL OR resolved_at >= ?)`,
  );
  const Session = Entry.omit({ date: true }).extend({
    started_at: z
      .string()
      .transform((time) => `${time.replace(' ', 'T')}Z`)
      .pipe(z.iso.datetime()),
    recurrence_source_id: z.int().nullable(),
  });
  const Series = Entry.pick({ id: true, name: true }).extend({ first: Day });
  const Objective = Series.extend({ target_date: Day, event_end_date: Day.nullable(), first: Day.nullable() });
  const Ailment = Entry.pick({ id: true, name: true, status: true }).extend({
    onset_date: Day,
    resolved_at: Day.nullable(),
  });

  return new Hono<Signed>().get('/plan/calendar', (c) => {
    const { user, tenant, dayOf } = c.var;
    const { start, end } = range.parse({
      start: c.req.queries('start')?.at(-1),
      end: c.req.queries('end')?.at(-1),
    });
    if (end < start) throw new HTTPException(400, { message: 'end must be on or after start' });
    const at = now();
    const series = Series.array().parse(weekly.all(user, tenant));
    const sources = new Set(series.map((s) => s.id));
    const inRange = ({ date }: { date: string }) => start <= date && date <= end;
    const actual = Session.array()
      .parse(sessions.all(timestamp(at), user, tenant, start, end))
      .map(({ started_at, ...session }) => {
        // Opening a weekly occurrence looks it up by its UTC day.
        const recurring = session.recurrence_source_id !== null || sources.has(session.id);
        const date = recurring ? started_at.slice(0, 10) : dayOf(new Date(started_at));
        return { ...session, date };
      });
    const plans = Entry.array().parse(planned.all(user, tenant, start, end));
    const byId = new Map(actual.map((s) => [s.id, s]));
    const fulfilled = new Set(plans.map((p) => p.session_id));
    const entries = actual
      .filter(inRange)
      .filter((s) => !fulfilled.has(s.id))
      .map((s) => Entry.parse(s));
    function days(first: string, last: string, step = 1) {
      const day = 86400000;
      const from = Date.parse(first);
      const skip = Math.max(0, Math.ceil((Date.parse(start) - from) / (day * step)));
      const until = Date.parse(last < end ? last : end);
      const dates = [];
      for (let t = from + skip * day * step; t <= until; t += step * day)
        dates.push(new Date(t).toISOString().slice(0, 10));
      return dates;
    }
    for (const { id, name, first } of series) {
      const logged = new Set(actual.filter((s) => s.recurrence_source_id === id).map((s) => s.date));
      for (const date of days(first, end, 7))
        if (date !== first && !logged.has(date))
          entries.push(
            Entry.parse({
              kind: 'session',
              date,
              id,
              name,
              status: 'upcoming',
              session_type: 'activity',
              exercise_count: 0,
              virtual: true,
            }),
          );
    }
    for (const plan of plans) {
      const session = plan.session_id !== null && byId.get(plan.session_id);
      if (session) {
        plan.date = session.date;
        plan.status = session.status;
      }
      if (inRange(plan)) entries.push(plan);
    }
    for (const { id, name, target_date: target, event_end_date, first } of Objective.array().parse(
      objectives.all(user, tenant),
    )) {
      const fields = { id, name, objective_id: id, objective_name: name, exercise_count: 0 };
      for (const date of days(target, event_end_date ?? target))
        entries.push(Entry.parse({ ...fields, kind: 'objective', date, status: date === target ? 'peak' : 'event' }));
      if (first && first < target)
        for (const date of days(first, target))
          entries.push(Entry.parse({ ...fields, kind: 'objective_block', date, status: 'block' }));
    }
    for (const { onset_date, resolved_at, ...fields } of Ailment.array().parse(
      ailments.all(user, tenant, end, start),
    )) {
      for (const date of days(onset_date, resolved_at ?? dayOf(at)))
        entries.push(Entry.parse({ ...fields, kind: 'ailment', date, exercise_count: 0 }));
    }
    return c.json(entries.sort((a, b) => a.date.localeCompare(b.date)));
  });
}
