import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  FinanceRemittanceEvent,
  LeadOrderStatus,
  OrderReturnedEvent,
  OrderStatusChangedEvent,
  moneyFromDb,
  moneyOrNull,
  processOnce,
  productLabel,
  returningRows,
  FraudFeeEvent,
} from '@app/common';
import {
  AccountType,
  LineKind,
  SplitError,
  deliveryRounding,
  orderTotals,
  splitDelivered,
} from './split';
import { recordRepeatShare } from './repeat-share';
import { recordOperatorFee } from './operator-fee';

/** Hisob qulfi kalit sinfi [taklif]: 2101/2102 (lead), 2201 (cron), 6303 (payment) band. */
const ACCOUNT_LOCK_CLASS = 2301;
/** Buyurtma qulfi kalit sinfi [taklif]: bir buyurtma hodisalari ketma-ket. */
const ORDER_LOCK_CLASS = 2302;
/** BE-35: `e` yozuvi — sotuvchi (AFFILIATE) yozuvi va lid haqi ushlangan yoki bekor qilingan. */
const FEE_HELD = `EXISTS (
  SELECT 1 FROM finance.journal fj
    JOIN finance.fee_hold fh ON fh.lead_id = fj.lead_id AND fh.status IN ('HELD','CANCELLED')
    JOIN finance.account fa ON fa.id = e.account_id AND fa.type = 'AFFILIATE'
   WHERE fj.id = e.journal_id)`;

export type JournalKind =
  | 'ORDER_DELIVERED'
  | 'ORDER_REFUSED'
  | 'ORDER_REVERSAL'
  | 'ELCHI_SETTLEMENT'
  | 'WITHDRAWAL_PAID'
  | 'WHOLESALER_PAID'
  | 'STORAGE_FEE'
  | 'EARLY_PAYMENT'
  | 'OPERATOR_FEE';

export interface Line {
  account: AccountType;
  ownerId: string;
  lineKind: LineKind;
  itemSeq: number;
  productId: string | null;
  quantity?: number | null;
  amount: number;
}

export interface JournalHead {
  kind: JournalKind;
  referenceId: string;
  /** Pul yechish, optovik to‘lovi, saqlash haqi va erta to‘lov jurnalida buyurtma yo‘q — null. */
  orderId: string | null;
  /** Hodisasiz jurnal (pul yechish) uchun sotuvchi — journal.affiliate_id (soliq hisoboti, T01:471). */
  affiliateId?: string | null;
  eventId: string;
  occurredAt: string;
  gross: number;
  event?: OrderStatusChangedEvent;
  reversesJournalId?: string | null;
}

export type RemittanceMatch = 'PENDING' | 'MATCHED' | 'PARTIAL' | 'MISMATCH';

/**
 * BE-22: ko'p tomonli hisoblar va taqsimot (TZ 6.8 MOL-1…MOL-4).
 *
 * - `order.status.changed` DELIVERED → ORDER_DELIVERED jurnali, hamma qator
 *   HOLD (2.5-3, MOL-2). REFUSED → platformaga −rad to'lovi, Elchi ga + (MOL-3).
 * - `finance.cod.settled` v2 (Elchi o'tkazmasi) → buyurtma yozuvlari
 *   HOLD → AVAILABLE va sverka (MOL-2, ELC-4); yetkazish yaxlitlash
 *   qoldig'i — PLATFORM_SERVICE ga DELIVERY_ROUNDING (BE-54, 2.5-7).
 * - `order.returned` → asl yozuvlar REVERSED + teskari (ko'zgu) yozuvlar
 *   (2.5-4, MOL-4); mavjud balans manfiy bo'lishi mumkin va keyingi daromaddan
 *   qoplanadi.
 * - BE-81: YaTT operator haqi alohida jurnalda (OPERATOR_FEE, `OperatorFeeService`)
 *   — buyurtma jurnali bilan birga AVAILABLE va REVERSED bo'ladi.
 *
 * Takror: hodisa `processOnce` bilan (eventId), biznes fakti jurnal
 * (kind, reference_id) unikalligi bilan — Elchi bir holatni yangi eventId
 * bilan qayta yuborsa ham taqsimot bir marta (TC5). Balans keshi hisob
 * qulfi ostida o'zgaradi; qulflar hisob ID si bo'yicha tartiblangan.
 *
 * Xato hodisa (noto'g'ri summa, yetishmagan maydon) `event_failure` ga
 * yoziladi va tasdiqlanadi — qayta urinish foydasiz. Kutilmagan xato (baza
 * uzilishi) ham yoziladi, lekin qayta tashlanadi: RabbitMQ uni kechiktirib
 * qayta yetkazadi, oxirida DLQ (BE-02).
 */
/** Qaytarish so‘rovi belgisi: ochilganda qo‘yiladi, rad etilganda (avvalgi holat) olinadi; tasdiqda — `order.returned`. */
const RETURN_PENDING_STATUSES: ReadonlySet<string> = new Set([
  LeadOrderStatus.RETURN_REQUESTED,
  LeadOrderStatus.DELIVERED,
  LeadOrderStatus.REMITTED,
]);

@Injectable()
export class LedgerService {
  private readonly logger = new Logger(LedgerService.name);

  constructor(private readonly dataSource: DataSource) {}

  // ---------------------------------------------------------------- hodisalar

