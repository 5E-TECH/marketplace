import { isLeadBigintId, Role } from '@app/common';
import { insertTeamAudit, rowsOf, TeamSqlRunner } from './operator-team-links';
import {
  OPERATOR_TEAM_MESSAGES,
  teamFieldError,
} from './operator-team-payload';

export interface AssignStaffTeamInput {
  userId: string;
  /** Natijaviy rol (yaratilgan yoki yangi rol). */
  role: Role;
  /** `undefined` — maydon berilmagan (hech narsa qilinmaydi); null — jamoasiz. */
  teamId: unknown;
  actorId: string | null;
  ip: string | null;
  reason: 'create' | 'role change';
}

/**
 * BE-55 (#15): xodim yaratilganda yoki roli o‘zgarganda `teamId` darhol qo‘llanadi — o‘sha tranzaksiyada, foydalanuvchi
 * qatori qulflangandan keyin. Jamoa faqat OPERATOR_LEAD ga (boshqa rolda jamoa ID si — 400); null boshqa rolda zararsiz
 * («jamoasiz», bog‘lanishni `clearTeamLinks` baribir uzadi). Noma’lum jamoa — 400 «Jamoa topilmadi». O‘zgarish
 * bo‘lsa `user.team.update` auditi; bir xil jamoa — audit yo‘q.
 */
export async function assignStaffTeam(
  m: TeamSqlRunner,
  input: AssignStaffTeamInput,
): Promise<void> {
  if (input.teamId === undefined) return;
  const teamId = input.teamId === null ? null : input.teamId;
  if (teamId !== null && !isLeadBigintId(teamId))
    throw teamFieldError('teamId', 'teamId musbat son bo‘lishi kerak');
  if (input.role !== Role.OPERATOR_LEAD) {
    if (teamId === null) return;
    throw teamFieldError('teamId', OPERATOR_TEAM_MESSAGES.OPERATOR_ONLY);
  }
  if (teamId !== null) {
    const [team] = rowsOf<{ id: string }>(
      await m.query(
        `SELECT id::text AS id FROM identity.operator_team WHERE id = $1 FOR UPDATE`,
        [teamId],
      ),
    );
    if (!team)
      throw teamFieldError('teamId', OPERATOR_TEAM_MESSAGES.TEAM_NOT_FOUND);
  }
  const [changed] = rowsOf<{ before: string | null; name: string }>(
    await m.query(
      `WITH old AS (
         SELECT id, team_id FROM identity.users WHERE id = $1 FOR UPDATE
       )
       UPDATE identity.users u SET team_id = $2::bigint
         FROM old
        WHERE u.id = old.id AND old.team_id IS DISTINCT FROM $2::bigint
       RETURNING old.team_id::text AS "before", u.name AS "name"`,
      [String(input.userId), teamId],
    ),
  );
  if (!changed) return;
  await insertTeamAudit(m, {
    actorId: input.actorId,
    action: 'user.team.update',
    entityType: 'User',
    entityId: String(input.userId),
    meta: {
      before: { teamId: changed.before },
      after: { teamId },
      targetName: changed.name,
      reason: input.reason,
      ip: input.ip,
    },
  });
}
