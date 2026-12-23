import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  moneyFromDb,
  WHOLESALER_PRODUCT_RETURNS_LIMIT,
  wholesalerReturnsInput,
  wholesalerSalesInput,
  WholesalerMoneyDto,
  WholesalerProductCreditResult,
  WholesalerProductReversal,
  WholesalerSoldUnit,
} from '@app/common';

/**
 * Optovikka yozilgan bazaviy qator (`WHOLESALER_BASE`, faqat yetkazildi jurnalida — split): asl qator (teskari ko‘zgu
 * qatori emas), mahsulot va dona bilan. Hisob — optovikniki (`$1`). BE-79: sotuv eksporti ham shu filtrdan.
 */
export const BASE_FROM = `finance.ledger_entry e
         JOIN finance.account a ON a.id = e.account_id`;
export const BASE_WHERE = `a.type = 'WHOLESALER' AND a.owner_id = $1
          AND e.line_kind = 'WHOLESALER_BASE' AND e.reverses_entry_id IS NULL
          AND e.product_id IS NOT NULL AND e.quantity IS NOT NULL`;
/** Hali turgan (teskari yozilmagan) qator: ushlab turilgan yoki to‘lanadigan/to‘langan. */
const LIVE = `e.state IN ('HOLD', 'AVAILABLE')`;
/** Toshkent kunlari [$3, $4] — ikkalasi ham kiradi. */
export const TASHKENT_PERIOD = (col: string) =>
  `${col} >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
          AND ${col} < ($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'`;

/** Lid buyurtmasi raqami — checkout `leadOrderNumber` bilan bir xil (`L-<id>`); jurnalda odatda yozilgan. */
const orderNumber = (orderId: string) => `L-${orderId}`;

/**
 * BE-30 (OPT-3): optovik paneli — pul holati moliya hisobining o‘zidan (BE-22, BE-33):
 * - ushlab turilgan — HOLD dagi optovik bazaviy qatorlari (Elchi puli hali kelmagan sotuvlar);
 * - to‘lanadigan — optovik hisobining mavjud qoldig‘i (o‘tkazmalar ayirilgan);
 * - to‘langan — haftalik o‘tkazmalar («To‘landi», `WHOLESALER_PAYOUT`);
 * - saqlash xizmati — jami yechilgan haq (BE-118, `STORAGE_FEE`): to‘lanadigan qoldiqdan allaqachon ayirilgan;
 * - erta to‘lovlar — jami, foizi bilan (BE-120, `EARLY_PAYMENT`): qoldiqdan ayirilgan, «to‘langan» ga kirmaydi.
 */
@Injectable()
export class WholesalerBalanceService {
  constructor(private readonly dataSource: DataSource) {}

  async balance(input: { wholesalerId: string }): Promise<WholesalerMoneyDto> {
    const [row] = (await this.dataSource.query(
      `SELECT COALESCE(SUM(e.amount) FILTER (WHERE e.line_kind = 'WHOLESALER_BASE' AND e.state = 'HOLD'), 0)::text AS held,
              COALESCE(-SUM(e.amount) FILTER (WHERE e.line_kind = 'WHOLESALER_PAYOUT'), 0)::text AS paid,
              COALESCE(-SUM(e.amount) FILTER (WHERE e.line_kind = 'STORAGE_FEE'), 0)::text AS "storageFees",
              COALESCE(-SUM(e.amount) FILTER (WHERE e.line_kind = 'EARLY_PAYMENT'), 0)::text AS "earlyPayments",
              COALESCE(MAX(a.available_balance), 0)::text AS payable
         FROM finance.account a
         LEFT JOIN finance.ledger_entry e ON e.account_id = a.id
        WHERE a.type = 'WHOLESALER' AND a.owner_id = $1`,
      [String(input?.wholesalerId ?? '')],
    )) as Array<{
      held: string;
      paid: string;
      payable: string;
      storageFees: string;
      earlyPayments: string;
    }>;
    return {
      held: moneyFromDb(row?.held ?? '0'),
      payable: moneyFromDb(row?.payable ?? '0'),
      paid: moneyFromDb(row?.paid ?? '0'),
      storageFees: moneyFromDb(row?.storageFees ?? '0'),
      earlyPayments: moneyFromDb(row?.earlyPayments ?? '0'),
    };
  }

