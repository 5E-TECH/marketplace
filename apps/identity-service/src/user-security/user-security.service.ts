import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import {
  ActivityLog,
  ADMIN_USER_LOGINS_MAX,
  AdminPasswordResetResultDto,
  AdminUserLoginDto,
  AdminUserSessionDto,
  PasswordDelivery,
  Role,
} from '@app/common';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { neverActivated } from '../password-login/never-activated';
import { clearPasswordAttempts } from '../password-login/password-attempts';
import { replacePassword } from '../password-login/replace-password';
import { signsInBySms, smsLoginEnabled } from '../password-login/sms-login';
import {
  hashPassword,
  temporaryPassword,
} from '../password-login/temporary-password';
import { describeAgent } from './client-info';
import { recentLoginAttempts } from './login-attempts';

const USER_ID = /^[1-9]\d{0,18}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Kartadagi «Faol sessiyalar» ro‘yxatining yuqori chegarasi (yangisi tepada). */
const SESSIONS_MAX = 50;
/** Admin va superadmin hisobini faqat superadmin boshqaradi (blok qoidasi bilan bir xil). */
const PROTECTED_ROLES: ReadonlySet<Role> = new Set([
  Role.ADMIN,
  Role.SUPERADMIN,
]);

export interface SessionViewer {
  id: string;
  /** Adminning o‘z access tokenidagi sessiya ID si (`current` uchun). */
  sid?: string | null;
}

interface SessionRow {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  userAgent: string | null;
  ip: string | null;
}

type Actor = Pick<User, 'id' | 'role'>;

/**
 * BE-25 (FE-15 §6, §7): xodim kartasidagi xavfsizlik amallari — faol sessiyalar, bittasini yoki hammasini tugatish,
 * kirishlar tarixi va admin parolni tiklashi. Gateway faqat ADMIN va SUPERADMIN ni o‘tkazadi; bu yerda ham amalni
 * bajaruvchi faol admin ekani tekshiriladi (rol tokeni eskirgan bo‘lsa ham).
 *
 * Qoidalar [taklif, FE `staffPermissions` bilan bir xil]:
 * - ko‘rish (sessiyalar, kirishlar) — istalgan foydalanuvchi, o‘zi ham («shu qurilma» belgisi bilan);
 * - tugatish va parolni tiklash — o‘ziga 403 («Mening profilim»da), admin va superadminga faqat superadmin (403);
 * - topilmagan yoki o‘chirilgan foydalanuvchi — 404.
 * Har amal `activity_log` ga shu tranzaksiyada yoziladi: `user.session.revoke`, `user.password.reset`.
 */
