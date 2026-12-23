import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  FinanceSettingKey,
  moneyFromDb,
  settlementNumber,
  STALE_LOT_DAYS,
  StorageDailyEvent,
  StorageDailyEventLot,
  storageReference,
  tashkentDate,
  WholesalerServiceDto,
  WholesalerServiceLotDto,
  WholesalerServicesDto,
  WholesalerServicesInput,
  WholesalerServiceType,
} from '@app/common';
import { Line, LedgerService } from './ledger.service';
import { SplitError } from './split';

const ID = /^[1-9]\d{0,18}$/;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const validDay = (value: unknown): value is string => {
  const s = String(value ?? '');
  const d = new Date(`${s}T00:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !Number.isNaN(d.getTime()) &&
    d.toISOString().slice(0, 10) === s
  );
};

/**
 * BE-118 (TZ 6.6 OMB-9): pullik saqlash.
 * - Kirish — inventory ning kunlik soni (`inventory.storage.daily`); summa = dona × kun narxi.
 * - Kun narxi — o‘sha Toshkent kuni boshida (00:00) amaldagi sozlama. Sozlamaga o‘tmish sanasi kiritib bo‘lmaydi (BE-27),
 *   shuning uchun kun boshlangach narxi o‘zgarmaydi: hodisa kech, qayta yoki to‘ldirish bilan kelsa ham summa bir xil,
 *   kiritilishidan oldingi kunlar uchun esa haq yo‘q.
 * - Narx yo‘q yoki 0 — hech narsa yozilmaydi.
 * - Bitta tranzaksiyada `STORAGE_FEE` jurnali (WHOLESALER −, PLATFORM_SERVICE +) va partiya qatorlari
 *   (`storage_charge`). Takrordan himoya: `processOnce` (eventId), jurnal (kind, reference_id) va (optovik, kun, partiya).
 * - Balans manfiy bo‘lishi mumkin — keyingi sotuvdan qoplanadi (BE-33 dagi qaytarish qarzi bilan bir qoida).
 */
@Injectable()
export class StorageFeeService {
  constructor(
    private readonly db: DataSource,
    private readonly ledger: LedgerService,
  ) {}

  onDaily(event: StorageDailyEvent): Promise<void> {
    return this.ledger.guard('finance.storage-daily', event, (m) =>
      this.charge(m, event),
    );
  }

  private async charge(
    m: EntityManager,
    event: StorageDailyEvent,
  ): Promise<void> {
    const { wholesalerId, day, lots } = parse(event);
    const price = await this.priceOn(m, day);
    if (!price) return;
    const total = lots.reduce((sum, lot) => sum + lot.quantity * price, 0);
    if (!Number.isSafeInteger(total))
      throw new SplitError(`summa juda katta: ${total}`);
    const line = (
      account: 'WHOLESALER' | 'PLATFORM_SERVICE',
      amount: number,
    ): Line => ({
      account,
      ownerId: account === 'WHOLESALER' ? wholesalerId : '',
      lineKind: 'STORAGE_FEE',
      itemSeq: 0,
      productId: null,
      amount,
    });
    const journalId = await this.ledger.writeJournal(
      m,
      {
        kind: 'STORAGE_FEE',
        referenceId: storageReference(wholesalerId, day),
        orderId: null,
        eventId: event.eventId,
        occurredAt: `${day}T00:00:00+05:00`,
        gross: total,
      },
      [line('WHOLESALER', -total), line('PLATFORM_SERVICE', total)],
      'AVAILABLE',
    );
    if (!journalId) return; // shu kun allaqachon hisoblangan
    await m.query(
      `INSERT INTO finance.storage_charge
         (wholesaler_id, day, lot_id, lot_number, product_id, product_name, sku, quantity, unit_price, amount, journal_id)
       SELECT $1, $2::date, x.lot_id, x.lot_number, x.product_id, left(x.product_name, 255), x.sku, x.quantity,
              $3::bigint, x.quantity * $3::bigint, $4
         FROM unnest($5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::int[])
           AS x(lot_id, lot_number, product_id, product_name, sku, quantity)`,
      [
        wholesalerId,
        day,
        price,
        journalId,
        lots.map((lot) => lot.lotId),
        lots.map((lot) => lot.lotNumber),
        lots.map((lot) => lot.productId),
        lots.map((lot) => lot.productName),
        lots.map((lot) => lot.sku),
        lots.map((lot) => lot.quantity),
      ],
    );
  }

  /** Kun boshida (00:00 Toshkent) amaldagi narx; kiritilmagan yoki 0 — null. */
  private async priceOn(m: EntityManager, day: string): Promise<number | null> {
    const [row] = (await m.query(
      `SELECT value::text AS value FROM finance.setting
        WHERE key = $1 AND effective_from <= ($2::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
        ORDER BY effective_from DESC LIMIT 1`,
      [FinanceSettingKey.STORAGE_FEE_PER_UNIT_DAY, day],
    )) as Array<{ value: string }>;
    return moneyFromDb(row?.value) || null;
  }

  /** Optovik kabineti: ko‘rsatilgan xizmatlar kun bo‘yicha — faqat o‘ziniki; summalar akt qatorlari bilan bir jadvaldan. */
  async list(input: WholesalerServicesInput): Promise<WholesalerServicesDto> {
    const wholesalerId = String(input?.wholesalerId ?? '');
    if (!ID.test(wholesalerId))
      throw new BadRequestException('wholesalerId noto‘g‘ri');
    if (input.settlementId !== undefined && !ID.test(input.settlementId))
      throw new BadRequestException('settlementId noto‘g‘ri');
    for (const field of ['from', 'to'] as const)
      if (input[field] !== undefined && !validDay(input[field]))
        throw new BadRequestException(`${field}: YYYY-MM-DD sana kerak`);
    const page = Math.max(1, Math.trunc(Number(input.page)) || 1);
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(Number(input.limit)) || DEFAULT_LIMIT),
    );
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException('page juda katta');
    const where = `wholesaler_id = $1 AND ($2::bigint IS NULL OR settlement_id = $2::bigint)
        AND ($3::date IS NULL OR day >= $3::date) AND ($4::date IS NULL OR day <= $4::date)`;
    const params = [
      wholesalerId,
      input.settlementId ?? null,
      input.from ?? null,
      input.to ?? null,
    ];
    // jami, kunlar va partiyalar bitta snapshotda: orada yangi kun yozilsa yoki akt tuzilsa ham o‘zaro mos
    return this.db.transaction('REPEATABLE READ', async (m) => {
      const [totals] = (await m.query(
        `SELECT COUNT(DISTINCT day)::int AS total, COALESCE(SUM(amount), 0)::text AS amount,
                COALESCE(SUM(amount) FILTER (WHERE settlement_id IS NULL), 0)::text AS "notInAct"
           FROM finance.storage_charge WHERE ${where}`,
        params,
      )) as Array<{ total: number; amount: string; notInAct: string }>;
      // bir kunning hamma partiyasi bitta tranzaksiyada yoziladi va bitta aktga kiradi
      const days = (await m.query(
        `SELECT to_char(day, 'YYYY-MM-DD') AS day, SUM(quantity)::int AS quantity, MIN(unit_price)::text AS "unitPrice",
                SUM(amount)::text AS amount, MIN(settlement_id)::text AS "settlementId",
                json_agg(json_build_object('lotId', lot_id, 'lotNumber', lot_number, 'productId', product_id,
                  'productName', product_name, 'sku', sku, 'quantity', quantity, 'amount', amount) ORDER BY id) AS lots
           FROM finance.storage_charge WHERE ${where}
          GROUP BY storage_charge.day ORDER BY storage_charge.day DESC LIMIT $5 OFFSET $6`,
        [...params, limit, offset],
      )) as Array<{
        day: string;
        quantity: number;
        unitPrice: string;
        amount: string;
        settlementId: string | null;
        lots: WholesalerServiceLotDto[];
      }>;
      return {
        unitPrice: await this.priceOn(m, tashkentDate(new Date())),
        staleDays: STALE_LOT_DAYS,
        amount: moneyFromDb(totals.amount),
        notInActAmount: moneyFromDb(totals.notInAct),
        items: days.map((d): WholesalerServiceDto => ({
          type: WholesalerServiceType.STORAGE,
          day: d.day,
          quantity: d.quantity,
          unitPrice: moneyFromDb(d.unitPrice),
          amount: moneyFromDb(d.amount),
          settlement: d.settlementId
            ? { id: d.settlementId, number: settlementNumber(d.settlementId) }
            : null,
          lots: d.lots,
        })),
        total: totals.total,
        page,
        limit,
        totalPages: Math.ceil(totals.total / limit),
      };
    });
  }
}

/** Hodisani tekshirish: buzilgani — `event_failure` (SplitError), yarim hisob yozilmaydi. */
function parse(event: StorageDailyEvent): {
  wholesalerId: string;
  day: string;
  lots: StorageDailyEventLot[];
} {
  const wholesalerId = String(event.wholesalerId ?? '');
  if (!ID.test(wholesalerId)) throw new SplitError('wholesalerId noto‘g‘ri');
  if (!validDay(event.day))
    throw new SplitError(`day noto‘g‘ri: ${String(event.day)}`);
  if (!Array.isArray(event.lots) || !event.lots.length)
    throw new SplitError('partiyalar ro‘yxati bo‘sh');
  const lots = event.lots.map((lot) => {
    if (!ID.test(String(lot?.lotId ?? '')) || !lot.productId)
      throw new SplitError('partiya yoki mahsulot ID si yo‘q');
    if (!Number.isSafeInteger(lot.quantity) || lot.quantity < 1)
      throw new SplitError(
        `partiya ${lot.lotId}: dona noto‘g‘ri (${String(lot.quantity)})`,
      );
    return {
      lotId: String(lot.lotId),
      lotNumber: String(lot.lotNumber ?? ''),
      productId: String(lot.productId),
      productName: String(lot.productName ?? ''),
      sku: String(lot.sku ?? ''),
      quantity: lot.quantity,
    };
  });
  if (new Set(lots.map((lot) => lot.lotId)).size !== lots.length)
    throw new SplitError('bitta partiya ikki marta');
  return { wholesalerId, day: event.day, lots };
}
