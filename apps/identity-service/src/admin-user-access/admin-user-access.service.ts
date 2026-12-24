import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AccountGate,
  ActivityLog,
  Role,
  UpdateUserRoleDto,
  UserLanguage,
} from '@app/common';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { assignStaffTeam } from '../operator-team/operator-team-assign';
import { clearTeamLinks } from '../operator-team/operator-team-links';
import { assertRemoteAllowed } from '../remote-access/remote-access.gate';
import { pendingAccountGate } from '../password-login/account-gate';
import { leaveFreelance } from '../operator-application/leave-freelance'; // BE-80
import {
  smsLoginEnabled,
  temporarySessionClosed,
} from '../password-login/sms-login';

/** Tokendagi `sid` — auth_session UUID (boshqa qiymat bazaga yuborilmaydi). */
const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** BE-05: sakkiz rolning istalgani (eski SELLER/BUYER/OPERATOR — 400). */
const MANAGEABLE_ROLES: readonly Role[] = Object.values(Role);
@Injectable()
export class AdminUserAccessService {
  constructor(
    private readonly dataSource: DataSource,
    // BE-140: `SMS_LOGIN`; berilmasa — yoqiq
    @Optional() private readonly config?: ConfigService,
  ) {}

  async updateRole(
    actorId: string,
    userId: string,
    dto: UpdateUserRoleDto,
    ip?: string,
  ) {
    if (!MANAGEABLE_ROLES.includes(dto?.role)) {
      throw new BadRequestException(
        `Rol ${MANAGEABLE_ROLES.join(', ')} dan biri bo‘lishi kerak`,
      );
    }

    return this.dataSource.transaction(async (manager) => {
      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtext('identity-user-role'))`,
      );
      const users = manager.getRepository(User);
      await this.assertSuperadmin(users, actorId);
      const user = await this.getUser(users, userId);
      // BE-55: jamoa (teamId faqat OPERATOR_LEAD ga) — rol o‘zgarmasa ham qo‘llanadi
      const team = {
        userId: user.id,
        role: dto.role,
        teamId: dto.teamId,
        actorId,
        ip: ip ?? null,
        reason: 'role change' as const,
      };
      if (user.role === dto.role) {
        await assignStaffTeam(manager, team);
        return this.view(user);
      }

      if (user.role === Role.SUPERADMIN && dto.role !== Role.SUPERADMIN) {
        const count = await users.count({
          where: {
            role: Role.SUPERADMIN,
            isActive: true,
            isBlocked: false,
            isDeleted: false,
          },
        });
        if (count <= 1) {
          throw new ConflictException(
            'Oxirgi SUPERADMINni pasaytirib bo‘lmaydi',
          );
        }
      }

      const before = this.view(user);
      await leaveFreelance(manager, user, actorId); // BE-80
      user.role = dto.role;
      // BE-78: rol almashsa masofaviy ruxsat qaytadan beriladi [taklif] — yangi rolga eski ruxsat o‘tmasin
      user.remoteAllowed = false;
      user.authVersion = (user.authVersion ?? 1) + 1;
      const saved = await users.save(user);
      await manager
        .getRepository(AuthSession)
        .update(
          { userId: user.id, revokedAt: IsNull() },
          { revokedAt: new Date() },
        );
      await this.audit(manager, actorId, 'user.role.update', user.id, {
        before,
        after: this.view(saved),
        ip: ip ?? null,
      });
      await clearTeamLinks(manager, {
        ...team,
        newRole: dto.role,
        deleted: false,
      });
      await assignStaffTeam(manager, team);
      return this.view(saved);
    });
  }

  /**
   * BE-90 (OPR-10): admin foydalanuvchi (operator) profil tilini almashtiradi — keyingi lid kartasi shu tilda. Faqat
   * faol ADMIN/SUPERADMIN (gateway ham tekshiradi); o‘zgarish auditga yoziladi, bir xil til — yozuvsiz.
   */
  async updateLanguage(
    actorId: string,
    userId: string,
    language: UserLanguage,
    ip?: string,
  ) {
    if (!Object.values(UserLanguage).includes(language))
      throw new BadRequestException('language uz yoki ru bo‘lishi kerak');
    return this.dataSource.transaction(async (manager) => {
      const users = manager.getRepository(User);
      await this.assertAdmin(users, actorId);
      const user = await this.getUser(users, userId);
      if (user.language === language)
        return { ...this.view(user), language: user.language };
      const from = user.language;
      user.language = language;
      const saved = await users.save(user);
      await this.audit(manager, actorId, 'user.language.update', user.id, {
        from,
        to: language,
        ip: ip ?? null,
      });
      return { ...this.view(saved), language: saved.language };
    });
  }

  /**
   * BE-25 (FE-15 §7): tokenda `sid` bo‘lsa — admin shu sessiyani (qurilmani) tugatgan bo‘lsa ham 401. Tekshiruv faqat
   * tugatilgan oilalar qisman indeksidan o‘qiydi (`idx_identity_auth_session_family_ended`); `sid` siz eski tokenlar —
   * avvalgidek (faqat `authVersion`).
   * BE-78 (DZ-11): `remote` — so‘rov telefon yoki planshetdan; ruxsatsiz operatorga 403 `REMOTE_ACCESS_DENIED`.
   * BE-140: `gate` — token yaroqli, lekin hisobda qadam qolgan (vaqtinchalik parol, oferta): gateway shu qadam
   * yo‘llaridan boshqasini 403 qiladi.
   */
  async authorizeToken(
    userId: string,
    tokenRole: Role,
    tokenAuthVersion?: number,
    sid?: string,
    remote?: boolean,
  ): Promise<{ authorized: true; gate?: AccountGate }> {
    const user = await this.dataSource.getRepository(User).findOne({
      where: { id: String(userId), isDeleted: false },
    });
    const smsLogin = smsLoginEnabled(this.config);
    if (
      !user ||
      user.isBlocked ||
      user.role !== tokenRole ||
      (user.authVersion ?? 1) !== Number(tokenAuthVersion) ||
      temporarySessionClosed(user, smsLogin) || // BE-140
      (await this.sessionEnded(sid))
    ) {
      throw new UnauthorizedException(
        'Token bekor qilingan, qayta tizimga kiring',
      );
    }
    // BE-78 (DZ-11): ruxsatsiz operatorning telefon yoki planshetdan so‘rovi — 403 (token yaroqli bo‘lsa ham)
    assertRemoteAllowed(user, remote);
    const gate = await pendingAccountGate(this.dataSource, user, smsLogin);
    return { authorized: true, ...(gate ? { gate } : {}) };
  }

  private async sessionEnded(sid?: string): Promise<boolean> {
    if (typeof sid !== 'string' || !SESSION_ID.test(sid)) return false;
    const rows = (await this.dataSource.query(
      `SELECT 1 FROM identity.auth_session WHERE family_id = $1 AND ended_at IS NOT NULL LIMIT 1`,
      [sid.toLowerCase()],
    )) as unknown[];
    return rows.length > 0;
  }

  private async assertSuperadmin(users: Repository<User>, actorId: string) {
    const actor = await users.findOne({
      where: {
        id: String(actorId),
        role: Role.SUPERADMIN,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      },
    });
    if (!actor) throw new ForbiddenException('Faqat SUPERADMIN uchun');
  }

  /** BE-90: faol admin yoki superadmin. */
  private async assertAdmin(users: Repository<User>, actorId: string) {
    const actor = await users.findOne({
      where: {
        id: String(actorId),
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      },
    });
    if (actor?.role !== Role.ADMIN && actor?.role !== Role.SUPERADMIN)
      throw new ForbiddenException('Faqat ADMIN yoki SUPERADMIN uchun');
  }

  private async getUser(users: Repository<User>, userId: string) {
    const user = await users.findOne({
      where: { id: String(userId), isDeleted: false },
      lock: { mode: 'pessimistic_write' },
    });
    if (!user) throw new NotFoundException('Foydalanuvchi topilmadi');
    return user;
  }

  private audit(
    manager: EntityManager,
    actorId: string,
    action: string,
    entityId: string,
    meta: unknown,
  ) {
    const logs = manager.getRepository(ActivityLog);
    return logs.save(
      logs.create({
        actorId,
        action,
        entityType: 'User',
        entityId,
        meta,
      }),
    );
  }

  private view(user: User) {
    return {
      id: String(user.id),
      name: user.name,
      phone: user.phone,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      isBlocked: user.isBlocked,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
