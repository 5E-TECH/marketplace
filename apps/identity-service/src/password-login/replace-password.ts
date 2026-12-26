import { EntityManager, IsNull } from 'typeorm';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';

export type PasswordFields = Pick<User, 'passwordHash'> &
  Partial<
    Pick<User, 'mustChangePassword' | 'smsOffPasswordAt' | 'accountOpenedAt'>
  >;

/**
 * Yangi parol: eskisi darhol ishlamaydi, `authVersion`+1 (hamma access token 401) va hamma refresh sessiyasi bekor —
 * chaqiruvchi tranzaksiyasida. Qaytaradi: bekor qilingan sessiyalar soni.
 */
export async function replacePassword(
  m: EntityManager,
  userId: string,
  fields: PasswordFields,
): Promise<number> {
  await m
    .getRepository(User)
    .update(
      { id: userId },
      { ...fields, authVersion: () => 'auth_version + 1' },
    );
  const result = await m
    .getRepository(AuthSession)
    .update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
  return result.affected ?? 0;
}
