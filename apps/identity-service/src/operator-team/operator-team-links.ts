import { Role } from '@app/common';

/** `m.query` bo‘lgan har narsa (EntityManager, DataSource): bu fayl faqat xom SQL ishlatadi. */
export interface TeamSqlRunner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** TypeORM UPDATE … RETURNING: `[rows, count]` yoki `rows` (two-factor.service.ts dagi kabi). */
export function rowsOf<T>(result: unknown): T[] {
  const r = (Array.isArray(result) ? result : []) as unknown[];
  return (Array.isArray(r[0]) ? r[0] : r) as T[];
}

export interface TeamAuditRow {
  actorId: string | null;
  action: 'user.team.update' | 'team.supervisor.update';
  entityType: 'User' | 'OperatorTeam';
  entityId: string;
  meta: Record<string, unknown>;
}

/** Audit yozuvi o‘sha tranzaksiyada (xom SQL — chaqiruvchi faqat `m.query` beradi). */
export async function insertTeamAudit(
  m: TeamSqlRunner,
  row: TeamAuditRow,
): Promise<void> {
  await m.query(
    `INSERT INTO identity.activity_log (actor_id, action, entity_type, entity_id, meta)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      row.actorId,
      row.action,
      row.entityType,
      row.entityId,
      JSON.stringify(row.meta),
    ],
  );
}

export interface ClearTeamLinksInput {
  userId: string;
  /** Yangi rol; o‘chirishda — joriy rol (yoki null). */
  newRole: Role | null;
  deleted: boolean;
  actorId: string | null;
  ip: string | null;
  reason: 'role change' | 'delete';
}

/**
 * BE-55: xodim roli o‘zgarganda yoki o‘chirilganda jamoa bog‘lanishlari o‘z-o‘zidan uziladi — operator bo‘lmay qolsa
 * `users.team_id` NULL, nazoratchi bo‘lmay qolsa uning jamoasi «Nazoratchisiz» (`operator_team.supervisor_id` NULL).
 * Faqat haqiqatan uzilgan bog‘lanish auditga yoziladi. Foydalanuvchi qatori chaqiruvchida allaqachon qulflangan
 * (FOR UPDATE), jamoa qatori shu yerda — tartib hamma joyda bir xil: avval users, keyin operator_team.
 */
export async function clearTeamLinks(
  m: TeamSqlRunner,
  input: ClearTeamLinksInput,
): Promise<void> {
  const params = [String(input.userId), input.newRole, input.deleted];
  // RETURNING yangi (NULL) qiymatni beradi — eski jamoa CTE dan olinadi
  const members = rowsOf<{ teamId: string; name: string }>(
    await m.query(
      `WITH old AS (
         SELECT id, team_id FROM identity.users
          WHERE id = $1 AND team_id IS NOT NULL
            AND ($2::text IS DISTINCT FROM 'OPERATOR_LEAD' OR $3::boolean)
          FOR UPDATE
       )
       UPDATE identity.users u SET team_id = NULL
         FROM old WHERE u.id = old.id
       RETURNING old.team_id::text AS "teamId", u.name AS "name"`,
      params,
    ),
  );
  for (const row of members) {
    await insertTeamAudit(m, {
      actorId: input.actorId,
      action: 'user.team.update',
      entityType: 'User',
      entityId: String(input.userId),
      meta: {
        before: { teamId: row.teamId },
        after: { teamId: null },
        targetName: row.name,
        reason: input.reason,
        ip: input.ip,
      },
    });
  }

  const led = rowsOf<{ teamId: string }>(
    await m.query(
      `UPDATE identity.operator_team SET supervisor_id = NULL, updated_at = now()
        WHERE supervisor_id = $1
          AND ($2::text IS DISTINCT FROM 'SUPERVISOR' OR $3::boolean)
       RETURNING id::text AS "teamId"`,
      params,
    ),
  );
  for (const row of led) {
    await insertTeamAudit(m, {
      actorId: input.actorId,
      action: 'team.supervisor.update',
      entityType: 'OperatorTeam',
      entityId: row.teamId,
      meta: {
        teamId: row.teamId,
        before: { supervisorId: String(input.userId) },
        after: { supervisorId: null },
        reason: input.reason,
        ip: input.ip,
      },
    });
  }
}
