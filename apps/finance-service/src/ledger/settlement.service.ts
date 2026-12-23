import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Cron } from '@nestjs/schedule';
import PDFDocument from 'pdfkit';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource, EntityManager } from 'typeorm';
import {
  CATALOG_DISPLAY_LOOKUP,
  CATALOG_WHOLESALER_PAYMENT_DETAILS,
  CatalogDisplayLookupResult,
  ErrorCode,
  moneyFromDb,
  recordOutboxEvent,
  RmqClient,
  sendRpc,
  STALE_LOT_DAYS,
  SETTLEMENT_PAID_EVENT,
  SettlementPaidEvent,
  settlementNumber as actNumber,
  SettlementSettingsDto,
  SettlementSettingsValues,
  WholesalerPaymentDetails,
  returningRows,
  runAsLeader,
  registerPdfFonts,
  SettlementRunResultDto,
  tashkentDate,
  WholesalerSettlementDto,
  WholesalerSettlementPageDto,
  WholesalerSettlementQueryDto,
  WholesalerSettlementStatus,
} from '@app/common';
import {
  attachEarlyPayments,
  detachEarlyPayments,
  earlyPaymentLines,
  OPEN_FAILURE,
  wholesalerPosition,
} from './early-payment.sql';
import { Line, LedgerService } from './ledger.service';
import {
  attachStorage,
  CLOSES_PERIOD,
  STORAGE_DUE,
  storageLines,
} from './storage-fee.sql';

const ID = /^\d{1,19}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
export const SKIPPED_NO_WINDOW = 'RETURN_WINDOW_NOT_SET';
/** Davrning bank fayli olingan: yangi akt qayta yuklangan faylga eski aktlar bilan chiqib, ikki marta to‘lanardi. */
export const SKIPPED_PERIOD_EXPORTED = 'PERIOD_ALREADY_EXPORTED';

export interface SettlementFile {
  fileName: string;
  contentType: string;
  base64: string;
}

interface Row {
  id: string;
  wholesalerId: string;
  periodStart: string;
  periodEnd: string;
  returnWindowDays: number;
  status: WholesalerSettlementStatus;
  totalAmount: string;
  exportedTotal: string | null;
  debtDeducted: string;
  storageAmount: string;
  earlyPaymentAmount: string;
  carriedDebt: string;
  exportedAt: Date | null;
  createdAt: Date;
  paidAt: Date | null;
  paidBy: string | null;
}

const SELECT = `SELECT s.id::text, s.wholesaler_id AS "wholesalerId",
       to_char(s.period_start, 'YYYY-MM-DD') AS "periodStart", to_char(s.period_end, 'YYYY-MM-DD') AS "periodEnd",
       s.return_window_days AS "returnWindowDays", s.status, s.total_amount::text AS "totalAmount",
       s.exported_total::text AS "exportedTotal", s.debt_deducted::text AS "debtDeducted", s.exported_at AS "exportedAt",
       s.storage_amount::text AS "storageAmount", s.early_payment_amount::text AS "earlyPaymentAmount",
       s.carried_debt::text AS "carriedDebt",
       s.created_at AS "createdAt", s.paid_at AS "paidAt", s.paid_by AS "paidBy"
  FROM finance.wholesaler_settlement s`;

const STATUS_TEXT: Record<WholesalerSettlementStatus, string> = {
  READY: 'Tuzildi, bank fayli olinmagan',
  EXPORTED: 'Bank faylida, to‘lov kutilmoqda',
  PAID: 'To‘landi',
  NETTED: 'Qarzga ushlandi, o‘tkazma yo‘q',
  VOID: 'Tovarlar qaytdi, o‘tkazma yo‘q',
};
/** Mingliklar bo‘sh joy bilan (12 345 678); ru-RU ning maxsus bo‘sh joylari oddiy probelga almashtiriladi. */
const fmt = (n: number) =>
  n.toLocaleString('ru-RU').replace(/[\u00a0\u202f]/g, ' ');

/**
 * Bank to‘lov topshiriqnomasi fayli — format almashtiriladigan (bank tanlanmagan, TZ T7 «to‘lov topshiriqnomasi
 * fayli» — T02:166). Hozirgisi: CSV (UTF-8 BOM, «;») [taklif — bank tasdiqlaydi]. Ustunlar — to‘lov topshiriqnomasining
 * majburiy rekvizitlari (Markaziy bank Nizomi, ro‘yxat raqami 3229, 13-band; summani so‘z bilan va imzoni bank tizimi
 * qo‘yadi). Oluvchi (optovik) rekvizitlari va shartnoma katalogdan (BE-07); to‘lovchi — sozlamadan (EQ-05).
 */
export interface BankFileFormat {
  build(rows: BankFileRow[]): SettlementFile;
}

interface BankParty {
  name: string;
  tin: string;
  account: string;
  bankName: string;
  mfo: string;
}

export interface BankFileRow {
  number: string;
  date: string;
  wholesalerId: string;
  amount: number;
  purpose: string;
  recipient: BankParty;
  /** To‘lovchi (platforma) — EQ-05 sozlamasi. */
  payer: BankParty;
  purposeCode: string;
}

/** Bitta to‘lov topshiriqnomasi: optovik, summa va maqsad. */
export type BankPayment = Pick<
  BankFileRow,
  'number' | 'wholesalerId' | 'amount' | 'purpose'
>;

/** `YYYY-MM-DD` → `KK.OO.YYYY` (bank fayli va akt). */
const dmy = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.');

/** Maqsad boshi: shartnoma raqami va sanasi (2026-05-26 dan to‘lov tafsilotida); shartnoma yo‘q — bo‘sh. */
export const contractBasis = (
  payee: Pick<WholesalerPaymentDetails, 'contractNumber' | 'contractDate'>,
): string =>
  payee.contractNumber?.trim()
    ? `${payee.contractNumber.trim()}-sonli${payee.contractDate ? ` ${dmy(payee.contractDate)} sanadagi` : ''} komissiya shartnomasi bo‘yicha `
    : '';

/**
 * To‘lov maqsadi matni: shartnoma, akt va uning davri. Davr — akt davri, sotuv davri emas: qaytarish muddati o‘tgan
 * oldingi sotuvlar ham aktga kiradi. Sanalar KK.OO.YYYY.
 */
export function paymentPurpose(
  payee: Pick<WholesalerPaymentDetails, 'contractNumber' | 'contractDate'>,
  periodStart: string,
  periodEnd: string,
  actId: string,
  /** BE-118: aktdan ushlangan saqlash xizmati — alohida to‘lov emas, faqat maqsad matnida. */
  storageAmount = 0,
  /** BE-120: aktdan ayirilgan erta to‘lov — oldin o‘tkazilgan. */
  earlyPaymentAmount = 0,
): string {
  return `${contractBasis(payee)}sotilgan tovarlar uchun, akt ${actNumber(actId)}, ${dmy(periodStart)}–${dmy(periodEnd)}${storageAmount > 0 ? `, saqlash xizmati ${storageAmount} so‘m ushlangan` : ''}${earlyPaymentAmount > 0 ? `, erta to‘lov ${earlyPaymentAmount} so‘m ushlangan` : ''}`;
}

