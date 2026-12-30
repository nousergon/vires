// The caller selects this many upcoming occurrences of the same exercise.
export const AUTOREG_LOOKAHEAD = 3;
const DURATION_STEP_SECONDS = 5;

type Planned = {
  target_weight: number | null;
  target_duration_seconds: number | null;
};

type Performance = Planned & {
  is_timed: boolean;
  target_sets: number | null;
  target_reps: number | null;
  sets: {
    completed: boolean;
    reps: number | null;
    weight: number | null;
    duration_seconds: number | null;
  }[];
};

function minimum(values: (number | null)[]) {
  const recorded = values.filter((value) => value !== null);
  return recorded.length ? Math.min(...recorded) : null;
}

function assess(done: Performance) {
  const completed = done.sets.filter((set) => set.completed);
  if (!completed.length) return 'hold';
  const missedSets = completed.length < (done.target_sets ?? completed.length);

  if (done.is_timed) {
    const seconds = minimum(completed.map((set) => set.duration_seconds));
    if (seconds === null || done.target_duration_seconds === null) return 'hold';
    if (missedSets) return 'back_off';
    return seconds >= done.target_duration_seconds ? 'progress' : 'hold';
  }

  const reps = minimum(completed.map((set) => set.reps));
  const weight = minimum(completed.map((set) => set.weight));
  if (reps === null || weight === null || done.target_reps === null || done.target_weight === null) {
    return 'hold';
  }
  if (missedSets) return 'back_off';
  if (weight < done.target_weight - 1e-9) return 'hold';
  if (reps >= done.target_reps) return 'progress';
  return reps <= done.target_reps - 2 ? 'back_off' : 'hold';
}

function roundToPlate(weight: number, step: number) {
  const plates = Math.max(step, weight) / step;
  const lower = Math.floor(plates);
  // Python rounds exact halves to the even plate count.
  if (plates - lower === 0.5 && lower % 2 === 0) return lower * step;
  return Math.round(plates) * step;
}

export function autoregulate(done: Performance, unit: string, planned: Planned[]) {
  const verdict = assess(done);
  const direction = { progress: 1, hold: 0, back_off: -1 }[verdict];
  const step = unit === 'kg' ? 1.25 : 2.5;
  const weight_delta = done.is_timed ? 0 : direction * step;
  const duration_delta_seconds = done.is_timed ? direction * DURATION_STEP_SECONDS : 0;
  const planned_after = planned.map(({ target_weight, target_duration_seconds }) => {
    if (weight_delta && target_weight !== null) {
      target_weight = roundToPlate(target_weight + weight_delta, step);
    } else if (duration_delta_seconds && target_duration_seconds !== null) {
      target_duration_seconds = Math.max(DURATION_STEP_SECONDS, target_duration_seconds + duration_delta_seconds);
    } else {
      return { target_weight, target_duration_seconds, changed: false };
    }
    return { target_weight, target_duration_seconds, changed: true };
  });
  return { verdict, weight_delta, duration_delta_seconds, planned_after };
}
