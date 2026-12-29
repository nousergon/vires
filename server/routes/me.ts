import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { Me } from '../../shared/me.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, row } from '../db.ts';

const UserRow = Me.extend({ is_admin: column.flag });

export function me({ db }: Outside) {
  return new Hono<Signed>().get('/auth/me', (c) => {
    const user = row(db, UserRow, 'SELECT email, display_name, is_admin FROM users WHERE id = ?', c.var.user);
    if (!user) throw new HTTPException(404, { message: 'User not found' });
    return c.json<Me>(user);
  });
}
