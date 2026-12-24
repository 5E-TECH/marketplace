import { EntityManager } from 'typeorm';
import { LeadStatus } from '@app/common';
import { Lead, LeadHistory, LeadItem } from './entities';
import { ACTIVE_STATUSES } from './lead-admin-view';
import { loadOperatorDistribution } from './lead-distribution';
import {
  contactDeadline,
  duplicateWindowStart,
  FinishedOrderLink,
  isOrderFinished,
} from './lead-rules';
import { dropUpsellLines } from './lead-upsell.service';
import { ACTIVE_CALL } from './telephony/call.service';

/**
 * BE-141 (9-qoida, ega qarori 2026-12-23): har sotuvchining arizasi o‘z lidi. Shu raqam va mahsulotga turli
 * sotuvchilardan kelgan lidlar bitta guruh (`lead.link_group_id`): bitta operatorga birga beriladi, birga qaytadi va
 * birga o‘tkaziladi; bittasi tasdiqlansa, boshqa sotuvchilarniki «Takror» bilan yopiladi (`closed_as_repeat`).
 *
 * Qulf tartibi hamma joyda bitta: operator qulfi → «raqam + mahsulot» qulfi → lid qatorlari ID bo‘yicha. Guruh tarkibi va
 * a’zolarining umumiy holati faqat «raqam + mahsulot» qulfi ostida o‘zgaradi; «Keyingi lid» esa hech qaysi qulfni
 * kutmaydi (band bo‘lsa keyingi lidga o‘tadi) — shuning uchun o‘zaro kutish yo‘q.
 */

/** «Raqam + mahsulot» advisory lock makoni: lid qabuli (BE-12), sayt (BE-34), admin (BE-35) va guruh amallari. */
export const LOCK_SPACE_LEAD = 2102;

type LeadKey = Pick<Lead, 'phoneE164' | 'productId'>;

const lockKey = (key: LeadKey) => [
  LOCK_SPACE_LEAD,
  `${key.phoneE164}:${key.productId}`,
];

export const lockLeadKey = (m: EntityManager, key: LeadKey): Promise<unknown> =>
  m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', lockKey(key));

/** Kutmasdan: boshqa tranzaksiya shu mijoz va tovar bilan ishlayotgan bo‘lsa — false. */
export async function tryLockLeadKey(
  m: EntityManager,
  key: LeadKey,
): Promise<boolean> {
  const [row] = (await m.query(
    'SELECT pg_try_advisory_xact_lock($1, hashtext($2)) AS ok',
    lockKey(key),
  )) as Array<{ ok: boolean }>;
  return row.ok;
}

const OPEN_SQL = `l.status IN ('NEW', 'BOOKED', 'CALLBACK') AND l.merged_into_id IS NULL AND l.is_deleted = false`;

/** Ochiq lid: natijasi yo‘q (yangi, bron, qayta qo‘ng‘iroq). */
export const isOpenLead = (
  lead: Pick<Lead, 'status' | 'mergedIntoId'>,
): boolean =>
  ACTIVE_STATUSES.includes(lead.status) && lead.mergedIntoId === null;

/** Operatorga beriladigan ochiq lid: tekshiruvdagi (LID-5) ariza guruh bilan birga berilmaydi. */
const isWorkable = (
  lead: Pick<Lead, 'status' | 'mergedIntoId' | 'reviewReason'>,
): boolean => isOpenLead(lead) && lead.reviewReason === null;

/** Qulflangan lid va guruhidagi boshqa ochiq lidlar (tekshiruvdagilari ham). */
export interface LockedLead {
  lead: Lead;
  linked: Lead[];
}

/** Lidni guruhi bilan qulflash: avval «raqam + mahsulot», keyin qatorlar ID bo‘yicha. Yo‘q yoki o‘chirilgan — null. */
export async function lockLead(
  m: EntityManager,
  leadId: string,
): Promise<LockedLead | null> {
  const leads = m.getRepository(Lead);
  const head = await leads.findOne({
    where: { id: leadId, isDeleted: false },
    select: { id: true, phoneE164: true, productId: true },
  });
  if (!head) return null;
  await lockLeadKey(m, head);
  const rows = await leads
    .createQueryBuilder('l')
    .where(
      `(l.id = :id OR (${OPEN_SQL} AND l.link_group_id =
          (SELECT g.link_group_id FROM lead.lead g WHERE g.id = :id)))`,
      { id: head.id },
    )
    .andWhere('l.is_deleted = false')
    .orderBy('l.id', 'ASC')
    .setLock('pessimistic_write')
    .getMany();
  const lead = rows.find((row) => row.id === head.id);
  return lead ? { lead, linked: rows.filter((row) => row !== lead) } : null;
}

