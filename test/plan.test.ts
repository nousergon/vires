import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import { materialize } from '../server/core/plan.ts';
import { Plan, PlanContext } from '../shared/plan.ts';

const Answers = PlanContext.omit({ weight_unit: true }).extend({
  cases: z
    .array(
      z.object({
        name: z.string(),
        plan: Plan,
        weight_unit: PlanContext.shape.weight_unit,
        answer: z.unknown(),
      }),
    )
    .min(1),
});

test('dated workouts match the Python plan for every routine and week', () => {
  const { routines, exercises, cases } = Answers.parse(
    JSON.parse(readFileSync(new URL('./answers/plan.json', import.meta.url), 'utf8')),
  );
  for (const { name, plan, weight_unit, answer } of cases) {
    assert.deepEqual(materialize(plan, { routines, exercises, weight_unit }), answer, name);
  }
});