  /**
   * Panel «sotilgan» (OPT-3): optovikning yetkazilgan buyurtma bazaviy qatorlari (`WHOLESALER_BASE`) — teskari
   * yozilmagan (qaytarilgani REVERSED, teskari qatorning o‘zi `reverses_entry_id` bilan) — mahsulot bo‘yicha dona.
   * Ushlab turilgan (HOLD) va to‘lanadigan yoki to‘langan (AVAILABLE, o‘tkazma — alohida `WHOLESALER_PAYOUT`) pul ham
   * shu qatorlardan — panel raqami pul bilan bir hisob. Bazaviy narxi 0 bo‘lgan qator yozilmaydi (split) — sotilganga kirmaydi.
   */
  async soldUnits(input: {
    wholesalerId: string;
  }): Promise<WholesalerSoldUnit[]> {
    const rows = (await this.dataSource.query(
      `SELECT e.product_id AS "productId", SUM(e.quantity)::int AS quantity
         FROM ${BASE_FROM}
        WHERE ${BASE_WHERE}
          AND ${LIVE}
        GROUP BY e.product_id
        ORDER BY e.product_id`,
      [String(input?.wholesalerId ?? '')],
    )) as Array<{ productId: string; quantity: number }>;
    return rows.map((r) => ({
      productId: String(r.productId),
      quantity: Number(r.quantity),
    }));
  }

  /**
   * BE-25 (FE-23 §7): mahsulot kartasi «Sotuv» — moliya qismi (optovik va mahsulot bo‘yicha).
   * - `credited` — davrda (Toshkent kunlari) yetkazilgan buyurtmalar (`ORDER_DELIVERED` jurnali vaqti) bo‘yicha shu
   *   optovikka yozilgan bazaviy qatorlar, keyin teskari yozilganlari ayirilgan: summa, dona, bir dona narxi (hamma
   *   qatorda bir xil bo‘lsa — o‘sha, aks holda summa ÷ dona; dona yo‘q — null). `reversedOrders` — shu davrda yozilib
   *   keyin to‘liq qaytarilgan (REVERSED) buyurtmalar, teskari yozilgani yangisi tepada. Qisman qaytarish moliyada
   *   yozilmaydi (egaga savol) — bunday buyurtma yozilgan bo‘lib qoladi.
   * - `lifetime` — pilot boshidan: panel «sotilgan» (`soldUnits`) bilan aynan bir filtr (karta va panel bir son).
   * Upsell bilan aralash buyurtmada boshqa optovik qatori o‘z hisobida — bu yerga kirmaydi.
   */
  async productCredited(
    input: unknown,
  ): Promise<WholesalerProductCreditResult> {
    const { wholesalerId, productId, from, to } = wholesalerSalesInput(input);
    const params = [wholesalerId, productId, from, to];
    // shu mahsulotning davrda yetkazilgan buyurtmalardagi qatorlari (yetkazildi jurnali vaqti — Toshkent kunlari)
    const inPeriod = `${BASE_FROM}
           JOIN finance.journal j ON j.id = e.journal_id
          WHERE ${BASE_WHERE}
            AND e.product_id = $2
            AND j.kind = 'ORDER_DELIVERED'
            AND ${TASHKENT_PERIOD('j.occurred_at')}`;
    const [[credited], reversed, [lifetime]] = await Promise.all([
      this.dataSource.query(
        `SELECT COALESCE(SUM(e.amount), 0)::text AS amount,
                COALESCE(SUM(e.quantity), 0)::int AS units,
                MIN(e.amount::numeric / e.quantity)::text AS "minUnit",
                MAX(e.amount::numeric / e.quantity)::text AS "maxUnit"
           FROM ${inPeriod}
            AND ${LIVE}`,
        params,
      ) as Promise<
        Array<{
          amount: string;
          units: number;
          minUnit: string | null;
          maxUnit: string | null;
        }>
      >,
      this.dataSource.query(
        `SELECT j.order_id AS "orderId", j.order_number AS "orderNumber"
           FROM ${inPeriod}
            AND e.state = 'REVERSED'
          GROUP BY j.id, j.order_id, j.order_number
          ORDER BY MAX(e.reversed_at) DESC NULLS LAST, j.id DESC`,
        params,
      ) as Promise<Array<{ orderId: string; orderNumber: string | null }>>,
      // panel «sotilgan» bilan aynan bir filtr (`soldUnits`), faqat shu mahsulot
      this.dataSource.query(
        `SELECT COALESCE(SUM(e.quantity), 0)::int AS units,
                COALESCE(SUM(e.amount), 0)::text AS amount
           FROM ${BASE_FROM}
          WHERE ${BASE_WHERE}
            AND ${LIVE}
            AND e.product_id = $2`,
        [wholesalerId, productId],
      ) as Promise<Array<{ units: number; amount: string }>>,
    ]);
    const amount = moneyFromDb(credited?.amount ?? '0');
    const units = Number(credited?.units ?? 0);
    const sameUnit =
      credited?.minUnit !== null &&
      credited?.minUnit !== undefined &&
      Number(credited.minUnit) === Number(credited.maxUnit);
    return {
      credited: {
        amount,
        units,
        unitPrice:
          units === 0
            ? null
            : sameUnit
              ? Math.round(Number(credited.minUnit))
              : Math.round(amount / units),
        reversedOrders: reversed.map(
          (r) => r.orderNumber || orderNumber(String(r.orderId)),
        ),
      },
      lifetime: {
        units: Number(lifetime?.units ?? 0),
        amount: moneyFromDb(lifetime?.amount ?? '0'),
      },
    };
  }