/** Operatorning 5 ta chegaraga kiradigan bronlari (6-qoida): bog‘langan guruh — bitta mijoz, bitta bron [taklif]. */
export async function activeBookings(
  m: EntityManager,
  operatorId: string,
): Promise<number> {
  const [row] = (await m.query(
    `SELECT count(DISTINCT COALESCE(link_group_id, id))::int AS n FROM lead.lead
      WHERE operator_id = $1 AND status = 'BOOKED' AND booked_from_callback = false AND is_deleted = false`,
    [operatorId],
  )) as Array<{ n: number }>;
  return row.n;
}

/**
 * Sotuvchining o‘z operatoriga (BE-82 OWN rejimi, sukutda o‘chiq) boshqa sotuvchining lidi berilmaydi: tanlovni o‘z
 * sotuvchisi foydasiga hal qilib qo‘ymasin va begona ma’lumotni ko‘rmasin.
 */
async function visibleTo(
  m: EntityManager,
  operatorId: string,
  leads: Lead[],
): Promise<Lead[]> {
  if (!leads.length) return leads;
  const { ownAffiliateId } = await loadOperatorDistribution(m, operatorId);
  return ownAffiliateId
    ? leads.filter((lead) => lead.affiliateId === ownAffiliateId)
    : leads;
}

/** Shu operator bilan birga yuradigan bog‘langan lidlar: navbatdagi yoki uning o‘zidagi (boshqa operator bronidagi emas). */
export function companionsOf(
  m: EntityManager,
  { linked }: LockedLead,
  operatorId: string,
): Promise<Lead[]> {
  return visibleTo(
    m,
    operatorId,
    linked.filter(
      (lead) =>
        isWorkable(lead) &&
        (lead.status !== LeadStatus.BOOKED || lead.operatorId === operatorId),
    ),
  );
}

/**
 * «Keyingi lid» uchun: tanlangan (qatori qulflangan) lidning guruhi, kutmasdan. null — guruhni hozir berib bo‘lmaydi:
 * bir a’zosi boshqa operator bronida yoki boshqa tranzaksiyada, yoki sotuvchining o‘z operatoriga begona lid tushadi.
 */
export async function takeCompanions(
  m: EntityManager,
  lead: Lead,
  operator: { operatorId: string; ownAffiliateId: string | null },
): Promise<Lead[] | null> {
  if (!lead.linkGroupId) return [];
  const group = () =>
    m
      .getRepository(Lead)
      .createQueryBuilder('l')
      .where(`${OPEN_SQL} AND l.review_reason IS NULL`)
      .andWhere('l.link_group_id = :group AND l.id <> :id', {
        group: lead.linkGroupId,
        id: lead.id,
      });
  const rows = await group()
    .orderBy('l.id', 'ASC')
    .setLock('pessimistic_write')
    .setOnLocked('skip_locked')
    .getMany();
  const { operatorId, ownAffiliateId } = operator;
  if (
    rows.length !== (await group().getCount()) ||
    rows.some(
      (row) =>
        (row.status === LeadStatus.BOOKED && row.operatorId !== operatorId) ||
        (ownAffiliateId !== null && row.affiliateId !== ownAffiliateId),
    )
  )
    return null;
  return rows;
}

/**
 * Shu raqam va mahsulotga BOSHQA sotuvchi(lar)dan kelgan lidlar (sayt — o‘zi alohida «sotuvchi»): ochiqlari (yoshidan
 * qat’i nazar) va 30 kunlik oynadagi oxirgi tasdiqlangani (oyna oxirgi arizadan — 9-qoida). Chaqiruvchi «raqam +
 * mahsulot» qulfini olgan bo‘lishi shart; qatorlar ham qulflanadi (`lock: false` — faqat o‘qish).
 */
export async function otherSellerLeads(
  m: EntityManager,
  key: LeadKey & Pick<Lead, 'affiliateId'> & { id?: string },
  now: Date,
  { lock } = { lock: true },
): Promise<{ open: Lead[]; order: Lead | null }> {
  const qb = m
    .getRepository(Lead)
    .createQueryBuilder('l')
    .where('l.phone_e164 = :phone AND l.product_id = :productId', {
      phone: key.phoneE164,
      productId: key.productId,
    })
    .andWhere('l.affiliate_id IS DISTINCT FROM CAST(:seller AS bigint)', {
      seller: key.affiliateId,
    })
    .andWhere(
      `((${OPEN_SQL}) OR (l.status = 'CONFIRMED' AND l.is_deleted = false AND (l.created_at >= :since OR EXISTS (
          SELECT 1 FROM lead.lead d WHERE d.merged_into_id = l.id AND d.created_at >= :since))))`,
      { since: duplicateWindowStart(now) },
    )
    .orderBy('l.id', 'ASC');
  if (lock) qb.setLock('pessimistic_write');
  if (key.id) qb.andWhere('l.id <> :id', { id: key.id });
  const rows = await qb.getMany();
  return {
    open: rows.filter(isOpenLead),
    order:
      rows.filter((row) => row.status === LeadStatus.CONFIRMED).pop() ?? null,
  };
}

