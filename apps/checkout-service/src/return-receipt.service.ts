import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  ErrorCode,
  LeadOrderStatus,
  OutboxService,
  parseReturnReceiptId,
  RETURN_PARCEL_ALERT_EVENT,
  ReturnParcelAlertEvent,
  ReturnParcelAlertResultDto,
  ReturnReceiptDto,
  ReturnReceiptScanResult,
  ReturnReceiptScanResultDto,
  ReturnReceiptsPageDto,
  ReturnReceiptStatus,
  tashkentDate,
} from '@app/common';
import { ReturnReceiptViews } from './return-receipt.views';
import { findReturnOrderByCode, normalizeScanCode } from './return-scan-code';

const ID = /^[1-9]\d{0,18}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Kalendar kuni haqiqiy (2026-02-31 — yo‘q). */
const validDay = (date: string) => {
  const at = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === date;
};
/** Kutilayotgan qaytish: rad etilgan (Elchi’da) yoki qaytmoqda — hali birorta aktda qabul qilinmagan. */
export const AWAITED_RETURN_STATUSES: readonly string[] = [
  LeadOrderStatus.REFUSED,
  LeadOrderStatus.RETURNING,
];
const NOT_FOUND = 'Qabul akti topilmadi';

interface ReceiptLock {
  id: string;
  status: ReturnReceiptStatus;
  expectedCount: number | null;
}

/**
 * BE-25 (FE-18 §4, `hujjat-qaytgan-qabul`): Elchi kuryeridan qaytgan posilkalarni qabul qilish akti (`QQ-0020`).
 * Skan buyurtma holatini o‘zgartirmaydi [taklif] — faqat «omborga keldi» qaydi (kim, qachon, qaysi akt).
 */
