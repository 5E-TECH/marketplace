import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, QueryFailedError } from 'typeorm';
import {
  AdminLotReturnRequestDto,
  AdminLotReturnRequestPageDto,
  InboundShipmentStatus,
  isLeadBigintId,
  LOT_RETURN_REQUEST_COMMENT_MAX,
  LotReturnRequestStatus,
  lotReturnRequestNumber,
  WholesalerLotReturnRequestResultDto,
  wholesalerReturnActNumber,
  WholesalerReturnLineSource,
} from '@app/common';
import { shipmentNumber } from './inbound.service';
import { recordLotReturnRequested } from './inventory.helpers';
import { activeActIdSql } from './wholesaler-return.queries';
import { WholesalerStockService } from './wholesaler-stock.service';

const LOT_NOT_FOUND = 'Partiya topilmadi';
const LOT_EMPTY = 'Partiyada qoldiq yo‘q';
const REQUEST_OPEN = 'Bu partiya bo‘yicha so‘rov allaqachon yuborilgan';

const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

interface LotRow {
  id: string;
  shipmentId: string;
  productId: string;
  productName: string;
  sku: string;
  variantId: string;
}

export interface RequestRow {
  id: string;
  status: LotReturnRequestStatus;
  wholesalerId: string;
  lotId: string;
  shipmentId: string;
  stockLotId: string | null;
  productId: string;
  productName: string;
  variantId: string;
  sku: string;
  batch: string | null;
  expiryDate: string | null;
  cell: string | null;
  quantity: number;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
  requestedBy: string;
  pickupDate: string | null;
  rejectReason: string | null;
  decidedAt: Date | null;
  /** Akt ID si (raqam) — ko‘rinishda `OT-…`. */
  actId: string | null;
}

/**
 * Admin qatori — ro‘yxat va qaror (kun belgilash, rad etish, BE-57) javobi uchun bitta SELECT (`WHERE` chaqiruvchida).
 * Qaror payti — rad etilgan, bo‘lmasa oxirgi marta kun belgilangan payt; akt — so‘rovni ushlab turgan (imzo kutayotgan
 * yoki topshirilgan) eng yangi OT-akt.
 */
export const ADMIN_REQUEST_SELECT = `SELECT r.id::text, r.status, r.wholesaler_id::text AS "wholesalerId",
       r.shipment_item_id::text AS "lotId", i.shipment_id::text AS "shipmentId",
       r.stock_lot_id::text AS "stockLotId", i.product_id::text AS "productId",
       i.product_name AS "productName", r.variant_id::text AS "variantId", i.sku,
       COALESCE(l.batch, i.batch) AS batch,
       to_char(COALESCE(l.expiry_date, i.expiry_date), 'YYYY-MM-DD') AS "expiryDate",
       i.cell, r.quantity, r.comment, r.created_at AS "createdAt",
       r.updated_at AS "updatedAt", r.requested_by::text AS "requestedBy",
       to_char(r.pickup_date, 'YYYY-MM-DD') AS "pickupDate", r.reject_reason AS "rejectReason",
       COALESCE(r.rejected_at, r.scheduled_at) AS "decidedAt",
       ${activeActIdSql(WholesalerReturnLineSource.LOT_RETURN, 'r.id')} AS "actId"
  FROM inventory.lot_return_request r
  JOIN inventory.inbound_shipment_item i ON i.id = r.shipment_item_id
  LEFT JOIN inventory.stock_lot l ON l.id = r.stock_lot_id`;

/** Admin qatori ko‘rinishi; nomlar (optovik, so‘ragan) — gateway da. */
export function adminRequestView(row: RequestRow): AdminLotReturnRequestDto {
  return {
    id: row.id,
    number: lotReturnRequestNumber(row.id),
    status: row.status,
    wholesalerId: row.wholesalerId,
    wholesalerName: null,
    lotId: row.lotId,
    lotNumber: shipmentNumber(row.shipmentId),
    shipmentId: row.shipmentId,
    stockLotId: row.stockLotId,
    productId: row.productId,
    productName: row.productName,
    variantId: row.variantId,
    sku: row.sku,
    batch: row.batch,
    expiryDate: row.expiryDate,
    cell: row.cell,
    quantity: Number(row.quantity),
    comment: row.comment,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    requestedBy: row.requestedBy,
    requestedByName: null,
    pickupDate: row.pickupDate,
    rejectReason: row.rejectReason,
    decidedAt: row.decidedAt,
    actId: row.actId ? wholesalerReturnActNumber(row.actId) : null,
  };
}