  async onOrderStatusChanged(event: OrderStatusChangedEvent): Promise<void> {
    // BE-44 / QA-02: qaytarish so‘rovi ochiq — optovik aktiga kirmasin (rad yoki `order.returned` gacha)
    if (event?.orderId && RETURN_PENDING_STATUSES.has(event.status))
      await this.guard('finance.return-pending', event, (manager) =>
        event.status === LeadOrderStatus.RETURN_REQUESTED
          ? manager.query(
              `INSERT INTO finance.return_pending (order_id) VALUES ($1) ON CONFLICT DO NOTHING`,
              [String(event.orderId)],
            )
          : manager.query(
              `DELETE FROM finance.return_pending WHERE order_id = $1`,
              [String(event.orderId)],
            ),
      );
    if (
      event?.status !== LeadOrderStatus.DELIVERED &&
      event?.status !== LeadOrderStatus.REFUSED
    ) {
      return; // boshqa holatlar pul yozmaydi (pul faqat to'langan buyurtma uchun, 01:20)
    }
    await this.guard('finance.order-status', event, (manager) =>
      event.status === LeadOrderStatus.DELIVERED
        ? this.recordDelivered(manager, event)
        : this.recordRefused(manager, event),
    );
  }

  async onRemittance(event: FinanceRemittanceEvent): Promise<void> {
    await this.guard('finance.remittance', event, (manager) =>
      this.recordRemittance(manager, event),
    );
  }

  /**
   * BE-35: sotuvchi haqi firibgarlik tekshiruvida (TZ 7). Lid bo‘yicha `fee_hold`:
   * - HELD — sotuvchi yozuvlari (AFFILIATE) Elchi o‘tkazmasidan keyin ham HOLD da qoladi;
   * - RELEASED — o‘tkazma kelgan bo‘lsa, ushlangan yozuvlar shu zahoti AVAILABLE ga o‘tadi, kelmagan bo‘lsa odatdagidek;
   * - CANCELLED (sotuvchi bloklandi) — yakuniy: haq sotuvchiga hech qachon o‘tmaydi va HOLD da qoladi; uni
   *   platformaga o‘tkazish egaga savol [taklif]. Qaytarish odatdagidek ishlaydi.
   * Haq allaqachon AVAILABLE bo‘lsa (ushlash kech keldi), yozuvlar o‘zgarmaydi — faqat holat yoziladi va log.
   * Buyurtma qulfi (2302) bilan o‘tkazma va qaytarish hodisalariga ketma-ket.
   */
  async onFeeHold(
    event: FraudFeeEvent,
    status: 'HELD' | 'RELEASED' | 'CANCELLED',
  ): Promise<void> {
    await this.guard(
      `finance.fraud-fee-${status.toLowerCase()}`,
      event,
      async (manager) => {
        if (
          !event.affiliateId ||
          !Array.isArray(event.leadIds) ||
          !event.leadIds.length
        )
          throw new SplitError('affiliateId yoki leadIds yo‘q');
        const leadIds = [...new Set(event.leadIds.map(String))].sort();
        const orders = (await manager.query(
          `SELECT DISTINCT order_id AS "orderId" FROM finance.journal
          WHERE lead_id = ANY($1::text[]) AND kind = 'ORDER_DELIVERED' ORDER BY order_id`,
          [leadIds],
        )) as Array<{ orderId: string }>;
        for (const o of orders) await this.lockOrder(manager, o.orderId);
        for (const leadId of leadIds) {
          const changed = returningRows<{ leadId: string }>(
            await manager.query(
              `INSERT INTO finance.fee_hold (lead_id, affiliate_id, status, incident_id, reason)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (lead_id) DO UPDATE
               SET status = EXCLUDED.status, incident_id = EXCLUDED.incident_id, reason = EXCLUDED.reason, updated_at = now()
             WHERE fee_hold.status <> 'CANCELLED'
             RETURNING lead_id::text AS "leadId"`,
              [
                leadId,
                event.affiliateId,
                status,
                event.incidentId ?? null,
                event.reason ?? null,
              ],
            ),
          );
          if (!changed.length) continue; // bekor qilingan — yakuniy
          if (status === 'RELEASED') await this.releaseHeldFee(manager, leadId);
          if (status === 'HELD') {
            const [late] = (await manager.query(
              `SELECT 1 FROM finance.ledger_entry e
               JOIN finance.journal j ON j.id = e.journal_id AND j.lead_id = $1 AND j.kind = 'ORDER_DELIVERED'
               JOIN finance.account a ON a.id = e.account_id AND a.type = 'AFFILIATE'
              WHERE e.state = 'AVAILABLE' LIMIT 1`,
              [leadId],
            )) as unknown[];
            if (late)
              this.logger.warn(
                `Lid ${leadId}: sotuvchi haqi allaqachon mavjud balansda — ushlash kech keldi (BE-35)`,
              );
          }
        }
      },
    );
  }

  /** Ushlash olib tashlandi: o‘tkazma kelgan (jurnalda AVAILABLE yozuv bor) bo‘lsa sotuvchi yozuvlari AVAILABLE ga. */
  private async releaseHeldFee(
    manager: EntityManager,
    leadId: string,
  ): Promise<void> {
    const journals = (await manager.query(
      `SELECT j.id::text AS id FROM finance.journal j
        WHERE j.lead_id = $1 AND j.kind = 'ORDER_DELIVERED'
          AND EXISTS (SELECT 1 FROM finance.ledger_entry x WHERE x.journal_id = j.id AND x.state = 'AVAILABLE')`,
      [leadId],
    )) as Array<{ id: string }>;
    for (const j of journals) await this.makeAvailable(manager, [j.id]);
  }

