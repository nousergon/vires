import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import { Calendar, planMoves } from '../server/core/moves.ts';

const Moves = z.object({
  today: z.iso.date(),
  cases: z
    .array(
      Calendar.extend({
        name: z.string(),
        answer: z.array(z.strictObject({ id: z.int(), to: z.iso.date() })),
      }),
    )
    .min(1),
});

test('missed workouts move to the same days as in Python', () => {
  const { today, cases } = Moves.parse(JSON.parse(readFileSync('test/answers/moves.json', 'utf8')));
  for (const calendar of cases) {
    assert.deepStrictEqual(planMoves(today, calendar), calendar.answer, calendar.name);
  }
});
