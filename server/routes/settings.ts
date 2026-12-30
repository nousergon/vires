import { isDeepStrictEqual } from 'node:util';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { Settings, SettingsUpdate } from '../../shared/settings.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, row, timestamp, transaction } from '../db.ts';

export function userSettings({ db, now }: Outside) {
  const read = row(
    db,
    Settings.extend({
      timer_sound: column.flag,
      timer_vibration: column.flag,
      timer_notification: column.flag,
      timer_keep_awake: column.flag,
      preferred_weekdays: column.json.pipe(Settings.shape.preferred_weekdays),
    }),
    `SELECT weight_unit, default_rest_seconds, default_sets, default_reps,
            timer_sound, timer_vibration, timer_notification, timer_keep_awake, preferred_weekdays
       FROM user_settings WHERE user_id = ? AND tenant_id = ?`,
  );
  const create = db.prepare(
    `INSERT INTO user_settings (user_id, tenant_id, weight_unit, default_rest_seconds, default_sets, default_reps, updated_at)
     VALUES (?, ?, 'lb', 90, 3, 8, ?)`,
  );

  function getOrCreate({ user, tenant }: Signed['Variables']) {
    const current = read(user, tenant);
    if (current) return current;
    create.run(user, tenant, timestamp(now()));
    const created = read(user, tenant);
    if (!created) throw new Error('Settings missing after insert');
    return created;
  }

  return { read, getOrCreate };
}

export function settings(outside: Outside) {
  const { db, now } = outside;
  const { read, getOrCreate } = userSettings(outside);
  const update = db.prepare(
    `UPDATE user_settings SET weight_unit = ?, default_rest_seconds = ?, default_sets = ?, default_reps = ?,
            timer_sound = ?, timer_vibration = ?, timer_notification = ?, timer_keep_awake = ?,
            preferred_weekdays = ?, updated_at = ? WHERE user_id = ?`,
  );

  return new Hono<Signed>()
    .get('/settings', (c) => c.json(read(c.var.user, c.var.tenant) ?? transaction(db, () => getOrCreate(c.var))))
    .put('/settings', async (c) => {
      const body = await c.req.json<unknown>().catch(() => {
        throw new HTTPException(422, { message: 'Invalid JSON' });
      });
      const changes = SettingsUpdate.parse(body);
      const saved = transaction(db, () => {
        const current = getOrCreate(c.var);
        const next = Settings.parse({ ...current, ...changes });
        if (!isDeepStrictEqual(current, next)) {
          update.run(
            next.weight_unit,
            next.default_rest_seconds,
            next.default_sets,
            next.default_reps,
            Number(next.timer_sound),
            Number(next.timer_vibration),
            Number(next.timer_notification),
            Number(next.timer_keep_awake),
            JSON.stringify(next.preferred_weekdays),
            timestamp(now()),
            c.var.user,
          );
        }
        return next;
      });
      return c.json(saved);
    });
}
