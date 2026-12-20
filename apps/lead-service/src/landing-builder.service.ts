import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  AdminLandingPageDto,
  AdminLandingQueryDto,
  AdminLandingVersionDto,
  AffiliateLandingDto,
  LANDING_BLOCKS_MAX,
  LANDING_CAPTION_MAX,
  LANDING_MEDIA_FOLDER,
  LANDING_TEXT_MAX,
  LandingBlockDto,
  LandingBlockType,
  LandingVersionDto,
  LandingVersionStatus,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';

interface VersionRow {
  id: string;
  streamId: string;
  version: number;
  status: LandingVersionStatus;
  blocks: LandingBlockDto[];
  rejectReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  submittedAt: Date | null;
  reviewedAt: Date | null;
  reviewedBy: string | null;
}

type AdminRow = VersionRow & {
  streamCode: string;
  affiliateId: string;
  productId: string;
};

const COLUMNS = `
  v.id::text, v.stream_id::text AS "streamId", v.version, v.status, v.blocks, v.reject_reason AS "rejectReason",
  v.created_at AS "createdAt", v.updated_at AS "updatedAt", v.submitted_at AS "submittedAt",
  v.reviewed_at AS "reviewedAt", v.reviewed_by::text AS "reviewedBy"`;

const ADMIN_COLUMNS = `${COLUMNS}, s.code AS "streamCode", s.affiliate_id::text AS "affiliateId",
  s.product_id::text AS "productId"`;

const ID = /^[1-9]\d{0,18}$/;

const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/**
 * Bloklarni tekshiradi va faqat ma’lum maydonlar bilan qaytaradi (gateway validatsiyasidan tashqari — RPC to‘g‘ridan
 * chaqirilsa ham). Rasm — `landings/` papkasidagi fayl (manzil va fayl mavjudligini gateway file-service orqali tekshiradi).
 */
export function normalizeBlocks(blocks: unknown): LandingBlockDto[] {
  if (!Array.isArray(blocks) || !blocks.length)
    throw fieldError('blocks', 'Kamida bitta blok kerak');
  if (blocks.length > LANDING_BLOCKS_MAX)
    throw fieldError('blocks', `Bloklar ${LANDING_BLOCKS_MAX} tadan oshmaydi`);
  return blocks.map((raw, index) => {
    const block = (raw ?? {}) as Partial<LandingBlockDto>;
    const field = `blocks[${index}]`;
    if (block.type === LandingBlockType.TEXT) {
      const text = typeof block.text === 'string' ? block.text.trim() : '';
      if (!text || text.length > LANDING_TEXT_MAX)
        throw fieldError(
          `${field}.text`,
          `Matn 1..${LANDING_TEXT_MAX} belgi bo‘lishi kerak`,
        );
      return { type: LandingBlockType.TEXT, text };
    }
    if (block.type === LandingBlockType.IMAGE) {
      let url: URL;
      try {
        url = new URL(String(block.imageUrl ?? ''));
      } catch {
        throw fieldError(`${field}.imageUrl`, 'Rasm manzili noto‘g‘ri');
      }
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !url.pathname.includes(`/${LANDING_MEDIA_FOLDER}/`) ||
        url.search ||
        url.hash
      )
        throw fieldError(
          `${field}.imageUrl`,
          'Rasm landing rasmlari yuklash yo‘li orqali yuklangan bo‘lishi kerak',
        );
      const caption =
        typeof block.caption === 'string' ? block.caption.trim() : '';
      if (caption.length > LANDING_CAPTION_MAX)
        throw fieldError(
          `${field}.caption`,
          `Izoh ${LANDING_CAPTION_MAX} belgidan oshmaydi`,
        );
      return {
        type: LandingBlockType.IMAGE,
        imageUrl: url.toString(),
        ...(caption ? { caption } : {}),
      };
    }
    throw fieldError(`${field}.type`, 'Blok turi: TEXT yoki IMAGE');
  });
}

function view(row: VersionRow): LandingVersionDto {
  return {
    id: row.id,
    streamId: row.streamId,
    version: Number(row.version),
    status: row.status,
    blocks: row.blocks,
    rejectReason: row.rejectReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    submittedAt: iso(row.submittedAt),
    reviewedAt: iso(row.reviewedAt),
  };
}