/**
 * Bank fayli katagi: bitta hujjat — bitta qator (qator ko‘chishi va boshqaruv belgilari bo‘sh joyga), formula bo‘lib
 * ochilmasin (nom va bank nomini optovik o‘zi yozadi) — boshidagi = + - @ olib tashlanadi: bank faylida `'` belgisi
 * rekvizitni buzardi.
 */
export const bankCell = (value: string): string => {
  const v = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .replace(/^[=+\-@\s]+/, '');
  return /[;"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

export const csvBankFile: BankFileFormat = {
  build(rows) {
    const header = [
      'Hujjat',
      'Hujjat raqami',
      'Sana',
      'To‘lovchi',
      'To‘lovchi STIR',
      'To‘lovchi h/r',
      'To‘lovchi banki',
      'To‘lovchi MFO',
      'Oluvchi',
      'Oluvchi STIR',
      'Oluvchi h/r',
      'Oluvchi banki',
      'Oluvchi MFO',
      'Summa',
      'To‘lov maqsadi kodi',
      'To‘lov maqsadi',
    ];
    const lines = rows.map((r) =>
      [
        'To‘lov topshiriqnomasi',
        r.number,
        r.date,
        r.payer.name,
        r.payer.tin,
        r.payer.account,
        r.payer.bankName,
        r.payer.mfo,
        r.recipient.name,
        r.recipient.tin,
        r.recipient.account,
        r.recipient.bankName,
        r.recipient.mfo,
        String(r.amount),
        r.purposeCode,
        r.purpose,
      ]
        .map(bankCell)
        .join(';'),
    );
    const csv = '﻿' + [header.join(';'), ...lines].join('\r\n') + '\r\n';
    return {
      fileName: `bank-topshiriqnoma_${rows[0]?.date ?? 'bosh'}.csv`,
      contentType: 'text/csv; charset=utf-8',
      base64: Buffer.from(csv, 'utf8').toString('base64'),
    };
  },
};

/** Hisob-kitob ishga tushirish qulfi [taklif]: 2101/2102 lead, 2201 cron, 2301–2303 ledger/withdrawal, 6303 payment band. */
const SETTLEMENT_RUN_LOCK_CLASS = 2304;
/** Kelajak lahzasi bilan ishga tushirib bo‘lmaydi (muddati o‘tmagan tovar kirib qoladi); soat farqi uchun 5 daqiqa. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** Ishga tushirish va bank fayli bir-birini kutadi: fayl olinayotganda davrga yangi akt tuzilmaydi. */
const lockRun = (m: EntityManager) =>
  m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
    SETTLEMENT_RUN_LOCK_CLASS,
    'finance-wholesaler-settlement',
  ]);

function validDay(value: unknown, field: string): string {
  const s = String(value ?? '');
  const d = new Date(`${s}T00:00:00Z`);
  if (
    !DAY.test(s) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== s
  )
    throw new BadRequestException(`${field}: YYYY-MM-DD sana kerak`);
  return s;
}

/**
 * BE-33: optovik bilan haftalik hisob-kitob (MOL-7; T01:117 «haftalik avtomatik o‘tkazma: sotilgan va qaytarish muddati
 * o‘tgan tovarlar uchun, akt-sverka bilan»).
 * - Har dushanba 09:00 Toshkent: kesish — shu dushanba 00:00; aktga optovikning WHOLESALER_BASE yozuvlari kiradi:
 *   Elchi puli kelgan (AVAILABLE), teskari qilinmagan, yetkazilganiga qaytarish muddati (EQ-10,
 *   `finance.setting.return_window_days`) to‘lgan, avval aktga kirmagan, buyurtmasida hal qilinmagan xato yo‘q.
 *   Akt tuzilgach o‘zgarmaydi: shu davrga keyin muddati yetgan qator keyingi haftaga qoladi.
 * - Muddat sozlanmagan bo‘lsa akt tuzilmaydi (manbasiz sukut yo‘q).
 * - Bank fayli olingan davr yopiq: biror akti READY dan chiqqan bo‘lsa, `run` shu davrga yangi akt tuzmaydi —
 *   qatorlar keyingi haftaga qoladi (aks holda qayta yuklangan fayl eski aktlarni yana chiqarardi).
 * - Bank fayli (moliya yuklab oladi): har tayyor akt qulf ostida qayta tekshiriladi — qaytgan yoki xatoli qator chiqadi,
 *   oldingi to‘lovlardan keyingi qaytarish qarzi ushlanadi, summa muzlatiladi (EXPORTED, exported_total).
 *   Hammasi qarzga ketsa — NETTED, tovarlar qaytgan bo‘lsa — VOID. Faylda faqat muzlatilgan summa.
 * - BE-118: aktga davr oxirigacha yozilgan saqlash haqi ham kiradi (`storage_amount`) va to‘lovdan ayiriladi; sotuvi
 *   bo‘lmagan optovikka ham akt tuziladi. Yetmagan qismi qarz bo‘lib keyingi aktga o‘tadi (`carried_debt`).
 * - BE-120: puli chiqqan erta to‘lovlar optovikning tovarli keyingi aktiga kiradi (`early_payment_amount`) va to‘lovdan
 *   ayiriladi; yetmagani — shu `carried_debt`. Faqat erta to‘lov uchun akt tuzilmaydi.
 * - «To‘landi»: faqat EXPORTED; ledgerga aynan bank faylidagi summa (WHOLESALER −, COD_CLEARING +). Keyin qaytgan tovar
 *   optovikda qarz bo‘lib qoladi va keyingi aktdan ushlanadi.
 * Qulf tartibi hamma joyda: hisoblar (2301) → akt qatori; run yozuvlarni SKIP LOCKED bilan oladi — hech kimni kutmaydi.
 */
/** Akt PDF: katalogdan nom va rekvizit kutish [taklif]. */
const ACT_CATALOG_TIMEOUT_MS = 3_000;

@Injectable()
export class SettlementService {
  private readonly logger = new Logger(SettlementService.name);
  bankFormat: BankFileFormat = csvBankFile;

  constructor(
    private readonly db: DataSource,
    private readonly ledger: LedgerService,
    // BE-33 (QA 2026-11-21): bank faylidagi oluvchi rekvizitlari katalogdan
    @Optional()
    @Inject(RmqClient.CATALOG)
    private readonly catalog?: ClientProxy,
  ) {}

