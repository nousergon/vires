import { z } from 'zod';
import { PlannedWorkout } from '../../shared/calendar.ts';
import { Exercise } from '../../shared/exercise.ts';
import { Objective } from '../../shared/goal.ts';
import { AilmentCheckIn, Constraint, EpisodeFields } from '../../shared/limits.ts';
import { PlanContext } from '../../shared/plan.ts';
import { Settings } from '../../shared/settings.ts';
import { ActivityDetail } from '../../shared/workout.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, row } from '../db.ts';

const Routine = PlanContext.shape.routines.element;
const muscles = {
  primary_muscles: column.json.pipe(Exercise.shape.primary_muscles),
  secondary_muscles: column.json.pipe(Exercise.shape.secondary_muscles),
};
const Item = Routine.shape.exercises.element.extend({ ...muscles, is_timed: column.flag });
const Candidate = PlanContext.shape.exercises.element.extend({
  ...muscles,
  is_timed: column.flag,
  equipment: Exercise.shape.equipment,
  last_weight: z.number().nullable(),
});
const GoalFields = Objective.omit({ created_at: true, updated_at: true, priority: true });
const Goal = GoalFields.extend({
  is_primary: column.flag,
  demands_profile: column.json.nullable().pipe(Objective.shape.demands_profile),
});
const Peak = GoalFields.omit({ is_primary: true, parent_objective_id: true });
const Limit = Constraint.pick({ kind: true, label: true, directives: true })
  .extend({
    defer_to_professional: column.flag,
    is_active: z.literal(1),
  })
  .transform(({ is_active: _, ...limit }) => limit);
const CheckIn = AilmentCheckIn.pick({ check_in_date: true, severity: true, note: true });
const Episode = EpisodeFields.pick({ label: true, onset_date: true, status: true, notes: true }).extend({
  history: column.json.pipe(CheckIn.array()),
});
const Load = ActivityDetail.pick({ regions: true, intensity: true }).extend({
  name: z.string(),
  session_date: z.iso.date(),
  duration_min: z.int().nullable(),
});
const Recent = Load.extend(ActivityDetail.pick({ pack_weight_kg: true, metabolic_cost_kj: true }).shape);
const Event = Load.extend({
  ...ActivityDetail.pick({
    template_key: true,
    sport: true,
    event_end_date: true,
    recurrence: true,
    objective_id: true,
  }).shape,
  notes: z.string().nullable(),
});

function focus(goals: z.infer<typeof Goal>[], today: string) {
  // The query orders dated goals and milestones by date, priority, then id.
  const top = goals.filter((g) => g.parent_objective_id === null);
  const dated = top.filter((g) => g.kind === 'dated' && g.target_date !== null);
  const goal =
    top.find((g) => g.is_primary) ??
    dated.find((g) => (g.event_end_date ?? g.target_date ?? '') >= today) ??
    top.find((g) => g.kind === 'open_ended');
  const milestones = goals.filter((g) => g.parent_objective_id === goal?.id);
  return {
    objective: goal ? { ...Peak.parse(goal), milestones: Peak.array().parse(milestones) } : null,
    timeline: Peak.array().parse(dated),
  };
}

const day = 86400000;
function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);
}

function events(rows: z.infer<typeof Event>[], today: string, timeline: z.infer<typeof Peak>[]) {
  let end = shift(today, 16 * 7);
  for (const goal of timeline) {
    const last = goal.event_end_date ?? goal.target_date;
    if (last && last > end) end = last;
  }
  const cap = shift(today, 52 * 7);
  if (end > cap) end = cap;

  const occurrences = [];
  for (const { session_date, event_end_date, regions, intensity, duration_min, ...event } of rows) {
    if (session_date > end) break;
    const load = { regions, intensity, duration_min };
    if (event.recurrence === 'none') {
      if ((event_end_date ?? session_date) >= today)
        occurrences.push({ ...event, load, occurrence_date: session_date, occurrence_end_date: event_end_date });
    } else {
      const skip = Math.max(0, Math.ceil((Date.parse(today) - Date.parse(session_date)) / (7 * day)));
      for (let i = 0; i < 26; i++) {
        const date = shift(session_date, (skip + i) * 7);
        if (date > end) break;
        occurrences.push({ ...event, load, occurrence_date: date, occurrence_end_date: null });
      }
    }
  }
  return occurrences.sort((a, b) => a.occurrence_date.localeCompare(b.occurrence_date)).slice(0, 40);
}