  /**
   * BE-25 (FE-23 §7): mahsulot kartasi «Qaytganlar» — `REFUNDED`: oynada (`since` Toshkent kunidan, teskari yozuv
   * jurnali `ORDER_REVERSAL` vaqti) shu optovik hisobida teskari yozilgan shu mahsulotning bazaviy qatorlari, buyurtma
   * bo‘yicha (yangisi tepada, 50 tagacha). `amount` — ko‘zgu qatorlari yig‘indisining moduli (hisobda aynan teskari
   * yozilgani; checkout narx nusxasi emas), `quantity` — asl qatorlar donasi (ko‘zgu qatorida dona yo‘q), raqam —
   * yetkazildi jurnalidagi buyurtma raqami. Qisman qaytarish moliyada yozilmaydi (egaga savol) — bunday buyurtma bu
   * yerda chiqmaydi. Upsell bilan aralash buyurtmada boshqa optovik qatori o‘z hisobida — bu yerga kirmaydi.
   */
  async productReversals(input: unknown): Promise<WholesalerProductReversal[]> {
    const { wholesalerId, productId, since } = wholesalerReturnsInput(input);
    const rows = (await this.dataSource.query(
      `SELECT j.order_id AS "orderId", MAX(d.order_number) AS "orderNumber",
              MAX(j.occurred_at) AS at,
              COALESCE(SUM(o.quantity), 0)::int AS quantity,
              ABS(SUM(e.amount))::text AS amount
         FROM ${BASE_FROM}
         JOIN finance.journal j ON j.id = e.journal_id
         JOIN finance.ledger_entry o ON o.id = e.reverses_entry_id
         LEFT JOIN finance.journal d ON d.id = j.reverses_journal_id
        WHERE a.type = 'WHOLESALER' AND a.owner_id = $1
          AND e.line_kind = 'WHOLESALER_BASE' AND e.reverses_entry_id IS NOT NULL
          AND e.product_id = $2
          AND j.kind = 'ORDER_REVERSAL'
          AND j.occurred_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
        GROUP BY j.order_id
        ORDER BY MAX(j.occurred_at) DESC, j.order_id DESC
        LIMIT $4`,
      [wholesalerId, productId, since, WHOLESALER_PRODUCT_RETURNS_LIMIT],
    )) as Array<{
      orderId: string;
      orderNumber: string | null;
      at: Date;
      quantity: number;
      amount: string;
    }>;
    return rows.map((row) => ({
      orderNumber: row.orderNumber || orderNumber(String(row.orderId)),
      at: new Date(row.at).toISOString(),
      quantity: Number(row.quantity),
      amount: moneyFromDb(row.amount),
    }));
  }
}
