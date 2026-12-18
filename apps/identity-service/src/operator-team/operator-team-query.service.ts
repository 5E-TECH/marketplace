import { Injectable, NotFoundException } from '@nestjs/common';
import {
  OperatorTeamDto,
  OperatorTeamPersonDto,
  Role,
  SupervisorOperatorDto,
  SupervisorTeamDto,
} from '@app/common';
import { DataSource } from 'typeorm';
import { rowsOf, TeamSqlRunner } from './operator-team-links';
import { OPERATOR_TEAM_MESSAGES } from './operator-team-payload';
import { teamRefs } from './operator-team-refs';

type TeamRow = {
  id: string;
  createdAt: Date;
  supervisorId: string | null;
  supervisorName: string | null;
};

type OperatorRow = Omit<SupervisorOperatorDto, 'role' | 'block'> & {
  blockAction: string | null;
  blockAt: Date | null;
  blockBy: string | null;
  blockReason: string | null;
};

/** Nazoratchi faqat SUPERVISOR roli bor va o‘chirilmagan bo‘lsa (aks holda «Nazoratchisiz jamoa»). */
const TEAM_SQL = `
  SELECT t.id::text AS id, t.created_at AS "createdAt",
         s.id::text AS "supervisorId", s.name AS "supervisorName"
    FROM identity.operator_team t
    LEFT JOIN identity.users s
      ON s.id = t.supervisor_id AND s.role = 'SUPERVISOR' AND s.is_deleted = FALSE`;

/**
 * BE-55 (§3.3): jamoalar ro‘yxati, bitta jamoa va nazoratchining jamoasi — o‘qish. Operator — o‘chirilmagan
 * OPERATOR_LEAD (bloklangani ham, `isBlocked` va `block` bilan). Har ro‘yxat bitta so‘rov (N+1 emas).
 */
@Injectable()
export class OperatorTeamQueryService {
  constructor(private readonly dataSource: DataSource) {}

  /** Hamma jamoa, id bo‘yicha o‘sish tartibida. */
  async list(): Promise<OperatorTeamDto[]> {
    const teams = rowsOf<TeamRow>(
      await this.dataSource.query(`${TEAM_SQL} ORDER BY t.id ASC`),
    );
    return this.withOperators(this.dataSource, teams);
  }

  /** Bitta jamoa (mutatsiyadan keyin javob uchun); yo‘q — null. */
  async team(
    teamId: string,
    q: TeamSqlRunner = this.dataSource,
  ): Promise<OperatorTeamDto | null> {
    const teams = rowsOf<TeamRow>(
      await q.query(`${TEAM_SQL} WHERE t.id = $1`, [teamId]),
    );
    const [team] = await this.withOperators(q, teams);
    return team ?? null;
  }

  /** GET: jamoa va uning operatorlari; jamoa yo‘q — 404. */
  async get(teamId: string): Promise<SupervisorTeamDto> {
    const refs = await teamRefs(this.dataSource, [teamId]);
    const team = refs.get(String(teamId));
    if (!team)
      throw new NotFoundException(OPERATOR_TEAM_MESSAGES.TEAM_NOT_FOUND);
    return { team, operators: await this.operators(team.id) };
  }

  /** Nazoratchining jamoasi (`/supervisor/team`, `/supervisor/metrics`); jamoa yo‘q — `{team: null, operators: []}`. */
  async ofSupervisor(supervisorId: string): Promise<SupervisorTeamDto> {
    const [row] = rowsOf<{ id: string }>(
      await this.dataSource.query(
        `SELECT id::text AS id FROM identity.operator_team WHERE supervisor_id = $1`,
        [supervisorId],
      ),
    );
    if (!row) return { team: null, operators: [] };
    const team = (await teamRefs(this.dataSource, [row.id])).get(row.id);
    // bog‘lanish bor, lekin u endi faol nazoratchi emas — hech kimni ko‘rsatmaymiz (AC3, yopiq holatda)
    if (team?.supervisorId !== String(supervisorId))
      return { team: null, operators: [] };
    return { team, operators: await this.operators(team.id) };
  }

  private async withOperators(
    q: TeamSqlRunner,
    teams: TeamRow[],
  ): Promise<OperatorTeamDto[]> {
    if (!teams.length) return [];
    const members = rowsOf<OperatorTeamPersonDto & { teamId: string }>(
      await q.query(
        `SELECT id::text AS id, name, team_id::text AS "teamId"
           FROM identity.users
          WHERE team_id = ANY($1::bigint[]) AND is_deleted = FALSE AND role = $2
          ORDER BY name, id`,
        [teams.map((team) => team.id), Role.OPERATOR_LEAD],
      ),
    );
    const byTeam = new Map<string, OperatorTeamPersonDto[]>();
    for (const member of members) {
      const list = byTeam.get(member.teamId) ?? [];
      list.push({ id: member.id, name: member.name });
      byTeam.set(member.teamId, list);
    }
    return teams.map((team) => {
      const operators = byTeam.get(team.id) ?? [];
      return {
        id: team.id,
        supervisor: team.supervisorId
          ? { id: team.supervisorId, name: team.supervisorName ?? '' }
          : null,
        operatorCount: operators.length,
        operators,
        createdAt: team.createdAt,
      };
    });
  }

  /**
   * Jamoa operatorlari: oxirgi kirish — eng so‘nggi sessiya; blok — bloklangan bo‘lsa oxirgi `user.block` audit
   * yozuvi (undan keyin `user.unblock` bo‘lmasa), yozuv yo‘q bo‘lsa vaqt/kim/sabab null.
   */
  private async operators(teamId: string): Promise<SupervisorOperatorDto[]> {
    const rows = rowsOf<OperatorRow>(
      await this.dataSource.query(
        `SELECT u.id::text AS id, u.name, u.first_name AS "firstName", u.last_name AS "lastName",
                u.phone, u.is_active AS "isActive", u.is_blocked AS "isBlocked",
                u.created_at AS "createdAt",
                (SELECT max(s.created_at) FROM identity.auth_session s WHERE s.user_id = u.id)
                  AS "lastLoginAt",
                b.action AS "blockAction", b.created_at AS "blockAt", a.name AS "blockBy",
                b.meta ->> 'reason' AS "blockReason"
           FROM identity.users u
           LEFT JOIN LATERAL (
             SELECT l.action, l.created_at, l.actor_id, l.meta
               FROM identity.activity_log l
              WHERE l.entity_type = 'User' AND l.entity_id = u.id::text
                AND l.action IN ('user.block', 'user.unblock')
              ORDER BY l.created_at DESC, l.id DESC
              LIMIT 1
           ) b ON u.is_blocked
           LEFT JOIN identity.users a ON a.id = b.actor_id
          WHERE u.team_id = $1 AND u.is_deleted = FALSE AND u.role = $2
          ORDER BY u.name, u.id`,
        [teamId, Role.OPERATOR_LEAD],
      ),
    );
    return rows.map((row) => {
      const audited = row.blockAction === 'user.block';
      return {
        id: row.id,
        role: Role.OPERATOR_LEAD,
        name: row.name,
        firstName: row.firstName ?? null,
        lastName: row.lastName ?? null,
        phone: row.phone,
        isActive: row.isActive,
        isBlocked: row.isBlocked,
        createdAt: row.createdAt,
        lastLoginAt: row.lastLoginAt ?? null,
        block: row.isBlocked
          ? {
              at: audited ? row.blockAt : null,
              by: audited ? (row.blockBy ?? null) : null,
              reason: audited ? (row.blockReason ?? null) : null,
            }
          : null,
      };
    });
  }
}
