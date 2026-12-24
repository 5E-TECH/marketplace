import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  csvCell,
  LeadOrderStatus,
  OperatorBonusCancelReason,
  OperatorBonusCancellationDto,
  OperatorBonusKind,
  OperatorBonusReportDto,
  OperatorBonusReportRowDto,
  OperatorBonusSettingsDto,
  UserNamesClient,
} from '@app/common';
import { Lead } from './entities';
import { tashkentDayStart } from './lead-schedule';
import { OperatorBonusEmploymentService } from './operator-bonus-employment.service';

/** Yetkazilgandan keyin qaytarilgan buyurtma: bonus bekor (BE-44 qaytarish tasdiqlangach). */
export const RETURNED_AFTER_DELIVERY = new Set<LeadOrderStatus>([
  LeadOrderStatus.RETURNING,
  LeadOrderStatus.RETURNED_GRADED,
]);

const ID = /^\d{1,19}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Operator statistikasidagi «Bonus qaytarib olindi» ro‘yxati chegarasi. */
export const BONUS_CANCELLATIONS_LIMIT = 100;

type Queryable = Pick<EntityManager, 'query'>;

/** UPDATE … RETURNING TypeORM da `[rows, count]` qaytaradi, INSERT … RETURNING — `rows`. */
const rowsOf = <T>(res: unknown): T[] =>
  Array.isArray(res) && Array.isArray(res[0]) ? (res[0] as T[]) : (res as T[]);

/**
 * Bonus shu lid uchun REVOKE_BONUS qarori bilan yopilmagan (BE-51): qaror bekor qilgan doiradagi bonus keyin ham
 * yozilmaydi. Doira — `fraud_action.evidence.scope`: lid (`leadId`) yoki operator + tasdiq davri
 * (`operatorId`, `confirmedFrom`–`confirmedTo`). `l` — lid qatori, `operator` — bonus egasi ifodasi.
 */
const notRevoked = (operator: string) => `NOT EXISTS (
  SELECT 1 FROM lead.fraud_action a
   WHERE a.action = 'REVOKE_BONUS'
     AND (a.evidence->'scope'->>'leadId' = l.id::text
       OR (a.evidence->'scope'->>'leadId' IS NULL
           AND a.evidence->'scope'->>'operatorId' = ${operator}::text
           AND l.confirmed_at >= (a.evidence->'scope'->>'confirmedFrom')::timestamptz
           AND l.confirmed_at < (a.evidence->'scope'->>'confirmedTo')::timestamptz)))`;

/** Bir operatorning davrdagi bonus hisobi (yozilganlar va bekor qilinganlar turlar bo‘yicha). */
export interface OperatorBonusTotals {
  operatorId: string;
  saleCount: number;
  saleEarned: number;
  saleCancelledCount: number;
  saleCancelled: number;
  upsellCount: number;
  upsellEarned: number;
  upsellCancelledCount: number;
  upsellCancelled: number;
  cancelledReturned: number;
  cancelledFraud: number;
}

/**
 * Davr hisobi — operator statistikasi (`GET /operator/stats`) va oylik hisobot (`GET /admin/finance/operator-bonuses`)
 * shu bitta so‘rovdan o‘qiydi (qabul mezoni: hisobot summasi statistikadagi bilan bir xil). Davrda yozilganlar
 * (`earned_at`) va davrda bekor qilinganlar (`cancelled_at`) alohida: bonus qaysi davrda yozilganidan qat’i nazar
 * bekor qilingan davrda ayiriladi — o‘tgan (to‘langan) davr keyin o‘zgarmaydi (BE-45 qoidasi, TC3). BE-81: egasining
 * ish turi hali aniqlanmagan bonus kirmaydi.
 */
