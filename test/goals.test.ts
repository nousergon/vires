import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { column } from '../server/db.ts';
import { ActiveObjective, Objective } from '../shared/goal.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

test('saving goals diverges from the recorded responses or stored objectives', async () => {
  // The last request needs the calendar. Move this part to BUILT when that route lands.
  const { start, parts } = JSON.parse(readFileSync('test/answers/requests.json', 'utf8'));
  const part = parts.find(({ part }: { part: string }) => part === 'goals: saving');
  assert.ok(part);
  assert.ok(part.requests.length > 1);
  assert.match(part.requests.at(-1).path, /^\/plan\/calendar\?/);
  const db = sampleDatabase();
  let time = Date.parse(start);
  const ask = sampleApp({ db, now: () => new Date(time) });
  for (const { method, path, body, user, status, answer } of part.requests.slice(0, -1)) {
    const got = await ask(`/app/api${path}`, { method, user, ...(body ? { body: JSON.stringify(body) } : {}) });
    time += 60_000;
    assert.equal(got.status, status, `${method} ${path}`);
    if (status === 204) assert.equal(await got.text(), '');
    else if (status !== 422) assert.deepEqual(await got.json(), answer, path);
  }
  const rows = db.prepare('SELECT * FROM objectives ORDER BY id').all();
  assert.deepEqual(
    rows.map((row) => ({ ...row, demands_profile: column.json.nullable().parse(row.demands_profile) })),
    part.saved.objectives,
  );
});

test('a failed insert cannot leave the previous primary goal unpinned', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  db.exec(`UPDATE objectives SET is_primary = 1 WHERE id = 1;
    CREATE TRIGGER reject_goal BEFORE INSERT ON objectives BEGIN SELECT RAISE(ABORT, 'failed'); END;`);
  const path = '/app/api/objectives';
  const before = await (await ask(path)).json();
  const body = JSON.stringify({ name: 'Race', target_date: '2028-06-01', is_primary: true });
  assert.equal((await ask(path, { method: 'POST', body })).status, 500);
  assert.deepEqual(await (await ask(path)).json(), before);
});

test('focus switches to a standing goal only after the last day of a multi-day peak', async () => {
  let day = '2028-06-19';
  const ask = sampleApp({ now: () => new Date(day) });
  const active = async () => ActiveObjective.parse(await (await ask('/app/api/objectives/active')).json());
  assert.equal((await active()).objective?.id, 1);
  day = '2028-06-20';
  const after = await active();
  assert.equal(after.objective?.id, 3);
  assert.deepEqual(after.milestones, []);
});

test('an invalid priority or another user’s parent cannot leave a partial goal edit', async () => {
  const ask = sampleApp();
  const path = '/app/api/objectives/4';
  const before = await (await ask(path)).json();
  for (const [change, status] of [
    [{ priority: 1.5 }, 422],
    [{ parent_objective_id: 5 }, 404],
  ] as const) {
    const body = JSON.stringify({ name: 'Changed', ...change });
    assert.equal((await ask(path, { method: 'PATCH', body })).status, status);
    assert.deepEqual(await (await ask(path)).json(), before);
  }
});

test('editing a goal preserves every key in its custom demands profile', async () => {
  const ask = sampleApp();
  const path = '/app/api/objectives/1';
  const demands_profile = { ['__proto__']: 'custom', terrain: ['rock', 'snow'] };
  for (const change of [{ demands_profile }, { priority: 4 }]) {
    const result = await ask(path, { method: 'PATCH', body: JSON.stringify(change) });
    assert.equal(result.status, 200);
    assert.deepEqual(Objective.parse(await result.json()).demands_profile, demands_profile);
  }
});
