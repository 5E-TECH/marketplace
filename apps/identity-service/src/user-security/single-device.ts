import { EntityManager } from 'typeorm';
import { ActivityLog, Role } from '@app/common';
import { describeAgent } from './client-info';

/**
 * BE-94 (TEL-10, ega-savollari 75 — «bittasi» [taklif]): bitta hisob — bitta qurilma. Shu rollar yangi qurilmada
 * kirsa (yangi sessiya oilasi), oldingi faol qurilmalari darhol tugatiladi — xuddi admin «Sessiyani tugatish» kabi
 * (`revoked_at` + `ended_at`): refresh ishlamaydi, tokendagi `sid` shu oila bo‘lgan access token keyingi so‘rovda 401.
 * Kirish rad etilmaydi [taklif]: telefon yo‘qolsa yoki brauzer almashsa operator ishlay olsin; eski qurilma o‘chadi.
 * Hozircha hamma operator (shtat ofis ham) — DZ-11 (BE-78) uy operatori belgisi kelgach toraytirish mumkin [savol].
 */
export const SINGLE_DEVICE_ROLES: readonly Role[] = [Role.OPERATOR_LEAD];

export function isSingleDeviceRole(role: unknown): boolean {
  return SINGLE_DEVICE_ROLES.includes(role as Role);
}

/**
 * `familyId` dan boshqa faol qurilmalarni tugatadi va `user.session.replaced` auditini yozadi (amalni foydalanuvchining
 * o‘zi qilgan — yangi kirish). Chaqiruvchi tranzaksiyada: bir vaqtdagi ikki kirish bir-birini tugatib qo‘ymasin —
 * foydalanuvchi bo‘yicha qulf. Tugatilgan qurilma bo‘lmasa — audit yo‘q. Qaytadi: tugatilgan oilalar soni.
 */
export async function endOtherDevices(
  m: EntityManager,
  userId: string,
  familyId: string,
  ip: string | null,
): Promise<number> {
  await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `identity.single-device:${userId}`,
  ]);
  const ended = (await m.query(
    `WITH active AS (
       SELECT DISTINCT COALESCE(s.family_id, s.id) AS fam
         FROM identity.auth_session s
        WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.ended_at IS NULL AND s.expires_at > now()
          AND COALESCE(s.family_id, s.id) <> $2::uuid
     ), upd AS (
       UPDATE identity.auth_session s
          SET revoked_at = COALESCE(s.revoked_at, now()), ended_at = now(),
              family_id = COALESCE(s.family_id, s.id)
        WHERE s.user_id = $1 AND s.ended_at IS NULL
          AND COALESCE(s.family_id, s.id) IN (SELECT fam FROM active)
        RETURNING COALESCE(s.family_id, s.id) AS fam, s.user_agent AS "userAgent", s.ip, s.created_at AS "createdAt"
     )
     SELECT DISTINCT ON (fam) fam::text AS fam, "userAgent", ip
       FROM upd ORDER BY fam, "createdAt" DESC`,
    [userId, familyId],
  )) as Array<{ fam: string; userAgent: string | null; ip: string | null }>;
  if (!ended.length) return 0;
  const logs = m.getRepository(ActivityLog);
  await logs.save(
    logs.create({
      actorId: String(userId),
      action: 'user.session.replaced',
      entityType: 'User',
      entityId: String(userId),
      meta: {
        reason: 'single-device',
        sessionId: familyId,
        ended: ended.map((row) => {
          const device = describeAgent(row.userAgent);
          return {
            sessionId: row.fam,
            session: [device.browser, device.os].filter(Boolean).join(' · '),
            sessionIp: row.ip ?? null,
          };
        }),
        ip,
      },
    }),
  );
  return ended.length;
}
