import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  AffiliateStreamStatus,
  CreateDeliveryTestDto,
  DeliveryDisplayMode,
  DeliveryTestArmDto,
  DeliveryTestDto,
  DeliveryTestListDto,
  DeliveryTestReportDto,
  DeliveryTestState,
  isLeadBigintId,
  LeadErrorCode,
  LeadOrderStatus,
} from '@app/common';
import {
  DeliveryTest,
  DeliveryTestArm,
  DeliveryTestPage,
  Stream,
} from './entities';
import { compareMeans, compareProportions } from './delivery-test-stats';

/** Sinov qulfi (mahsulot — yaratish; sinov — sahifa biriktirish). lead-intake dagi 2101–2105 bilan to‘qnashmaydi. */
const LOCK_SPACE_DELIVERY_TEST = 2106;
/** Qabul qilingandan keyin qaytarilgan — platforma natijasiga kirmaydi (BE-39 bilan bir xil [taklif]). */
const RETURNED: LeadOrderStatus[] = [
  LeadOrderStatus.RETURNING,
  LeadOrderStatus.RETURNED_GRADED,
];
const MODES = Object.values(DeliveryDisplayMode);
export const DELIVERY_TEST_NOTE =
  'Ulushlar — ikki proporsiya z-testi (p-qiymat umumiy ulush bilan, 95% oraliq farq uchun); platforma natijasi — bir lidga o‘rtachalar farqi (Welch). p < 0.05 — ishonchli, aks holda «yetarli emas». Sinov natijaga qarab erta to‘xtatilmaydi [taklif].';

/** Sahifaning hozirgi sinov rejimi: lid shu bilan muhrlanadi, narx shu rejimda hisoblanadi. */
export interface PageDeliveryMode {
  testId: string;
  mode: DeliveryDisplayMode;
}

type CreateInput = { actorId?: string | null; dto: CreateDeliveryTestDto };

const parseTime = (value: unknown, field: string): Date => {
  const at = new Date(String(value ?? ''));
  if (typeof value !== 'string' || Number.isNaN(at.getTime()))
    throw new BadRequestException({ message: [`${field} ISO 8601 vaqt`] });
  return at;
};

const idOf = (value: unknown, field = 'id'): string => {
  const id = String(value ?? '');
  if (!isLeadBigintId(id))
    throw new BadRequestException({ message: [`${field} noto‘g‘ri`] });
  return id;
};

export function stateOf(test: DeliveryTest, now: Date): DeliveryTestState {
  if (test.stoppedAt) return DeliveryTestState.STOPPED;
  if (now >= test.endsAt) return DeliveryTestState.FINISHED;
  if (now < test.startsAt) return DeliveryTestState.SCHEDULED;
  return DeliveryTestState.RUNNING;
}

/**
 * BE-102 (NRX-11; TZ 11-bo‘lim «Bepul rejim»): yetkazish rejimi sinovi.
 * - Sahifalar teng bo‘linadi va guruhi o‘zgarmaydi: boshida mahsulotning faol sahifalari ID tartibida navbat bilan
 *   (A, B, A, …), sinov davomida ochilgan yoki qayta ochilgan sahifa — birinchi lidida kam sahifali guruhga.
 * - Rejim vaqtga qarab aniqlanadi: davr tugasa yoki to‘xtatilsa, sahifa sukut rejimiga o‘zi qaytadi (TC4).
 * - Lid yozilganda sinov va rejim muhrlanadi (`lead.delivery_test_*`); buyurtma narx nusxasi shu rejimda (NRX-10).
 * - BE-39 S1/S3 sinovi bilan aralashmaydi: u tashrif (klik) bo‘yicha, bu sahifa bo‘yicha bo‘linadi — ikki
 *   bo‘linish bir-biridan mustaqil, hisobotlari alohida [taklif].
 */
@Injectable()
export class DeliveryTestService {
  constructor(private readonly db: DataSource) {}