@Injectable()
export class ReturnReceiptService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
    private readonly views: ReturnReceiptViews,
  ) {}

  /** Shu kuni (Toshkent) ochilgan aktlar va oldingi kunlardan ochiq qolganlari, yangisi tepada. */
  async list(input: { date?: string }): Promise<ReturnReceiptsPageDto> {
    const date = input?.date ?? tashkentDate(new Date());
    if (!DATE.test(date) || !validDay(date))
      throw new BadRequestException({
        message: 'date YYYY-MM-DD bo‘lishi kerak',
        details: [{ field: 'date', error: 'Sana noto‘g‘ri' }],
      });
    const ids = (await this.dataSource.query(
      `SELECT id::text FROM checkout.return_receipt
        WHERE (created_at AT TIME ZONE 'Asia/Tashkent')::date = $1::date
           OR (status = '${ReturnReceiptStatus.OPEN}' AND (created_at AT TIME ZONE 'Asia/Tashkent')::date < $1::date)
        ORDER BY created_at DESC, id DESC
        LIMIT 100`,
      [date],
    )) as Array<{ id: string }>;
    const [{ count }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS count FROM checkout.sales_order o
        WHERE o.source IS NOT NULL AND o.status = ANY($1::text[])
          AND NOT EXISTS (SELECT 1 FROM checkout.return_receipt_line l WHERE l.order_id = o.id)`,
      [AWAITED_RETURN_STATUSES],
    )) as Array<{ count: number }>;
    return {
      items: await this.views.many(ids.map((row) => row.id)),
      atCourier: Number(count),
    };
  }

  async get(rawId: unknown): Promise<ReturnReceiptDto> {
    const id = parseReturnReceiptId(rawId);
    if (!id) throw new NotFoundException(NOT_FOUND);
    const [view] = await this.views.many([id]);
    if (!view) throw new NotFoundException(NOT_FOUND);
    return view;
  }

  async create(input: {
    elchiListNo?: string;
    expectedCount?: number;
    actorId: string;
  }): Promise<ReturnReceiptDto> {
    const actorId = this.actor(input?.actorId);
    const expected = input?.expectedCount;
    if (
      expected !== undefined &&
      expected !== null &&
      (!Number.isSafeInteger(expected) || expected < 1 || expected > 1000)
    )
      throw new BadRequestException({
        message: 'Kutilgan son 1…1000 bo‘lishi kerak',
        details: [{ field: 'expectedCount', error: '1…1000' }],
      });
    const [row] = (await this.dataSource.query(
      `INSERT INTO checkout.return_receipt (elchi_list_no, expected_count, created_by)
       VALUES ($1, $2, $3) RETURNING id::text`,
      [
        input?.elchiListNo?.trim().slice(0, 60) || null,
        expected ?? null,
        actorId,
      ],
    )) as Array<{ id: string }>;
    return this.get(row.id);
  }

  /**
   * Skan: kod (QR, Elchi raqami, `L-1284`) → kutilayotgan buyurtma. Topilmadi yoki qaytish yo‘lida emas — `NOT_LISTED`
   * (hech narsa yozilmaydi); shu yoki boshqa aktda qabul qilingan — `DUPLICATE`; aks holda qator yoziladi — `ACCEPTED`.
   * Akt ochiq bo‘lmasa — 409.
   */
  async scan(input: {
    receiptId: unknown;
    code: unknown;
    actorId: string;
  }): Promise<ReturnReceiptScanResultDto> {
    const actorId = this.actor(input?.actorId);
    const code = normalizeScanCode(input?.code);
    const outcome = await this.dataSource.transaction(async (manager) => {
      const receipt = await this.lock(manager, input?.receiptId);
      if (receipt.status !== ReturnReceiptStatus.OPEN)
        throw this.notOpen(receipt.status);
      const order = await findReturnOrderByCode(manager, code);
      if (!order || !AWAITED_RETURN_STATUSES.includes(order.status))
        return {
          receiptId: receipt.id,
          result: ReturnReceiptScanResult.NOT_LISTED,
          orderId: order?.orderId ?? null,
        };
      const inserted = (await manager.query(
        `INSERT INTO checkout.return_receipt_line (receipt_id, order_id, scanned_code, scanned_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (order_id) DO NOTHING
         RETURNING id`,
        [receipt.id, order.orderId, code, actorId],
      )) as unknown[];
      await manager.query(
        'UPDATE checkout.return_receipt SET updated_at = now() WHERE id = $1',
        [receipt.id],
      );
      return {
        receiptId: receipt.id,
        result: inserted.length
          ? ReturnReceiptScanResult.ACCEPTED
          : ReturnReceiptScanResult.DUPLICATE,
        orderId: order.orderId,
      };
    });
    return {
      result: outcome.result,
      orderId: outcome.orderId,
      receipt: await this.get(outcome.receiptId),
    };
  }

  /**
   * Yakunlash: kamida bitta posilka bo‘lishi kerak (bo‘sh akt — bekor qilinadi, 409). Kuryer ro‘yxatidagi son berilgan va
   * qabul qilingani kam — `SHORT`, izoh majburiy (400). Yakunlangan akt — o‘sha akt (takrorga chidamli).
   */
  async finish(input: {
    receiptId: unknown;
    note?: string;
    actorId: string;
  }): Promise<ReturnReceiptDto> {
    const actorId = this.actor(input?.actorId);
    const note = input?.note?.trim() || null;
    const id = await this.dataSource.transaction(async (manager) => {
      const receipt = await this.lock(manager, input?.receiptId);
      if (
        receipt.status === ReturnReceiptStatus.DONE ||
        receipt.status === ReturnReceiptStatus.SHORT
      )
        return receipt.id;
      if (receipt.status !== ReturnReceiptStatus.OPEN)
        throw this.notOpen(receipt.status);
      const [{ count }] = (await manager.query(
        'SELECT COUNT(*)::int AS count FROM checkout.return_receipt_line WHERE receipt_id = $1',
        [receipt.id],
      )) as Array<{ count: number }>;
      if (!Number(count))
        throw new ConflictException({
          message: 'Birorta posilka qabul qilinmagan — aktni bekor qiling',
          errorCode: ErrorCode.INVALID_STATE,
        });
      const short =
        receipt.expectedCount !== null &&
        Number(count) < Number(receipt.expectedCount);
      if (short && (!note || note.length < 3))
        throw new BadRequestException({
          message: `Kuryer ro‘yxatida ${receipt.expectedCount} ta, qabul qilindi ${count} ta — kuryer izohini yozing`,
          details: [{ field: 'note', error: 'Yetishmaganda izoh majburiy' }],
        });
      await manager.query(
        `UPDATE checkout.return_receipt
            SET status = $2, courier_note = $3, finished_by = $4, finished_at = now(), updated_at = now()
          WHERE id = $1`,
        [
          receipt.id,
          short ? ReturnReceiptStatus.SHORT : ReturnReceiptStatus.DONE,
          note?.slice(0, 1000) ?? null,
          actorId,
        ],
      );
      return receipt.id;
    });
    return this.get(id);
  }

  /** Faqat skansiz ochiq akt bekor qilinadi (qabul qilingan posilka qaydi o‘chmaydi) — aks holda 409. */
  async cancel(input: {
    receiptId: unknown;
    actorId: string;
  }): Promise<ReturnReceiptDto> {
    const actorId = this.actor(input?.actorId);
    const id = await this.dataSource.transaction(async (manager) => {
      const receipt = await this.lock(manager, input?.receiptId);
      if (receipt.status === ReturnReceiptStatus.CANCELLED) return receipt.id;
      if (receipt.status !== ReturnReceiptStatus.OPEN)
        throw this.notOpen(receipt.status);
      const lines = (await manager.query(
        'SELECT 1 FROM checkout.return_receipt_line WHERE receipt_id = $1 LIMIT 1',
        [receipt.id],
      )) as unknown[];
      if (lines.length)
        throw new ConflictException({
          message:
            'Aktda qabul qilingan posilka bor — bekor qilib bo‘lmaydi, yakunlang',
          errorCode: ErrorCode.INVALID_STATE,
        });
      await manager.query(
        `UPDATE checkout.return_receipt
            SET status = $2, cancelled_by = $3, cancelled_at = now(), updated_at = now()
          WHERE id = $1`,
        [receipt.id, ReturnReceiptStatus.CANCELLED, actorId],
      );
      return receipt.id;
    });
    return this.get(id);
  }

  /** §4.3: ro‘yxatda yo‘q posilka — qayd va adminlarga xabar (outbox, bitta tranzaksiyada). */
  async alert(input: {
    code: unknown;
    receiptId?: unknown;
    actorId: string;
  }): Promise<ReturnParcelAlertResultDto> {
    const actorId = this.actor(input?.actorId);
    const code = normalizeScanCode(input?.code);
    const raw = input?.receiptId;
    const receiptId =
      raw === undefined || raw === null || raw === ''
        ? null
        : parseReturnReceiptId(raw);
    if (raw !== undefined && raw !== null && raw !== '' && !receiptId)
      throw new NotFoundException(NOT_FOUND);
    return this.dataSource.transaction(async (manager) => {
      if (receiptId) {
        const found = (await manager.query(
          'SELECT 1 FROM checkout.return_receipt WHERE id = $1',
          [receiptId],
        )) as unknown[];
        if (!found.length) throw new NotFoundException(NOT_FOUND);
      }
      const order = await findReturnOrderByCode(manager, code);
      const [row] = (await manager.query(
        `INSERT INTO checkout.return_parcel_alert (code, order_id, receipt_id, reported_by)
         VALUES ($1, $2, $3, $4) RETURNING id::text, created_at AS "createdAt"`,
        [code, order?.orderId ?? null, receiptId, actorId],
      )) as Array<{ id: string; createdAt: Date }>;
      const event: ReturnParcelAlertEvent = {
        alertId: row.id,
        code,
        orderId: order?.orderId ?? null,
        receiptId,
        reportedBy: actorId,
        occurredAt: new Date(row.createdAt).toISOString(),
      };
      await this.outbox.record(
        {
          aggregateType: 'return_parcel_alert',
          aggregateId: row.id,
          eventType: RETURN_PARCEL_ALERT_EVENT,
          payload: event as unknown as Record<string, unknown>,
        },
        manager,
      );
      return {
        id: row.id,
        code,
        orderId: event.orderId,
        createdAt: event.occurredAt,
      };
    });
  }

  private async lock(
    manager: EntityManager,
    rawId: unknown,
  ): Promise<ReceiptLock> {
    const id = parseReturnReceiptId(rawId);
    if (!id) throw new NotFoundException(NOT_FOUND);
    const [row] = (await manager.query(
      `SELECT id::text, status, expected_count AS "expectedCount"
         FROM checkout.return_receipt WHERE id = $1 FOR UPDATE`,
      [id],
    )) as ReceiptLock[];
    if (!row) throw new NotFoundException(NOT_FOUND);
    return row;
  }

  private notOpen(status: string): ConflictException {
    return new ConflictException({
      message: `Qabul akti ochiq emas (${status})`,
      errorCode: ErrorCode.INVALID_STATE,
    });
  }

  private actor(value: unknown): string {
    const id = String(value ?? '');
    if (!ID.test(id))
      throw new BadRequestException('Foydalanuvchi ID si noto‘g‘ri');
    return id;
  }
}
