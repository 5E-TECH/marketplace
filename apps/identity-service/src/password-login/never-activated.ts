import type { DataSource } from 'typeorm';
import type { User } from '../entities/user.entity';

/**
 * BE-140: hisob hali ochilmagan — superadmin ochmagan va egasi raqamini SMS kod bilan tasdiqlamagan (masalan
 * `POST /admin/wholesalers/:id/owner` yaratgan parolsiz foydalanuvchi).
 */
export async function neverActivated(
  db: Pick<DataSource, 'query'>,
  user: Pick<User, 'id' | 'accountOpenedAt'>,
): Promise<boolean> {
  if (user.accountOpenedAt) return false;
  const [row] = (await db.query(
    `SELECT phone_verified_at IS NULL AS unverified FROM identity.users WHERE id = $1`,
    [String(user.id)],
  )) as Array<{ unverified: boolean }>;
  return row?.unverified === true;
}