/**
 * BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi. Optovik muddati sabab sotuvdan chiqqan yoki muddati yaqin
 * partiyani qaytarib olishni so‘raydi; so‘rov faqat yoziladi — qoldiq o‘zgarmaydi, ombor keyin ishlaydi (OMB-6, M2)
 * [taklif]. Partiya va qoldiq `GET /wholesaler/stock/lots` dagi hisob bilan bir xil (`WholesalerStockService.lotItems`).
 * Admin va omborchi ro‘yxatda ko‘radi (so‘rov yo‘qolmaydi), yangi so‘rov haqida admin va superadminga xabar (outbox).
 */
@Injectable()
export class LotReturnRequestService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly stock: WholesalerStockService,
  ) {}

  /**
   * Tekshiruv tartibi — frontend mock bilan bir xil: partiya (o‘zining `RECEIVED`/`DISCREPANCY` postavka qatori, aks
   * holda 404) → qoldiq > 0 (409) → ochiq so‘rov yo‘q (409) → `quantity` 1…qoldiq (400) → izoh ≤ 500 (400). Partiya
   * qatori qulflanadi: bir vaqtdagi ikki so‘rovdan biri o‘tadi, ikkinchisi 409 (qisman UNIQUE indeks — ikkinchi qavat).
   * Qulf — `FOR NO KEY UPDATE`: partiyani ko‘chirish (BE-59) yangi bo‘lakni shu qatorga bog‘laydi (FK) va kutib qolmaydi,
   * aks holda ikkalasi bir-birini kutardi (deadlock).
   */
  async create(input: {
    wholesalerId: string;
    lotId: string;
    quantity: unknown;
    comment?: unknown;
    actorId: string;
  }): Promise<WholesalerLotReturnRequestResultDto> {
    const wholesalerId = String(input?.wholesalerId ?? '');
    if (!isLeadBigintId(wholesalerId))
      throw fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
    const actorId = String(input?.actorId ?? '');
    if (!isLeadBigintId(actorId))
      throw fieldError('actorId', 'Foydalanuvchi ID si noto‘g‘ri');
    // partiya ID si frontend uchun shaffof — noto‘g‘ri ko‘rinishdagisi ham «topilmadi»
    const lotId = String(input?.lotId ?? '');
    if (!isLeadBigintId(lotId)) throw new NotFoundException(LOT_NOT_FOUND);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const [lot] = (await manager.query(
          `SELECT i.id::text, i.shipment_id::text AS "shipmentId", i.product_id::text AS "productId",
                  i.product_name AS "productName", i.sku, i.variant_id::text AS "variantId"
             FROM inventory.inbound_shipment_item i
             JOIN inventory.inbound_shipment s ON s.id = i.shipment_id
            WHERE i.id = $1 AND s.wholesaler_id = $2 AND s.status = ANY($3::text[])
              FOR NO KEY UPDATE OF i`,
          [
            lotId,
            wholesalerId,
            [InboundShipmentStatus.RECEIVED, InboundShipmentStatus.DISCREPANCY],
          ],
        )) as LotRow[];
        if (!lot) throw new NotFoundException(LOT_NOT_FOUND);

        const item = (
          await this.stock.lotItems(manager, {
            wholesalerId,
            productId: lot.productId,
          })
        ).find((row) => row.id === lot.id);
        const onHand = item?.onHand ?? 0;
        if (onHand <= 0) throw new ConflictException(LOT_EMPTY);

        // shart qisman UNIQUE indeks sharti bilan aynan bir xil — indeks ishlaydi
        const [open] = (await manager.query(
          `SELECT id FROM inventory.lot_return_request
            WHERE shipment_item_id = $1
              AND status IN ('${LotReturnRequestStatus.REQUESTED}', '${LotReturnRequestStatus.SCHEDULED}')`,
          [lot.id],
        )) as Array<{ id: string }>;
        if (open) throw new ConflictException(REQUEST_OPEN);

        const quantity = input?.quantity;
        if (
          typeof quantity !== 'number' ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          quantity > onHand
        )
          throw fieldError(
            'quantity',
            `quantity — 1 dan ${onHand} gacha butun son`,
          );
        const comment = commentOf(input?.comment);

        const [row] = (await manager.query(
          `INSERT INTO inventory.lot_return_request
                  (shipment_item_id, stock_lot_id, wholesaler_id, variant_id, quantity, comment, status, requested_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id::text, created_at AS "createdAt"`,
          [
            lot.id,
            item?.stockLotId ?? null,
            wholesalerId,
            lot.variantId,
            quantity,
            comment,
            LotReturnRequestStatus.REQUESTED,
            actorId,
          ],
        )) as Array<{ id: string; createdAt: Date }>;
        const number = lotReturnRequestNumber(row.id);
        await recordLotReturnRequested(manager, {
          requestId: row.id,
          number,
          lotId: lot.id,
          lotNumber: shipmentNumber(lot.shipmentId),
          wholesalerId,
          productId: lot.productId,
          productName: lot.productName,
          sku: lot.sku,
          quantity,
          createdAt: new Date(row.createdAt).toISOString(),
        });
        return {
          id: number,
          lotId: lot.id,
          quantity,
          status: LotReturnRequestStatus.REQUESTED,
          createdAt: row.createdAt,
          comment,
        };
      });
    } catch (error) {
      // qulfdan o‘tib ketgan holat (masalan, boshqa yo‘l bilan yozilgan so‘rov) — indeks ushlaydi
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string })?.code === '23505'
      )
        throw new ConflictException(REQUEST_OPEN);
      throw error;
    }
  }

  /**
   * Admin ro‘yxati: holat va optovik bo‘yicha, yangisi tepada. Nomlar (optovik, so‘ragan) — gateway da. BE-57: olib
   * ketish kuni, rad etish sababi, qaror payti va OT-akt ham.
   */
  async list(input: {
    status?: string | null;
    wholesalerId?: string | null;
    page?: number;
    limit?: number;
  }): Promise<AdminLotReturnRequestPageDto> {
    const status = input?.status ?? null;
    if (
      status !== null &&
      !Object.values<string>(LotReturnRequestStatus).includes(status)
    )
      throw fieldError(
        'status',
        `status — ${Object.values(LotReturnRequestStatus).join(', ')} dan biri`,
      );
    const wholesalerId =
      input?.wholesalerId === undefined || input?.wholesalerId === null
        ? null
        : String(input.wholesalerId);
    if (wholesalerId !== null && !isLeadBigintId(wholesalerId))
      throw fieldError(
        'wholesalerId',
        'wholesalerId musbat son bo‘lishi kerak',
      );
    const page = Number(input?.page ?? 1);
    if (!Number.isSafeInteger(page) || page < 1)
      throw fieldError('page', 'page — musbat butun son');
    const limit = Number(input?.limit ?? 20);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw fieldError('limit', 'limit — 1 dan 100 gacha butun son');

    const where = `($1::text IS NULL OR r.status = $1::text)
       AND ($2::bigint IS NULL OR r.wholesaler_id = $2::bigint)`;
    const [{ total }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS total FROM inventory.lot_return_request r WHERE ${where}`,
      [status, wholesalerId],
    )) as Array<{ total: number }>;
    const rows = (await this.dataSource.query(
      `${ADMIN_REQUEST_SELECT}
        WHERE ${where}
        ORDER BY r.id DESC
        LIMIT $3 OFFSET $4`,
      [status, wholesalerId, limit, (page - 1) * limit],
    )) as RequestRow[];
    return {
      items: rows.map(adminRequestView),
      total: Number(total),
      page,
      limit,
    };
  }
}

/** Izoh: matn yoki yo‘q; bo‘shliqlar olib tashlanadi, bo‘sh — null; 500 belgidan ko‘p — 400. */
function commentOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fieldError('comment', 'comment — matn');
  const comment = value.trim();
  if (!comment) return null;
  if (comment.length > LOT_RETURN_REQUEST_COMMENT_MAX)
    throw fieldError(
      'comment',
      `comment — ${LOT_RETURN_REQUEST_COMMENT_MAX} belgigacha`,
    );
  return comment;
}
