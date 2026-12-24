import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import {
  AddressProblemResultDto,
  ErrorCode,
  LeadOrderReaskedEvent,
  LeadOrderStatus,
  maskPhone,
  OrderViewer,
  OutboxService,
  PROBLEM_ORDER_RULES,
  PROBLEM_ORDERS_DAILY_EVENT,
  ProblemOrderCountsDto,
  ProblemOrderDto,
  ProblemOrderHistoryDto,
  ProblemOrderReason,
  ProblemOrderResolutionDto,
  ProblemOrdersDailyEvent,
  ProblemOrderSource,
  ProblemOrdersPageDto,
  ProblemOrdersQueryDto,
  processOnce,
  runAsLeader,
  tashkentDate,
  UserNamesClient,
} from '@app/common';
import { leadOrderNumber } from './lead-order-status.service';

const ID = /^[1-9]\d{0,18}$/;
const REASONS = new Set<string>(Object.values(ProblemOrderReason));
const DAY_MS = 24 * 60 * 60 * 1000;
/** `lead.order.reasked` iste’molchisi (`checkout.processed_event`). */
export const ORDER_REASKED_CONSUMER = 'checkout.order-reasked';
/** Kunlik jarayon qulfi va cron nomi (BE-03). */
export const PROBLEM_ORDERS_JOB = 'checkout-problem-orders-daily';

/** Holatlar SQL ro‘yxati — enum qiymatlari (qisman indeks shartiga mos bo‘lishi uchun literal). */
const sqlList = (values: readonly string[]) =>
  values.map((value) => `'${value.replace(/'/g, "''")}'`).join(', ');
const EXCLUDED = sqlList(PROBLEM_ORDER_RULES.staleExcluded);
const SIGNAL_OPEN = sqlList(PROBLEM_ORDER_RULES.signalOpen);

/**
 * Muammoli qatorlar (buyurtma × sabab) — ro‘yxat, tablar soni, «Hal qilindi» tekshiruvi va kunlik jarayon uchun bitta
 * ta’rif. Parametrlar: $1 — hozir, $2 — `staleDays + 1` (to‘liq kunlar > 3 ⇔ ≥ 4 × 24 soat), $3 — bitta buyurtma (yoki
 * null).
 *
 * - `o` — ochiq lid buyurtmalari (Yopildi, Bekor qilindi, Qaytib keldi emas); `since` — joriy holatga o‘tgan vaqt: holat
 *   jurnalidagi shu holatga oxirgi qabul qilingan o‘tish, yo‘q bo‘lsa yaratilgan vaqt (admin kartasidagi `statusAt` bilan
 *   bir xil).
 * - «3 kundan ortiq»: `max(since, shu holat davridagi oxirgi «Hal qilindi»)` dan beri ≥ 4 × 24 soat.
 * - Signal sabablari faqat yetkazilmagan buyurtmada (`signalOpen`): saqlangan signallar (operator belgisi, yangi ariza)
 *   va Elchi manzil xatosi — posilka hozir ham FAILED, `DISTRICT_NOT_FOUND` (vaqti — posilka yangilangan vaqt). Oxirgi
 *   «Hal qilindi» dan keyingi signallar hisoblanadi; muammo boshlangani — ularning birinchisi, ko‘rsatiladigani — oxirgisi.
 */
