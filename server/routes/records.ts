import { Hono } from 'hono';
import { ExerciseBrief, PerformedSet } from '../../shared/exercise.ts';
import { ExerciseRecords, RecordMetric, RecordWindow } from '../../shared/workout.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { round } from '../core/round.ts';
import { column, timestamp } from '../db.ts';

const WindowDays = { all: null, year: 365, quarter: 90, month: 30 } satisfies Record<RecordWindow, number | null>;
const Brief = ExerciseBrief.extend({
  primary_muscles: column.json.pipe(ExerciseBrief.shape.primary_muscles),
  is_timed: column.flag,
});
const Performed = PerformedSet.pick({ weight: true, reps: true, duration_seconds: true }).extend({
  date: RecordMetric.shape.date,
});
const History = Brief.extend(Performed.shape).array();
const Records = ExerciseRecords.array();

type MetricSet = Omit<RecordMetric, 'value'>;

function best(current: RecordMetric | null, value: number, set: MetricSet): RecordMetric {
  // Keep the first set when two sets tie.
  return !current || value > current.value ? { ...set, value } : current;
}

export function records({ db, now }: Outside) {
  const performed = db.prepare(`SELECT e.id, e.name, e.primary_muscles, e.equipment, e.is_timed, e.movement_pattern,
      s.weight, s.reps, s.duration_seconds, substr(w.started_at, 1, 10) AS date
    FROM workout_sessions w
    JOIN session_exercises se ON se.session_id = w.id
    JOIN set_entries s ON s.session_exercise_id = se.id
    JOIN exercises e ON e.id = se.exercise_id
    WHERE w.user_id = ? AND w.tenant_id = ?
      AND (e.created_by_user_id IS NULL OR e.created_by_user_id = w.user_id)
      AND (e.tenant_id IS NULL OR e.tenant_id = w.tenant_id)
      AND s.completed_at IS NOT NULL AND s.is_warmup = 0
      AND (? IS NULL OR w.started_at >= ?)
    ORDER BY w.id, se.id, s.id`);

  return new Hono<Signed>().get('/records', (c) => {
    const window = RecordWindow.parse(c.req.queries('window')?.at(-1) ?? 'all');
    const days = WindowDays[window];
    const cutoff = days === null ? null : timestamp(new Date(now().getTime() - days * 86_400_000));
    const byExercise = new Map<number, ExerciseRecords>();
    const sets = History.parse(performed.all(c.var.user, c.var.tenant, cutoff, cutoff));
    for (const { weight, reps, duration_seconds, date, ...exercise } of sets) {
      let record = byExercise.get(exercise.id);
      if (!record) {
        record = {
          exercise,
          is_timed: exercise.is_timed,
          est_1rm: null,
          heaviest: null,
          best_set_volume: null,
          most_reps: null,
          longest_hold: null,
        };
        byExercise.set(exercise.id, record);
      }
      if (record.is_timed) {
        if (duration_seconds) {
          record.longest_hold = best(record.longest_hold, duration_seconds, { weight: null, reps: null, date });
        }
        continue;
      }
      const set = { weight, reps, date };
      if (weight !== null && weight > 0) {
        record.heaviest = best(record.heaviest, weight, set);
        record.best_set_volume = best(record.best_set_volume, weight * (reps || 1), set);
        // Epley is only applied in the strength rep range.
        if (reps !== null && reps >= 1 && reps <= 12) {
          record.est_1rm = best(record.est_1rm, weight * (1 + reps / 30), set);
        }
      }
      if (reps !== null && reps > 0) record.most_reps = best(record.most_reps, reps, set);
    }

    const results = [...byExercise.values()];
    for (const record of results) {
      if (record.est_1rm) record.est_1rm.value = round(record.est_1rm.value, 1);
      if (record.best_set_volume) record.best_set_volume.value = round(record.best_set_volume.value, 2);
    }
    results.sort(
      (a, b) =>
        (b.est_1rm?.value ?? 0) - (a.est_1rm?.value ?? 0) ||
        (b.longest_hold?.value ?? 0) - (a.longest_hold?.value ?? 0) ||
        // UTF-8 byte order matches Python's Unicode code point order.
        Buffer.compare(Buffer.from(a.exercise.name.toLowerCase()), Buffer.from(b.exercise.name.toLowerCase())),
    );
    return c.json(Records.parse(results));
  });
}
