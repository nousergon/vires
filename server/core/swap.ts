import { type Exercise, ExerciseBrief, type ExerciseCreate, type ExerciseSuggestion } from '../../shared/exercise.ts';

// First match wins, in the order used by the Python catalog.
const patterns: [string, RegExp][] = [
  ['olympic', /\bclean\b|\bsnatch\b|\bjerk\b|clean and press|hang clean/],
  ['squat', /\bsquats?\b|leg press|\bpistol\b|\bthruster/],
  [
    'hinge',
    /deadlift|\brdl\b|good morning|hip thrust|glute bridge|hip bridge|kettlebell swing|back extension|rack pull|pull through|glute ham raise|reverse hyperextension|hyperextension|hip extension|hip lift|high pull/,
  ],
  ['lunge', /lunge|split squat|step-up|step up|bulgarian/],
  ['carry', /\bcarry\b|farmer|suitcase|\bdrag\b|\bsled\b|\byoke\b|wheelbarrow|\bkeg\b|\bstone|circus bell|conan/],
  [
    'vertical_push',
    /overhead press|military press|push press|shoulder press|handstand push|landmine press|\bohp\b|arnold|bradford|rocky press/,
  ],
  [
    'horizontal_push',
    /bench press|push[- ]?ups?|chest press|\bdips?\b|floor press|chain press|board press|close-grip.*press|cuban press|cross over/,
  ],
  ['vertical_pull', /pull[- ]?ups?|pulldown|chin[- ]?ups?|\bchins?\b|muscle[- ]?up|rope climb/],
  ['horizontal_pull', /\brows?\b|face pull/],
  ['rotation', /twist|wood ?chop|pallof|judo flip/],
  ['static_hold', /\bplank\b|\bhold\b|\bisometric\b|\bwall sit\b/],
  [
    'core',
    /crunch|sit[- ]?ups?|leg raise|\bv-?ups?\b|mountain climber|hollow|rollout|hip raise|butt-up|ab roller|cocoon|bottoms up|flutter kick/,
  ],
  [
    'isolation',
    /\bflys?\b|\bflyes?\b|pullover|internal rotation|external rotation|battling rope|\bcurls?\b|kickback|hip flexion|\braises?\b/,
  ],
];

export function movementPattern(body: ExerciseCreate) {
  const { category, mechanic } = body;
  if (category === 'cardio') return 'cardio';
  if (category === 'stretching') return 'mobility';
  if (category === 'plyometrics') return 'plyometric';
  const name = body.name.toLowerCase();
  for (const [label, pattern] of patterns) if (pattern.test(name)) return label;
  if (category === 'olympic weightlifting') return 'olympic';
  const primary = body.primary_muscles.map((m) => m.toLowerCase());
  if (name.includes('press')) {
    if (primary.includes('shoulders') && !primary.includes('chest')) return 'vertical_push';
    if (primary.includes('chest') || primary.includes('triceps')) return 'horizontal_push';
  }
  if (primary.includes('abdominals')) return 'core';
  if (mechanic === 'isolation') return 'isolation';
  if (category === 'strongman') return 'carry';
  return 'other';
}

type Target = Pick<Exercise, 'primary_muscles' | 'secondary_muscles' | 'movement_pattern' | 'equipment'>;

function muscles(ex: Target) {
  return new Set([...ex.primary_muscles, ...ex.secondary_muscles].map((m) => m.toLowerCase()));
}

// The only exact binary ties in [0, 1] where rounding to even differs from toFixed.
function rounded(overlap: number) {
  if (overlap === 0.125 || overlap === 0.625) return overlap - 0.005;
  return Number(overlap.toFixed(2));
}

export function evaluateSwap(source: Target, other: Target, targets = muscles(source)) {
  const same = source.movement_pattern !== null && source.movement_pattern === other.movement_pattern;
  const musclesOther = muscles(other);
  const total = targets.union(musclesOther).size;
  const overlap = total ? targets.intersection(musclesOther).size / total : 1;

  const equivalent = same && overlap >= 0.34;
  const verdict = equivalent ? 'equivalent' : same || overlap >= 0.5 ? 'comparable' : 'different_stimulus';
  const lead = equivalent
    ? 'Solid equivalent'
    : verdict === 'comparable'
      ? 'Reasonable alternative, with a shift in stimulus'
      : 'Different training stimulus';
  const notes = [
    same
      ? `both are ${source.movement_pattern} pattern`
      : `movement pattern changes (${source.movement_pattern || 'unclassified'} -> ${other.movement_pattern || 'unclassified'})`,
    overlap >= 0.5
      ? 'substantial target-muscle overlap'
      : overlap
        ? 'partial target-muscle overlap'
        : 'no shared target muscles',
  ];
  const changed = (source.equipment || null) !== (other.equipment || null);
  if (changed)
    notes.push(`equipment changes (${source.equipment || 'bodyweight'} -> ${other.equipment || 'bodyweight'})`);
  return {
    verdict,
    same_pattern: same,
    muscle_overlap: rounded(overlap),
    equipment_changed: changed,
    rationale: `${lead} — ${notes.join('; ')}.`,
  } as const;
}

export function substitutes(source: Exercise, candidates: Exercise[], limit: number) {
  const targets = muscles(source);
  const suggestions: ExerciseSuggestion[] = [];
  for (const other of candidates) {
    if (other.id === source.id) continue;
    const { verdict, ...result } = evaluateSwap(source, other, targets);
    if (verdict !== 'different_stimulus')
      suggestions.push({ exercise: ExerciseBrief.parse(other), verdict, ...result });
  }
  suggestions.sort((a, b) => {
    const left = a.exercise.name.toLowerCase();
    const right = b.exercise.name.toLowerCase();
    return (
      Number(b.verdict === 'equivalent') - Number(a.verdict === 'equivalent') ||
      b.muscle_overlap - a.muscle_overlap ||
      Number(b.same_pattern) - Number(a.same_pattern) ||
      Number(a.equipment_changed) - Number(b.equipment_changed) ||
      (left < right ? -1 : left > right ? 1 : 0)
    );
  });
  return suggestions.slice(0, limit);
}

function difference(before: number[], after: number[]) {
  const counts = new Map<number, number>();
  for (const id of before) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of after) counts.set(id, (counts.get(id) ?? 0) - 1);
  return Array.from(counts).flatMap(([id, count]) => Array<number>(Math.max(0, count)).fill(id));
}

// Pair removals with additions in first-seen order, counting repeats and ignoring moves.
export function detectSwaps(before: number[], after: number[]) {
  const added = difference(after, before);
  const pairs: [number, number][] = [];
  for (const old of difference(before, after)) {
    const replacement = added[pairs.length];
    if (replacement === undefined) break;
    pairs.push([old, replacement]);
  }
  return pairs;
}
