import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  CatalogOfferSnapshot,
  isLeadBigintId,
  LeadErrorCode,
  LeadStatus,
  LeadTransferDto,
  OperatorWorkState,
  RedListDto,
  RedListItemDto,
  RedListReason,
  TransferLeadDto,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';
import {
  DistributionIdentityClient,
  transferRefusal,
} from './distribution-identity.client';
import { Lead, LeadHistory, OperatorState } from './entities';
import {
  bookingUntil,
  callbackGraceStart,
  QUEUE_RULES,
  QueueRules,
  tashkentDayStart,
  tashkentParts,
} from './lead-schedule';
import {
  leadRuleTimeline,
  LeadRuleSettingsService,
} from './lead-rule-settings.service';
// BE-141: bog‘langan lidlar birga o‘tkaziladi
import { activeBookings, lockLead } from './lead-links';
import { visibleTo } from './lead-distribution';

/** TZ 9-bo‘lim «Real vaqt»: 10 daqiqadan ortiq kutgan yangi lidlar qizil ro‘yxatga tushadi. */
export const RED_LIST_NEW_WAIT_MINUTES = 10;
const MINUTE = 60_000;
const TRANSFERABLE = [LeadStatus.NEW, LeadStatus.CALLBACK, LeadStatus.BOOKED];

/** Umumiy navbat (7-qoida tartibi, `LeadQueueService.pick` bilan bir xil): avval vaqti kelgan qayta qo‘ng‘iroqlar, keyin eng yangi lidlar. */
const QUEUE_SQL = `
  SELECT l.id, row_number() OVER (ORDER BY q.grp, q.k1, q.k2 DESC, l.id DESC) AS pos
    FROM lead.lead l
    CROSS JOIN LATERAL (
      SELECT CASE WHEN l.status = 'CALLBACK' THEN 0 ELSE 1 END AS grp,
             CASE WHEN l.status = 'CALLBACK' THEN l.next_attempt_at END AS k1,
             CASE WHEN l.status = 'NEW' THEN l.created_at END AS k2
    ) q
   WHERE l.is_deleted = false AND l.review_reason IS NULL AND l.merged_into_id IS NULL
     AND (
       (l.status = 'CALLBACK' AND l.next_attempt_at <= $1
         AND (l.operator_id IS NULL OR l.next_attempt_at <= $2))
       OR (l.status = 'NEW' AND (l.next_attempt_at IS NULL OR l.next_attempt_at <= $1))
     )`;

/**
 * Berilgan lidlarning umumiy navbatdagi o‘rni (BE-25, FE-26): navbatda bo‘lmagan lid natijada yo‘q. `rules` — shu
 * paytda kuchga kirgan qoidalar (BE-48; 4-qoida kutish vaqti).
 */
export async function queuePositions(
  manager: EntityManager,
  leadIds: string[],
  now: Date,
  rules: Pick<QueueRules, 'callbackGraceMinutes'> = QUEUE_RULES,
): Promise<Map<string, number>> {
  if (!leadIds.length) return new Map();
  const grace = callbackGraceStart(now, rules);
  const rows = (await manager.query(
    `SELECT q.id::text AS id, q.pos::int AS pos FROM (${QUEUE_SQL}) q WHERE q.id = ANY($3::bigint[])`,
    [now, grace, leadIds],
  )) as Array<{ id: string; pos: number }>;
  return new Map(rows.map((r) => [r.id, r.pos]));
}

/**
 * Nazoratchi paneli (OPR-8; BE-35): qizil ro‘yxat va lidni boshqa operatorga o‘tkazish.
 * Qizil ro‘yxat so‘rov paytida hisoblanadi — har daqiqadagi yangilash (OPR-8 qabul mezoni) ekran so‘rovi bilan.
 */
@Injectable()
export class LeadSupervisorService {
  constructor(
    private readonly db: DataSource,
    private readonly catalog: CatalogOfferClient,
    // BE-48: 4, 5, 6-qoidalar raqamlari superadmin sozlamasidan (ulanmagan bo‘lsa — kod sukuti)
    @Optional() private readonly rules?: LeadRuleSettingsService,
    // BE-80: lid faqat faol va lid bilan ishlaydigan roldagi (`LEAD_WORK_ROLES`) hisobga o‘tkaziladi
    @Optional() private readonly identity?: DistributionIdentityClient,
  ) {}