/**
 * BE-116 (TZ LID-7): landing konstruktori (tartib — libs/common `landing-builder.dto.ts`). Sotuvchi faqat o‘z sahifasini
 * tahrirlaydi; moderatsiyadagi versiya o‘zgartirilmaydi (admin ko‘rgani bilan tasdiqlangani bir xil bo‘lishi uchun).
 */
@Injectable()
export class LandingBuilderService {
  constructor(
    private readonly db: DataSource,
    private readonly catalog: CatalogOfferClient,
  ) {}

  async affiliateGet(
    affiliateId: string,
    streamId: string,
  ): Promise<AffiliateLandingDto> {
    await this.ownStream(this.db.manager, affiliateId, streamId);
    return this.state(this.db.manager, streamId);
  }

  /** Qoralamani saqlash: qoralama bo‘lsa — yangilanadi, yo‘q yoki rad etilgan bo‘lsa — yangi versiya. */
  async saveDraft(
    affiliateId: string,
    streamId: string,
    blocks: unknown,
  ): Promise<AffiliateLandingDto> {
    const clean = normalizeBlocks(blocks);
    return this.db.transaction(async (m) => {
      await this.ownStream(m, affiliateId, streamId, true);
      const [working] = (await m.query(
        `SELECT ${COLUMNS} FROM lead.landing_version v
          WHERE v.stream_id = $1 AND v.status IN ('DRAFT', 'PENDING')`,
        [streamId],
      )) as VersionRow[];
      if (working?.status === LandingVersionStatus.PENDING)
        throw new ConflictException(
          'Sahifa moderatsiyada: admin javobidan keyin tahrirlang',
        );
      if (working)
        await m.query(
          `UPDATE lead.landing_version SET blocks = $2::jsonb, updated_at = now() WHERE id = $1`,
          [working.id, JSON.stringify(clean)],
        );
      else
        await m.query(
          `INSERT INTO lead.landing_version (stream_id, version, blocks)
           SELECT $1, COALESCE(max(version), 0) + 1, $2::jsonb FROM lead.landing_version WHERE stream_id = $1`,
          [streamId, JSON.stringify(clean)],
        );
      return this.state(m, streamId);
    });
  }

  /** Qoralamani moderatsiyaga yuborish. */
  async submit(
    affiliateId: string,
    streamId: string,
  ): Promise<AffiliateLandingDto> {
    return this.db.transaction(async (m) => {
      await this.ownStream(m, affiliateId, streamId, true);
      const updated = (await m.query(
        `UPDATE lead.landing_version SET status = 'PENDING', submitted_at = now(), updated_at = now()
          WHERE stream_id = $1 AND status = 'DRAFT' RETURNING id`,
        [streamId],
      )) as [unknown[], number];
      if (!updated[1])
        throw new ConflictException(
          'Yuboriladigan qoralama yo‘q (avval saqlang)',
        );
      return this.state(m, streamId);
    });
  }

