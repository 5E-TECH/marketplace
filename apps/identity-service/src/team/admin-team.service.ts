import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ActivityLog,
  CreateAdminTeamMemberDto,
  Role,
  STAFF_ROLES,
  UpdateAdminTeamRoleDto,
} from '@app/common';
import * as bcrypt from 'bcryptjs';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { assignStaffTeam } from '../operator-team/operator-team-assign';
import { clearTeamLinks } from '../operator-team/operator-team-links';
import { temporaryPassword } from '../password-login/temporary-password';
import { awaitingApproval } from '../operator-application/freelance-operator'; // BE-80
import {
  closeOpenApplication,
  leaveFreelance,
} from '../operator-application/leave-freelance';

const BCRYPT_ROUNDS = 10;
/** BE-05: jamoa — platforma xodimlari (TZ 3-bo‘lim): operator, nazoratchi, omborchi, moliya, admin, superadmin. */
const TEAM_ROLES = STAFF_ROLES;

@Injectable()
export class AdminTeamService {
  constructor(private readonly dataSource: DataSource) {}

  async list(actorId: string) {
    const users = this.dataSource.getRepository(User);
    await this.assertSuperadmin(users, actorId);
    const rows = await users.find({
      where: { role: In(TEAM_ROLES), isDeleted: false },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    // BE-80: o‘zi ro‘yxatdan o‘tgan, tasdiqlanmagan operator hali jamoa a’zosi emas — u `GET /admin/users` da, yuborgan
    // arizasi `GET /admin/operator-applications` da
    return rows
      .filter((user) => !awaitingApproval(user))
      .map((user) => this.view(user));
  }

  async create(actorId: string, dto: CreateAdminTeamMemberDto, ip?: string) {
    this.assertTeamRole(dto?.role);
    const password = dto.password ?? temporaryPassword();
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    return this.dataSource.transaction(async (manager) => {
      await this.lockTeam(manager);
      const users = manager.getRepository(User);
      await this.assertSuperadmin(users, actorId);
      const duplicate = await users.findOne({ where: { phone: dto.phone } });
      if (duplicate) {
        throw new ConflictException('Bu telefon allaqachon ro‘yxatdan o‘tgan');
      }

      const saved = await users.save(
        users.create({
          name: dto.name.trim(),
          phone: dto.phone,
          email: null,
          passwordHash,
          role: dto.role,
          isActive: true,
          isBlocked: false,
          isDeleted: false,
        }),
      );
      await this.audit(manager, actorId, 'admin.team.create', saved.id, {
        before: null,
        after: this.view(saved),
        ip: ip ?? null,
      });
      // BE-55: operatorni darhol jamoaga (teamId faqat OPERATOR_LEAD ga)
      await assignStaffTeam(manager, {
        userId: saved.id,
        role: dto.role,
        teamId: dto.teamId,
        actorId,
        ip: ip ?? null,
        reason: 'create',
      });
      return {
        ...this.view(saved),
        ...(dto.password ? {} : { temporaryPassword: password }),
      };
    });
  }

  async updateRole(
    actorId: string,
    memberId: string,
    dto: UpdateAdminTeamRoleDto,
    ip?: string,
  ) {
    this.assertTeamRole(dto?.role);
    return this.dataSource.transaction(async (manager) => {
      await this.lockTeam(manager);
      const users = manager.getRepository(User);
      await this.assertSuperadmin(users, actorId);
      const member = await this.member(users, memberId);
      if (member.role === dto.role) return this.view(member);
      if (member.role === Role.SUPERADMIN && dto.role !== Role.SUPERADMIN) {
        await this.assertNotLastSuperadmin(users);
      }

      const before = this.view(member);
      await leaveFreelance(manager, member, actorId); // BE-80
      member.role = dto.role;
      member.authVersion = (member.authVersion ?? 1) + 1;
      const saved = await users.save(member);
      await this.revokeSessions(manager, member.id);
      await this.audit(manager, actorId, 'admin.team.role.update', member.id, {
        before,
        after: this.view(saved),
        ip: ip ?? null,
      });
      // BE-55: operator/nazoratchi bo‘lmay qolsa jamoa bog‘lanishi uziladi
      await clearTeamLinks(manager, {
        userId: member.id,
        newRole: dto.role,
        deleted: false,
        actorId,
        ip: ip ?? null,
        reason: 'role change',
      });
      return this.view(saved);
    });
  }

  async remove(actorId: string, memberId: string, ip?: string) {
    return this.dataSource.transaction(async (manager) => {
      await this.lockTeam(manager);
      const users = manager.getRepository(User);
      await this.assertSuperadmin(users, actorId);
      const member = await this.member(users, memberId);
      if (member.role === Role.SUPERADMIN) {
        await this.assertNotLastSuperadmin(users);
      }

      const before = this.view(member);
      await closeOpenApplication(manager, member, actorId, 'Hisob o‘chirildi'); // BE-80
      member.isDeleted = true;
      member.isActive = false;
      member.isBlocked = true;
      member.authVersion = (member.authVersion ?? 1) + 1;
      await users.save(member);
      await this.revokeSessions(manager, member.id);
      await this.audit(manager, actorId, 'admin.team.delete', member.id, {
        before,
        after: { id: member.id, removed: true },
        ip: ip ?? null,
      });
      await clearTeamLinks(manager, {
        userId: member.id,
        newRole: member.role,
        deleted: true,
        actorId,
        ip: ip ?? null,
        reason: 'delete',
      });
      // rol — gateway uchun (lid bilan ishlagan bo‘lsa bronlari navbatga), API javobiga chiqmaydi
      return { id: member.id, removed: true, role: member.role };
    });
  }

  private async member(users: Repository<User>, memberId: string) {
    const member = await users.findOne({
      where: { id: String(memberId), role: In(TEAM_ROLES), isDeleted: false },
      lock: { mode: 'pessimistic_write' },
    });
    if (!member) throw new NotFoundException('Jamoa a’zosi topilmadi');
    return member;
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

  private async assertNotLastSuperadmin(users: Repository<User>) {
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
        'Oxirgi SUPERADMINni o‘chirib yoki pasaytirib bo‘lmaydi',
      );
    }
  }

  private assertTeamRole(role: Role) {
    if (!TEAM_ROLES.includes(role)) {
      throw new BadRequestException(
        `Jamoa roli ${TEAM_ROLES.join(', ')} dan biri bo‘lishi kerak`,
      );
    }
  }

  private lockTeam(manager: EntityManager) {
    return manager.query(
      `SELECT pg_advisory_xact_lock(hashtext('identity-admin-team'))`,
    );
  }

  private revokeSessions(manager: EntityManager, userId: string) {
    return manager
      .getRepository(AuthSession)
      .update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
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
        entityType: 'AdminTeamMember',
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
      role: user.role,
      isActive: user.isActive,
      employment: user.role === Role.OPERATOR_LEAD ? user.employment : null, // BE-80
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