const PROBLEM_ROWS = `
  WITH o AS (
    SELECT so.id, so.status, so.created_at, so.buyer_name, so.customer_phone, so.region_soato,
           so.district_soato, so.delivery_address, so.lead_id, so.source, so.confirmed_by,
           COALESCE(
             (SELECT max(h.created_at) FROM checkout.order_status_history h
               WHERE h.order_id = so.id AND h.accepted AND h.to_status = so.status),
             so.created_at
           ) AS since
      FROM checkout.sales_order so
     WHERE so.source IS NOT NULL
       AND so.status NOT IN (${EXCLUDED})
       AND ($3::bigint IS NULL OR so.id = $3::bigint)
  ),
  stale AS (
    SELECT o.id AS order_id, 'STALE_STATUS'::text AS reason,
           GREATEST(o.since, r.at) AS problem_since,
           'STATUS_HISTORY'::text AS signal_source, o.since AS signal_at, NULL::text AS signal_note,
           NULL::text AS signal_lead_id, NULL::text AS signal_actor_id, 1::bigint AS signal_count
      FROM o
      LEFT JOIN LATERAL (
        SELECT max(x.resolved_at) AS at FROM checkout.problem_order_resolution x
         WHERE x.order_id = o.id AND x.reason = 'STALE_STATUS' AND x.status_since = o.since
      ) r ON true
     WHERE GREATEST(o.since, r.at) <= $1::timestamptz - make_interval(days => $2::int)
  ),
  sig AS (
    SELECT s.order_id, s.reason::text AS reason, s.source::text AS source, s.occurred_at AS at, s.note,
           s.lead_id::text AS lead_id, s.actor_id::text AS actor_id, s.id AS seq
      FROM checkout.order_problem_signal s
      JOIN o ON o.id = s.order_id AND o.status IN (${SIGNAL_OPEN})
    UNION ALL
    SELECT p.sales_order_id, 'ADDRESS_INVALID', 'ELCHI', p.updated_at, p.elchi_error, NULL, NULL, 0
      FROM checkout.parcel p
      JOIN o ON o.id = p.sales_order_id AND o.status IN (${SIGNAL_OPEN})
     WHERE p.elchi_state = 'FAILED' AND starts_with(p.elchi_error, 'DISTRICT_NOT_FOUND:')
  ),
  pending AS (
    SELECT sig.* FROM sig
      LEFT JOIN LATERAL (
        SELECT max(x.resolved_at) AS at FROM checkout.problem_order_resolution x
         WHERE x.order_id = sig.order_id AND x.reason = sig.reason
      ) r ON true
     WHERE r.at IS NULL OR sig.at > r.at
  ),
  signals AS (
    SELECT DISTINCT ON (order_id, reason)
           order_id, reason, min(at) OVER w AS problem_since,
           source AS signal_source, at AS signal_at, note AS signal_note,
           lead_id AS signal_lead_id, actor_id AS signal_actor_id, count(*) OVER w AS signal_count
      FROM pending
    WINDOW w AS (PARTITION BY order_id, reason)
     ORDER BY order_id, reason, at DESC, seq DESC
  ),
  problems AS (
    SELECT * FROM stale
    UNION ALL
    SELECT * FROM signals
  )`;

interface ProblemRow {
  orderId: string;
  reason: ProblemOrderReason;
  status: LeadOrderStatus;
  statusSince: Date;
  daysInStatus: number;
  problemSince: Date;
  signalSource: ProblemOrderSource;
  signalAt: Date;
  signalNote: string | null;
  signalLeadId: string | null;
  signalActorId: string | null;
  signalCount: number;
  buyerName: string | null;
  customerPhone: string | null;
  regionSoato: string | null;
  districtSoato: string | null;
  addressLine: string | null;
  leadId: string | null;
  source: string;
  confirmedById: string | null;
  createdAt: Date;
}

/** Resolve/belgi chaqiruvchisi (gateway tokenidan). */
interface StaffActor {
  id: string;
  role?: string | null;
}

const iso = (value: Date | string) => new Date(value).toISOString();

/**
 * BE-96 (TZ 6.5 BUY-7): muammoli buyurtmalar — nazoratchiga ro‘yxat, «Hal qilindi» va kunlik xabar.
 *
 * Sabablar va manbalari:
 * - «3 kundan ortiq» — checkout holat jurnali (`order_status_history`, BE-18).
 * - «Manzil noto‘g‘ri» — Elchi posilkani yaratmadi: tuman topilmadi (`elchi.parcel.failed` DISTRICT_NOT_FOUND, posilka
 *   hozir ham FAILED) yoki operator/nazoratchi belgisi (`flagAddress`) [taklif].
 * - «Mijoz qayta so‘ragan» — lead-service: ochiq buyurtmasi bor raqamdan yangi ariza (`lead.order.reasked`) [taklif].
 *
 * Ro‘yxat so‘rov paytida hisoblanadi (doim yangi); kunlik jarayon (08:00 Toshkent [taklif], bitta nusxada) shu ro‘yxat
 * sonlarini nazoratchilarga panel xabari qilib yuboradi — kuniga bir marta (`problem_order_run`, outbox, `eventId`).
 */