  async onOrderReturned(event: OrderReturnedEvent): Promise<void> {
    await this.guard('finance.order-returned', event, (manager) =>
      this.recordReturn(manager, event),
    );
  }

  /**
   * Hodisani bir marta ishlaydi; kutilgan xato (SplitError) — event_failure
   * qatori, hodisa belgisi yoziladi (qayta urinish foydasiz). Kutilmagan xato
   * ham event_failure ga tushadi, belgi rollback bo'ladi va xato qayta
   * tashlanadi — RabbitMQ qayta yetkazadi (BE-02). BE-118: saqlash haqi hodisasi ham shu yo'ldan.
   */
  async guard(
    consumer: string,
    event: { eventId?: string; orderId?: string },
    handle: (manager: EntityManager) => Promise<void>,
  ): Promise<void> {
    if (!event?.eventId) {
      await this.failure(consumer, null, 'eventId yo‘q', event);
      return;
    }
    try {
      await processOnce(
        this.dataSource,
        { table: 'finance.processed_event', consumer, eventId: event.eventId },
        async (manager) => {
          // Bir buyurtma hodisalari (yetkazildi, o'tkazma, qaytarish) ketma-ket:
          // ikki ulanishda bir vaqtda kelsa bir-birini o'tkazib yubormaydi.
          if (event.orderId) await this.lockOrder(manager, event.orderId);
          await handle(manager);
        },
      );
    } catch (error) {
      // Xato bo'lsa belgi ham qaytadi: tuzatilgan hodisa o'sha eventId bilan
      // qayta yuborilsa ishlanadi; takror yozuvdan jurnal unikalligi saqlaydi.
      await this.failure(
        consumer,
        event.eventId,
        (error as Error).message,
        event,
      );
      if (!(error instanceof SplitError)) {
        this.logger.error(
          `${consumer} ${event.eventId}: ${(error as Error).message}`,
        );
        throw error; // BE-02: kechiktirilgan qayta urinish, oxirida DLQ
      }
    }
  }