@Injectable()
export class UserSecurityService {
  constructor(
    private readonly dataSource: DataSource,
    // BE-140: `SMS_LOGIN`; berilmasa — yoqiq
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** Faol sessiyalar: har qurilma (refresh oilasi) bitta qator, oxirgi faolligi bo‘yicha yangisi tepada. */
  async sessions(
    viewer: SessionViewer,
    userId: string,
  ): Promise<AdminUserSessionDto[]> {
    await this.assertManager(this.dataSource.manager, viewer.id);
    const user = await this.target(this.dataSource.manager, userId);
    const rows = (await this.dataSource.query(
      `SELECT DISTINCT ON (COALESCE(s.family_id, s.id))
              COALESCE(s.family_id, s.id)::text AS id,
              COALESCE(s.started_at, s.created_at) AS "createdAt",
              s.created_at AS "lastSeenAt",
              s.user_agent AS "userAgent",
              s.ip
         FROM identity.auth_session s
        WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.ended_at IS NULL
          AND s.expires_at > now()
        ORDER BY COALESCE(s.family_id, s.id), s.created_at DESC`,
      [user.id],
    )) as SessionRow[];
    const own = String(viewer.id) === String(user.id);
    return rows
      .sort(
        (a, b) =>
          new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime(),
      )
      .slice(0, SESSIONS_MAX)
      .map((row) => ({
        id: row.id,
        ...describeAgent(row.userAgent),
        ip: row.ip ?? '',
        createdAt: row.createdAt,
        lastSeenAt: row.lastSeenAt,
        current: own && !!viewer.sid && viewer.sid === row.id,
      }));
  }

  /**
   * Bitta sessiyani (qurilmani) tugatadi: oilaning hamma qatori bekor (`revoked_at`) va `ended_at` belgilanadi —
   * refresh ishlamaydi, tokendagi `sid` shu oila bo‘lgan access token keyingi so‘rovda 401 (`authorize-token`).
   * Boshqa qurilmalar ishlayveradi (`authVersion` o‘zgarmaydi).
   */
  async endSession(
    actorId: string,
    userId: string,
    sessionId: string,
    ip?: string | null,
  ): Promise<{ id: string; revoked: true }> {
    const id = String(sessionId ?? '').toLowerCase();
    return this.dataSource.transaction(async (m) => {
      const actor = await this.assertManager(m, actorId);
      const user = await this.target(m, userId, true);
      this.assertCanManage(actor, user, 'sessions');
      const [active] = (await m.query(
        `SELECT s.user_agent AS "userAgent", s.ip
           FROM identity.auth_session s
          WHERE s.user_id = $1 AND COALESCE(s.family_id, s.id) = $2
            AND s.revoked_at IS NULL AND s.ended_at IS NULL AND s.expires_at > now()
          ORDER BY s.created_at DESC
          LIMIT 1`,
        [user.id, UUID.test(id) ? id : null],
      )) as Array<Pick<SessionRow, 'userAgent' | 'ip'>>;
      if (!active) throw new NotFoundException('Sessiya topilmadi');
      await m.query(
        `UPDATE identity.auth_session
            SET revoked_at = COALESCE(revoked_at, now()), ended_at = now(),
                family_id = COALESCE(family_id, id)
          WHERE user_id = $1 AND COALESCE(family_id, id) = $2 AND ended_at IS NULL`,
        [user.id, id],
      );
      const device = describeAgent(active.userAgent);
      await this.audit(m, actorId, 'user.session.revoke', user.id, {
        all: false,
        sessionId: id,
        session: [device.browser, device.os].filter(Boolean).join(' · '),
        sessionIp: active.ip ?? null,
        ip: ip ?? null,
      });
      return { id, revoked: true as const };
    });
  }

  /** Hamma sessiya: `authVersion`+1 (hamma access token darhol 401) va hamma refresh sessiyasi bekor. */
  async endAllSessions(
    actorId: string,
    userId: string,
    ip?: string | null,
  ): Promise<{ revoked: true }> {
    return this.dataSource.transaction(async (m) => {
      const actor = await this.assertManager(m, actorId);
      const user = await this.target(m, userId, true);
      this.assertCanManage(actor, user, 'sessions');
      const count = await this.revokeAll(m, user);
      await this.audit(m, actorId, 'user.session.revoke', user.id, {
        all: true,
        count,
        ip: ip ?? null,
      });
      return { revoked: true as const };
    });
  }

  /** Kirishlar tarixi — oxirgi `limit` ta (sukut 5, ko‘pi bilan 50), 90 kun ichida. */
  async logins(
    actorId: string,
    userId: string,
    limit?: number,
  ): Promise<AdminUserLoginDto[]> {
    await this.assertManager(this.dataSource.manager, actorId);
    const user = await this.target(this.dataSource.manager, userId);
    const n = Math.trunc(Number(limit ?? 5));
    return recentLoginAttempts(
      this.dataSource,
      user.id,
      Number.isFinite(n) ? Math.min(ADMIN_USER_LOGINS_MAX, Math.max(1, n)) : 5,
    );
  }

  /**
   * Admin xodim parolini tiklaydi: yangi vaqtinchalik parol (16 belgi, `POST /admin/team` dagidek), eski parol darhol
   * ishlamaydi, `authVersion`+1 va hamma sessiya bekor. SMS kanali parol uchun yo‘q (identity → notification faqat
   * 6 xonali kod hodisasi; provayder EQ-03): `SMS` so‘ralsa ham parol javobda qaytadi va `smsSent: false` — frontend
   * uni adminga bir marta ko‘rsatadi [taklif]. Parol auditga yozilmaydi.
   *
   * BE-140: sotuvchi va optovik — faqat `SMS_LOGIN=off` da, birinchi kirishda parolni almashtirishi shart; SMS yoqiq
   * bo‘lsa 409 (vaqtinchalik parol ularga ikkinchi kirish yo‘lini ochib qo‘yardi). Hali ochilmagan hisobga birinchi
   * parolni faqat superadmin beradi (403).
   */
  async resetPassword(
    actorId: string,
    userId: string,
    delivery: PasswordDelivery,
    ip?: string | null,
  ): Promise<AdminPasswordResetResultDto> {
    const requested = Object.values(PasswordDelivery).includes(delivery)
      ? delivery
      : PasswordDelivery.SHOW;
    return this.dataSource.transaction(async (m) => {
      const actor = await this.assertManager(m, actorId);
      const user = await this.target(m, userId, true);
      this.assertCanManage(actor, user, 'password');
      const smsRole = signsInBySms(user);
      if (smsRole && smsLoginEnabled(this.config))
        throw new ConflictException(
          `${user.role === Role.OPERATOR_LEAD ? 'YaTT operator' : 'Sotuvchi va optovik'} SMS kod bilan kiradi — parol tiklanmaydi`,
        );
      // BE-140: kabinetga hali biror marta kirilmagan hisobga (`POST /admin/wholesalers/:id/owner`, rol almashtirish)
      // birinchi parol — hisob ochish, uni faqat superadmin qiladi
      const opening = smsRole && (await neverActivated(m, user));
      if (opening && actor.role !== Role.SUPERADMIN)
        throw new ForbiddenException(
          'Bu hisob hali ochilmagan — birinchi parolni faqat superadmin beradi',
        );
      const password = temporaryPassword();
      const count = await replacePassword(m, user.id, {
        passwordHash: await hashPassword(password),
        ...(smsRole
          ? { mustChangePassword: true, smsOffPasswordAt: new Date() }
          : {}),
        ...(opening ? { accountOpenedAt: new Date() } : {}),
      });
      // noto‘g‘ri parollar bloki ham olinadi — yangi parol bilan darhol kirsin
      await clearPasswordAttempts(m, [user.phone, String(user.id)]);
      const smsSent = false;
      await this.audit(m, actorId, 'user.password.reset', user.id, {
        delivery: requested,
        smsSent,
        sessionsRevoked: count,
        ...(opening ? { opened: true } : {}),
        ip: ip ?? null,
      });
      return { temporaryPassword: password, smsSent };
    });
  }

  // ------------------------------------------------------------------

  /** `authVersion`+1 va faol refresh sessiyalari bekor; bekor qilingan qatorlar soni. */
  private async revokeAll(m: EntityManager, user: User): Promise<number> {
    await m.query(
      `UPDATE identity.users SET auth_version = auth_version + 1, updated_at = now() WHERE id = $1`,
      [user.id],
    );
    const result = await m
      .getRepository(AuthSession)
      .update(
        { userId: user.id, revokedAt: IsNull() },
        { revokedAt: new Date() },
      );
    return result.affected ?? 0;
  }

  private async assertManager(m: EntityManager, actorId: string) {
    const actor = USER_ID.test(String(actorId ?? ''))
      ? await m.getRepository(User).findOne({
          where: {
            id: String(actorId),
            isActive: true,
            isBlocked: false,
            isDeleted: false,
          },
          select: { id: true, role: true },
        })
      : null;
    if (actor?.role !== Role.ADMIN && actor?.role !== Role.SUPERADMIN)
      throw new ForbiddenException('Faqat ADMIN yoki SUPERADMIN uchun');
    return actor;
  }

  private async target(
    m: EntityManager,
    userId: string,
    lock = false,
  ): Promise<User> {
    const user = USER_ID.test(String(userId ?? ''))
      ? await m.getRepository(User).findOne({
          where: { id: String(userId), isDeleted: false },
          ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
        })
      : null;
    if (!user) throw new NotFoundException('Foydalanuvchi topilmadi');
    return user;
  }

  private assertCanManage(
    actor: Actor,
    user: User,
    what: 'sessions' | 'password',
  ): void {
    if (String(actor.id) === String(user.id))
      throw new ForbiddenException(
        what === 'sessions'
          ? 'O‘z sessiyalaringiz «Mening profilim»da yopiladi'
          : 'O‘z parolingiz «Mening profilim»da almashtiriladi',
      );
    if (PROTECTED_ROLES.has(user.role) && actor.role !== Role.SUPERADMIN)
      throw new ForbiddenException(
        what === 'sessions'
          ? 'Admin yoki superadmin sessiyalarini faqat superadmin tugatadi'
          : 'Admin yoki superadmin parolini faqat superadmin tiklaydi',
      );
  }

  private audit(
    m: EntityManager,
    actorId: string,
    action: string,
    entityId: string,
    meta: Record<string, unknown>,
  ) {
    const logs = m.getRepository(ActivityLog);
    return logs.save(
      logs.create({
        actorId: String(actorId),
        action,
        entityType: 'User',
        entityId: String(entityId),
        meta,
      }),
    );
  }
}