export async function bonusTotals(
  db: Queryable,
  start: Date,
  end: Date,
  operatorId?: string,
): Promise<OperatorBonusTotals[]> {
  const params: unknown[] = [start, end];
  if (operatorId) params.push(operatorId);
  const E = `earned_at >= $1 AND earned_at < $2`;
  const C = `cancelled_at >= $1 AND cancelled_at < $2`;
  const kind = (k: OperatorBonusKind, alias: string) => `
      count(*) FILTER (WHERE kind = '${k}' AND ${E})::int AS "${alias}Count",
      coalesce(sum(amount) FILTER (WHERE kind = '${k}' AND ${E}), 0)::text AS "${alias}Earned",
      count(*) FILTER (WHERE kind = '${k}' AND ${C})::int AS "${alias}CancelledCount",
      coalesce(sum(amount) FILTER (WHERE kind = '${k}' AND ${C}), 0)::text AS "${alias}Cancelled",`;
  const rows = (await db.query(
    `SELECT ${kind(OperatorBonusKind.SALE, 'sale')} ${kind(OperatorBonusKind.UPSELL, 'upsell')}
            coalesce(sum(amount) FILTER (WHERE ${C} AND coalesce(cancel_reason, 'RETURNED') = 'RETURNED'), 0)::text AS "cancelledReturned",
            coalesce(sum(amount) FILTER (WHERE ${C} AND cancel_reason = 'FRAUD'), 0)::text AS "cancelledFraud",
            operator_id::text AS "operatorId"
       FROM lead.operator_bonus
      WHERE employment_checked AND ((${E}) OR (${C}))${operatorId ? ' AND operator_id = $3' : ''}
      GROUP BY operator_id
      ORDER BY operator_id`,
    params,
  )) as Array<Record<keyof OperatorBonusTotals, string | number>>;
  return rows.map((r) => ({
    operatorId: String(r.operatorId),
    saleCount: Number(r.saleCount),
    saleEarned: Number(r.saleEarned),
    saleCancelledCount: Number(r.saleCancelledCount),
    saleCancelled: Number(r.saleCancelled),
    upsellCount: Number(r.upsellCount),
    upsellEarned: Number(r.upsellEarned),
    upsellCancelledCount: Number(r.upsellCancelledCount),
    upsellCancelled: Number(r.upsellCancelled),
    cancelledReturned: Number(r.cancelledReturned),
    cancelledFraud: Number(r.cancelledFraud),
  }));
}

/** Bonusi yo‘q operator uchun nol hisob. */
export const emptyBonusTotals = (operatorId: string): OperatorBonusTotals => ({
  operatorId,
  saleCount: 0,
  saleEarned: 0,
  saleCancelledCount: 0,
  saleCancelled: 0,
  upsellCount: 0,
  upsellEarned: 0,
  upsellCancelledCount: 0,
  upsellCancelled: 0,
  cancelledReturned: 0,
  cancelledFraud: 0,
});

/** Hisobot qatori (sof summalar statistikadagi `salesBonus` va `upsellBonus` bilan bir xil formula). */
export function bonusReportRow(
  t: OperatorBonusTotals,
  operatorName: string | null,
): OperatorBonusReportRowDto {
  const salesBonus = t.saleEarned - t.saleCancelled;
  const upsellBonus = t.upsellEarned - t.upsellCancelled;
  return {
    operatorId: t.operatorId,
    operatorName,
    sales: t.saleCount,
    salesBonusEarned: t.saleEarned,
    upsells: t.upsellCount,
    upsellBonusEarned: t.upsellEarned,
    cancelledCount: t.saleCancelledCount + t.upsellCancelledCount,
    cancelled: t.saleCancelled + t.upsellCancelled,
    cancelledReturned: t.cancelledReturned,
    cancelledFraud: t.cancelledFraud,
    salesBonus,
    upsellBonus,
    total: salesBonus + upsellBonus,
  };
}

/** Oy (`YYYY-MM`) — Toshkent vaqti bo‘yicha [1-kun 00:00; keyingi oy 1-kun 00:00). */
export function monthPeriod(
  month: unknown,
  now = new Date(),
): {
  month: string;
  from: string;
  to: string;
  start: Date;
  end: Date;
  closed: boolean;
} {
  const m = String(month ?? '');
  if (!MONTH.test(m))
    throw new BadRequestException({ message: ['month: YYYY-MM kerak'] });
  const [y, mo] = m.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const start = tashkentDayStart(`${m}-01`);
  const end = tashkentDayStart(`${m}-${String(lastDay).padStart(2, '0')}`, 1);
  return {
    month: m,
    from: `${m}-01`,
    to: `${m}-${String(lastDay).padStart(2, '0')}`,
    start,
    end,
    closed: end.getTime() <= now.getTime(),
  };
}