  async adminList(
    query: AdminLandingQueryDto = {},
  ): Promise<AdminLandingPageDto> {
    const status = query.status ?? LandingVersionStatus.PENDING;
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [{ total }] = (await this.db.query(
      `SELECT count(*)::int AS total FROM lead.landing_version WHERE status = $1`,
      [status],
    )) as Array<{ total: number }>;
    // Moderatsiya navbati — eng oldin yuborilgani tepada; boshqa holatlar — yangisi tepada
    const order =
      status === LandingVersionStatus.PENDING
        ? 'v.submitted_at ASC, v.id ASC'
        : 'v.updated_at DESC, v.id DESC';
    const rows = (await this.db.query(
      `SELECT ${ADMIN_COLUMNS} FROM lead.landing_version v JOIN lead.stream s ON s.id = v.stream_id
        WHERE v.status = $1 ORDER BY ${order} OFFSET $2 LIMIT $3`,
      [status, (page - 1) * limit, limit],
    )) as AdminRow[];
    const items = await this.withBad(rows);
    return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async adminGet(id: string): Promise<AdminLandingVersionDto> {
    const [item] = await this.withBad([
      await this.adminRow(this.db.manager, id),
    ]);
    return item;
  }

  async approve(id: string, actorId: string): Promise<AdminLandingVersionDto> {
    await this.review(id, actorId, LandingVersionStatus.APPROVED, null);
    return this.adminGet(id);
  }

  async reject(
    id: string,
    reason: string,
    actorId: string,
  ): Promise<AdminLandingVersionDto> {
    const text = String(reason ?? '').trim();
    if (text.length < 3 || text.length > 500)
      throw fieldError('reason', 'Rad sababi 3..500 belgi');
    await this.review(id, actorId, LandingVersionStatus.REJECTED, text);
    return this.adminGet(id);
  }

  private async review(
    id: string,
    actorId: string,
    status: LandingVersionStatus.APPROVED | LandingVersionStatus.REJECTED,
    reason: string | null,
  ): Promise<void> {
    await this.db.transaction(async (m) => {
      const row = await this.adminRow(m, id, true);
      if (row.status !== LandingVersionStatus.PENDING)
        throw new ConflictException('Versiya moderatsiyada emas');
      await m.query(
        `UPDATE lead.landing_version
            SET status = $2, reject_reason = $3, reviewed_at = now(), reviewed_by = $4, updated_at = now()
          WHERE id = $1`,
        [id, status, reason, actorId],
      );
    });
  }

  private async state(
    m: EntityManager,
    streamId: string,
  ): Promise<AffiliateLandingDto> {
    const rows = (await m.query(
      `SELECT ${COLUMNS} FROM lead.landing_version v WHERE v.stream_id = $1 ORDER BY v.version DESC`,
      [streamId],
    )) as VersionRow[];
    const live = rows.find(
      (row) => row.status === LandingVersionStatus.APPROVED,
    );
    // Ishlanayotgan — tasdiqlangandan keyingi eng oxirgi versiya (qoralama, moderatsiyada yoki rad etilgan)
    const latest = rows[0];
    const working =
      latest && latest.status !== LandingVersionStatus.APPROVED ? latest : null;
    return {
      streamId,
      live: live ? view(live) : null,
      working: working ? view(working) : null,
    };
  }

  private async ownStream(
    m: EntityManager,
    affiliateId: string,
    streamId: string,
    lock = false,
  ): Promise<void> {
    if (!ID.test(String(streamId)) || !ID.test(String(affiliateId)))
      throw new NotFoundException('Sahifa bu sotuvchiniki emas');
    const [stream] = (await m.query(
      `SELECT id FROM lead.stream WHERE id = $1 AND affiliate_id = $2 AND is_deleted = false${lock ? ' FOR UPDATE' : ''}`,
      [streamId, affiliateId],
    )) as unknown[];
    if (!stream) throw new NotFoundException('Sahifa bu sotuvchiniki emas');
  }

  private async adminRow(
    m: EntityManager,
    id: string,
    lock = false,
  ): Promise<AdminRow> {
    if (!ID.test(String(id)))
      throw new NotFoundException('Landing versiyasi topilmadi');
    const [row] = (await m.query(
      `SELECT ${ADMIN_COLUMNS} FROM lead.landing_version v JOIN lead.stream s ON s.id = v.stream_id
        WHERE v.id = $1${lock ? ' FOR UPDATE OF v' : ''}`,
      [id],
    )) as AdminRow[];
    if (!row) throw new NotFoundException('Landing versiyasi topilmadi');
    return row;
  }

  /** BAD belgisi — moderatorga eslatma (EQ-10 qoidalari hali qaror qilinmagan); katalog javob bermasa — null. */
  private async withBad(rows: AdminRow[]): Promise<AdminLandingVersionDto[]> {
    const bad = new Map<string, boolean | null>();
    for (const productId of new Set(rows.map((row) => row.productId)))
      try {
        const offer = await this.catalog.get(productId);
        bad.set(productId, offer ? Boolean(offer.isBad) : null);
      } catch {
        bad.set(productId, null);
      }
    return rows.map((row) => ({
      ...view(row),
      streamCode: row.streamCode,
      affiliateId: row.affiliateId,
      productId: row.productId,
      reviewedBy: row.reviewedBy,
      productIsBad: bad.get(row.productId) ?? null,
    }));
  }
}
