import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ActivityLog,
  OperatorTeamCreateRpc,
  OperatorTeamDto,
  OperatorTeamSetMemberRpc,
  OperatorTeamUpdateSupervisorRpc,
  Role,
  SetUserTeamResultDto,
} from '@app/common';
import { DataSource, EntityManager } from 'typeorm';
import { User } from '../entities/user.entity';
import { rowsOf } from './operator-team-links';
import {
  OPERATOR_TEAM_MESSAGES,
  teamFieldError,
} from './operator-team-payload';
import { OperatorTeamQueryService } from './operator-team-query.service';
import { teamRefs } from './operator-team-refs';

type LockedUser = {
  id: string;
  name: string;
  role: Role;
  isBlocked: boolean;
  isDeleted: boolean;
  teamId: string | null;
};

const UNIQUE_VIOLATION = '23505';
const SUPERVISOR_UNIQUE = 'uq_identity_operator_team_supervisor';

/**
 * BE-55 (§3.2): operatorlar jamoasini faqat SUPERADMIN o‘zgartiradi — har amal tranzaksiyada, birinchi bo‘lib
 * `assertSuperadmin` (403, hech narsa yozilmaydi). Qulflar: avval users qatori (FOR UPDATE), keyin operator_team
 * qatori (`clearTeamLinks` bilan bir tartib). Har o‘zgarish ActivityLog ga o‘sha tranzaksiyada; no-op — auditsiz.
 */
