import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { Me } from '../../shared/me.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, row } from '../db.ts';

export function me({ db }: Outside) {
  const byId = row(
    db,
    Me.extend({ is_admin: column.flag }),
    'SELECT email, display_name, is_admin FROM users WHERE id = ?',
  );
  return new Hono<Signed>().get('/auth/me', (c) => {
    const user = byId(c.var.user);
    if (!user) throw new HTTPException(404, { message: 'User not found' });
    return c.json<Me>(user);
  });
}