  @Cron('0 0 9 * * 1', {
    name: 'finance-wholesaler-settlement',
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async weekly(): Promise<void> {
    const res = await runAsLeader(
      this.db,
      'finance-wholesaler-settlement',
      () => this.run({}),
    );
    if (res.ran && res.result.skipped)
      this.logger.warn(`Optovik hisob-kitobi tuzilmadi: ${res.result.skipped}`);
  }

  /** Hozirgi vaqt (testda almashtiriladi). */
  /** BE-33 (QA): qaytarish muddati (EQ-10) va to‘lovchi rekvizitlari (EQ-05) — joriy qiymatlar. */
  async settings(): Promise<SettlementSettingsDto> {
    const text = (await this.db.query(
      `SELECT DISTINCT ON (key) key, value FROM finance.text_setting
        WHERE effective_from <= now()
        ORDER BY key, effective_from DESC`,
    )) as Array<{ key: string; value: string }>;
    const value = (key: string) =>
      text.find((row) => row.key === key)?.value ?? null;
    return {
      returnWindowDays: await this.returnWindowDays(
        this.db.manager,
        new Date(this.nowMs()),
      ),
      payerName: value('payer_name'),
      payerTin: value('payer_tin'),
      payerAccount: value('payer_account'),
      payerMfo: value('payer_mfo'),
      payerBankName: value('payer_bank_name'),
      paymentPurposeCode: value('payment_purpose_code'),
    };
  }

  /** Superadmin kiritadi; har o‘zgarish tarixda (kim, qachon). Berilmagan maydon o‘zgarmaydi. */
  async updateSettings(input: {
    dto: SettlementSettingsValues;
    changedBy: string;
  }): Promise<SettlementSettingsDto> {
    const dto = input?.dto ?? {};
    const changedBy = String(input?.changedBy ?? '');
    if (!ID.test(changedBy))
      throw new BadRequestException('changedBy noto‘g‘ri');
    const patterns: Record<string, RegExp> = {
      payer_tin: /^\d{9}$/,
      payer_account: /^\d{20}$/,
      payer_mfo: /^\d{5}$/,
      payment_purpose_code: /^\d{5}$/,
    };
    const text: Array<[string, string | undefined]> = [
      ['payer_name', dto.payerName?.trim()],
      ['payer_tin', dto.payerTin],
      ['payer_account', dto.payerAccount],
      ['payer_mfo', dto.payerMfo],
      ['payer_bank_name', dto.payerBankName?.trim()],
      ['payment_purpose_code', dto.paymentPurposeCode],
    ];
    for (const [key, value] of text)
      if (
        value !== undefined &&
        (value.length < 2 || (patterns[key] && !patterns[key].test(value)))
      )
        throw new BadRequestException(`${key}: qiymat noto‘g‘ri`);
    if (
      dto.returnWindowDays !== undefined &&
      (!Number.isSafeInteger(dto.returnWindowDays) ||
        dto.returnWindowDays < 0 ||
        dto.returnWindowDays > 365)
    )
      throw new BadRequestException('returnWindowDays 0–365 kun');
    await this.db.transaction(async (m) => {
      for (const [key, value] of text)
        if (value !== undefined)
          await m.query(
            `INSERT INTO finance.text_setting (key, value, effective_from, changed_by)
             VALUES ($1, $2, clock_timestamp(), $3)`,
            [key, value, changedBy],
          );
      if (dto.returnWindowDays !== undefined)
        await m.query(
          `INSERT INTO finance.setting (key, value, effective_from, changed_by)
           VALUES ('return_window_days', $1, clock_timestamp(), $2)`,
          [dto.returnWindowDays, changedBy],
        );
    });
    return this.settings();
  }

  protected nowMs(): number {
    return Date.now();
  }

  private async returnWindowDays(
    m: EntityManager,
    at: Date,
  ): Promise<number | null> {
    const [row] = (await m.query(
      `SELECT value FROM finance.setting
        WHERE key = 'return_window_days' AND effective_from <= $1
        ORDER BY effective_from DESC LIMIT 1`,
      [at],
    )) as Array<{ value: string }>;
    if (!row) return null;
    const n = Number(row.value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }

  /** Hisob-kitob (cron yoki qo‘lda). Takror ishga tushirish xavfsiz: bir yozuv bir marta, bir optovik-davr bir akt. */
  async run(input: { asOf?: string }): Promise<SettlementRunResultDto> {
    const asOf = input?.asOf ? new Date(input.asOf) : new Date();
    if (Number.isNaN(asOf.getTime()))
      throw new BadRequestException('asOf noto‘g‘ri');
    if (asOf.getTime() > this.nowMs() + CLOCK_SKEW_MS)
      throw new BadRequestException('asOf kelajakda bo‘lishi mumkin emas');
    return this.db.transaction(async (m) => {
      await lockRun(m);
      const [{ cutoff, periodStart, periodEnd }] = (await m.query(
        `SELECT (date_trunc('week', $1::timestamptz AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'Asia/Tashkent') AS cutoff,
                to_char(date_trunc('week', $1::timestamptz AT TIME ZONE 'Asia/Tashkent') - interval '7 days', 'YYYY-MM-DD') AS "periodStart",
                to_char(date_trunc('week', $1::timestamptz AT TIME ZONE 'Asia/Tashkent') - interval '1 day', 'YYYY-MM-DD') AS "periodEnd"`,
        [asOf],
      )) as Array<{ cutoff: Date; periodStart: string; periodEnd: string }>;
      // Bank fayli olingan davr (READY dan chiqqan akt — EXPORTED, PAID, NETTED yoki VOID) yopiq
      const [closed] = (await m.query(
        `SELECT 1 FROM finance.wholesaler_settlement s WHERE s.period_end = $1::date AND ${CLOSES_PERIOD} LIMIT 1`,
        [periodEnd],
      )) as unknown[];
      if (closed)
        return {
          periodEnd,
          skipped: SKIPPED_PERIOD_EXPORTED,
          settlements: 0,
          items: 0,
        };
      const days = await this.returnWindowDays(m, asOf);
      if (days === null)
        return {
          periodEnd,
          skipped: SKIPPED_NO_WINDOW,
          settlements: 0,
          items: 0,
        };
      // SKIP LOCKED: qaytarish yoki o‘tkazma tranzaksiyasi ushlab turgan qator kutilmaydi — keyingi haftada kiradi
      const due = (await m.query(
        `SELECT e.id::text AS "entryId", a.owner_id AS "wholesalerId", j.order_id AS "orderId",
                e.product_id AS "productId", e.quantity, e.amount::text AS amount, j.occurred_at AS "deliveredAt"
           FROM finance.ledger_entry e
           JOIN finance.account a ON a.id = e.account_id AND a.type = 'WHOLESALER'
           JOIN finance.journal j ON j.id = e.journal_id AND j.kind = 'ORDER_DELIVERED'
          WHERE e.line_kind = 'WHOLESALER_BASE' AND e.state = 'AVAILABLE' AND e.reverses_entry_id IS NULL
            AND j.occurred_at + make_interval(days => $2) <= $1
            AND NOT EXISTS (SELECT 1 FROM finance.wholesaler_settlement_item i WHERE i.entry_id = e.id)
            AND NOT ${OPEN_FAILURE('j.order_id')}
            -- BE-44 / QA-02: qaytarish so‘rovi ochiq buyurtma — hal bo‘lguncha aktga kirmaydi
            AND NOT EXISTS (SELECT 1 FROM finance.return_pending rp WHERE rp.order_id = j.order_id)
          ORDER BY e.id
          FOR UPDATE OF e SKIP LOCKED`,
        [cutoff, days],
      )) as Array<{
        entryId: string;
        wholesalerId: string;
        orderId: string;
        productId: string | null;
        quantity: number | null;
        amount: string;
        deliveredAt: Date;
      }>;
      const byWholesaler = new Map<string, typeof due>();
      for (const d of due) {
        const list = byWholesaler.get(d.wholesalerId) ?? [];
        list.push(d);
        byWholesaler.set(d.wholesalerId, list);
      }
      // BE-118: sotuvi yo‘q, lekin saqlash haqi yozilgan optovik ham akt oladi
      for (const { wholesalerId } of (await m.query(STORAGE_DUE, [
        periodEnd,
      ])) as Array<{ wholesalerId: string }>)
        if (!byWholesaler.has(wholesalerId)) byWholesaler.set(wholesalerId, []);
      let settlements = 0;
      let items = 0;
      for (const [wholesalerId, list] of [...byWholesaler].sort(([a], [b]) =>
        a < b ? -1 : 1,
      )) {
        // Akt o‘zgarmaydi: optovikning shu davr akti allaqachon bo‘lsa, yangi qatorlar keyingi haftaga
        const created = returningRows<{ id: string }>(
          await m.query(
            `INSERT INTO finance.wholesaler_settlement (wholesaler_id, period_start, period_end, return_window_days)
             VALUES ($1, $2, $3, $4) ON CONFLICT (wholesaler_id, period_end) DO NOTHING RETURNING id::text`,
            [wholesalerId, periodStart, periodEnd, days],
          ),
        );
        // BE-118: tayyor akt hali tovarsiz (faqat saqlash) bo‘lsa, kechikkan sotuv o‘shanga — bir hafta kutib qolmaydi
        const [act] = created.length
          ? created
          : list.length
            ? ((await m.query(
                `SELECT s.id::text FROM finance.wholesaler_settlement s
                  WHERE s.wholesaler_id = $1 AND s.period_end = $2::date AND s.status = 'READY' AND s.storage_amount > 0
                    AND NOT EXISTS (SELECT 1 FROM finance.wholesaler_settlement_item i WHERE i.settlement_id = s.id)
                  FOR UPDATE`,
                [wholesalerId, periodEnd],
              )) as Array<{ id: string }>)
            : [];
        if (!act) continue;
        for (const d of list)
          await m.query(
            `INSERT INTO finance.wholesaler_settlement_item
               (settlement_id, entry_id, order_id, product_id, quantity, amount, delivered_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              act.id,
              d.entryId,
              d.orderId,
              d.productId,
              d.quantity,
              d.amount,
              d.deliveredAt,
            ],
          );
        await this.recalc(m, act.id);
        if (created.length)
          await attachStorage(m, { id: act.id, wholesalerId, periodEnd });
        // BE-120: tovarli aktga; bank fayligacha qo‘shilganini `freeze` biriktiradi
        if (list.length)
          await attachEarlyPayments(m, { id: act.id, wholesalerId, periodEnd });
        settlements++;
        items += list.length;
      }
      return { periodEnd, skipped: null, settlements, items };
    });
  }

  private async recalc(m: EntityManager, id: string): Promise<number> {
    const [row] = returningRows<{ total: string }>(
      await m.query(
        `UPDATE finance.wholesaler_settlement s
            SET total_amount = COALESCE((SELECT SUM(amount) FROM finance.wholesaler_settlement_item i WHERE i.settlement_id = s.id), 0),
                updated_at = now()
          WHERE s.id = $1 RETURNING total_amount::text AS total`,
        [id],
      ),
    );
    return moneyFromDb(row?.total);
  }

  async list(input: {
    query: WholesalerSettlementQueryDto;
  }): Promise<WholesalerSettlementPageDto> {
    const q = input?.query ?? {};
    const page = Math.max(1, Math.trunc(Number(q.page)) || 1);
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(Number(q.limit)) || DEFAULT_LIMIT),
    );
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException('page juda katta');
    if (q.wholesalerId !== undefined && !ID.test(String(q.wholesalerId)))
      throw new BadRequestException('wholesalerId noto‘g‘ri');
    if (q.periodEnd !== undefined) validDay(q.periodEnd, 'periodEnd');
    if (
      q.status !== undefined &&
      !Object.values(WholesalerSettlementStatus).includes(q.status)
    )
      throw new BadRequestException('status noto‘g‘ri');
    const where = `($1::text IS NULL OR s.status = $1) AND ($2::text IS NULL OR s.wholesaler_id = $2)
       AND ($3::date IS NULL OR s.period_end = $3::date)`;
    const params = [
      q.status ?? null,
      q.wholesalerId ?? null,
      q.periodEnd ?? null,
    ];
    const [{ total }] = (await this.db.query(
      `SELECT count(*)::int AS total FROM finance.wholesaler_settlement s WHERE ${where}`,
      params,
    )) as Array<{ total: number }>;
    const rows = (await this.db.query(
      `${SELECT} WHERE ${where} ORDER BY s.period_end DESC, s.id DESC LIMIT $4 OFFSET $5`,
      [...params, limit, offset],
    )) as Row[];
    return {
      items: await this.toDtos(this.db.manager, rows),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async get(input: { id: string }): Promise<WholesalerSettlementDto> {
    const id = this.validId(input?.id);
    const [row] = (await this.db.query(`${SELECT} WHERE s.id = $1`, [
      id,
    ])) as Row[];
    if (!row) throw new NotFoundException('Akt topilmadi');
    return (await this.toDtos(this.db.manager, [row]))[0];
  }

  /** Optovik hisoblari (2301) → akt qatori: qaytarish va to‘lov bilan bir xil tartib. */
  private async lockFor(
    m: EntityManager,
    wholesalerId: string,
  ): Promise<string> {
    const whAcc = await this.ledger.accountId(m, 'WHOLESALER', wholesalerId);
    const cod = await this.ledger.accountId(m, 'COD_CLEARING', '');
    await this.ledger.lockAccounts(m, [whAcc, cod]);
    return whAcc;
  }

  /**
   * Bank faylidan oldin tayyor aktni muzlatish: qaytgan yoki xatoli qatorlar chiqadi, summa qayta hisoblanadi,
   * oldingi to‘lovlardan keyin qaytgan tovar qarzi ushlanadi.
   * Qarz = optovikning hali to‘lanmagan AVAILABLE qatorlari − (mavjud balans − muzlatilgan, lekin to‘lanmagan aktlar).
   *
   * BE-118: saqlash haqi balansdan har kuni yechiladi, shuning uchun bu ayirma shu aktning saqlash haqini ham o‘z ichiga
   * oladi: `owed` = shu akt saqlash haqi + oldingi qarz. Keyingi aktlarga tegishli kunlar (`storageDeferred`)
   * balansga qaytarib qo‘shiladi — bu aktdan ushlanmaydi. Tovar puli yetmasa: avval oldingi qarz, keyin saqlash haqi
   * yopiladi, qolgani — `carried_debt`, balansda qarz bo‘lib turadi va keyingi aktda `oldingi qarz` ga tushadi.
   *
   * BE-120: puli chiqqan erta to‘lov ham xuddi shunday — balansdan yechilgan (yoki bank faylida, `position.free` dan
   * ayirilgan). Ayirish tartibi: oldingi qarz → saqlash haqi → erta to‘lov; yetmagani — `carried_debt`.
   */
  private async freeze(
    m: EntityManager,
    s: Row,
  ): Promise<WholesalerSettlementStatus> {
    const whAcc = await this.lockFor(m, s.wholesalerId);
    const [cur] = (await m.query(`${SELECT} WHERE s.id = $1 FOR UPDATE`, [
      s.id,
    ])) as Row[];
    if (cur.status !== WholesalerSettlementStatus.READY) return cur.status;
    await m.query(
      `DELETE FROM finance.wholesaler_settlement_item i
        USING finance.ledger_entry e
        WHERE i.settlement_id = $1 AND e.id = i.entry_id
          AND (e.state <> 'AVAILABLE' OR ${OPEN_FAILURE('i.order_id')})`,
      [s.id],
    );
    const total = await this.recalc(m, s.id);
    const storage = moneyFromDb(cur.storageAmount);
    const early =
      total > 0
        ? await attachEarlyPayments(m, s)
        : await detachEarlyPayments(m, s.id);
    if (total <= 0 && storage === 0) {
      await m.query(
        `UPDATE finance.wholesaler_settlement SET status = 'VOID', updated_at = now() WHERE id = $1`,
        [s.id],
      );
      return WholesalerSettlementStatus.VOID;
    }
    const p = await wholesalerPosition(m, {
      accountId: whAcc,
      wholesalerId: s.wholesalerId,
      actId: s.id,
    });
    const deductions = storage + early;
    const owed = Math.max(
      deductions,
      p.unpaid - (p.free + p.storageDeferred + p.earlyDeferred),
    );
    const exported = Math.max(0, total - owed);
    const debt = Math.min(total, owed - deductions);
    const carried = owed - (total - exported);
    if (exported > 0) {
      await m.query(
        `UPDATE finance.wholesaler_settlement
            SET status = 'EXPORTED', exported_total = $2, debt_deducted = $3, carried_debt = $4,
                exported_at = now(), updated_at = now()
          WHERE id = $1`,
        [s.id, exported, debt, carried],
      );
      return WholesalerSettlementStatus.EXPORTED;
    }
    await m.query(
      `UPDATE finance.wholesaler_settlement
          SET status = 'NETTED', debt_deducted = $2, carried_debt = $3, updated_at = now() WHERE id = $1`,
      [s.id, debt, carried],
    );
    return WholesalerSettlementStatus.NETTED;
  }

  /**
   * BE-118: optovikning oldingi davrlardagi muzlatilmagan, ushlanmasi (saqlash haqi yoki erta to‘lov — BE-120)
   * tovaridan katta aktlari — shu akt oldidan.
   * Bunday haftaning fayli bo‘sh (404), uni hech kim olmaydi; muzlatilmasa qarzi keyingi to‘lovdan ushlanmay qolardi.
   * O‘tkaziladigan puli bor akt o‘z fayligacha tegilmaydi (savepoint qaytariladi): ushlanmasini o‘zi ushlaydi.
   */
  private async netOlder(m: EntityManager, s: Row): Promise<void> {
    const older = (await m.query(
      `${SELECT} WHERE s.wholesaler_id = $1 AND s.period_end < $2::date AND s.status = 'READY'
          AND s.storage_amount + s.early_payment_amount > 0
        ORDER BY s.period_end`,
      [s.wholesalerId, s.periodEnd],
    )) as Row[];
    for (const act of older) {
      await m.query('SAVEPOINT older_act');
      const status = await this.freeze(m, act);
      await m.query(
        status === WholesalerSettlementStatus.EXPORTED
          ? 'ROLLBACK TO SAVEPOINT older_act'
          : 'RELEASE SAVEPOINT older_act',
      );
    }
  }

  /**
   * Bank fayli (TC3): davrning tayyor aktlari muzlatiladi, faylda — muzlatilgan summalar (oldin muzlatilganlari ham,
   * shuning uchun qayta yuklab olishda summa o‘zgarmaydi; rekvizitlar, shartnoma va sana — joriy). 0 so‘mlik akt kirmaydi.
   * Ishga tushirish qulfi ostida: fayl olingach `run` davrga yangi akt qo‘sha olmaydi (davr yopiq).
   */
  async bankFile(input: { periodEnd: string }): Promise<SettlementFile> {
    const periodEnd = validDay(input?.periodEnd, 'periodEnd');
    let payees = new Map<string, WholesalerPaymentDetails>();
    // To‘lovchi rekvizitlarisiz fayl bankda qabul qilinmaydi (EQ-05) — muzlatishdan oldin
    const payer = await this.bankPayer();
    const rows = await this.db.transaction(async (m) => {
      await lockRun(m);
      const ready = (await m.query(
        `${SELECT} WHERE s.period_end = $1::date AND s.status = 'READY' ORDER BY s.wholesaler_id, s.id`,
        [periodEnd],
      )) as Row[];
      const exported = (await m.query(
        `${SELECT} WHERE s.period_end = $1::date AND s.status = 'EXPORTED' ORDER BY s.id`,
        [periodEnd],
      )) as Row[];
      // Rekvizitsiz to‘lov topshiriqnomasini bank qabul qilmaydi — muzlatishdan oldin tekshiriladi (hech narsa o‘zgarmaydi)
      // BE-118: tovarsiz (faqat saqlash) aktda o‘tkazma bo‘lmaydi — rekviziti yo‘q optovik butun faylni to‘smasin
      payees = await this.payees([
        ...new Set(
          [...ready, ...exported]
            .filter((r) => moneyFromDb(r.totalAmount) > 0)
            .map((r) => r.wholesalerId),
        ),
      ]);
      for (const s of ready) {
        await this.netOlder(m, s);
        await this.freeze(m, s);
      }
      return (await m.query(
        `${SELECT} WHERE s.period_end = $1::date AND s.status = 'EXPORTED' ORDER BY s.id`,
        [periodEnd],
      )) as Row[];
    });
    if (!rows.length)
      throw new NotFoundException('Bu davrda to‘lanadigan akt yo‘q');
    return this.bankDocument(
      payer,
      payees,
      rows.map((r) => ({
        number: actNumber(r.id),
        wholesalerId: r.wholesalerId,
        amount: moneyFromDb(r.exportedTotal),
        purpose: paymentPurpose(
          payees.get(String(r.wholesalerId))!,
          r.periodStart,
          r.periodEnd,
          r.id,
          moneyFromDb(r.storageAmount),
          moneyFromDb(r.earlyPaymentAmount),
        ),
      })),
    );
  }

  /** Bank fayli: to‘lovlar — to‘lovchi va oluvchi rekvizitlari bilan (akt va BE-120 erta to‘lov bitta formatda). */
  bankDocument(
    payer: SettlementSettingsDto,
    payees: Map<string, WholesalerPaymentDetails>,
    payments: BankPayment[],
  ): SettlementFile {
    const today = new Date().toISOString().slice(0, 10);
    return this.bankFormat.build(
      payments.map((payment) => {
        const payee = payees.get(String(payment.wholesalerId))!;
        return {
          ...payment,
          date: today,
          recipient: {
            name: payee.name,
            tin: payee.tin!,
            account: payee.bankAccount!,
            bankName: payee.bankName!,
            mfo: payee.bankMfo!,
          },
          payer: {
            name: payer.payerName!,
            tin: payer.payerTin!,
            account: payer.payerAccount!,
            bankName: payer.payerBankName!,
            mfo: payer.payerMfo!,
          },
          purposeCode: payer.paymentPurposeCode!,
        };
      }),
    );
  }

  /** To‘lovchi (platforma) rekvizitlari; to‘liq bo‘lmasa — 409, nima yetishmasligi bilan (EQ-05). */
  async bankPayer(): Promise<SettlementSettingsDto> {
    const settings = await this.settings();
    const missing = (
      [
        ['nomi', settings.payerName],
        ['STIR', settings.payerTin],
        ['hisob raqami', settings.payerAccount],
        ['bank nomi', settings.payerBankName],
        ['MFO', settings.payerMfo],
        ['to‘lov maqsadi kodi', settings.paymentPurposeCode],
      ] as Array<[string, string | null]>
    )
      .filter(([, value]) => !value)
      .map(([label]) => label);
    if (missing.length)
      throw new ConflictException({
        message: `To‘lovchi (platforma) rekvizitlari sozlanmagan: ${missing.join(', ')} (Moliya → Sozlamalar, EQ-05)`,
        errorCode: ErrorCode.INVALID_STATE,
      });
    return settings;
  }

  /**
   * Oluvchi rekvizitlari (BE-07 katalogi). STIR, hisob raqami, bank nomi, MFO yoki shartnoma bo‘lmasa — 409: qaysi optovikda yetishmasligi
   * aytiladi (admin «Optoviklar» sahifasida to‘ldiradi). Katalog javob bermasa — 503.
   */
  async payees(ids: string[]): Promise<Map<string, WholesalerPaymentDetails>> {
    if (!ids.length) return new Map();
    if (!this.catalog)
      throw new ServiceUnavailableException('Katalog ulanmagan');
    const list = await sendRpc<WholesalerPaymentDetails[]>(
      this.catalog,
      { cmd: CATALOG_WHOLESALER_PAYMENT_DETAILS },
      { ids },
    );
    const byId = new Map(list.map((p) => [String(p.id), p]));
    const missing = ids.filter((id) => {
      const p = byId.get(String(id));
      return (
        !p ||
        !p.tin?.trim() ||
        !p.bankAccount?.trim() ||
        !p.bankName?.trim() ||
        !p.bankMfo?.trim() ||
        !p.contractNumber?.trim() ||
        !p.contractDate
      );
    });
    if (missing.length)
      throw new ConflictException({
        message: `Optovik rekvizitlari to‘liq emas (STIR, hisob raqami, bank nomi, MFO, shartnoma raqami va sanasi): ${missing
          .map((id) => byId.get(String(id))?.name ?? `#${id}`)
          .join(', ')}`,
        errorCode: ErrorCode.INVALID_STATE,
      });
    return byId;
  }

  /**
   * «To‘landi»: moliya bank faylidagi summani o‘tkazdi. Faqat EXPORTED; ledgerga aynan muzlatilgan summa
   * (WHOLESALER −, COD_CLEARING +). Keyin qaytgan tovar optovikda qarz bo‘lib qoladi (keyingi aktdan ushlanadi).
   * Takror bosilsa — o‘sha natija.
   *
   * BE-68: optovikka «Pul o‘tkazildi» (`finance.wholesaler.paid`, BE-47) shu tranzaksiyada outboxga (ilgari gateway
   * commitdan keyin yuborardi): takror bosish yangi hodisa bermaydi, rollback bo‘lsa — hodisa yo‘q.
   */
  async markPaid(input: {
    id: string;
    paidBy: string;
  }): Promise<WholesalerSettlementDto> {
    const id = this.validId(input?.id);
    const paidBy = String(input?.paidBy ?? '');
    if (!ID.test(paidBy)) throw new BadRequestException('paidBy noto‘g‘ri');
    await this.db.transaction(async (m) => {
      const [head] = (await m.query(`${SELECT} WHERE s.id = $1`, [
        id,
      ])) as Row[];
      if (!head) throw new NotFoundException('Akt topilmadi');
      await this.lockFor(m, head.wholesalerId);
      const [s] = (await m.query(`${SELECT} WHERE s.id = $1 FOR UPDATE`, [
        id,
      ])) as Row[];
      if (s.status === WholesalerSettlementStatus.PAID) return;
      if (s.status !== WholesalerSettlementStatus.EXPORTED)
        throw new ConflictException({
          message: `Akt ${s.status} holatida — «To‘landi» faqat bank faylidan keyin`,
          errorCode: ErrorCode.INVALID_STATE,
        });
      const total = moneyFromDb(s.exportedTotal);
      const reference = `settlement:${id}`;
      const lines: Line[] = [
        {
          account: 'WHOLESALER',
          ownerId: s.wholesalerId,
          lineKind: 'WHOLESALER_PAYOUT',
          itemSeq: 0,
          productId: null,
          amount: -total,
        },
        {
          account: 'COD_CLEARING',
          ownerId: '',
          lineKind: 'WHOLESALER_PAYOUT',
          itemSeq: 0,
          productId: null,
          amount: total,
        },
      ];
      const journalId = await this.ledger.writeJournal(
        m,
        {
          kind: 'WHOLESALER_PAID',
          referenceId: reference,
          orderId: null,
          eventId: reference,
          occurredAt: new Date().toISOString(),
          gross: total,
        },
        lines,
        'AVAILABLE',
      );
      if (!journalId)
        throw new Error(
          `settlement ${id}: jurnal allaqachon bor, holat PAID emas`,
        );
      await m.query(
        `UPDATE finance.wholesaler_settlement
            SET status = 'PAID', paid_by = $2, paid_at = now(), journal_id = $3, updated_at = now()
          WHERE id = $1`,
        [id, paidBy, journalId],
      );
      const event: SettlementPaidEvent = {
        settlementId: id,
        number: actNumber(id),
        wholesalerId: s.wholesalerId,
        amount: total,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
      };
      await recordOutboxEvent(m, 'finance', {
        aggregateType: 'wholesaler_settlement',
        aggregateId: id,
        eventType: SETTLEMENT_PAID_EVENT,
        payload: event,
      });
    });
    return this.get({ id });
  }

  /**
   * Akt-sverka PDF (dizayn `hujjat-akt-sverka` chizilmagan — tarkib [taklif]). Tomonlar: komissioner (platforma) —
   * moliya sozlamasidan (EQ-05), komitent (optovik) — katalogdan (BE-07): nomi, STIR, shartnoma; tovar — nomi bilan.
   * Rekvizit to‘liq bo‘lmasa yoki katalog javob bermasa ham PDF chiqadi («—»; bank faylidan farqli — u 409).
   * PDF ni optovik ham yuklaydi — ichki ko‘rsatma yozilmaydi. Platforma rekvizitlari akt sanasidagi sozlamadan
   * (keyin o‘zgartirilsa eski akt o‘zgarmaydi); optovik rekvizitlari katalogda tarixsiz — joriy qiymat.
   */
  async actPdf(input: { id: string }): Promise<SettlementFile> {
    const s = await this.get(input);
    const [payer, parties] = await Promise.all([
      this.payerAt(new Date(s.exportedAt ?? s.createdAt)),
      this.actParties(
        s.wholesalerId,
        s.items.map((i) => i.productId),
      ),
    ]);
    const d = parties.details;
    const doc = registerPdfFonts(new PDFDocument({ size: 'A4', margin: 40 }));
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc.fontSize(14).text(`AKT-SVERKA ${s.number}`, { align: 'center' });
    doc.moveDown(0.5).fontSize(10);
    doc.text(`Davr: ${dmy(s.periodStart)} — ${dmy(s.periodEnd)}`);
    doc.text(
      `Komissioner (platforma): ${payer.name ?? '—'}, STIR ${payer.tin ?? '—'}`,
    );
    doc.text(
      `Komitent (optovik): ${parties.wholesalerName ?? '—'}, STIR ${d?.tin?.trim() || '—'}`,
    );
    doc.text(
      `Asos: komissiya shartnomasi № ${d?.contractNumber?.trim() || '—'}${d?.contractDate ? `, ${dmy(d.contractDate)}` : ''}`,
    );
    doc.text(
      `Qaytarish muddati: ${s.returnWindowDays} kun; aktga Elchi puli kelgan va muddati o‘tgan tovarlar kiradi.`,
    );
    doc.text(
      `Holat: ${s.status === WholesalerSettlementStatus.NETTED && s.earlyPaymentAmount > 0 ? 'Erta to‘lovga ushlandi, o‘tkazma yo‘q' : STATUS_TEXT[s.status]}${s.paidAt ? ` (${dmy(new Date(s.paidAt).toISOString().slice(0, 10))})` : ''}`,
    );
    doc.moveDown();
    if (s.items.length || !s.storage.length)
      doc.text('Buyurtma | Tovar | Soni | Yetkazilgan | Summa, so‘m');
    for (const i of s.items)
      doc.text(
        `${i.orderId} | ${i.productId ? (parties.productNames.get(String(i.productId)) ?? `mahsulot #${i.productId}`) : '—'} | ${i.quantity ?? '—'} | ${dmy(new Date(i.deliveredAt).toISOString().slice(0, 10))} | ${fmt(i.amount)}`,
      );
    // BE-118: saqlash xizmati — kabinetdagi xizmatlar ro‘yxati bilan bir jadvaldan
    if (s.storage.length) {
      if (s.items.length) doc.moveDown();
      doc.text(
        `Saqlash xizmati (${STALE_LOT_DAYS} kundan beri sotilmagan tovar)`,
      );
      doc.text('Partiya | Tovar | Kunlar | Dona × kun × narx | Summa, so‘m');
      for (const l of s.storage)
        doc.text(
          `${l.lotNumber} | ${l.productName || `mahsulot #${l.productId}`} | ${dmy(l.from)}–${dmy(l.to)} | ${fmt(l.quantity)} × ${l.days} × ${fmt(l.unitPrice)} | ${fmt(l.amount)}`,
        );
    }
    // BE-120: erta to‘lovlar — har so‘rov bitta qator
    if (s.earlyPayments.length) {
      doc.moveDown().text('Erta to‘lovlar (shu aktdan ayriladi)');
      doc.text('So‘rov | Sana | Optovikka | Foiz | Ayriladi, so‘m');
      for (const l of s.earlyPayments)
        doc.text(
          `${l.number} | ${dmy(tashkentDate(new Date(l.exportedAt)))} | ${fmt(l.netAmount)}${l.paidAt ? '' : ' (to‘lov kutilmoqda)'} | ${fmt(l.feeAmount)} | ${fmt(l.amount)}`,
        );
    }
    const right = { align: 'right' } as const;
    doc.moveDown().text(`Tovarlar jami: ${fmt(s.totalAmount)} so‘m`, right);
    if (s.storageAmount > 0)
      doc.text(`Saqlash xizmati: −${fmt(s.storageAmount)} so‘m`, right);
    if (s.earlyPaymentAmount > 0)
      doc.text(`Erta to‘lov: −${fmt(s.earlyPaymentAmount)} so‘m`, right);
    // qarzi yo‘q aktda so‘ralmaydi
    const deductedBefore =
      s.debtDeducted + s.carriedDebt > 0 && (await this.hasDeductedBefore(s));
    if (s.debtDeducted > 0)
      doc.text(
        `${deductedBefore ? 'Oldingi aktlardan qolgan qarz ushlandi' : 'Oldingi qaytarishlar qarzi ushlandi'}: ${fmt(s.debtDeducted)} so‘m`,
        right,
      );
    doc.fontSize(12).text(`O‘tkaziladi: ${fmt(s.payoutAmount)} so‘m`, right);
    if (
      s.carriedDebt > 0 &&
      (s.storageAmount + s.earlyPaymentAmount > 0 || deductedBefore)
    )
      doc
        .fontSize(10)
        .text(
          `Keyingi aktdan ushlanadigan qarz: ${fmt(s.carriedDebt)} so‘m`,
          right,
        );
    doc
      .fontSize(10)
      .moveDown(2)
      .text('Komissioner: ____________________   Muhr o‘rni')
      .moveDown()
      .text('Komitent: ____________________   Muhr o‘rni');
    doc.end();
    const pdf = await done;
    return {
      fileName: `akt-sverka_${s.number}_${s.periodEnd}.pdf`,
      contentType: 'application/pdf',
      base64: pdf.toString('base64'),
    };
  }

  /** Oldingi aktlarida saqlash haqi (BE-118) yoki erta to‘lov (BE-120) bo‘lgan: «oldingi qarz» faqat qaytarish emas. */
  private async hasDeductedBefore(
    s: WholesalerSettlementDto,
  ): Promise<boolean> {
    const [row] = (await this.db.query(
      `SELECT EXISTS (SELECT 1 FROM finance.wholesaler_settlement
                       WHERE wholesaler_id = $1 AND period_end < $2::date
                         AND storage_amount + early_payment_amount > 0) AS used`,
      [s.wholesalerId, s.periodEnd],
    )) as Array<{ used: boolean }>;
    return row?.used === true;
  }

  /**
   * Platforma (to‘lovchi) nomi va STIR i — `at` paytida amalda bo‘lgan sozlama (EQ-05); u paytda hali kiritilmagan
   * bo‘lsa — joriy qiymat.
   */
  private async payerAt(
    at: Date,
  ): Promise<{ name: string | null; tin: string | null }> {
    const rows = (await this.db.query(
      `SELECT DISTINCT ON (key) key, value FROM finance.text_setting
        WHERE key IN ('payer_name', 'payer_tin') AND effective_from <= $1
        ORDER BY key, effective_from DESC`,
      [Number.isNaN(at.getTime()) ? new Date() : at],
    )) as Array<{ key: string; value: string }>;
    const current = await this.settings();
    const value = (key: string) => rows.find((r) => r.key === key)?.value;
    return {
      name: value('payer_name') ?? current.payerName,
      tin: value('payer_tin') ?? current.payerTin,
    };
  }

  /**
   * Akt tomonlari: optovik rekvizitlari va tovar nomlari katalogdan. `payees` dan farqli — to‘liq bo‘lmasa yoki
   * katalog javob bermasa ham xato emas (akt «—» bilan chiqadi, bank fayli esa 409). Kutish qisqa — PDF yuklash
   * gateway chegarasiga (10 s) yetmasin.
   */
  private async actParties(
    wholesalerId: string,
    productIds: Array<string | null>,
  ): Promise<{
    details: WholesalerPaymentDetails | null;
    wholesalerName: string | null;
    productNames: Map<string, string | null>;
  }> {
    const ask = <T>(cmd: string, data: unknown): Promise<T | null> =>
      this.catalog
        ? firstValueFrom(
            this.catalog
              .send<T>({ cmd }, data)
              .pipe(timeout(ACT_CATALOG_TIMEOUT_MS)),
          ).catch((error: unknown) => {
            this.logger.warn(
              `Akt PDF: katalog javob bermadi (${cmd}): ${(error as Error)?.message ?? error}`,
            );
            return null;
          })
        : Promise.resolve(null);
    const [list, display] = await Promise.all([
      ask<WholesalerPaymentDetails[]>(CATALOG_WHOLESALER_PAYMENT_DETAILS, {
        ids: [wholesalerId],
      }),
      ask<CatalogDisplayLookupResult>(CATALOG_DISPLAY_LOOKUP, {
        shopIds: [wholesalerId],
        productIds: [...new Set(productIds.filter((id): id is string => !!id))],
      }),
    ]);
    const details =
      (list ?? []).find((p) => String(p.id) === String(wholesalerId)) ?? null;
    return {
      details,
      wholesalerName:
        details?.name ??
        display?.shops?.find((x) => String(x.id) === String(wholesalerId))
          ?.name ??
        null,
      productNames: new Map(
        (display?.products ?? []).map((p) => [String(p.id), p.name ?? null]),
      ),
    };
  }

  private validId(v: unknown): string {
    const s = String(v ?? '');
    if (!ID.test(s)) throw new BadRequestException('id noto‘g‘ri');
    return s;
  }

  private async toDtos(
    m: EntityManager,
    rows: Row[],
  ): Promise<WholesalerSettlementDto[]> {
    if (!rows.length) return [];
    const items = (await m.query(
      `SELECT settlement_id::text AS "settlementId", order_id AS "orderId", product_id AS "productId",
              quantity, amount::text AS amount, delivered_at AS "deliveredAt"
         FROM finance.wholesaler_settlement_item WHERE settlement_id = ANY($1::bigint[])
        ORDER BY delivered_at, id`,
      [rows.map((r) => r.id)],
    )) as Array<{
      settlementId: string;
      orderId: string;
      productId: string | null;
      quantity: number | null;
      amount: string;
      deliveredAt: Date;
    }>;
    const ids = rows.map((r) => r.id);
    const storage = await storageLines(m, ids);
    const early = await earlyPaymentLines(m, ids);
    return rows.map((r) => {
      const own = items.filter((i) => i.settlementId === r.id);
      const totalAmount = moneyFromDb(r.totalAmount);
      const storageAmount = moneyFromDb(r.storageAmount);
      const earlyPaymentAmount = moneyFromDb(r.earlyPaymentAmount);
      const debtDeducted = moneyFromDb(r.debtDeducted);
      const exportedTotal =
        r.exportedTotal === null ? null : moneyFromDb(r.exportedTotal);
      return {
        id: r.id,
        number: actNumber(r.id),
        wholesalerId: r.wholesalerId,
        periodStart: r.periodStart,
        periodEnd: r.periodEnd,
        returnWindowDays: r.returnWindowDays,
        status: r.status,
        totalAmount,
        storageAmount,
        storage: storage.get(r.id) ?? [],
        earlyPaymentAmount,
        earlyPayments: early.get(r.id) ?? [],
        // `settlement-response` dagi PAYOUT bilan bir qoida
        payoutAmount:
          exportedTotal ??
          Math.max(
            0,
            totalAmount - debtDeducted - storageAmount - earlyPaymentAmount,
          ),
        exportedTotal,
        debtDeducted,
        carriedDebt: moneyFromDb(r.carriedDebt),
        exportedAt: r.exportedAt,
        itemsCount: own.length,
        items: own.map((i) => ({
          orderId: i.orderId,
          productId: i.productId,
          quantity: i.quantity,
          amount: moneyFromDb(i.amount),
          deliveredAt: i.deliveredAt,
        })),
        createdAt: r.createdAt,
        paidAt: r.paidAt,
        paidBy: r.paidBy,
      };
    });
  }
}
