import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AdminSellerQuality,
  PlatformMetricsGroupBy,
  SELLER_SEGMENT_MAX_ACTIVE_DAYS,
  SELLER_SEGMENT_QUALITY_DAYS,
  SellerSegmentLeadResult,
  tashkentDate,
} from '@app/common';
import { sellerQuality } from './admin-seller.service';
import { payloadObject } from './admin-stream.payload';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';
import { idFilter } from './platform-stats.filters';
import { PlatformStatsService } from './platform-stats.service';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Kategoriya mahsulotlari ro‘yxati chegarasi (oshsa — 400). */
export const SEGMENT_PRODUCT_IDS_MAX = 100_000;

const bad = (message: string) =>
  new BadRequestException({ message: [message] });
const byId = (a: string, b: string) =>
  a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * BE-87 (ADM-7): ommaviy xabar segmentining lid tomoni [taklif].
 * - `activeDays` — oxirgi N kunda (hozirdan N×24 soat) kamida bitta lidi bor sotuvchilar (lid holatidan qat’i nazar);
 * - `productIds` — shu mahsulotlarga (kategoriya offerlariga) o‘chirilmagan sahifasi bor sotuvchilar;
 * - `quality` — admin «Sotuvchilar» dagi sifat (BE-55 `sellerQuality`, oxirgi 30 Toshkent kuni ko‘rsatkichlari).
 *   NOT_RATED — lidi kam (baholanmagan) sotuvchilar, shu jumladan umuman faoliyati yo‘qlar: lid tomoni ularni sanab
 *   bera olmaydi, shuning uchun baholanganlar `exclude` da qaytadi.
 * Shartlar VA bilan; `include` null — lid tomonida cheklov yo‘q. Sotuvchi faolligi/bloki — identity da.
 */
@Injectable()
export class SellerSegmentService {
  constructor(
    private readonly db: DataSource,
    private readonly stats: PlatformStatsService,
    // BE-65: sifat chegaralari superadmin sozlamasidan
    @Optional() private readonly fraudSettings?: FraudSettingsService,
  ) {}

  async affiliates(
    input: unknown,
    now = new Date(),
  ): Promise<SellerSegmentLeadResult> {
    const p = payloadObject(input, 'payload');
    const activeDays = p.activeDays == null ? null : Number(p.activeDays);
    if (
      activeDays !== null &&
      (!Number.isInteger(activeDays) ||
        activeDays < 1 ||
        activeDays > SELLER_SEGMENT_MAX_ACTIVE_DAYS)
    )
      throw bad(
        `activeDays 1..${SELLER_SEGMENT_MAX_ACTIVE_DAYS} butun son bo‘lsin`,
      );
    const productIds = idFilter(
      p.productIds,
      'productIds',
      SEGMENT_PRODUCT_IDS_MAX,
    );
    const quality = p.quality == null ? null : String(p.quality);
    if (
      quality !== null &&
      !(Object.values(AdminSellerQuality) as string[]).includes(quality)
    )
      throw bad('quality OK, LOW yoki NOT_RATED bo‘lsin');

    const sets: Array<Set<string>> = [];
    if (activeDays !== null)
      sets.push(
        await this.withLeadsSince(
          new Date(now.getTime() - activeDays * DAY_MS),
        ),
      );
    if (productIds)
      sets.push(
        productIds.length ? await this.withPagesOn(productIds) : new Set(),
      );
    let rated = new Set<string>();
    if (quality !== null) {
      const qualities = await this.qualities(now);
      rated = new Set(
        [...qualities]
          .filter(([, q]) => q !== AdminSellerQuality.NOT_RATED)
          .map(([id]) => id),
      );
      if (quality !== AdminSellerQuality.NOT_RATED)
        sets.push(
          new Set(
            [...qualities].filter(([, q]) => q === quality).map(([id]) => id),
          ),
        );
    }
    const notRated = quality === AdminSellerQuality.NOT_RATED;
    if (!sets.length)
      return {
        include: null,
        exclude: notRated ? [...rated].sort(byId) : [],
      };
    const [first, ...rest] = sets;
    const include = [...first]
      .filter((id) => rest.every((set) => set.has(id)))
      .filter((id) => !notRated || !rated.has(id))
      .sort(byId);
    return { include, exclude: [] };
  }

  private async withLeadsSince(since: Date): Promise<Set<string>> {
    const rows = (await this.db.query(
      `SELECT DISTINCT affiliate_id::text AS id FROM lead.lead
        WHERE affiliate_id IS NOT NULL AND created_at >= $1`,
      [since],
    )) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  }

  private async withPagesOn(productIds: string[]): Promise<Set<string>> {
    const rows = (await this.db.query(
      `SELECT DISTINCT affiliate_id::text AS id FROM lead.stream
        WHERE is_deleted = false AND product_id = ANY($1::bigint[])`,
      [productIds],
    )) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  }

  /** Faoliyati bor sotuvchilar sifati — BE-46 `platform` sotuvchi qatori (admin ro‘yxati bilan bir xil). */
  private async qualities(now: Date): Promise<Map<string, AdminSellerQuality>> {
    const to = tashkentDate(now);
    const from = new Date(
      Date.parse(`${to}T00:00:00Z`) -
        (SELLER_SEGMENT_QUALITY_DAYS - 1) * DAY_MS,
    )
      .toISOString()
      .slice(0, 10);
    const metrics = await this.stats.platform({
      from,
      to,
      groupBy: PlatformMetricsGroupBy.AFFILIATE,
      income: 'skip',
    });
    const rules = await fraudRulesAt(this.fraudSettings, now);
    return new Map(
      metrics.rows.map((row) => [row.key, sellerQuality(row, rules)]),
    );
  }
}
