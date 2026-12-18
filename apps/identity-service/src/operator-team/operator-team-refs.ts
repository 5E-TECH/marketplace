import { Role, SupervisorTeamRefDto } from '@app/common';
import { rowsOf, TeamSqlRunner } from './operator-team-links';

/**
 * Jamoa havolasi `{id, supervisorId, supervisorName}`: nazoratchi faqat SUPERVISOR roli bor va o‘chirilmagan bo‘lsa
 * ko‘rsatiladi (aks holda null — «Nazoratchisiz jamoa»). `teamIds` bo‘yicha bitta so‘rov.
 */
export async function teamRefs(
  q: TeamSqlRunner,
  teamIds: string[],
): Promise<Map<string, SupervisorTeamRefDto>> {
  const ids = [...new Set(teamIds.map(String))];
  const out = new Map<string, SupervisorTeamRefDto>();
  if (!ids.length) return out;
  const rows = rowsOf<SupervisorTeamRefDto>(
    await q.query(
      `SELECT t.id::text AS id, s.id::text AS "supervisorId", s.name AS "supervisorName"
         FROM identity.operator_team t
         LEFT JOIN identity.users s
           ON s.id = t.supervisor_id AND s.role = 'SUPERVISOR' AND s.is_deleted = FALSE
        WHERE t.id = ANY($1::bigint[])`,
      [ids],
    ),
  );
  for (const row of rows)
    out.set(row.id, {
      id: row.id,
      supervisorId: row.supervisorId ?? null,
      supervisorName: row.supervisorName ?? null,
    });
  return out;
}

type UserItem = { id: string | number; role?: string };

/**
 * BE-55: admin foydalanuvchilar ro‘yxati va kartasida har OPERATOR_LEAD ga `team: {id, supervisorId, supervisorName}
 * | null`; boshqa rollarda kalit qo‘shilmaydi. Operator bo‘lmasa bazaga murojaat yo‘q. Bitta so‘rov (N+1 emas).
 */
export async function withOperatorTeams<T extends UserItem>(
  q: TeamSqlRunner,
  items: T[],
): Promise<Array<T | (T & { team: SupervisorTeamRefDto | null })>> {
  const operatorIds = items
    .filter((item) => item.role === Role.OPERATOR_LEAD)
    .map((item) => String(item.id));
  if (!operatorIds.length) return items;
  const rows = rowsOf<SupervisorTeamRefDto & { userId: string }>(
    await q.query(
      `SELECT u.id::text AS "userId", t.id::text AS id,
              s.id::text AS "supervisorId", s.name AS "supervisorName"
         FROM identity.users u
         JOIN identity.operator_team t ON t.id = u.team_id
         LEFT JOIN identity.users s
           ON s.id = t.supervisor_id AND s.role = 'SUPERVISOR' AND s.is_deleted = FALSE
        WHERE u.id = ANY($1::bigint[])`,
      [operatorIds],
    ),
  );
  const teamOf = new Map<string, SupervisorTeamRefDto>(
    rows.map((row) => [
      row.userId,
      {
        id: row.id,
        supervisorId: row.supervisorId ?? null,
        supervisorName: row.supervisorName ?? null,
      },
    ]),
  );
  return items.map((item) =>
    item.role === Role.OPERATOR_LEAD
      ? { ...item, team: teamOf.get(String(item.id)) ?? null }
      : item,
  );
}
