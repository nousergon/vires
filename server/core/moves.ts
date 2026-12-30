import { z } from 'zod';

export const Calendar = z.object({
  missed: z.array(z.object({ id: z.int(), scheduled_date: z.iso.date(), program_end: z.iso.date().nullable() })),
  taken: z.array(z.iso.date()),
  activities: z.array(
    z.object({
      date: z.iso.date(),
      end_date: z.iso.date().nullable(),
      recurrence: z.enum(['none', 'weekly']),
      intensity: z.enum(['light', 'moderate', 'hard']),
    }),
  ),
});

const DAY_MS = 86_400_000;

// Date.parse reads ISO dates without a time as midnight UTC.
function day(date: string) {
  return Date.parse(date) / DAY_MS;
}

export function planMoves(today: string, calendar: z.infer<typeof Calendar>) {
  const first = day(z.iso.date().parse(today));
  const { missed, taken, activities } = Calendar.parse(calendar);
  const occupied = new Set(taken.map(day));
  const hard = activities
    .filter((a) => a.intensity === 'hard')
    .map((a) => ({
      start: day(a.date),
      end: day(a.end_date ?? a.date),
      weekly: a.recurrence === 'weekly',
    }));

  function blocked(candidate: number) {
    return hard.some(({ start, end, weekly }) => {
      if (candidate < start - 1) return false;
      if (!weekly) return candidate <= end + 1;
      // Each weekly occurrence blocks three days starting the day before it.
      return (candidate - (start - 1)) % 7 < 3;
    });
  }

  function findDay(last: number) {
    let fallback: number | undefined;
    for (let d = first; d <= last; d++) {
      if (occupied.has(d) || blocked(d)) continue;
      if (!occupied.has(d + 1)) return d;
      fallback ??= d;
    }
    return fallback;
  }

  const moves = [];
  const ordered = missed.toSorted((a, b) => day(a.scheduled_date) - day(b.scheduled_date) || a.id - b.id);
  for (const workout of ordered) {
    const last = workout.program_end === null ? first + 13 : day(workout.program_end);
    const landing = findDay(last);
    if (landing === undefined) continue;
    occupied.add(landing);
    moves.push({ id: workout.id, to: new Date(landing * DAY_MS).toISOString().slice(0, 10) });
  }
  return moves;
}