  private async failure(
    consumer: string,
    eventId: string | null,
    reason: string,
    payload: unknown,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<void> {
    this.logger.warn(`${consumer} ${eventId ?? '-'}: ${reason}`);
    await manager.query(
      `INSERT INTO finance.event_failure (consumer, event_id, reason, payload)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [consumer, eventId, reason, JSON.stringify(payload ?? null)],
    );
  }

  // --------------------------------------------------------------- yetkazildi

  private async recordDelivered(
    manager: EntityManager,
    event: OrderStatusChangedEvent,
  ): Promise<void> {
    const lines = splitDelivered(event); // SplitError → event_failure
    await this.recordFact(manager, event);
    const { gross } = orderTotals(event);
    const journalId = await this.writeJournal(
      manager,
      {
        kind: 'ORDER_DELIVERED',
        referenceId: String(event.orderId),
        orderId: String(event.orderId),
        eventId: event.eventId,
        occurredAt: event.occurredAt,
        gross,
        event,
      },
      lines,
      'HOLD',
    );
    if (!journalId) return; // takroriy fakt (TC5)
    // BE-110 (SAYT-5): takroriy xarid ulushi — statistika belgisi (pul yozuvi yuqorida, AFFILIATE HOLD)
    await recordRepeatShare(manager, event, journalId, lines);
    // BE-81: YaTT operator haqi — summa hozir muhrlanadi, ish turi keyin (identity) aniqlanadi
    await recordOperatorFee(manager, event);
    // Elchi o'tkazmasi «yetkazildi» dan oldin kelgan bo'lishi mumkin.
    await this.applyRemittance(manager, String(event.orderId));
  }

  // -------------------------------------------------------------------- rad

  private async recordRefused(
    manager: EntityManager,
    event: OrderStatusChangedEvent,
  ): Promise<void> {
    const fee = await this.refusalFee(manager, event.occurredAt);
    if (fee === 0) return; // sozlama 0 — rad uchun yozuv yo'q
    await this.recordFact(manager, event);
    const journalId = await this.writeJournal(
      manager,
      {
        kind: 'ORDER_REFUSED',
        referenceId: String(event.orderId),
        orderId: String(event.orderId),
        eventId: event.eventId,
        occurredAt: event.occurredAt,
        gross: fee,
        event,
      },
      [
        // Faqat platforma: sotuvchi, optovik va qo'ng'iroq markazi yozuvi yo'q (TC3).
        {
          account: 'PLATFORM_SERVICE',
          ownerId: '',
          lineKind: 'REFUSAL_FEE',
          itemSeq: 0,
          productId: null,
          amount: -fee,
        },
        {
          account: 'ELCHI',
          ownerId: '',
          lineKind: 'REFUSAL_FEE',
          itemSeq: 0,
          productId: null,
          amount: fee,
        },
      ],
      'HOLD',
    );
    if (journalId) await this.applyRemittance(manager, String(event.orderId));
  }

  // ------------------------------------------------- buyurtma faktlari (FE-19)

  /**
   * FE-19: buyurtmaga muhrlangan faktlar — sverkaning «Tizim hisobi» (COD, Elchi tarifi), posilka tavsifi, markaz/eshik,
   * og‘irlik, trek. PII (ism, telefon, manzil) yozilmaydi. Birinchi yakun hodisasi yutadi (`ON CONFLICT DO NOTHING`):
   * DELIVERED qayta yuborilsa fakt o‘zgarmaydi.
   *
   * Pul yozuvlarini hech qachon yiqitmaydi (R6): yozuv SAVEPOINT ichida, har qanday xatoda (jadval yo‘q, huquq yo‘q,
   * qulf kutish va h.k.) savepointgacha qaytariladi va faqat ogohlantirish logi — jurnal, ledger va o‘tkazma
   * (applyRemittance) odatdagidek yoziladi. Qiymatlar oldindan tozalanadi: noto‘g‘ri son — null.
   */
  private async recordFact(
    manager: EntityManager,
    event: OrderStatusChangedEvent,
  ): Promise<void> {
    const int = (v: unknown, min: number): number | null =>
      Number.isSafeInteger(v) && (v as number) >= min ? (v as number) : null;
    const items = Array.isArray(event.items) ? event.items : [];
    // Og‘irlik — Σ bir dona og‘irligi × soni (checkout `sales_order.weight_grams` ham shunday); bitta qator noma’lum — null
    const parts = items.map((item) => {
      const grams = int(item?.weightGrams, 1);
      const quantity = int(item?.quantity, 1);
      return grams === null || quantity === null ? null : grams * quantity;
    });
    const weight =
      parts.length && parts.every((p) => p !== null)
        ? parts.reduce<number>((sum, p) => sum + p!, 0)
        : null;
    const where = event.recipient?.whereDeliver as string | undefined;
    const shipmentId = event.parcel?.shipmentId;
    await manager.query('SAVEPOINT order_fact');
    try {
      await manager.query(
        `INSERT INTO finance.order_fact
           (order_id, product_name, delivery_point, weight_grams, cod_amount, elchi_tariff, shipment_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (order_id) DO NOTHING`,
        [
          String(event.orderId),
          // buyurtmaning birinchi tovari (checkout tovar qatorlari tartibida) « +N»
          productLabel(items[0]?.name, items.length),
          where === 'CENTER' ? 'CENTER' : where === 'ADDRESS' ? 'DOOR' : null,
          weight !== null && weight <= 2_147_483_647 ? weight : null,
          int(event.codAmount, 0),
          int(event.delivery?.elchiTariff, 0),
          shipmentId ? String(shipmentId).slice(0, 64) : null,
        ],
      );
      await manager.query('RELEASE SAVEPOINT order_fact');
    } catch (error) {
      await manager.query('ROLLBACK TO SAVEPOINT order_fact');
      this.logger.warn(
        `order_fact ${String(event.orderId)} yozilmadi (pul yozuvlari davom etadi): ${(error as Error).message}`,
      );
    }
  }

  /** Rad to'lovi — hodisa vaqtida amaldagi sozlama (seed 20 000: 6-qaror, MOL-3). */
  private async refusalFee(
    manager: EntityManager,
    at: string,
  ): Promise<number> {
    const [row] = (await manager.query(
      `SELECT value FROM finance.setting
        WHERE key = 'refusal_fee' AND effective_from <= $1::timestamptz
        ORDER BY effective_from DESC LIMIT 1`,
      [at],
    )) as Array<{ value: string }>;
    if (!row) throw new SplitError('refusal_fee sozlamasi yo‘q');
    return moneyFromDb(row.value);
  }

  // --------------------------------------------------------- Elchi o'tkazmasi

  private async recordRemittance(
    manager: EntityManager,
    event: FinanceRemittanceEvent,
  ): Promise<void> {
    for (const [field, value] of [
      ['collectedFromCustomer', event.collectedFromCustomer],
      ['elchiFee', event.elchiFee],
      ['marketPaidAmount', event.marketPaidAmount],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new SplitError(
          `${field}: butun so‘m bo‘lishi kerak (${String(value)})`,
        );
      }
    }
    if (!event.orderId) throw new SplitError('orderId yo‘q');
    const [remittance] = (await manager.query(
      `INSERT INTO finance.elchi_remittance (event_id, payload)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING id::text`,
      [event.eventId, JSON.stringify(event)],
    )) as Array<{ id: string }>;
    if (!remittance) return;
    await manager.query(
      `INSERT INTO finance.remittance_item
         (remittance_id, order_id, shipment_id, elchi_status, collected_from_customer,
          elchi_fee, market_paid_amount, refusal_fee, match_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')`,
      [
        remittance.id,
        String(event.orderId),
        event.shipmentId ?? null,
        event.elchiStatus,
        event.collectedFromCustomer,
        event.elchiFee,
        event.marketPaidAmount,
        event.refusalFee ?? null,
      ],
    );
    await this.applyRemittance(manager, String(event.orderId));
  }

  /**
   * Buyurtma bo'yicha o'tkazmani yozuvlarga qo'llaydi (yetkazildi yoki rad
   * jurnali bor bo'lsa). Kutilgan summa: sotuv − yashirilgan yetkazish (Elchi
   * o'z tarifini, shu jumladan yashirilgan qismni, ushlab qoladi). To'liq
   * to'langan (`paid`, jami ≥ kutilgan) — HOLD → AVAILABLE va
   * ELCHI_SETTLEMENT; qisman — PARTIAL; kam — MISMATCH (yozuvlar HOLD qoladi).
   *
   * BE-54 (2.5-7): ELCHI_SETTLEMENT ga yetkazish yaxlitlash qoldig'i ham
   * yoziladi — PLATFORM_SERVICE +qoldiq, COD_CLEARING −qoldiq (DELIVERY_ROUNDING,
   * `deliveryRounding`): COD_CLEARING buyurtma bo'yicha kelgan pulga teng
   * bo'ladi. Sverka o'zgarmaydi: holat MATCHED, `diff` — kelgan − kutilgan
   * (qoldiq ham farq sifatida ko'rinadi, Q78). Jurnal (kind, reference_id)
   * unikal va MATCHED dan keyingi o'tkazmalar qayta yozmaydi — qoldiq bir marta.
   */
  private async applyRemittance(
    manager: EntityManager,
    orderId: string,
  ): Promise<RemittanceMatch | null> {
    const items = (await manager.query(
      `SELECT id::text, elchi_status AS "status", market_paid_amount AS "paid",
              refusal_fee AS "refusalFee", match_state AS "match",
              collected_from_customer AS "collected", elchi_fee AS "elchiFee"
         FROM finance.remittance_item WHERE order_id = $1 ORDER BY id`,
      [orderId],
    )) as Array<{
      id: string;
      status: string;
      paid: string | null;
      refusalFee: string | null;
      match: RemittanceMatch;
      collected: string | null;
      elchiFee: string | null;
    }>;
    if (!items.length) return null;
    const journals = (await manager.query(
      `SELECT id::text, kind, gross_amount AS "gross" FROM finance.journal
        WHERE order_id = $1 AND kind IN ('ORDER_DELIVERED','ORDER_REFUSED','ELCHI_SETTLEMENT','OPERATOR_FEE')`,
      [orderId],
    )) as Array<{ id: string; kind: JournalKind; gross: string }>;
    const delivered = journals.find((j) => j.kind === 'ORDER_DELIVERED');
    const refused = journals.find((j) => j.kind === 'ORDER_REFUSED');
    if (!delivered && !refused) return 'PENDING'; // hodisa keyin keladi
    if (items.some((i) => i.match === 'MATCHED')) {
      // Buyurtma allaqachon hisob-kitob qilingan. Elchi holatni yangi
      // eventId bilan qayta yuborishi mumkin: o'sha ma'lumotli takror —
      // MATCHED (o'zgarish yo'q); boshqacha summa — MISMATCH (ortiqcha to'lov).
      const matched = items.filter((i) => i.match === 'MATCHED');
      const topPaid = Math.max(...matched.map((m) => moneyFromDb(m.paid)));
      for (const item of items.filter((i) => i.match !== 'MATCHED')) {
        // Takror yoki eskirgan snapshot (to'langan jami hisob-kitobdagidan oshmaydi).
        const duplicate =
          item.refusalFee !== null
            ? matched.some((m) => m.refusalFee === item.refusalFee)
            : moneyFromDb(item.paid) <= topPaid;
        if (!duplicate) {
          this.logger.warn(
            `Buyurtma ${orderId}: hisob-kitobdan keyin yana o‘tkazma keldi (${item.status}, ${item.paid ?? item.refusalFee})`,
          );
        }
        await manager.query(
          `UPDATE finance.remittance_item
              SET match_state = $2, diff = $3, updated_at = now()
            WHERE id = $1`,
          [
            item.id,
            duplicate ? 'MATCHED' : 'MISMATCH',
            duplicate
              ? 0
              : item.refusalFee !== null
                ? moneyFromDb(item.refusalFee)
                : moneyFromDb(item.paid) - topPaid,
          ],
        );
      }
      return 'MATCHED';
    }

    let match: RemittanceMatch;
    let expected: number;
    let received: number;
    const settle: Line[] = [];
    if (delivered) {
      const hidden = await this.sumLines(
        manager,
        delivered.id,
        'HIDDEN_DELIVERY',
      );
      expected = moneyFromDb(delivered.gross) - hidden;
      // Elchi `market_paid_amount` — shu paytgacha to'langan JAMI (snapshot):
      // qo'shilmaydi, oxirgi holat olinadi (takror yuborish yoki partly_paid →
      // paid kam to'lovni yashirmasin).
      const payments = items.filter(
        (i) => i.status === 'paid' || i.status === 'partly_paid',
      );
      const latest = payments[payments.length - 1];
      received = latest ? moneyFromDb(latest.paid) : 0;
      match = !latest
        ? 'PENDING'
        : latest.status === 'paid'
          ? received >= expected
            ? 'MATCHED'
            : 'MISMATCH'
          : 'PARTIAL';
      if (hidden) {
        // Elchi yashirilgan yetkazishni o'z haqi ichida oldi: qarzimiz yopildi.
        settle.push(
          {
            account: 'ELCHI',
            ownerId: '',
            lineKind: 'ELCHI_KEPT',
            itemSeq: 0,
            productId: null,
            amount: -hidden,
          },
          {
            account: 'COD_CLEARING',
            ownerId: '',
            lineKind: 'ELCHI_KEPT',
            itemSeq: 0,
            productId: null,
            amount: hidden,
          },
        );
      }
      const rounding =
        match === 'MATCHED'
          ? deliveryRounding({
              expected,
              received,
              collected: moneyOrNull(latest!.collected),
              elchiFee: moneyOrNull(latest!.elchiFee),
            })
          : 0;
      if (rounding) {
        // BE-54 (2.5-7): yaxlitlash qoldig'i platforma xizmatiga; kliring kelgan pulga teng bo'ladi.
        settle.push(
          {
            account: 'PLATFORM_SERVICE',
            ownerId: '',
            lineKind: 'DELIVERY_ROUNDING',
            itemSeq: 0,
            productId: null,
            amount: rounding,
          },
          {
            account: 'COD_CLEARING',
            ownerId: '',
            lineKind: 'DELIVERY_ROUNDING',
            itemSeq: 0,
            productId: null,
            amount: -rounding,
          },
        );
      }
    } else {
      // Rad: Elchi to'lovni boshqa puldan ushlaydi; summa sozlamaga teng bo'lishi kerak.
      const fee = await this.sumLines(
        manager,
        refused!.id,
        'REFUSAL_FEE',
        'ELCHI',
      );
      const charged = [...items].reverse().find((i) => i.refusalFee !== null);
      expected = fee;
      received = charged ? moneyFromDb(charged.refusalFee) : 0;
      match = !charged ? 'PENDING' : received === fee ? 'MATCHED' : 'MISMATCH';
      if (match === 'MATCHED') {
        settle.push(
          {
            account: 'ELCHI',
            ownerId: '',
            lineKind: 'REFUSAL_FEE',
            itemSeq: 0,
            productId: null,
            amount: -fee,
          },
          {
            account: 'COD_CLEARING',
            ownerId: '',
            lineKind: 'REFUSAL_FEE',
            itemSeq: 0,
            productId: null,
            amount: fee,
          },
        );
      }
    }
    await manager.query(
      `UPDATE finance.remittance_item
          SET match_state = $2, expected_amount = $3, diff = $4, updated_at = now()
        WHERE order_id = $1`,
      [orderId, match, expected, received - expected],
    );
    if (match !== 'MATCHED') {
      if (match === 'MISMATCH') {
        this.logger.warn(
          `Buyurtma ${orderId}: Elchi o‘tkazmasi mos emas (kutilgan ${expected}, kelgan ${received})`,
        );
      }
      return match;
    }
    const sourceJournal = (delivered ?? refused)!;
    const operatorFee = journals.find((j) => j.kind === 'OPERATOR_FEE');
    await this.makeAvailable(manager, [
      sourceJournal.id,
      ...(operatorFee ? [operatorFee.id] : []),
    ]);
    if (settle.length) {
      await this.writeJournal(
        manager,
        {
          kind: 'ELCHI_SETTLEMENT',
          referenceId: orderId,
          orderId,
          eventId: `settlement:${orderId}`,
          occurredAt: new Date().toISOString(),
          // harakatdagi pul: Σ musbat qatorlar (yashirin yetkazish yoki rad to'lovi + yaxlitlash qoldig'i)
          gross: settle.reduce((sum, l) => sum + Math.max(l.amount, 0), 0),
        },
        settle,
        'AVAILABLE',
      );
    }
    return match;
  }

  private async sumLines(
    manager: EntityManager,
    journalId: string,
    lineKind: LineKind,
    account?: AccountType,
  ): Promise<number> {
    const [row] = (await manager.query(
      `SELECT COALESCE(SUM(e.amount), 0) AS total
         FROM finance.ledger_entry e JOIN finance.account a ON a.id = e.account_id
        WHERE e.journal_id = $1 AND e.line_kind = $2 AND ($3::text IS NULL OR a.type = $3)`,
      [journalId, lineKind, account ?? null],
    )) as Array<{ total: string }>;
    return moneyFromDb(row.total);
  }

  /** Jurnallarning HOLD yozuvlari → AVAILABLE; balans keshi qulf ostida (hamma hisob birdan — deadlock yo‘q). */
  private async makeAvailable(
    manager: EntityManager,
    journalIds: string[],
  ): Promise<void> {
    const entries = (await manager.query(
      `SELECT e.id::text, e.account_id::text AS "accountId", e.amount
         FROM finance.ledger_entry e
        WHERE e.journal_id = ANY($1::bigint[]) AND e.state = 'HOLD' AND NOT ${FEE_HELD}`,
      [journalIds],
    )) as Array<{ id: string; accountId: string; amount: string }>;
    if (!entries.length) return;
    await this.lockAccounts(
      manager,
      entries.map((e) => e.accountId),
    );
    // UPDATE … RETURNING → [qatorlar, soni] (TypeORM): returningRows.
    const moved = returningRows<{ accountId: string; amount: string }>(
      await manager.query(
        `UPDATE finance.ledger_entry e SET state = 'AVAILABLE', available_at = now()
        WHERE e.journal_id = ANY($1::bigint[]) AND e.state = 'HOLD' AND NOT ${FEE_HELD}
        RETURNING e.account_id::text AS "accountId", e.amount`,
        [journalIds],
      ),
    );
    for (const [accountId, delta] of this.byAccount(moved)) {
      await manager.query(
        `UPDATE finance.account
            SET hold_balance = hold_balance - $2, available_balance = available_balance + $2
          WHERE id = $1`,
        [accountId, delta],
      );
    }
  }

  // ---------------------------------------------------------------- qaytarish

  /**
   * To'liq qaytarish: yetkazildi jurnalining har yozuvi (HOLD yoki AVAILABLE)
   * REVERSED bo'ladi va ORDER_REVERSAL jurnalida ko'zgu (−summa) yozuv paydo
   * bo'ladi (dizayn: «5 asl + 5 teskari»). Mavjud balans manfiy bo'lishi
   * mumkin — keyingi daromad uni qoplaydi (MOL-4). Qisman qaytarish hozircha
   * yozilmaydi — event_failure (egaga savol) [taklif]. BE-81: operator haqi jurnali ham shu
   * teskari jurnalda qaytadi; haq hali aniqlanmagan bo'lsa — keyin ham yozilmaydi.
   */
  private async recordReturn(
    manager: EntityManager,
    event: OrderReturnedEvent,
  ): Promise<void> {
    if (!event.orderId || !event.returnRequestId) {
      throw new SplitError('orderId yoki returnRequestId yo‘q');
    }
    // qaytarish hal bo‘ldi — yozuvlar teskari, akt endi ularni ko‘rmaydi (REVERSED)
    await manager.query(
      `DELETE FROM finance.return_pending WHERE order_id = $1`,
      [String(event.orderId)],
    );
    const [delivered] = (await manager.query(
      `SELECT id::text, gross_amount AS "gross", lead_id AS "leadId", stream_id AS "streamId",
              affiliate_id AS "affiliateId", source, order_number AS "orderNumber"
         FROM finance.journal WHERE kind = 'ORDER_DELIVERED' AND reference_id = $1`,
      [String(event.orderId)],
    )) as Array<{ id: string; gross: string }>;
    if (!delivered)
      throw new SplitError('yetkazildi yozuvi yo‘q — qaytarib bo‘lmaydi');
    const [open] = (await manager.query(
      `SELECT count(*)::int AS n FROM finance.ledger_entry
        WHERE journal_id = $1 AND state IN ('HOLD','AVAILABLE')`,
      [delivered.id],
    )) as Array<{ n: number }>;
    if (!open.n) throw new SplitError('buyurtma allaqachon qaytarilgan');
    // To'liq qaytarishmi: har tovar bo'yicha qaytgan soni yetkazilgan soniga teng.
    const lines = (await manager.query(
      `SELECT DISTINCT item_seq AS "seq", product_id AS "productId", quantity
         FROM finance.ledger_entry
        WHERE journal_id = $1 AND product_id IS NOT NULL AND reverses_entry_id IS NULL`,
      [delivered.id],
    )) as Array<{ seq: number; productId: string; quantity: number | null }>;
    const deliveredQty = new Map<string, number>();
    for (const l of lines) {
      deliveredQty.set(
        l.productId,
        (deliveredQty.get(l.productId) ?? 0) + Number(l.quantity ?? 0),
      );
    }
    const returnedQty = new Map<string, number>();
    for (const i of event.items ?? []) {
      const q = Number(i.quantity);
      if (!Number.isSafeInteger(q) || q < 1)
        throw new SplitError(`qaytgan soni noto‘g‘ri: ${String(i.quantity)}`);
      returnedQty.set(
        String(i.productId),
        (returnedQty.get(String(i.productId)) ?? 0) + q,
      );
    }
    const full =
      returnedQty.size === deliveredQty.size &&
      [...deliveredQty].every(([p, q]) => returnedQty.get(p) === q);
    if (!full) {
      throw new SplitError(
        'qisman qaytarish hozircha yozilmaydi (egaga savol)',
      );
    }
    const [journal] = (await manager.query(
      `INSERT INTO finance.journal
         (kind, reference_id, order_id, gross_amount, event_id, reverses_journal_id, occurred_at)
       VALUES ('ORDER_REVERSAL', $1, $2, $3, $4, $5, $6)
       ON CONFLICT (kind, reference_id) DO NOTHING
       RETURNING id::text`,
      [
        String(event.returnRequestId),
        String(event.orderId),
        moneyFromDb(delivered.gross),
        event.eventId,
        delivered.id,
        event.occurredAt,
      ],
    )) as Array<{ id: string }>;
    if (!journal) return;
    const [fee] = (await manager.query(
      `SELECT id::text FROM finance.journal WHERE kind = 'OPERATOR_FEE' AND reference_id = $1`,
      [String(event.orderId)],
    )) as Array<{ id: string }>;
    const journalIds = [delivered.id, ...(fee ? [fee.id] : [])];
    const entries = (await manager.query(
      `SELECT id::text, account_id::text AS "accountId" FROM finance.ledger_entry
        WHERE journal_id = ANY($1::bigint[]) AND state IN ('HOLD','AVAILABLE')`,
      [journalIds],
    )) as Array<{ id: string; accountId: string }>;
    await this.lockAccounts(
      manager,
      entries.map((e) => e.accountId),
    );
    const flipped = returningRows<{
      id: string;
      accountId: string;
      amount: string;
      lineKind: LineKind;
      itemSeq: number;
      productId: string | null;
      oldState: 'HOLD' | 'AVAILABLE';
    }>(
      await manager.query(
        `UPDATE finance.ledger_entry e SET state = 'REVERSED', reversed_at = now()
         FROM (SELECT id, state AS old_state FROM finance.ledger_entry
                WHERE journal_id = ANY($1::bigint[]) AND state IN ('HOLD','AVAILABLE') FOR UPDATE) o
        WHERE e.id = o.id
        RETURNING e.id::text, e.account_id::text AS "accountId", e.amount,
                  e.line_kind AS "lineKind", e.item_seq AS "itemSeq",
                  e.product_id AS "productId", o.old_state AS "oldState"`,
        [journalIds],
      ),
    );
    for (const e of flipped) {
      const amount = moneyFromDb(e.amount);
      await manager.query(
        `INSERT INTO finance.ledger_entry
           (journal_id, account_id, line_kind, item_seq, product_id, amount, state, reverses_entry_id, reversed_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'REVERSED', $7, now())`,
        [
          journal.id,
          e.accountId,
          e.lineKind,
          e.itemSeq,
          e.productId,
          -amount,
          e.id,
        ],
      );
      await manager.query(
        e.oldState === 'HOLD'
          ? `UPDATE finance.account SET hold_balance = hold_balance - $2 WHERE id = $1`
          : `UPDATE finance.account SET available_balance = available_balance - $2 WHERE id = $1`,
        [e.accountId, amount],
      );
    }
  }

  // ------------------------------------------------------------ umumiy yozish

  /**
   * Jurnal va yozuvlar; jurnal (kind, reference_id) allaqachon bo'lsa — null
   * (takror). Hisoblar yaratiladi, ID bo'yicha tartiblab qulflanadi, balans
   * keshi o'zgaradi.
   */
  async writeJournal(
    manager: EntityManager,
    head: JournalHead,
    lines: Line[],
    state: 'HOLD' | 'AVAILABLE',
  ): Promise<string | null> {
    const sum = lines.reduce((s, l) => s + l.amount, 0);
    if (sum !== 0) throw new Error(`Jurnal muvozanatda emas: ${sum}`);
    const e = head.event;
    const [journal] = (await manager.query(
      `INSERT INTO finance.journal
         (kind, reference_id, order_id, order_number, lead_id, stream_id, affiliate_id, source,
          gross_amount, event_id, reverses_journal_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (kind, reference_id) DO NOTHING
       RETURNING id::text`,
      [
        head.kind,
        head.referenceId,
        head.orderId,
        e?.orderNumber ?? null,
        e?.leadId ?? null,
        e?.streamId ?? null,
        e?.affiliateId ?? head.affiliateId ?? null,
        e?.source ?? null,
        head.gross,
        head.eventId,
        head.reversesJournalId ?? null,
        head.occurredAt,
      ],
    )) as Array<{ id: string }>;
    if (!journal) return null;
    const accountIds = new Map<string, string>();
    for (const line of lines) {
      const key = `${line.account}|${line.ownerId}`;
      if (!accountIds.has(key)) {
        accountIds.set(
          key,
          await this.accountId(manager, line.account, line.ownerId),
        );
      }
    }
    await this.lockAccounts(manager, [...accountIds.values()]);
    const deltas = new Map<string, number>();
    for (const line of lines) {
      const accountId = accountIds.get(`${line.account}|${line.ownerId}`)!;
      await manager.query(
        `INSERT INTO finance.ledger_entry
           (journal_id, account_id, line_kind, item_seq, product_id, quantity, amount, state, available_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${state === 'AVAILABLE' ? 'now()' : 'NULL'})`,
        [
          journal.id,
          accountId,
          line.lineKind,
          line.itemSeq,
          line.productId,
          line.quantity ?? null,
          line.amount,
          state,
        ],
      );
      deltas.set(accountId, (deltas.get(accountId) ?? 0) + line.amount);
    }
    const column = state === 'HOLD' ? 'hold_balance' : 'available_balance';
    for (const [accountId, delta] of deltas) {
      await manager.query(
        `UPDATE finance.account SET ${column} = ${column} + $2 WHERE id = $1`,
        [accountId, delta],
      );
    }
    return journal.id;
  }

  async accountId(
    manager: EntityManager,
    type: AccountType,
    ownerId: string,
  ): Promise<string> {
    await manager.query(
      `INSERT INTO finance.account (type, owner_id) VALUES ($1, $2)
       ON CONFLICT (type, owner_id) DO NOTHING`,
      [type, ownerId],
    );
    const [row] = (await manager.query(
      `SELECT id::text FROM finance.account WHERE type = $1 AND owner_id = $2`,
      [type, ownerId],
    )) as Array<{ id: string }>;
    return row.id;
  }

  /** Buyurtma qulfi: bir buyurtma hodisalari (va BE-81 haq qarori) ketma-ket. */
  async lockOrder(manager: EntityManager, orderId: string): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
      ORDER_LOCK_CLASS,
      `finance-order:${String(orderId)}`,
    ]);
  }

  /** Hisob qulflari ID bo'yicha o'sish tartibida — o'zaro kutish (deadlock) yo'q. */
  async lockAccounts(manager: EntityManager, ids: string[]): Promise<void> {
    const sorted = [...new Set(ids)].sort((a, b) => Number(a) - Number(b));
    for (const id of sorted) {
      await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        ACCOUNT_LOCK_CLASS,
        `finance-account:${id}`,
      ]);
    }
  }

  private byAccount(
    rows: Array<{ accountId: string; amount: string }>,
  ): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of rows)
      out.set(r.accountId, (out.get(r.accountId) ?? 0) + moneyFromDb(r.amount));
    return out;
  }
}
