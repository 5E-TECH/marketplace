import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ActivityLog,
  REMOTE_GATED_ROLES,
  RemoteAccessState,
  Role,
} from '@app/common';
import { DataSource, IsNull } from 'typeorm';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';

const ADMIN_ROLES: readonly Role[] = [Role.ADMIN, Role.SUPERADMIN];

/**
 * BE-78 (DZ-11): operatorga masofadan (telefon, planshet) ishlash ruxsati. Sukut — o‘chiq (qabul 4).
 *
 * - Yoqish/o‘chirish — faol admin yoki superadmin; har o‘zgarish `activity_log` da (`user.remote-access.update`,
 *   qabul 3). Bir xil qiymat — yozuvsiz.
 * - O‘chirilsa `auth_version` oshadi va refresh sessiyalar bekor qilinadi: ochiq telefon sessiyasining keyingi so‘rovi
 *   401 (qabul 2, TC3, TC6). Kompyuterdagi sessiya ham tugaydi — operator qayta kiradi [taklif]. Bronlarni navbatga
 *   qaytarish — lead-service (`lead.queue.release-operator`), gateway chaqiradi.
 */
@Injectable()
export class RemoteAccessService {
  constructor(private readonly dataSource: DataSource) {}

  async get(userId: string): Promise<RemoteAccessState> {
    const user = await this.dataSource.getRepository(User).findOne({
      where: { id: String(userId), isDeleted: false },
      select: { id: true, role: true, remoteAllowed: true },
    });
    if (!user) throw new NotFoundException('Foydalanuvchi topilmadi');
    this.assertGated(user);
    return { operatorId: String(user.id), allowed: user.remoteAllowed };
  }

  async set(
    actorId: string,
    userId: string,
    allowed: unknown,
    ip?: string | null,
  ): Promise<RemoteAccessState> {
    if (typeof allowed !== 'boolean')
      throw new BadRequestException('allowed true yoki false bo‘lishi kerak');
    return this.dataSource.transaction(async (manager) => {
      const users = manager.getRepository(User);
      const actor = await users.findOne({
        where: {
          id: String(actorId),
          isActive: true,
          isBlocked: false,
          isDeleted: false,
        },
      });
      if (!actor || !ADMIN_ROLES.includes(actor.role))
        throw new ForbiddenException('Faqat ADMIN yoki SUPERADMIN uchun');
      const user = await users.findOne({
        where: { id: String(userId), isDeleted: false },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw new NotFoundException('Foydalanuvchi topilmadi');
      this.assertGated(user);
      const state = { operatorId: String(user.id), allowed };
      if (user.remoteAllowed === allowed) return { ...state, changed: false };

      await users.update(
        { id: user.id },
        allowed
          ? { remoteAllowed: true }
          : {
              remoteAllowed: false,
              authVersion: (user.authVersion ?? 1) + 1,
            },
      );
      if (!allowed)
        await manager
          .getRepository(AuthSession)
          .update(
            { userId: user.id, revokedAt: IsNull() },
            { revokedAt: new Date() },
          );
      const logs = manager.getRepository(ActivityLog);
      await logs.save(
        logs.create({
          actorId: String(actorId),
          action: 'user.remote-access.update',
          entityType: 'User',
          entityId: String(user.id),
          meta: {
            from: user.remoteAllowed,
            to: allowed,
            sessionsEnded: !allowed,
            ip: ip ?? null,
          },
        }),
      );
      return { ...state, changed: true };
    });
  }

  private assertGated(user: Pick<User, 'role'>): void {
    if (!REMOTE_GATED_ROLES.includes(user.role))
      throw new BadRequestException(
        'Masofadan ishlash ruxsati faqat operatorga beriladi',
      );
  }
}