/** CSV (UTF-8 BOM, «;») — Excel uchun, qatorlar JSON dagi `items` va oxirida «Jami» (S1–S3 hisobotidagi tartib). */
export function operatorBonusCsv(r: OperatorBonusReportDto): {
  fileName: string;
  content: string;
} {
  const header = [
    'Operator ID',
    'Operator',
    'Sotuvlar',
    'Sotuv bonusi (yozilgan), so‘m',
    'Upsell tovarlar',
    'Upsell bonusi (yozilgan), so‘m',
    'Bekor qilingan',
    'Bekor qilingan, so‘m',
    'shundan qaytarish, so‘m',
    'shundan firibgarlik, so‘m',
    'Sotuv bonusi (sof), so‘m',
    'Upsell bonusi (sof), so‘m',
    'Jami, so‘m',
  ];
  // matn — csvCell (formula himoyasi); son — xom butun son (manfiy summa `'-5000` bo‘lib qolmasin)
  const line = (x: OperatorBonusReportRowDto, label?: string) =>
    [
      csvCell(x.operatorId ?? ''),
      csvCell(label ?? x.operatorName ?? ''),
      x.sales,
      x.salesBonusEarned,
      x.upsells,
      x.upsellBonusEarned,
      x.cancelledCount,
      x.cancelled,
      x.cancelledReturned,
      x.cancelledFraud,
      x.salesBonus,
      x.upsellBonus,
      x.total,
    ].join(';');
  return {
    fileName: `operator-bonus_${r.month}.csv`,
    content:
      '\ufeff' +
      [
        header.join(';'),
        ...r.items.map((x) => line(x)),
        line(r.totals, 'Jami'),
      ].join('\r\n') +
      '\r\n',
  };
}

/** REVOKE_BONUS doirasi (BE-51): bitta lid yoki operatorning tasdiq davri. */
export type BonusRevokeScope =
  | { leadId: string }
  | { operatorId: string; confirmedFrom: Date; confirmedTo: Date };

export interface RevokedBonus {
  id: string;
  kind: OperatorBonusKind;
  leadId: string;
  orderId: string | null;
  operatorId: string;
  amount: number;
}

/**
 * Firibgarlik qarori (REVOKE_BONUS) — doiradagi hali bekor qilinmagan bonuslar (sotuv va upsell) bekor: `FRAUD`, kim va
 * qaysi hodisa bilan. Bekor qilish qaror paytida — qaror oyida ayiriladi, o‘tgan oy hisoboti o‘zgarmaydi. Tranzaksiyani
 * chaqiruvchi (fraud.service `decide`) ochadi.
 */
export async function revokeOperatorBonuses(
  m: Queryable,
  input: {
    scope: BonusRevokeScope;
    incidentId: string;
    actorId: string | null;
    at: Date;
  },
): Promise<RevokedBonus[]> {
  const params: unknown[] = [
    input.at,
    input.actorId && ID.test(input.actorId) ? input.actorId : null,
    input.incidentId,
  ];
  let where: string;
  if ('leadId' in input.scope) {
    params.push(input.scope.leadId);
    where = 'b.lead_id = $4';
  } else {
    params.push(
      input.scope.operatorId,
      input.scope.confirmedFrom,
      input.scope.confirmedTo,
    );
    where =
      'b.operator_id = $4 AND l.confirmed_at >= $5 AND l.confirmed_at < $6';
  }
  const rows = rowsOf<Record<keyof RevokedBonus, string>>(
    await m.query(
      `UPDATE lead.operator_bonus b
          SET cancelled_at = $1, cancel_reason = 'FRAUD', cancelled_by = $2, cancel_incident_id = $3
         FROM lead.lead l
        WHERE l.id = b.lead_id AND b.cancelled_at IS NULL AND ${where}
        RETURNING b.id::text AS id, b.kind, b.lead_id::text AS "leadId", b.order_id::text AS "orderId",
                  b.operator_id::text AS "operatorId", b.amount::text AS amount`,
      params,
    ),
  );
  return rows
    .map((r) => ({
      id: r.id,
      kind: r.kind as OperatorBonusKind,
      leadId: r.leadId,
      orderId: r.orderId ?? null,
      operatorId: r.operatorId,
      amount: Number(r.amount),
    }))
    .sort((a, b) => Number(a.id) - Number(b.id));
}