  async create(input: CreateInput, now = new Date()): Promise<DeliveryTestDto> {
    const dto = input?.dto ?? ({} as CreateDeliveryTestDto);
    const productId = idOf(dto.productId, 'productId');
    if (!MODES.includes(dto.modeA) || !MODES.includes(dto.modeB))
      throw new BadRequestException({
        message: [`Rejim: ${MODES.join(', ')}`],
      });
    if (dto.modeA === dto.modeB)
      throw new BadRequestException({
        message: ['Ikki rejim har xil bo‘lishi kerak'],
      });
    const requested = parseTime(dto.startsAt, 'startsAt');
    const endsAt = parseTime(dto.endsAt, 'endsAt');
    // O‘tgan vaqtdan boshlab bo‘lmaydi: o‘tgan lidlar boshqa rejimda yozilgan
    const startsAt = requested < now ? now : requested;
    if (endsAt <= startsAt)
      throw new BadRequestException({
        message: ['endsAt boshlanishdan (va hozirdan) keyin bo‘lishi kerak'],
      });
    const actorId =
      input?.actorId && isLeadBigintId(String(input.actorId))
        ? String(input.actorId)
        : null;

    const id = await this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        LOCK_SPACE_DELIVERY_TEST,
        `product:${productId}`,
      ]);
      const [overlap] = (await m.query(
        `SELECT id::text AS id FROM lead.delivery_test
          WHERE product_id = $1 AND is_deleted = false AND stopped_at IS NULL
            AND starts_at < $3 AND ends_at > $2
          LIMIT 1`,
        [productId, startsAt, endsAt],
      )) as Array<{ id: string }>;
      if (overlap)
        throw new ConflictException({
          message: `Bu mahsulotda davri kesishadigan sinov bor (#${overlap.id})`,
          errorCode: LeadErrorCode.DELIVERY_TEST_OVERLAP,
        });
      const test = await m.getRepository(DeliveryTest).save({
        productId,
        modeA: dto.modeA,
        modeB: dto.modeB,
        startsAt,
        endsAt,
        createdBy: actorId,
      });
      const streams = await m.getRepository(Stream).find({
        where: {
          productId,
          isDeleted: false,
          status: AffiliateStreamStatus.ACTIVE,
        },
        order: { id: 'ASC' },
        select: { id: true },
      });
      if (streams.length)
        await m.getRepository(DeliveryTestPage).insert(
          streams.map((s, index) => ({
            testId: test.id,
            streamId: String(s.id),
            arm: index % 2 === 0 ? DeliveryTestArm.A : DeliveryTestArm.B,
          })),
        );
      return test.id;
    });
    return this.get(id, now);
  }

  async list(
    query: { productId?: string } | undefined,
    now = new Date(),
  ): Promise<DeliveryTestListDto> {
    const productId =
      query?.productId === undefined
        ? null
        : idOf(query.productId, 'productId');
    const tests = await this.db.getRepository(DeliveryTest).find({
      where: {
        isDeleted: false,
        ...(productId ? { productId } : {}),
      },
      order: { id: 'DESC' },
      take: 200,
    });
    const counts = await this.pageCounts(tests.map((t) => t.id));
    return {
      items: tests.map((t) => this.view(t, now, counts.get(t.id))),
    };
  }

  async get(id: unknown, now = new Date()): Promise<DeliveryTestDto> {
    const test = await this.find(idOf(id));
    const counts = await this.pageCounts([test.id]);
    return this.view(test, now, counts.get(test.id));
  }

  /** Muddatidan oldin to‘xtatish: sahifalar darhol sukut rejimiga qaytadi; yozilgan lidlar hisobotda qoladi. */
  async stop(
    input: { id: unknown; actorId?: string | null },
    now = new Date(),
  ): Promise<DeliveryTestDto> {
    const id = idOf(input?.id);
    await this.db.transaction(async (m) => {
      const test = await m.getRepository(DeliveryTest).findOne({
        where: { id, isDeleted: false },
        lock: { mode: 'pessimistic_write' },
      });
      if (!test) throw new NotFoundException('Sinov topilmadi');
      const state = stateOf(test, now);
      if (
        state === DeliveryTestState.STOPPED ||
        state === DeliveryTestState.FINISHED
      )
        throw new ConflictException({
          message: 'Sinov allaqachon tugagan',
          errorCode: LeadErrorCode.DELIVERY_TEST_CLOSED,
        });
      await m.getRepository(DeliveryTest).update(
        { id },
        {
          stoppedAt: now,
          stoppedBy:
            input?.actorId && isLeadBigintId(String(input.actorId))
              ? String(input.actorId)
              : null,
        },
      );
    });
    return this.get(id, now);
  }

  /**
   * Sahifaning hozirgi sinov rejimi; sinov yo‘q, boshlanmagan, tugagan yoki to‘xtatilgan — null (sukut rejimi).
   * Guruhi hali yo‘q sahifa (sinov davomida ochilgan) shu yerda kam sahifali guruhga yoziladi.
   */
  async modeForStream(
    stream: Pick<Stream, 'id' | 'productId'>,
    now = new Date(),
    manager: EntityManager = this.db.manager,
  ): Promise<PageDeliveryMode | null> {
    const [test] = (await manager.query(
      `SELECT id::text AS id, mode_a AS "modeA", mode_b AS "modeB" FROM lead.delivery_test
        WHERE product_id = $1 AND is_deleted = false AND stopped_at IS NULL
          AND starts_at <= $2 AND ends_at > $2
        ORDER BY starts_at DESC LIMIT 1`,
      [String(stream.productId), now],
    )) as Array<{
      id: string;
      modeA: DeliveryDisplayMode;
      modeB: DeliveryDisplayMode;
    }>;
    if (!test) return null;
    const arm =
      (await this.armOf(manager, test.id, String(stream.id))) ??
      (await this.assign(test.id, String(stream.id)));
    return {
      testId: test.id,
      mode: arm === DeliveryTestArm.A ? test.modeA : test.modeB,
    };
  }

  /**
   * Hisobot (NRX-11): har guruhda sahifa, lid, tasdiq %, sotilish %, platforma natijasi va farqning ishonchliligi.
   * Lid — sinov muhrini olgan yaroqli asosiy lid (dublikat, yaroqsiz va tekshiruvdagi kirmaydi; BE-28 ta’rifi).
   */
  async report(id: unknown, now = new Date()): Promise<DeliveryTestReportDto> {
    const test = await this.get(id, now);
    const rows = (await this.db.query(
      `SELECT l.delivery_test_mode AS mode,
              count(*)::int AS leads,
              count(*) FILTER (WHERE l.confirmed_at IS NOT NULL)::int AS confirmed,
              count(*) FILTER (WHERE l.delivered_at IS NOT NULL)::int AS delivered,
              count(*) FILTER (WHERE l.delivered_at IS NULL AND l.refused_at IS NOT NULL)::int AS refused,
              COALESCE(SUM(r.v), 0)::text AS "sum",
              COALESCE(SUM(r.v * r.v), 0)::text AS "sumSquares"
         FROM lead.lead l
         CROSS JOIN LATERAL (
           SELECT CASE WHEN l.delivered_at IS NOT NULL AND NOT (COALESCE(l.order_status, '') = ANY($2::text[]))
                       THEN COALESCE(l.platform_income, 0) ELSE 0 END::numeric AS v
         ) r
        WHERE l.delivery_test_id = $1 AND l.is_deleted = false AND l.merged_into_id IS NULL
          AND l.status NOT IN ('INVALID', 'MERGED') AND l.review_reason IS NULL
        GROUP BY 1`,
      [test.id, RETURNED],
    )) as Array<{
      mode: DeliveryDisplayMode;
      leads: number;
      confirmed: number;
      delivered: number;
      refused: number;
      sum: string;
      sumSquares: string;
    }>;
    const byMode = new Map(rows.map((r) => [r.mode, r]));
    const pct = (part: number, whole: number) =>
      whole > 0 ? Math.round((part * 1000) / whole) / 10 : null;
    const armRow = (arm: 'A' | 'B'): DeliveryTestArmDto => {
      const mode = arm === 'A' ? test.modeA : test.modeB;
      const r = byMode.get(mode);
      const leads = r?.leads ?? 0;
      const platformResult = Number(r?.sum ?? 0);
      return {
        arm,
        mode,
        pages: arm === 'A' ? test.pagesA : test.pagesB,
        leads,
        confirmed: r?.confirmed ?? 0,
        confirmRate: pct(r?.confirmed ?? 0, leads),
        delivered: r?.delivered ?? 0,
        refused: r?.refused ?? 0,
        saleRate: pct(
          r?.delivered ?? 0,
          (r?.delivered ?? 0) + (r?.refused ?? 0),
        ),
        platformResult,
        platformResultPerLead: leads
          ? Math.round(platformResult / leads)
          : null,
      };
    };
    const [a, b] = [armRow('A'), armRow('B')];
    const sums = (mode: DeliveryDisplayMode, n: number) => ({
      n,
      sum: Number(byMode.get(mode)?.sum ?? 0),
      sumSquares: Number(byMode.get(mode)?.sumSquares ?? 0),
    });
    return {
      test,
      arms: [a, b],
      comparison: {
        confirmRate: compareProportions(
          a.confirmed,
          a.leads,
          b.confirmed,
          b.leads,
        ),
        saleRate: compareProportions(
          a.delivered,
          a.delivered + a.refused,
          b.delivered,
          b.delivered + b.refused,
        ),
        platformResultPerLead: compareMeans(
          sums(test.modeA, a.leads),
          sums(test.modeB, b.leads),
        ),
      },
      balanced: Math.abs(test.pagesA - test.pagesB) <= 1,
      generatedAt: now,
      note: DELIVERY_TEST_NOTE,
    };
  }

  private async find(id: string): Promise<DeliveryTest> {
    const test = await this.db
      .getRepository(DeliveryTest)
      .findOne({ where: { id, isDeleted: false } });
    if (!test) throw new NotFoundException('Sinov topilmadi');
    return test;
  }

  private async armOf(
    m: EntityManager,
    testId: string,
    streamId: string,
  ): Promise<DeliveryTestArm | null> {
    const page = await m
      .getRepository(DeliveryTestPage)
      .findOne({ where: { testId, streamId } });
    return page?.arm ?? null;
  }

  /** Yangi sahifa — kam sahifali guruhga (teng bo‘lsa A); bir vaqtdagi so‘rovlar sinov qulfi bilan navbatda. */
  private assign(testId: string, streamId: string): Promise<DeliveryTestArm> {
    return this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        LOCK_SPACE_DELIVERY_TEST,
        `test:${testId}`,
      ]);
      const existing = await this.armOf(m, testId, streamId);
      if (existing) return existing;
      const [{ a, b }] = (await m.query(
        `SELECT count(*) FILTER (WHERE arm = 'A')::int AS a, count(*) FILTER (WHERE arm = 'B')::int AS b
           FROM lead.delivery_test_page WHERE test_id = $1`,
        [testId],
      )) as Array<{ a: number; b: number }>;
      const arm = b < a ? DeliveryTestArm.B : DeliveryTestArm.A;
      await m.getRepository(DeliveryTestPage).insert({ testId, streamId, arm });
      return arm;
    });
  }

  private async pageCounts(
    ids: string[],
  ): Promise<Map<string, { a: number; b: number }>> {
    if (!ids.length) return new Map();
    const rows = (await this.db.query(
      `SELECT test_id::text AS id,
              count(*) FILTER (WHERE arm = 'A')::int AS a, count(*) FILTER (WHERE arm = 'B')::int AS b
         FROM lead.delivery_test_page WHERE test_id = ANY($1::bigint[]) GROUP BY 1`,
      [ids],
    )) as Array<{ id: string; a: number; b: number }>;
    return new Map(rows.map((r) => [r.id, { a: r.a, b: r.b }]));
  }

  private view(
    t: DeliveryTest,
    now: Date,
    pages: { a: number; b: number } | undefined,
  ): DeliveryTestDto {
    return {
      id: String(t.id),
      productId: String(t.productId),
      modeA: t.modeA,
      modeB: t.modeB,
      startsAt: t.startsAt,
      endsAt: t.endsAt,
      stoppedAt: t.stoppedAt,
      state: stateOf(t, now),
      pagesA: pages?.a ?? 0,
      pagesB: pages?.b ?? 0,
      createdAt: t.createdAt,
    };
  }
}