@Injectable()
export class OperatorTeamService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly query: OperatorTeamQueryService,
  ) {}

  async create(input: OperatorTeamCreateRpc): Promise<OperatorTeamDto> {
    const teamId = await this.tx(async (m) => {
      await this.assertSuperadmin(m, input.actorId);
      const supervisor = await this.supervisorOf(m, input.supervisorId);
      const [existing] = rowsOf<{ id: string }>(
        await m.query(
          `SELECT id::text AS id FROM identity.operator_team WHERE supervisor_id = $1 FOR UPDATE`,
          [supervisor.id],
        ),
      );
      if (existing) throw this.hasTeam();
      const [team] = rowsOf<{ id: string }>(
        await m.query(
          `INSERT INTO identity.operator_team (supervisor_id, created_by) VALUES ($1, $2)
           RETURNING id::text AS id`,
          [supervisor.id, input.actorId],
        ),
      );
      await this.audit(
        m,
        input.actorId,
        'team.create',
        'OperatorTeam',
        team.id,
        {
          supervisorId: supervisor.id,
          targetName: supervisor.name,
          reason: input.reason ?? null,
          ip: input.ip ?? null,
        },
      );
      return team.id;
    });
    return (await this.query.team(teamId))!;
  }

  async updateSupervisor(
    input: OperatorTeamUpdateSupervisorRpc,
  ): Promise<OperatorTeamDto> {
    await this.tx(async (m) => {
      await this.assertSuperadmin(m, input.actorId);
      const user = await this.lockUser(m, input.supervisorId);
      const team = await this.lockTeam(m, input.teamId);
      if (!team)
        throw new NotFoundException(OPERATOR_TEAM_MESSAGES.TEAM_NOT_FOUND);
      const supervisor = this.assertSupervisor(user);
      if (team.supervisorId === supervisor.id) return; // o‘sha nazoratchi — o‘zgarish yo‘q
      const [other] = rowsOf<{ id: string }>(
        await m.query(
          `SELECT id::text AS id FROM identity.operator_team WHERE supervisor_id = $1 AND id <> $2`,
          [supervisor.id, team.id],
        ),
      );
      if (other) throw this.hasTeam();
      await m.query(
        `UPDATE identity.operator_team SET supervisor_id = $2, updated_at = now() WHERE id = $1`,
        [team.id, supervisor.id],
      );
      await this.audit(
        m,
        input.actorId,
        'team.supervisor.update',
        'OperatorTeam',
        team.id,
        {
          teamId: team.id,
          before: { supervisorId: team.supervisorId },
          after: { supervisorId: supervisor.id },
          reason: input.reason ?? null,
          ip: input.ip ?? null,
        },
      );
    });
    return (await this.query.team(input.teamId))!;
  }

  async setMember(
    input: OperatorTeamSetMemberRpc,
  ): Promise<SetUserTeamResultDto> {
    const teamId = input.teamId === null ? null : String(input.teamId);
    await this.tx(async (m) => {
      await this.assertSuperadmin(m, input.actorId);
      const user = await this.lockUser(m, input.userId);
      if (!user || user.isDeleted || user.role !== Role.OPERATOR_LEAD)
        throw teamFieldError('teamId', OPERATOR_TEAM_MESSAGES.OPERATOR_ONLY);
      if (teamId !== null && !(await this.lockTeam(m, teamId)))
        throw teamFieldError('teamId', OPERATOR_TEAM_MESSAGES.TEAM_NOT_FOUND);
      if (user.teamId === teamId) return; // o‘sha jamoa — o‘zgarish yo‘q
      await m.query(`UPDATE identity.users SET team_id = $2 WHERE id = $1`, [
        user.id,
        teamId,
      ]);
      await this.audit(m, input.actorId, 'user.team.update', 'User', user.id, {
        before: { teamId: user.teamId },
        after: { teamId },
        targetName: user.name,
        reason: input.reason ?? null,
        ip: input.ip ?? null,
      });
    });
    const team =
      teamId === null
        ? null
        : ((await teamRefs(this.dataSource, [teamId])).get(teamId) ?? null);
    return { userId: String(input.userId), teamId, team };
  }

  /** 23505 (UNIQUE supervisor_id) — poygada ikkinchi jamoa: 409 «Bu nazoratchining jamoasi bor». */
  private async tx<T>(work: (m: EntityManager) => Promise<T>): Promise<T> {
    try {
      return await this.dataSource.transaction(work);
    } catch (error) {
      const e = (error ?? {}) as {
        code?: string;
        constraint?: string;
        driverError?: { code?: string; constraint?: string };
      };
      const code = e.code ?? e.driverError?.code;
      const constraint = e.constraint ?? e.driverError?.constraint;
      if (code === UNIQUE_VIOLATION && constraint === SUPERVISOR_UNIQUE)
        throw this.hasTeam();
      throw error;
    }
  }

  /** team/admin-team.service.ts dagi bilan bir xil so‘rov: faol, bloklanmagan, o‘chirilmagan SUPERADMIN. */
  private async assertSuperadmin(m: EntityManager, actorId: string) {
    const actor = await m.getRepository(User).findOne({
      where: {
        id: String(actorId),
        role: Role.SUPERADMIN,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      },
    });
    if (!actor)
      throw new ForbiddenException(OPERATOR_TEAM_MESSAGES.SUPERADMIN_ONLY);
  }

  private async lockUser(
    m: EntityManager,
    userId: string,
  ): Promise<LockedUser | undefined> {
    const [user] = rowsOf<LockedUser>(
      await m.query(
        `SELECT id::text AS id, name, role, is_blocked AS "isBlocked", is_deleted AS "isDeleted",
                team_id::text AS "teamId"
           FROM identity.users WHERE id = $1 FOR UPDATE`,
        [String(userId)],
      ),
    );
    return user;
  }

  private async lockTeam(m: EntityManager, teamId: string) {
    const [team] = rowsOf<{ id: string; supervisorId: string | null }>(
      await m.query(
        `SELECT id::text AS id, supervisor_id::text AS "supervisorId"
           FROM identity.operator_team WHERE id = $1 FOR UPDATE`,
        [String(teamId)],
      ),
    );
    return team;
  }

  private async supervisorOf(m: EntityManager, supervisorId: string) {
    return this.assertSupervisor(await this.lockUser(m, supervisorId));
  }

  /** Nazoratchi: mavjud, o‘chirilmagan, bloklanmagan va roli SUPERVISOR; aks holda 400 (supervisorId). */
  private assertSupervisor(user: LockedUser | undefined): LockedUser {
    if (
      !user ||
      user.isDeleted ||
      user.isBlocked ||
      user.role !== Role.SUPERVISOR
    )
      throw teamFieldError(
        'supervisorId',
        OPERATOR_TEAM_MESSAGES.SUPERVISOR_INVALID,
      );
    return user;
  }

  private hasTeam() {
    return new ConflictException(OPERATOR_TEAM_MESSAGES.SUPERVISOR_HAS_TEAM);
  }

  private audit(
    m: EntityManager,
    actorId: string,
    action: string,
    entityType: 'OperatorTeam' | 'User',
    entityId: string,
    meta: Record<string, unknown>,
  ) {
    const logs = m.getRepository(ActivityLog);
    return logs.save(
      logs.create({ actorId, action, entityType, entityId, meta }),
    );
  }
}