// Both the label and a catalog muscle must match (api/services/coach/ailment_gate.py).
const lowerBody = /knee|leg|quad|hamstring|calf|calves|ankle|shin|hip|glute|thigh|acl|mcl|meniscus|patell/i;
const legMuscles = new Set(['quadriceps', 'hamstrings', 'glutes', 'calves', 'adductors', 'abductors']);

export function ailmentGate(ailments: { label: string; latest_severity: number | null }[]) {
  const flags = ailments.filter((a) => lowerBody.test(a.label) && a.latest_severity !== null && a.latest_severity >= 5);
  const blocked = flags.filter((a) => a.latest_severity !== null && a.latest_severity >= 8);
  function check({ primary_muscles, secondary_muscles }: Pick<Exercise, 'primary_muscles' | 'secondary_muscles'>) {
    if (!flags.length || ![...primary_muscles, ...secondary_muscles].some((m) => legMuscles.has(m))) return null;
    return blocked.length ? 'block' : 'warn';
  }
  return { flags, blocked, check };
}

/** Prepare once. The result of each read also serves as the plan materializer's PlanContext. */
export function coachContext({ db, now }: Outside) {
  const settings = row(
    db,
    Settings.pick({ weight_unit: true }).extend({
      preferred_weekdays: column.json.pipe(Settings.shape.preferred_weekdays),
    }),
    // First use has the settings route's defaults, without writing from a context read.
    `SELECT CASE WHEN s.user_id IS NULL THEN 'lb' ELSE s.weight_unit END AS weight_unit,
       CASE WHEN s.user_id IS NULL THEN '[]' ELSE s.preferred_weekdays END AS preferred_weekdays
     FROM users u LEFT JOIN user_settings s ON s.user_id = u.id
     WHERE u.id = ? AND u.tenant_id = ? AND (s.user_id IS NULL OR s.tenant_id = u.tenant_id)`,
  );
  const routines = db.prepare(
    'SELECT id AS template_id, name FROM workout_templates WHERE user_id = ? AND tenant_id = ? ORDER BY id',
  );
  const visible =
    '(e.created_by_user_id IS NULL OR e.created_by_user_id = ?1) AND (e.tenant_id IS NULL OR e.tenant_id = ?2)';
  const nearby = db.prepare(`SELECT scheduled_date, name FROM planned_workouts
    WHERE user_id = ? AND tenant_id = ? AND status = 'planned' AND scheduled_date BETWEEN ? AND ?
    ORDER BY scheduled_date, id`);
  const exercise = `e.id AS exercise_id, e.name, e.is_timed, e.primary_muscles, e.secondary_muscles,
       (SELECT s.weight FROM set_entries s JOIN session_exercises x ON x.id = s.session_exercise_id
        JOIN workout_sessions w ON w.id = x.session_id
        WHERE w.user_id = ?1 AND w.tenant_id = ?2 AND x.exercise_id = e.id
          AND s.is_warmup = 0 AND s.weight IS NOT NULL
        ORDER BY w.started_at DESC, s.id LIMIT 1) AS last_weight`;
  const items = db.prepare(
    `SELECT ${exercise}, t.target_sets, t.target_reps, t.target_weight, t.target_duration_seconds, t.rest_seconds
     FROM template_exercises t JOIN workout_templates r ON r.id = t.template_id
     LEFT JOIN exercises e ON e.id = t.exercise_id AND ${visible}
     WHERE r.user_id = ?1 AND r.tenant_id = ?2 AND r.id = ?3 ORDER BY t.order_index`,
  );
  const goals = db.prepare(
    `SELECT id, name, kind, target_date, event_end_date, sport, demands_profile, is_primary, parent_objective_id
     FROM objectives WHERE user_id = ? AND tenant_id = ?
     ORDER BY CASE WHEN kind = 'dated' THEN target_date END NULLS LAST, priority DESC,
       CASE WHEN kind = 'open_ended' THEN -id ELSE id END`,
  );
  const limits = db.prepare(
    `SELECT kind, label, directives, defer_to_professional, is_active FROM training_constraints
     WHERE user_id = ? AND tenant_id = ? AND is_active != 0 ORDER BY created_at`,
  );
  const episodes = db.prepare(
    `SELECT label, onset_date, status, notes,
       (SELECT json_group_array(json_object('check_in_date', check_in_date, 'severity', severity, 'note', note)
          ORDER BY check_in_date, id) FROM ailment_check_ins WHERE ailment_id = e.id) AS history
     FROM ailment_episodes e WHERE user_id = ? AND tenant_id = ? AND status != 'resolved'
     ORDER BY onset_date DESC, id DESC`,
  );
  const load = `coalesce(nullif(w.name, ''), 'Activity') AS name, substr(w.started_at, 1, 10) AS session_date,
    a.regions, a.intensity, nullif(a.duration_s, 0) / 60 AS duration_min`;
  // Keep incomplete sessions in the result so validation catches missing activity details.
  const activities = `FROM workout_sessions w LEFT JOIN activity_details a ON a.session_id = w.id
    WHERE w.user_id = ? AND w.tenant_id = ? AND w.session_type = 'activity'`;
  const recent = db.prepare(
    `SELECT ${load}, a.pack_weight_kg, a.metabolic_cost_kj ${activities}
     AND w.ended_at IS NOT NULL AND w.started_at >= ? ORDER BY w.started_at DESC LIMIT 20`,
  );
  const upcoming = db.prepare(
    `SELECT ${load}, a.template_key, a.sport, a.event_end_date, a.recurrence, a.objective_id, w.notes
     ${activities} AND w.ended_at IS NULL ORDER BY w.started_at`,
  );
  const search = db.prepare(
    `SELECT ${exercise}, e.equipment FROM exercises_fts JOIN exercises e ON e.id = exercises_fts.rowid
     WHERE ${visible} AND e.canonical_exercise_id IS NULL AND exercises_fts MATCH ?3
     ORDER BY (e.canonical_name = ?4) DESC, bm25(exercises_fts), e.id LIMIT 4`,
  );

  function candidates(
    owner: Signed['Variables'],
    profile: Objective['demands_profile'],
    check: ReturnType<typeof ailmentGate>['check'],
  ) {
    const terms = z.array(z.string()).parse(profile?.search_terms ?? []);
    const found = new Map<number, Omit<z.infer<typeof Candidate>, 'secondary_muscles'> & { gate: 'warn' | null }>();
    for (const term of terms) {
      // SQLite FTS5 prefix search, with the same literal tokens as api/services/search.py.
      const name = term.toLowerCase().trim().replace(/\s+/g, ' ');
      const query = name
        .match(/[a-z0-9]+/g)
        ?.map((token) => `"${token}"*`)
        .join(' OR ');
      if (!query) continue;
      for (const choice of search.all(owner.user, owner.tenant, query, name)) {
        const hit = Candidate.parse(choice);
        const status = check(hit);
        if (status === 'block') continue;
        const { secondary_muscles: _, ...candidate } = hit;
        found.set(hit.exercise_id, { ...candidate, gate: status });
        if (found.size === 60) return [...found.values()];
      }
    }
    return [...found.values()];
  }

  return (owner: Signed['Variables'], date?: string) => {
    const { user, tenant } = owner;
    const today = now().toISOString().slice(0, 10);
    const preferences = settings(user, tenant);
    if (!preferences) throw new Error('Missing coach settings');
    const objectives = Goal.array().parse(goals.all(user, tenant));
    const { objective, timeline } = focus(objectives, today);
    const planned = Event.array().parse(upcoming.all(user, tenant));
    for (const event of planned) {
      if (event.objective_id !== null && !objectives.some((g) => g.id === event.objective_id))
        throw new Error('Unknown activity objective');
    }
    const since = shift(today, -14);
    const ailments = Episode.array()
      .parse(episodes.all(user, tenant))
      .map(({ history, ...episode }) => {
        const latest = history.at(-1);
        return {
          ...episode,
          latest_severity: latest?.severity ?? null,
          latest_check_in_date: latest?.check_in_date ?? null,
          check_ins: history.filter((c) => c.check_in_date >= since),
        };
      });
    const { check } = ailmentGate(ailments);
    const templates = Routine.omit({ exercises: true }).array().parse(routines.all(user, tenant));
    return {
      ...preferences,
      planned_workouts: date
        ? PlannedWorkout.pick({ scheduled_date: true, name: true })
            .array()
            .parse(nearby.all(user, tenant, shift(date, -3), shift(date, 3)))
        : undefined,
      routines: templates.map((routine) => ({
        ...routine,
        exercises: Item.array()
          .parse(items.all(user, tenant, routine.template_id))
          .map((item) => {
            const { primary_muscles: _, secondary_muscles: __, ...fields } = item;
            return { ...fields, gate: check(item) };
          }),
      })),
      exercises: candidates(owner, objective?.demands_profile ?? null, check),
      objective,
      timeline,
      constraints: Limit.array().parse(limits.all(user, tenant)),
      ailments,
      events: events(planned, today, timeline),
      recent_activities: Recent.array().parse(recent.all(user, tenant, shift(today, -7))),
    };
  };
}
