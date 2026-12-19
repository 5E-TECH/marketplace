import { DataSource } from 'typeorm';
import { AdminUserBlockInfoDto } from '@app/common';

interface BlockRow {
  id: string;
  action: string;
  at: Date;
  by: string | null;
  reason: string | null;
}

/**
 * BE-25 (FE-15 §5): admin ro‘yxati va kartasidagi `block` — bloklangan foydalanuvchi uchun oxirgi `user.block` audit
 * yozuvi (undan keyin `user.unblock` bo‘lmasa): vaqt, kim (ism), sabab (`meta.reason`). Operatorlar jamoasi va
 * sotuvchilar ro‘yxatidagi qoida bilan bir xil. Bloklangan, lekin yozuv yo‘q (eski blok) — hamma maydon null;
 * bloklanmagan — `block: null`. Bitta so‘rov (`IDX_activity_log_entity`).
 */
export async function withBlockInfo<
  T extends { id: string | number; isBlocked: boolean },
>(
  ds: Pick<DataSource, 'query'>,
  items: T[],
): Promise<Array<T & { block: AdminUserBlockInfoDto | null }>> {
  const blocked = items.filter((u) => u.isBlocked).map((u) => String(u.id));
  const rows = blocked.length
    ? ((await ds.query(
        `SELECT DISTINCT ON (l.entity_id)
                l.entity_id AS id, l.action, l.created_at AS at, a.name AS by,
                NULLIF(l.meta ->> 'reason', '') AS reason
           FROM identity.activity_log l
           LEFT JOIN identity.users a ON a.id = l.actor_id
          WHERE l.entity_type = 'User' AND l.entity_id = ANY($1::text[])
            AND l.action IN ('user.block', 'user.unblock')
          ORDER BY l.entity_id, l.created_at DESC, l.id DESC`,
        [blocked],
      )) as BlockRow[])
    : [];
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  return items.map((item) => {
    if (!item.isBlocked) return { ...item, block: null };
    const row = byId.get(String(item.id));
    const audited = row?.action === 'user.block';
    return {
      ...item,
      block: {
        at: audited ? row.at : null,
        by: audited ? (row.by ?? null) : null,
        reason: audited ? (row.reason ?? null) : null,
      },
    };
  });
}