/** Yakunlangan buyurtmali lid — havola uchun (BE-50); buyurtmasi ochiq yoki lid yo‘q — null. */
export const finishedOrderOf = (lead: Lead | null): FinishedOrderLink | null =>
  lead && isOrderFinished(lead.orderStatus)
    ? {
        leadId: lead.id,
        orderId: lead.orderId,
        orderStatus: lead.orderStatus,
      }
    : null;

/**
 * Navbatga tushgan (yangi yoki qayta ochilgan) lidni boshqa sotuvchilarning lidlari bilan bog‘lash: ochiqlari va buyurtmasi
 * hali yakunlanmagan tasdiqlangani (operator «yangi buyurtma» yoki «Takror» ni tanlaydi). Bog‘langan lid operatorda
 * bo‘lsa — yangisi ham darhol o‘shanga: shu bronga yoki mijoz aytgan o‘sha vaqtga [taklif]. Buyurtmasi yakunlangani
 * bog‘lanmaydi — yopilgan xarid (BE-50); uning havolasi javobda qaytadi.
 */
export async function linkOtherSellers(
  m: EntityManager,
  lead: Lead,
  opts: { now: Date; contactDays: number },
): Promise<FinishedOrderLink | null> {
  const { open, order } = await otherSellerLeads(m, lead, opts.now);
  const finished = finishedOrderOf(order);
  const linked = [...open, ...(order && !finished ? [order] : [])];
  if (!linked.length) return finished;

  const history = m.getRepository(LeadHistory);
  const groups = new Set(
    [lead, ...linked].flatMap((row) =>
      row.linkGroupId ? [row.linkGroupId] : [],
    ),
  );
  const candidates = groups.size ? [...groups] : linked.map((row) => row.id);
  const groupId = candidates.reduce((a, b) => (BigInt(b) < BigInt(a) ? b : a));
  await m.query(
    `UPDATE lead.lead SET link_group_id = $1 WHERE id = ANY($2::bigint[]) OR link_group_id = ANY($3::bigint[])`,
    [groupId, [lead.id, ...linked.map((row) => row.id)], [...groups]],
  );
  const known = lead.linkGroupId;
  for (const other of linked) {
    if (known === null || other.linkGroupId !== known)
      await history.save([
        history.create({
          leadId: lead.id,
          fromStatus: lead.status,
          toStatus: lead.status,
          field: 'linked_lead',
          newValue: { leadId: other.id, streamId: other.streamId },
          note:
            other === order
              ? `Mijozning boshqa sahifadan buyurtmasi bor (lid #${other.id}) — bog‘landi: yangi buyurtma yoki «Takror» ni operator tanlaydi (9-qoida)`
              : `Mijoz shu tovarga boshqa sahifadan ham ariza qoldirgan (lid #${other.id}) — bog‘landi (9-qoida)`,
        }),
        history.create({
          leadId: other.id,
          fromStatus: other.status,
          toStatus: other.status,
          field: 'linked_lead',
          newValue: { leadId: lead.id, streamId: lead.streamId },
          note: `Mijoz boshqa sahifadan ham ariza qoldirdi (lid #${lead.id}) — bog‘landi (9-qoida)`,
        }),
      ]);
    other.linkGroupId = groupId;
  }
  lead.linkGroupId = groupId;
  await joinOperator(m, lead, open, opts);
  return finished;
}

/** Bog‘langan lid operatorda bo‘lsa — navbatdagi yangi lid ham o‘shanga (mijozga ikki operator qo‘ng‘iroq qilmasin). */
async function joinOperator(
  m: EntityManager,
  lead: Lead,
  open: Lead[],
  { now, contactDays }: { now: Date; contactDays: number },
): Promise<void> {
  if (lead.status !== LeadStatus.NEW || lead.reviewReason !== null) return;
  const held = open.filter((row) => isWorkable(row) && row.operatorId !== null);
  const host =
    held.find(
      (row) =>
        row.status === LeadStatus.BOOKED &&
        !!row.bookedUntil &&
        row.bookedUntil.getTime() > now.getTime(),
    ) ??
    held.find(
      (row) => row.status === LeadStatus.CALLBACK && row.nextAttemptAt !== null,
    );
  if (!host || !(await visibleTo(m, host.operatorId!, [lead])).length) return;
  lead.status = host.status;
  lead.operatorId = host.operatorId;
  lead.bookedUntil = host.bookedUntil;
  lead.bookedFromCallback = host.bookedFromCallback;
  if (host.status === LeadStatus.CALLBACK || host.bookedFromCallback) {
    lead.nextAttemptAt = host.nextAttemptAt;
    lead.callbackRemindedAt = host.callbackRemindedAt;
    if (host.nextAttemptAt)
      lead.expiresAt = laterOf(
        lead.expiresAt,
        contactDeadline(host.nextAttemptAt, contactDays),
      );
  }
  await m.getRepository(Lead).save(lead);
  const history = m.getRepository(LeadHistory);
  await history.save(
    history.create({
      leadId: lead.id,
      fromStatus: LeadStatus.NEW,
      toStatus: lead.status,
      note:
        host.status === LeadStatus.BOOKED
          ? `Bog‘langan lid #${host.id} operatorda — shu bronga qo‘shildi (9-qoida)`
          : `Bog‘langan lid #${host.id} bo‘yicha mijoz aytgan vaqtga qo‘shildi (9-qoida)`,
    }),
  );
}