/**
 * Operator bonuslari (`lead.operator_bonus`):
 * - BE-45 TC6 (ega qarori 2026-11-28, EQ-14) — upsell: har qo‘shilgan boshqa tovar (lid qatori `is_upsell`) — bitta
 *   bonus, qatorni qo‘shgan operatorga (`added_by`).
 * - BE-51 (14-qoida) — sotuv: buyurtmani tasdiqlagan operatorga (`lead.confirmed_by`; lid avval boshqa operatorda
 *   bo‘lgan bo‘lsa ham — bonus egasi avvalgi egasi emas), bir buyurtmaga bitta [taklif].
 * - Ikkalasi ham mijoz olganda (birinchi «yetkazildi») yoziladi; summa — shu paytdagi sozlama; 0 bo‘lsa yozilmaydi.
 * - Rad etilgan (mijoz olmagan) buyurtmada bonus yo‘q; yetkazilgandan keyin qaytarilsa — bekor (RETURNED). Firibgarlik
 *   qarori REVOKE_BONUS — bekor (FRAUD), doiradagi hali yozilmaganlari keyin ham yozilmaydi.
 * - Ish haqi bilan to‘lanadi (TZ 2.5) — tizim faqat hisoblab ko‘rsatadi (operator statistikasi, oylik hisobot). Davr
 *   hisobi: o‘sha davrda yozilgan bonuslar minus o‘sha davrda bekor qilinganlari — o‘tgan (to‘langan) davr keyin
 *   o‘zgarmaydi, qaytarish qaytarilgan davrda ayiriladi.
 * - BE-81: YaTT operatorga ikkala bonus ham yo‘q (`OperatorBonusEmploymentService`).
 */
@Injectable()
export class OperatorBonusService {
  constructor(
    private readonly db: DataSource,
    // BE-51: hisobotda operator va qaror qilgan admin ismi; yo‘q bo‘lsa `#ID`
    @Optional() private readonly names?: UserNamesClient,
    // BE-81: bonus egasi YaTT emasmi; yo‘q bo‘lsa (testlar) — tekshirilmaydi
    @Optional() private readonly employment?: OperatorBonusEmploymentService,
  ) {}

  /** BE-81: lidning yangi bonuslari — YaTT operatorniki o‘chadi. Tranzaksiya yopilgandan keyin chaqiriladi. */
  async resolveEmployment(leadId: string): Promise<void> {
    await this.employment?.resolve(leadId);
  }

  async settings(): Promise<OperatorBonusSettingsDto> {
    const [row] = (await this.db.query(
      `SELECT upsell_bonus::text AS "upsellBonus", sale_bonus::text AS "saleBonus",
              updated_by::text AS "updatedBy", updated_at AS "updatedAt"
         FROM lead.operator_bonus_setting WHERE id = 1`,
    )) as Array<{
      upsellBonus: string;
      saleBonus: string;
      updatedBy: string | null;
      updatedAt: Date | null;
    }>;
    return {
      upsellBonus: Number(row?.upsellBonus ?? 0),
      saleBonus: Number(row?.saleBonus ?? 0),
      updatedBy: row?.updatedBy ?? null,
      updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    };
  }