  /**
   * Qizil ro‘yxat (TZ 9: vaqti o‘tgan qo‘ng‘iroqlar va 10 daqiqadan ortiq kutgan yangi lidlar; dizayn E-Nazoratchi-Qizil):
   * - yangi lid — navbatda (`NEW`), kutish boshi (ariza yoki qayta ochilish vaqti) 10 daqiqadan oldin;
   * - rejalashtirilgan qo‘ng‘iroq — mijoz aytgan vaqt (operatori bor `CALLBACK`) o‘tgan.
   * Avtomatik qayta urinishlar (javob bermadi) kirmaydi [taklif]: ular navbatning boshida turadi.
   * Tekshiruvdagi va dublikat lidlar kirmaydi. Eng uzoq kutayotgani tepada.
   */
  async redList(now = new Date()): Promise<RedListDto> {
    const rules = (await leadRuleTimeline(this.rules)).at(now);
    const grace = callbackGraceStart(now, rules);
    const newBefore = new Date(
      now.getTime() - RED_LIST_NEW_WAIT_MINUTES * MINUTE,
    );
    const rows = (await this.db.query(
      `WITH queue AS (${QUEUE_SQL})
       SELECT l.id::text AS id, l.name, l.product_id::text AS "productId", l.status, l.attempts,
              l.operator_id::text AS "operatorId", s.state AS "operatorState", q.pos::int AS pos,
              CASE WHEN l.status = 'NEW' THEN 'NEW_WAITING' ELSE 'CALLBACK_OVERDUE' END AS reason,
              CASE WHEN l.status = 'NEW' THEN COALESCE(l.next_attempt_at, l.created_at) ELSE l.next_attempt_at END AS since
         FROM lead.lead l
         LEFT JOIN queue q ON q.id = l.id
         LEFT JOIN lead.operator_state s ON s.operator_id = l.operator_id
        WHERE l.is_deleted = false AND l.review_reason IS NULL AND l.merged_into_id IS NULL
          AND (
            (l.status = 'NEW' AND COALESCE(l.next_attempt_at, l.created_at) <= $3)
            OR (l.status = 'CALLBACK' AND l.operator_id IS NOT NULL AND l.next_attempt_at < $1)
          )
        ORDER BY since ASC, l.id ASC`,
      [now, grace, newBefore],
    )) as Array<{
      id: string;
      name: string;
      productId: string;
      status: LeadStatus;
      attempts: number;
      operatorId: string | null;
      operatorState: OperatorWorkState | null;
      pos: number | null;
      reason: RedListReason;
      since: Date;
    }>;
    const [{ size }] = (await this.db.query(
      `SELECT count(*)::int AS size FROM (${QUEUE_SQL}) queue`,
      [now, grace],
    )) as Array<{ size: number }>;
    const names = await this.productNames(rows.map((r) => r.productId));
    const items: RedListItemDto[] = rows.map((r) => {
      const since = new Date(r.since);
      const inQueue = r.pos !== null;
      return {
        leadId: r.id,
        customerName: r.name,
        productId: r.productId,
        productName: names.get(r.productId) ?? '',
        reason: r.reason,
        status: r.status,
        since,
        waitingMinutes: Math.floor((now.getTime() - since.getTime()) / MINUTE),
        operatorId: r.operatorId,
        operatorState: r.operatorId
          ? (r.operatorState ?? OperatorWorkState.OFFLINE)
          : null,
        queuePosition: inQueue ? r.pos : null,
        returnsToQueueAt:
          r.reason === RedListReason.CALLBACK_OVERDUE && !inQueue
            ? new Date(since.getTime() + rules.callbackGraceMinutes * MINUTE)
            : null,
        attempts: r.attempts,
      };
    });
    return {
      generatedAt: now,
      queueSize: size,
      newWaiting: items.filter((i) => i.reason === RedListReason.NEW_WAITING)
        .length,
      callbackOverdue: items.filter(
        (i) => i.reason === RedListReason.CALLBACK_OVERDUE,
      ).length,
      items,
    };
  }