/**
 * Lid tasdiqlandi: guruhdagi boshqa sotuvchilarning ochiq lidlari «Takror» bilan yopiladi (haq va postback yo‘q). Boshqa
 * tovari ham bor savat (BE-34) yopilmaydi — tasdiqlangan buyurtmada yo‘q tovar yo‘qolmasin, uni operator hal qiladi
 * [taklif]. Javob — yopilgan lidlar ID si.
 */
export async function closeRepeats(
  m: EntityManager,
  confirmed: Lead,
  linked: Lead[],
): Promise<string[]> {
  const others = linked.filter(
    (lead) => isOpenLead(lead) && lead.affiliateId !== confirmed.affiliateId,
  );
  if (!others.length) return [];
  const goods = await m.getRepository(LeadItem).find({
    where: { leadId: confirmed.id },
    select: { id: true, productId: true },
  });
  const uncovered = (await m.query(
    `SELECT DISTINCT lead_id::text AS id FROM lead.lead_item
      WHERE lead_id = ANY($1::bigint[]) AND NOT is_upsell AND product_id <> ALL($2::bigint[])`,
    [
      others.map((lead) => lead.id),
      [confirmed.productId, ...goods.map((item) => item.productId)],
    ],
  )) as Array<{ id: string }>;
  const kept = new Set(uncovered.map((row) => row.id));
  const history = m.getRepository(LeadHistory);
  const closed: string[] = [];
  for (const lead of others) {
    if (kept.has(lead.id)) continue;
    const from = lead.status;
    markRepeat(lead, confirmed);
    lead.nextAttemptAt = null;
    lead.bookedUntil = null;
    lead.bookedFromCallback = false;
    await m.getRepository(Lead).save(lead);
    await history.save(
      history.create({
        leadId: lead.id,
        fromStatus: from,
        toStatus: lead.status,
        note: `Takror: mijoz bog‘langan arizani (${confirmed.id}) tasdiqladi — haq yozilmaydi`,
      }),
    );
    await dropUpsellLines(m, lead, 'bog‘langan ariza tasdiqlandi');
    closed.push(lead.id);
  }
  return closed;
}

/** `lead` asosiy lid `root` ga qo‘shiladi; sotuvchisi boshqa bo‘lsa — «Takror». */
export function markRepeat(lead: Lead, root: Lead): void {
  lead.status = LeadStatus.MERGED;
  lead.mergedIntoId = root.id;
  lead.closedAsRepeat = lead.affiliateId !== root.affiliateId;
}

/**
 * Guruhdagi lidlar ID si, tasdiqlanganlarisiz (bog‘lanmagan lid — o‘zi). Bitta mijozga qilingan qo‘ng‘iroqlar guruh bo‘yicha
 * sanaladi: 1-qoida zinapoyasi va 13-qoida SMS i ikki lidda ikki marta boshlanmasin.
 */
export async function groupLeadIds(
  m: EntityManager,
  lead: Lead,
): Promise<string[]> {
  if (!lead.linkGroupId) return [lead.id];
  const rows = (await m.query(
    `SELECT id::text AS id FROM lead.lead WHERE id = $1 OR (link_group_id = $2 AND status <> 'CONFIRMED')`,
    [lead.id, lead.linkGroupId],
  )) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/** Lid (`alias`) operatorida shu mijoz bilan suhbat ketmoqda — lidning o‘zida yoki bog‘langan lidda. */
export const groupCallActive = (alias: string): string => `EXISTS (
  SELECT 1 FROM lead.call c
   WHERE c.operator_id = ${alias}.operator_id AND ${ACTIVE_CALL}
     AND (c.lead_id = ${alias}.id
          OR c.lead_id IN (SELECT g.id FROM lead.lead g WHERE g.link_group_id = ${alias}.link_group_id)))`;

export const laterOf = (a: Date | null, b: Date): Date =>
  a && a.getTime() > b.getTime() ? a : b;
