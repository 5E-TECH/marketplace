import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  defectActNumber,
  DEFECT_ACTS_LIMIT,
  DefectInspectionRow,
  ErrorCode,
  GRADED_RETURNS_LIMIT,
  GradedInspectionRow,
  RETURN_DEFECT_PHOTO_MAX,
  ReturnDefectPhotosResultDto,
  StoredReturnDefectPhoto,
  tashkentDate,
  WholesalerReturnActStatus,
  WholesalerReturnLineSource,
} from '@app/common';

const ID = /^[1-9]\d{0,18}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Kalendar kuni haqiqiy (2026-02-31 — yo‘q). */
const validDay = (date: string) => {
  const at = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === date;
};
const PHOTO_KEY =
  /^private\/return-defects\/\d{1,19}\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * BE-25 (FE-18 §3.2–§3.4): saralash natijalarini ko‘rish — kun bo‘yicha saralanganlar, optovikka hali topshirilmagan
 * brak (OT-akt holati bilan, BE-57) va brak aktiga rasmlar. Saralash o‘zi — `ReturnInspectionService` (BE-17).
 */
@Injectable()
export class ReturnReviewService {
  constructor(private readonly dataSource: DataSource) {}

  /** Shu kuni (Toshkent) saralangan qatorlar, yangisi tepada; `GRADED_RETURNS_LIMIT` + 1 — kesilganini bilish uchun. */
  async graded(input: {
    date?: string;
  }): Promise<{ rows: GradedInspectionRow[]; truncated: boolean }> {
    const date = this.day(input?.date);
    const rows = (await this.dataSource.query(
      `SELECT id::text AS "inspectionId", order_ref::text AS "orderId", variant_id::text AS "variantId",
              sellable_qty AS sellable, defective_qty AS defective,
              inspected_by::text AS "inspectedBy", inspected_at AS "inspectedAt"
         FROM inventory.return_inspection
        WHERE inspected_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Tashkent')
          AND inspected_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')
        ORDER BY inspected_at DESC, id DESC
        LIMIT $2`,
      [date, GRADED_RETURNS_LIMIT + 1],
    )) as GradedInspectionRow[];
    return {
      rows: rows.slice(0, GRADED_RETURNS_LIMIT).map((row) => ({
        ...row,
        sellable: Number(row.sellable),
        defective: Number(row.defective),
        inspectedAt: new Date(row.inspectedAt).toISOString(),
      })),
      truncated: rows.length > GRADED_RETURNS_LIMIT,
    };
  }

  /**
   * Brakli saralashlar va OT-akt holati, eskisi birinchi. Bir saralash qatori bir nechta qator bo‘lib chiqishi mumkin:
   * imzo kutayotgan aktdagi qismi, bugun topshirilgan qismi va hali aktga kirmagan qoldig‘i (`actId: null`). Oldingi
   * kunlarda to‘liq topshirilgani chiqmaydi.
   */
  async defectActs(): Promise<{
    rows: DefectInspectionRow[];
    truncated: boolean;
  }> {
    const today = tashkentDate(new Date());
    const inspections = (await this.dataSource.query(
      `SELECT r.id::text AS "inspectionId", r.order_ref::text AS "orderId", r.variant_id::text AS "variantId",
              r.defective_qty AS defective, r.inspected_at AS "inspectedAt",
              COALESCE(SUM(wl.quantity) FILTER (
                WHERE a.status = '${WholesalerReturnActStatus.HANDED}'
                  AND a.handed_at < ($1::date::timestamp AT TIME ZONE 'Asia/Tashkent')), 0)::int AS "handedBefore"
         FROM inventory.return_inspection r
         LEFT JOIN inventory.wholesaler_return_act_line wl
           ON wl.source = '${WholesalerReturnLineSource.RETURN}' AND wl.source_id = r.id
         LEFT JOIN inventory.wholesaler_return_act a ON a.id = wl.act_id
        WHERE r.defective_qty > 0
        GROUP BY r.id
       HAVING r.defective_qty > COALESCE(SUM(wl.quantity) FILTER (
                WHERE a.status = '${WholesalerReturnActStatus.HANDED}'
                  AND a.handed_at < ($1::date::timestamp AT TIME ZONE 'Asia/Tashkent')), 0)
        ORDER BY r.inspected_at, r.id
        LIMIT $2`,
      [today, DEFECT_ACTS_LIMIT + 1],
    )) as Array<{
      inspectionId: string;
      orderId: string;
      variantId: string;
      defective: number;
      inspectedAt: Date;
      handedBefore: number;
    }>;
    const truncated = inspections.length > DEFECT_ACTS_LIMIT;
    const chosen = inspections.slice(0, DEFECT_ACTS_LIMIT);
    if (!chosen.length) return { rows: [], truncated };
    const acts = (await this.dataSource.query(
      `SELECT wl.source_id::text AS "inspectionId", a.id::text AS "actId", a.status,
              SUM(wl.quantity)::int AS quantity,
              a.status = '${WholesalerReturnActStatus.HANDED}'
                AND a.handed_at < ($2::date::timestamp AT TIME ZONE 'Asia/Tashkent') AS "handedBefore"
         FROM inventory.wholesaler_return_act_line wl
         JOIN inventory.wholesaler_return_act a ON a.id = wl.act_id
        WHERE wl.source = '${WholesalerReturnLineSource.RETURN}' AND wl.source_id = ANY($1::bigint[])
          AND a.status IN ('${WholesalerReturnActStatus.AWAITING_SIGNATURE}', '${WholesalerReturnActStatus.HANDED}')
        GROUP BY wl.source_id, a.id
        ORDER BY a.id`,
      [chosen.map((row) => row.inspectionId), today],
    )) as Array<{
      inspectionId: string;
      actId: string;
      status: 'AWAITING_SIGNATURE' | 'HANDED';
      quantity: number;
      handedBefore: boolean;
    }>;
    const rows: DefectInspectionRow[] = [];
    for (const inspection of chosen) {
      const base = {
        inspectionId: inspection.inspectionId,
        orderId: inspection.orderId,
        variantId: inspection.variantId,
        inspectedAt: new Date(inspection.inspectedAt).toISOString(),
      };
      let covered = 0;
      for (const act of acts.filter(
        (row) => row.inspectionId === inspection.inspectionId,
      )) {
        covered += Number(act.quantity);
        if (act.handedBefore) continue;
        rows.push({
          ...base,
          defective: Number(act.quantity),
          actId: act.actId,
          actStatus: act.status,
        });
      }
      const left = Number(inspection.defective) - covered;
      if (left > 0)
        rows.push({ ...base, defective: left, actId: null, actStatus: null });
    }
    return { rows, truncated };
  }

