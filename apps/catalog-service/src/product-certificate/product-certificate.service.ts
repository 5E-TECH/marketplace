import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ProductCertificateRecord, WholesalerDocumentKind } from '@app/common';

const ID = /^[1-9]\d{0,18}$/;

const COLUMNS = `d.id::text AS "documentId", d.product_id::text AS "productId", d.shop_id::text AS "wholesalerId",
  d.file_name AS "fileName", d.content_type AS "contentType", d.size_bytes AS size, d.created_at AS "uploadedAt"`;

type Row = Omit<ProductCertificateRecord, 'uploadedAt' | 'size'> & {
  uploadedAt: Date;
  size: number | string;
};

const record = (row: Row): ProductCertificateRecord => ({
  ...row,
  size: Number(row.size),
  uploadedAt: new Date(row.uploadedAt).toISOString(),
});

/**
 * BE-144 (OPT-2, ADM-1): admin optovik tovariga sertifikat yuklaydi va olib tashlaydi. Yozuv — BE-30
 * `catalog.wholesaler_document` (`CERTIFICATE`, `product_id`), shuning uchun optovik ham o‘z kabinetida ko‘radi.
 * Joriy sertifikat — mahsulotning olib tashlanmagan eng oxirgi yozuvi; yangi fayl eskisining o‘rniga (eskisi
 * `removed_at` bilan qoladi — o‘zgartirish so‘rovlari unga havola qilishi mumkin).
 */
@Injectable()
export class ProductCertificateService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Mahsulot va uning optoviki (gateway faylni shu optovik papkasiga yuklaydi). */
  async owner(input: {
    productId: string;
  }): Promise<{ productId: string; wholesalerId: string }> {
    const productId = this.productId(input?.productId);
    const [row] = (await this.dataSource.query(
      `SELECT p.id::text AS "productId", p.shop_id::text AS "wholesalerId"
         FROM catalog.product p
        WHERE p.id = $1 AND p.is_deleted = FALSE`,
      [productId],
    )) as Array<{ productId: string; wholesalerId: string }>;
    if (!row) throw new NotFoundException('Mahsulot topilmadi');
    return row;
  }

  async current(input: {
    productId: string;
  }): Promise<ProductCertificateRecord | null> {
    const productId = this.productId(input?.productId);
    const [row] = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM catalog.wholesaler_document d
        WHERE d.product_id = $1 AND d.kind = $2 AND d.removed_at IS NULL
        ORDER BY d.id DESC LIMIT 1`,
      [productId, WholesalerDocumentKind.CERTIFICATE],
    )) as Row[];
    return row ? record(row) : null;
  }

  /**
   * Fayl file-service da tekshirilib optovik yopiq papkasiga yozilgandan keyin. Kalit shu mahsulot optovikining
   * papkasida bo‘lishi shart. Bitta tranzaksiyada: oldingi joriy sertifikat(lar) olib tashlanadi, yangisi yoziladi.
   */
  async set(input: {
    productId: string;
    actorId: string;
    objectKey: string;
    fileName: string;
    contentType: string;
    size: number;
  }): Promise<{
    certificate: ProductCertificateRecord;
    replaced: number;
  }> {
    const { productId, wholesalerId } = await this.owner(input);
    if (
      !String(input?.objectKey ?? '').startsWith(
        `private/wholesaler/${wholesalerId}/`,
      )
    )
      throw new ForbiddenException('Fayl boshqa optovikka tegishli');
    const actorId = ID.test(String(input?.actorId ?? ''))
      ? String(input.actorId)
      : null;
    return this.dataSource.transaction(async (m) => {
      // bir vaqtdagi ikki yuklash bir-birini «joriy» qilib qoldirmasin — mahsulot bo‘yicha qulf
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `catalog.product-certificate:${productId}`,
      ]);
      const replaced = (await m.query(
        `UPDATE catalog.wholesaler_document
            SET removed_at = now(), removed_by = $3
          WHERE product_id = $1 AND kind = $2 AND removed_at IS NULL
          RETURNING id`,
        [productId, WholesalerDocumentKind.CERTIFICATE, actorId],
      )) as [unknown[], number] | unknown[];
      const [row] = (await m.query(
        `INSERT INTO catalog.wholesaler_document AS d
           (shop_id, kind, product_id, object_key, file_name, content_type, size_bytes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${COLUMNS}`,
        [
          wholesalerId,
          WholesalerDocumentKind.CERTIFICATE,
          productId,
          input.objectKey,
          String(input.fileName ?? '').slice(0, 200),
          input.contentType,
          input.size,
          actorId,
        ],
      )) as Row[];
      return {
        certificate: record(row),
        replaced: countOf(replaced),
      };
    });
  }

  /** Joriy sertifikatni olib tashlash; yo‘q bo‘lsa — `removed: 0` (xato emas). */
  async remove(input: {
    productId: string;
    actorId: string;
  }): Promise<{ removed: number; fileName: string | null }> {
    const { productId } = await this.owner(input);
    const before = await this.current({ productId });
    const actorId = ID.test(String(input?.actorId ?? ''))
      ? String(input.actorId)
      : null;
    const result = (await this.dataSource.query(
      `UPDATE catalog.wholesaler_document
          SET removed_at = now(), removed_by = $3
        WHERE product_id = $1 AND kind = $2 AND removed_at IS NULL
        RETURNING id`,
      [productId, WholesalerDocumentKind.CERTIFICATE, actorId],
    )) as [unknown[], number] | unknown[];
    return { removed: countOf(result), fileName: before?.fileName ?? null };
  }

  private productId(value: unknown): string {
    const id = String(value ?? '');
    if (!ID.test(id)) throw new BadRequestException('Mahsulot ID si noto‘g‘ri');
    return id;
  }
}

/** TypeORM `UPDATE … RETURNING` — `[rows, count]` (pg) yoki `rows`. */
function countOf(result: [unknown[], number] | unknown[]): number {
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  )
    return result[1];
  return Array.isArray(result) ? result.length : 0;
}
