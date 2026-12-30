import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTOREG_LOOKAHEAD, autoregulate } from '../server/core/weights.ts';
import weights from './answers/weights.json' with { type: 'json' };

test('next weights and durations match the Python adjustments', () => {
  assert.equal(AUTOREG_LOOKAHEAD, weights.lookahead);
  assert.ok(weights.cases.length > 0);
  for (const { name, done, weight_unit, answer } of weights.cases) {
    assert.deepEqual(autoregulate(done, weight_unit, weights.planned_before), answer, name);
  }
});