  /** Rasm uchun joy: buyurtmada brakli saralash bor (aks holda 404 / 409) va jami `RETURN_DEFECT_PHOTO_MAX` dan oshmaydi. */
  async photoCheck(input: {
    orderRef: string;
    count: number;
  }): Promise<{ orderRef: string; existing: number }> {
    const orderRef = this.id(input?.orderRef);
    const count = Number(input?.count);
    if (!Number.isSafeInteger(count) || count < 1)
      throw new BadRequestException({
        message: 'Rasm tanlanmagan',
        errorCode: ErrorCode.FILE_REQUIRED,
      });
    const existing = await this.photoRoom(this.dataSource, orderRef, count);
    return { orderRef, existing };
  }

  /** Saqlangan fayllarni aktga yozish (bitta tranzaksiya, buyurtma bo‘yicha qulf — bir vaqtdagi ikki yuklama 2 dan oshmaydi). */
  async photoAdd(input: {
    orderRef: string;
    files: StoredReturnDefectPhoto[];
    actorId: string;
  }): Promise<ReturnDefectPhotosResultDto> {
    const orderRef = this.id(input?.orderRef);
    const actorId = String(input?.actorId ?? '');
    if (!ID.test(actorId))
      throw new BadRequestException('Foydalanuvchi ID si noto‘g‘ri');
    const files = Array.isArray(input?.files) ? input.files : [];
    if (
      !files.length ||
      files.some(
        (file) =>
          !PHOTO_KEY.test(String(file?.objectKey)) ||
          !String(file.objectKey).startsWith(
            `private/return-defects/${orderRef}/`,
          ) ||
          !PHOTO_TYPES.includes(String(file.contentType)) ||
          !Number.isSafeInteger(file.size) ||
          file.size <= 0,
      )
    )
      throw new BadRequestException('Fayl ma’lumoti noto‘g‘ri');
    await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `inventory-return-defect-photo:${orderRef}`,
      ]);
      await this.photoRoom(manager, orderRef, files.length);
      for (const file of files)
        await manager.query(
          `INSERT INTO inventory.return_inspection_photo (order_ref, object_key, content_type, size, created_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [orderRef, file.objectKey, file.contentType, file.size, actorId],
        );
    });
    const photos = (await this.dataSource.query(
      `SELECT id::text, content_type AS "contentType", size, created_at AS "createdAt"
         FROM inventory.return_inspection_photo WHERE order_ref = $1 ORDER BY id`,
      [orderRef],
    )) as Array<{
      id: string;
      contentType: string;
      size: number;
      createdAt: Date;
    }>;
    return {
      orderId: orderRef,
      defectAct: defectActNumber(orderRef),
      count: photos.length,
      photos: photos.map((photo) => ({
        id: photo.id,
        contentType: photo.contentType,
        size: Number(photo.size),
        createdAt: new Date(photo.createdAt).toISOString(),
      })),
    };
  }

  private async photoRoom(
    db: Pick<DataSource, 'query'>,
    orderRef: string,
    count: number,
  ): Promise<number> {
    const [inspection] = (await db.query(
      `SELECT COALESCE(SUM(defective_qty), 0)::int AS defective, COUNT(*)::int AS rows
         FROM inventory.return_inspection WHERE order_ref = $1`,
      [orderRef],
    )) as Array<{ defective: number; rows: number }>;
    if (!Number(inspection?.rows))
      throw new NotFoundException('Saralash topilmadi');
    if (!Number(inspection.defective))
      throw new ConflictException({
        message: 'Bu posilkada brak yo‘q — rasm brak aktiga ilova qilinadi',
        errorCode: ErrorCode.INVALID_STATE,
      });
    const [{ existing }] = (await db.query(
      'SELECT COUNT(*)::int AS existing FROM inventory.return_inspection_photo WHERE order_ref = $1',
      [orderRef],
    )) as Array<{ existing: number }>;
    if (Number(existing) + count > RETURN_DEFECT_PHOTO_MAX)
      throw new ConflictException({
        message: `Brak aktiga ${RETURN_DEFECT_PHOTO_MAX} tagacha rasm — hozir ${existing} ta bor`,
        errorCode: ErrorCode.INVALID_STATE,
      });
    return Number(existing);
  }

  private day(value: unknown): string {
    if (value === undefined || value === null || value === '')
      return tashkentDate(new Date());
    const date = String(value);
    if (!DATE.test(date) || !validDay(date))
      throw new BadRequestException({
        message: 'date YYYY-MM-DD bo‘lishi kerak',
        details: [{ field: 'date', error: 'Sana noto‘g‘ri' }],
      });
    return date;
  }

  private id(value: unknown): string {
    const id = String(value ?? '');
    if (!ID.test(id)) throw new NotFoundException('Buyurtma topilmadi');
    return id;
  }
}
