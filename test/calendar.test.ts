import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleApp } from './sample.ts';

test('the calendar rejects impossible dates at either end of the range', async () => {
  const ask = sampleApp();
  for (const date of ['2028-02-30', '2029-02-29', '2028-04-31']) {
    assert.equal((await ask(`/app/api/plan/calendar?start=${date}&end=2029-05-01`)).status, 422);
    assert.equal((await ask(`/app/api/plan/calendar?start=2028-02-01&end=${date}`)).status, 422);
  }
  assert.equal((await ask('/app/api/plan/calendar?start=2028-02-29&end=2028-02-29')).status, 200);
});