  /**
   * Lidni boshqa operatorga o‘tkazish (TZ 3: nazoratchi va admin; dizayn E-Nazoratchi-Qizil):
   * - faqat «Ishda» holatidagi operatorga (tanaffus va oflayn — 409); hisobi faol, roli `LEAD_WORK_ROLES` dan;
   * - lid uning bronlariga tushadi: bron muddati (sukut 10 daqiqa) ichida natija kiritilmasa navbatga qaytadi (5-qoida);
   *   bron 5 ta chegaraga kiradi [taklif, dizayn «1/5 → 2/5»], chegara to‘lgan bo‘lsa — 409 (6-qoida);
   * - navbatdagi, qayta qo‘ng‘iroqdagi va boshqa operator bron qilgan lid o‘tkaziladi; yopilgan, tekshiruvdagi
   *   va dublikat lid — 409;
   * - mijoz aytgan vaqti hali kelmagan qo‘ng‘iroq (4, 8-qoidalar) ham o‘tkaziladi: holati va vaqti saqlanadi, egasi va
   *   eslatmasi yangi operatorda, bron chegarasiga kirmaydi (dizayn admin-lidlar «O‘tkazish — 2 ta lid»; FE-26);
   * - lid tarixiga kim, qachon, kimdan kimga va sabab yoziladi;
   * - BE-141: bog‘langan ochiq lidlar (bitta mijoz) birga o‘tkaziladi, bitta bron sanaladi [taklif].
   * Qulf tartibi `takeNext` bilan bir xil: operator qulfi → «raqam + mahsulot» → lid qatorlari.
   */
  async transfer(
    actorId: string,
    leadId: string,
    dto: TransferLeadDto,
    now = new Date(),
  ): Promise<LeadTransferDto> {
    if (!isLeadBigintId(leadId))
      throw new BadRequestException('leadId noto‘g‘ri');
    if (!isLeadBigintId(dto?.operatorId))
      throw new BadRequestException({ message: ['operatorId noto‘g‘ri'] });
    const target = dto.operatorId;
    const reason = dto.reason?.trim() || null;
    // BE-80: tasdig‘i qaytarilgan (yoki bloklangan) operatorning «Ishda» holati yopilmay qolgan bo‘lishi mumkin
    if (this.identity) {
      const refusal = transferRefusal(await this.identity.user(target));
      if (refusal === 'INACTIVE')
        throw new ConflictException({
          message: 'Operator hisobi faol emas — boshqasini tanlang',
          errorCode: LeadErrorCode.OPERATOR_OFFLINE,
        });
      // roli almashgan operator ham «Ishda» bo‘lib qolishi mumkin — u lidni ocholmaydi
      if (refusal === 'ROLE')
        throw new ConflictException({
          message:
            'Bu xodim endi lid bilan ishlamaydi (roli operator emas) — boshqasini tanlang',
          errorCode: LeadErrorCode.OPERATOR_OFFLINE,
        });
    }
    const rules = (await leadRuleTimeline(this.rules)).at(now);
    return this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `operator:${target}`,
      ]);
      const state = await m
        .getRepository(OperatorState)
        .findOne({ where: { operatorId: target } });
      if (state?.state === OperatorWorkState.BREAK)
        throw new ConflictException({
          message: 'Tanaffusdagi operatorga o‘tkazib bo‘lmaydi',
          errorCode: LeadErrorCode.OPERATOR_ON_BREAK,
        });
      if (state?.state !== OperatorWorkState.ONLINE)
        throw new ConflictException({
          message: 'Oflayn operatorga o‘tkazib bo‘lmaydi',
          errorCode: LeadErrorCode.OPERATOR_OFFLINE,
        });
      const leads = m.getRepository(Lead);
      const locked = await lockLead(m, leadId);
      if (!locked) throw new NotFoundException('Lid topilmadi');
      const { lead } = locked;
      const linked = await visibleTo(
        m,
        target,
        locked.linked.filter((row) => row.reviewReason === null),
      );
      if (
        !TRANSFERABLE.includes(lead.status) ||
        lead.reviewReason !== null ||
        lead.mergedIntoId !== null ||
        (lead.status === LeadStatus.BOOKED && lead.operatorId === target)
      )
        throw new ConflictException({
          message:
            lead.status === LeadStatus.BOOKED && lead.operatorId === target
              ? 'Lid allaqachon shu operatorda'
              : 'Bu lidni o‘tkazib bo‘lmaydi: navbatda yoki operatorda emas',
          errorCode: LeadErrorCode.LEAD_NOT_TRANSFERABLE,
        });
      const fromOperator = lead.operatorId;
      const scheduled =
        lead.status === LeadStatus.CALLBACK &&
        lead.operatorId !== null &&
        lead.nextAttemptAt !== null &&
        lead.nextAttemptAt.getTime() > now.getTime();
      if (scheduled) {
        if (fromOperator === target)
          throw new ConflictException({
            message: 'Lid allaqachon shu operatorda',
            errorCode: LeadErrorCode.LEAD_NOT_TRANSFERABLE,
          });
      } else if ((await activeBookings(m, target)) >= rules.maxNewBookings)
        throw new ConflictException({
          message: `Operatorda ${rules.maxNewBookings} ta bron bor — boshqasini tanlang`,
          errorCode: LeadErrorCode.BOOKING_LIMIT_REACHED,
        });
      const moved = [lead, ...linked].map((row) => ({
        row,
        from: row.status,
        operatorId: row.operatorId,
      }));
      for (const { row } of moved) {
        row.operatorId = target;
        if (scheduled) {
          row.status = LeadStatus.CALLBACK;
          row.nextAttemptAt = lead.nextAttemptAt;
          row.callbackRemindedAt = null; // 8-qoida eslatmasi yangi operatorga ham boradi
          row.bookedUntil = null;
        } else {
          row.status = LeadStatus.BOOKED;
          row.bookedUntil = bookingUntil(now, rules);
        }
        row.bookedFromCallback = false;
        await leads.save(row);
      }
      const history = m.getRepository(LeadHistory);
      const [row] = await history.save(
        moved.map((move) =>
          history.create({
            leadId: move.row.id,
            fromStatus: move.from,
            toStatus: move.row.status,
            actorId,
            field: 'transfer',
            oldValue: { operatorId: move.operatorId },
            newValue: { operatorId: target, reason },
            note: `Boshqa operatorga o‘tkazildi${move.row === lead ? '' : ` (bog‘langan lid #${lead.id} bilan birga)`}: ${move.operatorId ? `#${move.operatorId}` : 'navbat'} → #${target}${reason ? ` (${reason})` : ''}`,
          }),
        ),
      );
      return {
        leadId: lead.id,
        at: row.createdAt,
        fromOperatorId: fromOperator,
        toOperatorId: target,
        actorId,
        reason,
      };
    });
  }

  /** Bir kunda (Toshkent) o‘tkazilgan lidlar — dizayndagi «Bugun boshqa operatorga o‘tkazilgan». */
  async transfers(date?: string, now = new Date()): Promise<LeadTransferDto[]> {
    const day = date ?? todayIn(now);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
      throw new BadRequestException('date YYYY-MM-DD bo‘lishi kerak');
    const rows = (await this.db.query(
      `SELECT lead_id::text AS "leadId", created_at AS at, old_value, new_value, actor_id::text AS "actorId"
         FROM lead.lead_history
        WHERE field = 'transfer' AND created_at >= $1 AND created_at < $2
        ORDER BY created_at DESC, id DESC`,
      [tashkentDayStart(day), tashkentDayStart(day, 1)],
    )) as Array<{
      leadId: string;
      at: Date;
      old_value: { operatorId?: string | null } | null;
      new_value: { operatorId?: string; reason?: string | null } | null;
      actorId: string;
    }>;
    return rows.map((r) => ({
      leadId: r.leadId,
      at: r.at,
      fromOperatorId: r.old_value?.operatorId ?? null,
      toOperatorId: String(r.new_value?.operatorId ?? ''),
      actorId: r.actorId,
      reason: r.new_value?.reason ?? null,
    }));
  }

  private async productNames(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const offers = await this.catalog
      .list({ productIds: [...new Set(ids)] })
      .catch(() => [] as CatalogOfferSnapshot[]);
    return new Map(offers.map((o) => [o.productId, o.name]));
  }
}

const todayIn = (now: Date) => {
  const p = tashkentParts(now);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};