@Injectable()
export class ProblemOrdersService {
  private readonly logger = new Logger(ProblemOrdersService.name);
  /** Joriy vaqt (testda almashtiriladi). */
  clock: () => Date = () => new Date();

  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
    private readonly names: UserNamesClient,
  ) {}

  async list(query: ProblemOrdersQueryDto = {}): Promise<ProblemOrdersPageDto> {
    const reason = query?.reason ? this.reasonOf(query.reason) : null;
    const page = this.positive(query?.page, 1, 1_000_000);
    const limit = this.positive(query?.limit, 20, 100);
    const now = this.clock();
    const counts = await this.counts(this.dataSource.manager, now);
    const total = reason
      ? counts[reason]
      : counts.STALE_STATUS + counts.ADDRESS_INVALID + counts.CUSTOMER_REASKED;
    const rows = await this.rows(this.dataSource.manager, now, {
      reason,
      limit,
      offset: (page - 1) * limit,
    });
    return {
      items: rows.map((row) => this.view(row)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      counts,
      asOf: now.toISOString(),
    };
  }

  /**
   * «Hal qilindi» — izoh majburiy; tarixda kim, qachon, holat. Buyurtma shu sabab bo‘yicha hozir ro‘yxatda bo‘lmasa
   * (allaqachon hal qilingan yoki muammo yo‘q) — 409. Hal qilingani qayta chiqmaydi: «3 kundan ortiq» — holat o‘zgarmasa
   * keyingi 3 kun (hisob shu paytdan qayta boshlanadi), signal sabablari — yangi signal kelmaguncha.
   */
  async resolve(input: {
    orderId: string;
    reason: ProblemOrderReason;
    note: string;
    actor: StaffActor;
  }): Promise<ProblemOrderResolutionDto> {
    const orderId = this.orderIdOf(input?.orderId);
    const reason = this.reasonOf(input?.reason);
    const note = this.noteOf(input?.note);
    const actor = this.actorOf(input?.actor);
    const now = this.clock();
    const saved = await this.dataSource.transaction(async (manager) => {
      await this.lockOrder(manager, orderId);
      const [active] = await this.rows(manager, now, {
        reason,
        orderId,
        limit: 1,
        offset: 0,
      });
      if (!active)
        throw new ConflictException({
          message:
            'Buyurtma bu sabab bo‘yicha muammoli ro‘yxatda emas (allaqachon hal qilingan yoki muammo yo‘q)',
          errorCode: ErrorCode.INVALID_STATE,
        });
      // holat boshlangan vaqt SQL ichida (JS Date mikrosoniyani yo‘qotadi — keyingi solishtirish aniq bo‘lsin)
      const [row] = (await manager.query(
        `INSERT INTO checkout.problem_order_resolution
           (order_id, reason, note, order_status, status_since, resolved_by, resolved_role, resolved_at)
         SELECT so.id, $2, $3, so.status,
                COALESCE((SELECT max(h.created_at) FROM checkout.order_status_history h
                           WHERE h.order_id = so.id AND h.accepted AND h.to_status = so.status), so.created_at),
                $4, $5, $6
           FROM checkout.sales_order so WHERE so.id = $1
         RETURNING id::text AS id, order_id::text AS "orderId", reason, note, order_status AS "orderStatus",
                   resolved_by::text AS "resolvedBy", resolved_role AS "resolvedRole", resolved_at AS "resolvedAt"`,
        [orderId, reason, note, actor.id, actor.role, now],
      )) as Array<Omit<ProblemOrderResolutionDto, 'resolvedByName'>>;
      return row;
    });
    const name = await this.names.resolve([saved.resolvedBy]);
    this.logger.log(
      `Muammoli buyurtma ${orderId} (${reason}) hal qilindi: ${actor.id}`,
    );
    return this.resolutionView(saved, name);
  }

  /**
   * «Manzil noto‘g‘ri» belgisi [taklif]: operator — faqat o‘zi tasdiqlagan buyurtmaga; nazoratchi va admin — har qandayiga.
   * Faqat yetkazilmagan buyurtma (`signalOpen`), aks holda 409.
   */
  async flagAddress(input: {
    orderId: string;
    note: string;
    actor: StaffActor;
    viewer: OrderViewer;
  }): Promise<AddressProblemResultDto> {
    const orderId = this.orderIdOf(input?.orderId);
    const note = this.noteOf(input?.note);
    const actor = this.actorOf(input?.actor);
    const now = this.clock();
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, orderId);
      if (
        input?.viewer?.kind !== 'ADMIN' &&
        input?.viewer?.kind !== 'SUPERVISOR' &&
        order.confirmedBy !== String(input?.viewer?.userId ?? '')
      )
        throw new NotFoundException(`Buyurtma #${orderId} topilmadi`);
      if (!PROBLEM_ORDER_RULES.signalOpen.includes(order.status))
        throw new ConflictException({
          message:
            'Buyurtma yetkazilgan, rad etilgan yoki yopilgan — manzil belgisi qo‘yilmaydi',
          errorCode: ErrorCode.INVALID_STATE,
        });
      await manager.query(
        `INSERT INTO checkout.order_problem_signal
           (order_id, reason, source, actor_id, actor_role, note, occurred_at)
         VALUES ($1, 'ADDRESS_INVALID', 'OPERATOR', $2, $3, $4, $5)`,
        [orderId, actor.id, actor.role, note, now],
      );
    });
    return {
      orderId,
      reason: ProblemOrderReason.ADDRESS_INVALID,
      source: ProblemOrderSource.OPERATOR,
      at: now.toISOString(),
    };
  }

  /** Buyurtmaning muammo tarixi: «Hal qilindi» (kim, qachon, izoh) va signallar — yangisi tepada. */
  async history(orderIdInput: string): Promise<ProblemOrderHistoryDto> {
    const orderId = this.orderIdOf(orderIdInput);
    const [order] = (await this.dataSource.query(
      `SELECT status FROM checkout.sales_order WHERE id = $1 AND source IS NOT NULL`,
      [orderId],
    )) as Array<{ status: LeadOrderStatus }>;
    if (!order) throw new NotFoundException(`Buyurtma #${orderId} topilmadi`);
    const resolutions = (await this.dataSource.query(
      `SELECT id::text AS id, order_id::text AS "orderId", reason, note, order_status AS "orderStatus",
              resolved_by::text AS "resolvedBy", resolved_role AS "resolvedRole", resolved_at AS "resolvedAt"
         FROM checkout.problem_order_resolution
        WHERE order_id = $1 ORDER BY resolved_at DESC, id DESC`,
      [orderId],
    )) as Array<Omit<ProblemOrderResolutionDto, 'resolvedByName'>>;
    const signals = (await this.dataSource.query(
      `SELECT reason, source, at, note, "leadId", "actorId" FROM (
         SELECT s.reason, s.source, s.occurred_at AS at, s.note, s.lead_id::text AS "leadId",
                s.actor_id::text AS "actorId", s.id AS seq
           FROM checkout.order_problem_signal s WHERE s.order_id = $1
         UNION ALL
         SELECT 'ADDRESS_INVALID', 'ELCHI', p.updated_at, p.elchi_error, NULL, NULL, 0
           FROM checkout.parcel p
          WHERE p.sales_order_id = $1 AND p.elchi_state = 'FAILED'
            AND starts_with(p.elchi_error, 'DISTRICT_NOT_FOUND:')
       ) x ORDER BY at DESC, seq DESC`,
      [orderId],
    )) as Array<{
      reason: ProblemOrderReason;
      source: ProblemOrderSource;
      at: Date;
      note: string | null;
      leadId: string | null;
      actorId: string | null;
    }>;
    const name = await this.names.resolve([
      ...resolutions.map((row) => row.resolvedBy),
      ...signals.map((row) => row.actorId),
    ]);
    return {
      orderId,
      orderNumber: leadOrderNumber(orderId),
      status: order.status,
      resolutions: resolutions.map((row) => this.resolutionView(row, name)),
      signals: signals.map((row) => ({
        reason: row.reason,
        source: row.source,
        at: iso(row.at),
        note: row.note,
        leadId: row.leadId,
        actorId: row.actorId,
        actorName: row.actorId ? name(row.actorId) : null,
      })),
    };
  }

  /**
   * `lead.order.reasked` (lead-service outboxi): ochiq buyurtmasi bor raqamdan yangi ariza. Holat bu yerda qayta
   * tekshiriladi (lid servisidagi holat kechikishi mumkin): buyurtma yetkazilmagan bo‘lsagina signal yoziladi. Takror
   * hodisa — bir marta (`processOnce`), bitta ariza buyurtmaga bir signal (noyob indeks).
   */
  async onReasked(event: LeadOrderReaskedEvent): Promise<void> {
    const orderId = String(event?.orderId ?? '');
    const leadId = String(event?.leadId ?? '');
    const eventId = String(event?.eventId ?? '');
    const at = new Date(String(event?.occurredAt ?? ''));
    if (
      !ID.test(orderId) ||
      !ID.test(leadId) ||
      !eventId ||
      eventId.length > 200 ||
      Number.isNaN(at.getTime())
    ) {
      this.logger.warn(
        `lead.order.reasked tashlandi: noto‘g‘ri hodisa (buyurtma ${orderId || '—'}, lid ${leadId || '—'})`,
      );
      return;
    }
    const done = await processOnce(
      this.dataSource,
      {
        table: 'checkout.processed_event',
        consumer: ORDER_REASKED_CONSUMER,
        eventId,
      },
      async (manager) => {
        const [order] = (await manager.query(
          `SELECT status, lead_id::text AS "leadId" FROM checkout.sales_order
            WHERE id = $1 AND source IS NOT NULL`,
          [orderId],
        )) as Array<{ status: LeadOrderStatus; leadId: string }>;
        if (!order) {
          this.logger.warn(
            `lead.order.reasked: lid buyurtmasi ${orderId} topilmadi (${eventId})`,
          );
          return false;
        }
        // buyurtmaning o‘z lidi — qayta so‘rov emas
        if (order.leadId === leadId) return false;
        if (!PROBLEM_ORDER_RULES.signalOpen.includes(order.status))
          return false;
        const inserted = (await manager.query(
          `INSERT INTO checkout.order_problem_signal (order_id, reason, source, lead_id, occurred_at)
           VALUES ($1, 'CUSTOMER_REASKED', 'LEAD', $2, $3)
           ON CONFLICT (order_id, lead_id) WHERE source = 'LEAD' DO NOTHING
           RETURNING id`,
          [orderId, leadId, at],
        )) as unknown[];
        return inserted.length > 0;
      },
    );
    if (!done.duplicate && done.result)
      this.logger.log(
        `Buyurtma ${orderId}: mijoz qayta so‘radi (lid ${leadId})`,
      );
  }

  /** BUY-7: har kuni 08:00 (Toshkent) [taklif], bitta nusxada (BE-03). */
  @Cron('0 0 8 * * *', { name: PROBLEM_ORDERS_JOB, timeZone: 'Asia/Tashkent' })
  async daily(): Promise<void> {
    const run = await runAsLeader(this.dataSource, PROBLEM_ORDERS_JOB, () =>
      this.runDaily(),
    );
    if (run.ran && run.result.recorded)
      this.logger.log(
        `Muammoli buyurtmalar (${run.result.date}): ${run.result.total} ta`,
      );
  }

  /**
   * Kunlik jarayon: ro‘yxat sonlari va nazoratchilarga xabar hodisasi — bitta tranzaksiyada, kuniga bir marta
   * (`problem_order_run`, Toshkent kuni). Qayta ishga tushsa (boshqa nusxa, qayta urinish) — hech narsa yozmaydi.
   * Muammoli buyurtma yo‘q — xabar yo‘q [taklif].
   */
  async runDaily(): Promise<{
    date: string;
    recorded: boolean;
    total: number;
    counts: ProblemOrderCountsDto;
  }> {
    const now = this.clock();
    const date = tashkentDate(now);
    return this.dataSource.transaction(async (manager) => {
      const counts = await this.counts(manager, now);
      const total = counts.orders;
      const inserted = (await manager.query(
        `INSERT INTO checkout.problem_order_run (run_date, total, counts)
         VALUES ($1, $2, $3) ON CONFLICT (run_date) DO NOTHING RETURNING run_date`,
        [date, total, JSON.stringify(counts)],
      )) as unknown[];
      if (!inserted.length) return { date, recorded: false, total, counts };
      if (total > 0) {
        const payload: ProblemOrdersDailyEvent = {
          eventId: `problem-orders:${date}`,
          date,
          total,
          counts: {
            [ProblemOrderReason.STALE_STATUS]: counts.STALE_STATUS,
            [ProblemOrderReason.ADDRESS_INVALID]: counts.ADDRESS_INVALID,
            [ProblemOrderReason.CUSTOMER_REASKED]: counts.CUSTOMER_REASKED,
          },
          occurredAt: now.toISOString(),
        };
        await this.outbox.record(
          {
            aggregateType: 'problem_orders',
            aggregateId: date,
            eventType: PROBLEM_ORDERS_DAILY_EVENT,
            payload: payload as unknown as Record<string, unknown>,
          },
          manager,
        );
      }
      return { date, recorded: true, total, counts };
    });
  }

  /** Tablar soni va muammoli buyurtmalar (bir nechta sababli — bir marta). */
  async counts(
    manager: EntityManager,
    now: Date,
  ): Promise<ProblemOrderCountsDto> {
    const [row] = (await manager.query(
      `${PROBLEM_ROWS}
       SELECT count(*) FILTER (WHERE reason = 'STALE_STATUS')::int AS "STALE_STATUS",
              count(*) FILTER (WHERE reason = 'ADDRESS_INVALID')::int AS "ADDRESS_INVALID",
              count(*) FILTER (WHERE reason = 'CUSTOMER_REASKED')::int AS "CUSTOMER_REASKED",
              count(DISTINCT order_id)::int AS orders
         FROM problems`,
      [now, PROBLEM_ORDER_RULES.staleDays + 1, null],
    )) as ProblemOrderCountsDto[];
    return row;
  }

  private async rows(
    manager: EntityManager,
    now: Date,
    filter: {
      reason: ProblemOrderReason | null;
      orderId?: string;
      limit: number;
      offset: number;
    },
  ): Promise<ProblemRow[]> {
    return (await manager.query(
      `${PROBLEM_ROWS}
       SELECT r.order_id::text AS "orderId", r.reason, o.status, o.since AS "statusSince",
              GREATEST(0, floor(extract(epoch FROM ($1::timestamptz - o.since)) / 86400))::int AS "daysInStatus",
              r.problem_since AS "problemSince", r.signal_source AS "signalSource", r.signal_at AS "signalAt",
              r.signal_note AS "signalNote", r.signal_lead_id AS "signalLeadId",
              r.signal_actor_id AS "signalActorId", r.signal_count::int AS "signalCount",
              o.buyer_name AS "buyerName", o.customer_phone AS "customerPhone",
              o.region_soato AS "regionSoato", o.district_soato AS "districtSoato",
              o.delivery_address AS "addressLine", o.lead_id::text AS "leadId", o.source,
              o.confirmed_by::text AS "confirmedById", o.created_at AS "createdAt"
         FROM problems r JOIN o ON o.id = r.order_id
        WHERE ($4::text IS NULL OR r.reason = $4::text)
        ORDER BY r.problem_since, r.order_id, r.reason
        LIMIT $5 OFFSET $6`,
      [
        now,
        PROBLEM_ORDER_RULES.staleDays + 1,
        filter.orderId ?? null,
        filter.reason,
        filter.limit,
        filter.offset,
      ],
    )) as ProblemRow[];
  }

  /** Ro‘yxat qatori: telefon niqoblangan, manzil satri faqat «Manzil noto‘g‘ri» da [taklif]. */
  private view(row: ProblemRow): ProblemOrderDto {
    return {
      orderId: row.orderId,
      orderNumber: leadOrderNumber(row.orderId),
      reason: row.reason,
      status: row.status,
      statusSince: iso(row.statusSince),
      daysInStatus: Number(row.daysInStatus),
      problemSince: iso(row.problemSince),
      signal: {
        source: row.signalSource,
        at: iso(row.signalAt),
        note: row.signalNote,
        leadId: row.signalLeadId,
        actorId: row.signalActorId,
      },
      signalCount: Number(row.signalCount),
      customer: {
        name: row.buyerName ?? '',
        phoneMasked: maskPhone(row.customerPhone),
        regionSoato: row.regionSoato,
        districtSoato: row.districtSoato,
        addressLine:
          row.reason === ProblemOrderReason.ADDRESS_INVALID
            ? row.addressLine
            : null,
      },
      leadId: row.leadId,
      source: row.source,
      confirmedById: row.confirmedById,
      createdAt: iso(row.createdAt),
    };
  }

  private resolutionView(
    row: Omit<ProblemOrderResolutionDto, 'resolvedByName'>,
    name: (id: string) => string,
  ): ProblemOrderResolutionDto {
    return {
      id: row.id,
      orderId: row.orderId,
      reason: row.reason,
      note: row.note,
      orderStatus: row.orderStatus,
      resolvedBy: row.resolvedBy,
      resolvedByName: name(row.resolvedBy),
      resolvedRole: row.resolvedRole ?? null,
      resolvedAt: iso(row.resolvedAt),
    };
  }

  /** Lid buyurtmasini qulflaydi (bir vaqtda ikki «Hal qilindi» — ikkinchisi 409). */
  private async lockOrder(
    manager: EntityManager,
    orderId: string,
  ): Promise<{ status: LeadOrderStatus; confirmedBy: string | null }> {
    const [order] = (await manager.query(
      `SELECT status, confirmed_by::text AS "confirmedBy" FROM checkout.sales_order
        WHERE id = $1 AND source IS NOT NULL FOR UPDATE`,
      [orderId],
    )) as Array<{ status: LeadOrderStatus; confirmedBy: string | null }>;
    if (!order) throw new NotFoundException(`Buyurtma #${orderId} topilmadi`);
    return order;
  }

  private orderIdOf(value: unknown): string {
    const id = String(value ?? '');
    if (!ID.test(id)) throw new NotFoundException('Buyurtma topilmadi');
    return id;
  }

  private reasonOf(value: unknown): ProblemOrderReason {
    if (!REASONS.has(String(value)))
      throw new BadRequestException(`Noma’lum sabab: ${String(value)}`);
    return value as ProblemOrderReason;
  }

  private noteOf(value: unknown): string {
    const note = typeof value === 'string' ? value.trim() : '';
    if (note.length < PROBLEM_ORDER_RULES.noteMin)
      throw new BadRequestException('Izoh majburiy');
    if (note.length > PROBLEM_ORDER_RULES.noteMax || note.includes('\0'))
      throw new BadRequestException(
        `Izoh ${PROBLEM_ORDER_RULES.noteMax} belgidan oshmasin`,
      );
    return note;
  }

  private actorOf(actor: StaffActor | undefined): {
    id: string;
    role: string | null;
  } {
    const id = String(actor?.id ?? '');
    if (!ID.test(id))
      throw new BadRequestException('Foydalanuvchi ID si noto‘g‘ri');
    return { id, role: actor?.role ? String(actor.role).slice(0, 20) : null };
  }

  private positive(value: unknown, fallback: number, max: number): number {
    const n = Math.trunc(Number(value));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
  }
}

/** Test va hujjat uchun: «3 kundan ortiq» chegarasi, ms (to‘liq kunlar > `staleDays`). */
export const STALE_AFTER_MS = (PROBLEM_ORDER_RULES.staleDays + 1) * DAY_MS;