  /** Yuborilgan summalar o‘zgaradi, yuborilmagani qoladi (BE-51: `saleBonus` qo‘shildi). */
  async updateSettings(
    actorId: string,
    patch: { upsellBonus?: number; saleBonus?: number },
  ): Promise<OperatorBonusSettingsDto> {
    await this.db.query(
      `INSERT INTO lead.operator_bonus_setting (id, upsell_bonus, sale_bonus, updated_by, updated_at)
       VALUES (1, COALESCE($1::bigint, 0), COALESCE($2::bigint, 0), $3, now())
       ON CONFLICT (id) DO UPDATE
         SET upsell_bonus = COALESCE($1::bigint, operator_bonus_setting.upsell_bonus),
             sale_bonus = COALESCE($2::bigint, operator_bonus_setting.sale_bonus),
             updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [
        patch.upsellBonus ?? null,
        patch.saleBonus ?? null,
        ID.test(String(actorId)) ? actorId : null,
      ],
    );
    return this.settings();
  }

  /**
   * Buyurtma yetkazildi — sotuv bonusi (tasdiqlagan operatorga, lidga bitta) va lidning qo‘shimcha qatorlari uchun
   * upsell bonusi (bir qatorga bir marta). Lid qatori qulflangan va saqlangan. Qaytariladi — yozilgan bonuslar soni.
   */
  async earn(manager: EntityManager, lead: Lead, at: Date): Promise<number> {
    if (lead.orderStatus && RETURNED_AFTER_DELIVERY.has(lead.orderStatus))
      return 0; // qaytarish hodisasi «yetkazildi» dan oldin kelgan — bonus yo‘q
    const [setting] = (await manager.query(
      `SELECT sale_bonus::text AS sale, upsell_bonus::text AS upsell
         FROM lead.operator_bonus_setting WHERE id = 1`,
    )) as Array<{ sale: string; upsell: string }>;
    const sale = Number(setting?.sale ?? 0);
    const upsell = Number(setting?.upsell ?? 0);
    let written = 0;
    if (sale > 0) {
      // BE-51: egasi — tasdiqlagan operator; SMS bilan tasdiqlangan sayt buyurtmasida (`confirmed_by` bo‘sh) — yo‘q
      const inserted = (await manager.query(
        `INSERT INTO lead.operator_bonus
           (kind, lead_id, lead_item_id, operator_id, product_id, order_id, amount, earned_at, employment_checked)
         SELECT 'SALE', l.id, NULL, l.confirmed_by, l.product_id, $2, $3, $4, $5
           FROM lead.lead l
          WHERE l.id = $1 AND l.confirmed_by IS NOT NULL AND ${notRevoked('l.confirmed_by')}
         ON CONFLICT (lead_id) WHERE kind = 'SALE' DO NOTHING
         RETURNING id`,
        [lead.id, lead.orderId, sale, at, !this.employment],
      )) as unknown[];
      written += inserted.length;
    }
    if (upsell > 0) {
      const inserted = (await manager.query(
        `INSERT INTO lead.operator_bonus
           (kind, lead_id, lead_item_id, operator_id, product_id, order_id, amount, earned_at, employment_checked)
         SELECT 'UPSELL', i.lead_id, i.id, i.added_by, i.product_id, $2, $3, $4, $5
           FROM lead.lead_item i JOIN lead.lead l ON l.id = i.lead_id
          WHERE i.lead_id = $1 AND i.is_upsell AND i.added_by IS NOT NULL AND ${notRevoked('i.added_by')}
         ON CONFLICT (kind, lead_item_id) DO NOTHING
         RETURNING id`,
        [lead.id, lead.orderId, upsell, at, !this.employment],
      )) as unknown[];
      written += inserted.length;
    }
    return written;
  }

  /**
   * Birinchi ishlangan hodisa keyingi holat bo‘lsa (REMITTED oldin kelgan), bonus kuni — haqiqiy yetkazilgan kun.
   * BE-51: faqat shu oy ichida — oldingi (yopilgan, to‘langan) oyga ko‘chirilmaydi.
   */
  async alignEarnedAt(
    manager: EntityManager,
    leadId: string,
    deliveredAt: Date,
  ): Promise<void> {
    await manager.query(
      `UPDATE lead.operator_bonus SET earned_at = $2
        WHERE lead_id = $1 AND earned_at > $2 AND cancelled_at IS NULL
          AND to_char(earned_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM')
              = to_char($2::timestamptz AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM')`,
      [leadId, deliveredAt],
    );
  }

  /** Yetkazilgan buyurtma qaytarildi — bonuslar (sotuv va upsell) bekor, qaytarish paytida (qayta yozilmaydi). */
  async cancel(
    manager: EntityManager,
    leadId: string,
    at: Date,
  ): Promise<void> {
    await manager.query(
      `UPDATE lead.operator_bonus SET cancelled_at = $2, cancel_reason = '${OperatorBonusCancelReason.RETURNED}'
        WHERE lead_id = $1 AND cancelled_at IS NULL`,
      [leadId, at],
    );
  }

  /** Operator statistikasi: shu davrda bekor qilingan bonuslari (yangisi birinchi). */
  async cancellations(
    operatorId: string,
    start: Date,
    end: Date,
  ): Promise<OperatorBonusCancellationDto[]> {
    const rows = (await this.db.query(
      `SELECT b.kind, b.lead_id::text AS "leadId", b.order_id::text AS "orderId", b.amount::text AS amount,
              l.confirmed_at AS "confirmedAt", b.cancelled_at AS "cancelledAt",
              coalesce(b.cancel_reason, 'RETURNED') AS reason,
              i.rule, b.cancelled_by::text AS "cancelledBy"
         FROM lead.operator_bonus b
         JOIN lead.lead l ON l.id = b.lead_id
         LEFT JOIN lead.fraud_incident i ON i.id = b.cancel_incident_id
        WHERE b.operator_id = $1 AND b.employment_checked AND b.cancelled_at >= $2 AND b.cancelled_at < $3
        ORDER BY b.cancelled_at DESC, b.id DESC
        LIMIT ${BONUS_CANCELLATIONS_LIMIT}`,
      [operatorId, start, end],
    )) as Array<{
      kind: OperatorBonusKind;
      leadId: string;
      orderId: string | null;
      amount: string;
      confirmedAt: Date | null;
      cancelledAt: Date;
      reason: OperatorBonusCancelReason;
      rule: string | null;
      cancelledBy: string | null;
    }>;
    const name = await this.nameOf(rows.map((r) => r.cancelledBy));
    return rows.map((r) => ({
      kind: r.kind,
      leadId: r.leadId,
      orderId: r.orderId,
      amount: Number(r.amount),
      confirmedAt: r.confirmedAt ? new Date(r.confirmedAt).toISOString() : null,
      cancelledAt: new Date(r.cancelledAt).toISOString(),
      reason: r.reason,
      rule: r.reason === OperatorBonusCancelReason.FRAUD ? r.rule : null,
      decidedBy: r.cancelledBy ? name(r.cancelledBy) : null,
    }));
  }

  /**
   * BE-51: oylik bonus hisoboti (moliya ish haqi uchun oladi, TZ 2.5-5): operator, sotuv soni, bonus, bekor qilingan.
   * Har operatorning sof summalari — `GET /operator/stats` (shu oy davri) bilan bir xil (`bonusTotals`).
   */
  async report(
    query: { month?: unknown } | undefined,
    now = new Date(),
  ): Promise<OperatorBonusReportDto> {
    const p = monthPeriod(query?.month, now);
    const totals = await bonusTotals(this.db, p.start, p.end);
    const name = await this.nameOf(totals.map((t) => t.operatorId));
    const items = totals.map((t) => bonusReportRow(t, name(t.operatorId)));
    const sum = (k: keyof OperatorBonusReportRowDto) =>
      items.reduce((acc, x) => acc + Number(x[k] ?? 0), 0);
    const settings = await this.settings();
    return {
      month: p.month,
      from: p.from,
      to: p.to,
      closed: p.closed,
      generatedAt: now.toISOString(),
      saleBonusSetting: settings.saleBonus,
      upsellBonusSetting: settings.upsellBonus,
      items,
      totals: {
        operatorId: null,
        operatorName: null,
        sales: sum('sales'),
        salesBonusEarned: sum('salesBonusEarned'),
        upsells: sum('upsells'),
        upsellBonusEarned: sum('upsellBonusEarned'),
        cancelledCount: sum('cancelledCount'),
        cancelled: sum('cancelled'),
        cancelledReturned: sum('cancelledReturned'),
        cancelledFraud: sum('cancelledFraud'),
        salesBonus: sum('salesBonus'),
        upsellBonus: sum('upsellBonus'),
        total: sum('total'),
      },
    };
  }

  async csv(
    query: { month?: unknown } | undefined,
    now = new Date(),
  ): Promise<{ fileName: string; content: string }> {
    return operatorBonusCsv(await this.report(query, now));
  }

  private async nameOf(
    ids: Array<string | null>,
  ): Promise<(id: string) => string> {
    return this.names ? this.names.resolve(ids) : (id: string) => `#${id}`;
  }
}
