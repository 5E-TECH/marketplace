import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LeadStatus,
  PLATFORM_METRICS_RPC,
  PlatformAffiliateIncomeResult,
  PlatformLeadMetricsDto,
  PlatformLeadStatsQuery,
  PlatformMetricsGroupBy,
  RmqClient,
  sendRpc,
} from '@app/common';
import { tashkentDayStart } from './lead-schedule';
import { platformFilters } from './platform-stats.filters';
import { Counts, empty, row, validDay } from './platform-stats.rows';

/** Yaroqsiz va dublikat — «yaroqli» ga kirmaydi (TZ 01:489; BE-28 bilan bir xil). */
const NOT_VALID = [LeadStatus.INVALID, LeadStatus.MERGED];
const TOTAL = 'TOTAL';
/** Davr chegarasi [taklif]: bir so‘rovda ko‘pi bilan bir yil. */
const MAX_DAYS = 366;
const { DAY, AFFILIATE, OPERATOR, OFFER } = PlatformMetricsGroupBy;

/** Offer kesimidagi EPC (so‘m) va sotilish foizi — `platform` OFFER qatoridagi bilan bir xil (BE-11). */
export interface OfferSalesRates {
  epc: number | null;
  saleRate: number | null;
}

/**
 * Buyurtmaning tovar jami (yetkazishsiz; TZ 9-bo‘lim «O‘rtacha chek»; QA 2026-12-16). Ko‘p tovarli sayt lidi (BE-34)
 * va operator qo‘shgan qo‘shimcha tovar (BE-45) qatorlari `lead.lead_item` da — 0-qator lidning o‘z tovari, tasdiqda
 * lid soniga moslanadi (`enqueueLeadConfirmed`); «Mijoz olmadi» qatorlari u yerda qolmaydi. Qator bo‘lmasa — bitta
 * tovarli lid: `sale_price × quantity`. Offer kesimida butun buyurtma lidning offeriga (lidni olib kelgan mahsulot)
 * yoziladi — yetkazilganlar soni ham shu offerda [taklif]. S1/S3 sinov hisoboti ham shu qoidadan (`variant-report`).
 */
export const LEAD_ITEMS_JOIN = `
      LEFT JOIN LATERAL (SELECT sum(i.sale_price * i.quantity) AS goods
                           FROM lead.lead_item i WHERE i.lead_id = l.id) li ON true`;
export const LEAD_GOODS = 'COALESCE(li.goods, l.sale_price * l.quantity)';

/** Toshkent kuni (kun kesimi kaliti). */
const tashkentDay = (ts: string) =>
  `to_char((${ts} AT TIME ZONE 'Asia/Tashkent')::date, 'YYYY-MM-DD')`;

/**
 * Admin ko‘rsatkichlari lid-servis qismi (BE-46; TZ 9-bo‘lim). Ta’riflar BE-28 bilan bir xil (TC2): yaroqli —
 * yaroqsiz, dublikat va tekshiruvdagi (IP) lid emas; har son o‘z hodisa kunida; operator kesimi — BE-28 operator
 * statistikasi qoidalari (urinishlar, ishlagan yaroqli lidlar, tasdiqlaganlari kogortasi, o‘z birinchi qo‘ng‘irog‘i).
 * BE-55: `affiliateIds` (sotuvchilar ro‘yxati) va `operatorIds` (nazoratchi jamoasi) filtrlari, `income: 'skip'`.
 */
@Injectable()
export class PlatformStatsService {
  private readonly logger = new Logger(PlatformStatsService.name);

  constructor(
    private readonly db: DataSource,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  async platform(
    input: PlatformLeadStatsQuery,
  ): Promise<PlatformLeadMetricsDto> {
    const from = validDay(input?.from, 'from');
    const to = validDay(input?.to, 'to');
    if (from > to) throw new BadRequestException('from to dan katta');
    if (
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000 >=
      MAX_DAYS
    )
      throw new BadRequestException('Davr bir yildan oshmasin');
    const groupBy = input?.groupBy ?? DAY;
    if (!Object.values(PlatformMetricsGroupBy).includes(groupBy))
      throw new BadRequestException('groupBy noto‘g‘ri');
    const { affiliateIds, operatorIds, income } = platformFilters(
      input,
      groupBy,
    );
    const range = [tashkentDayStart(from), tashkentDayStart(to, 1)];
    // Operator kesimi, yoki kun kesimi jamoa operatorlari bo‘yicha (operator formulalari, Toshkent kuni)
    const operator = groupBy === OPERATOR || !!operatorIds;
    const incomeKnown = !operator && !affiliateIds && income !== 'skip';

    let grouped = new Map<string, Counts>();
    let total = empty();
    // Bo‘sh filtr — «hech kim»: SQL yo‘q, nol qatorlar
    if (affiliateIds?.length !== 0 && operatorIds?.length !== 0) {
      grouped = operator
        ? await this.operators(range, groupBy === DAY, true, operatorIds)
        : await this.funnel(range, groupBy, true, affiliateIds);
      const totals = operator
        ? await this.operators(range, false, false, operatorIds)
        : await this.funnel(range, groupBy, false, affiliateIds);
      total = totals.get(TOTAL) ?? empty();
    }
    if (incomeKnown)
      // Sotuvchi daromadi — faqat ledgerdan (BE-28 qoidasi: yetkazilgan kunda +, qaytarilgan kunda −).
      total.income = addIncome(
        grouped,
        await sendRpc<PlatformAffiliateIncomeResult>(
          this.finance,
          { cmd: PLATFORM_METRICS_RPC.AFFILIATE_INCOME },
          { from, to, groupBy },
        ),
      );
    // Kun kesimida bo‘sh kunlar ham qator (grafik uchun; moliya qismi bilan bir xil).
    if (groupBy === DAY)
      for (
        let t = Date.parse(`${from}T00:00:00Z`);
        t <= Date.parse(`${to}T00:00:00Z`);
        t += 86_400_000
      ) {
        const day = new Date(t).toISOString().slice(0, 10);
        if (!grouped.has(day)) grouped.set(day, empty());
      }
    const rows = [...grouped.entries()]
      .sort(([a], [b]) =>
        groupBy === DAY ? a.localeCompare(b) : Number(a) - Number(b),
      )
      .map(([key, counts]) => row(key, counts, operator, incomeKnown));
    return {
      rows,
      totals: row(TOTAL, total, operator, incomeKnown),
    };
  }

  /**
   * BE-11 (SOT-2; QA 2026-12-16): sotuvchi offerlar katalogi uchun offer kesimida EPC va sotilish foizi — `platform`
   * ning OFFER qatori (hamma sotuvchilar, filtrsiz) bilan bir xil: sonlar shu `funnel` dan, formula `row` dan, daromad
   * o‘sha moliya RPC sidan. Faqat kerakli qism hisoblanadi — kliklar, yetkazilgan va rad (hamma offer birga, guruhlangan
   * so‘rovlar; offer soniga bog‘liq emas) va bitta moliya so‘rovi (`incomeTimeoutMs` gacha). Moliya javob bermasa —
   * EPC null (statistika yo‘q), sotilish foizi baribir.
   */
  async offerRates(
    from: string,
    to: string,
    incomeTimeoutMs: number,
  ): Promise<Map<string, OfferSalesRates>> {
    const grouped = await this.funnel(
      [tashkentDayStart(from), tashkentDayStart(to, 1)],
      OFFER,
      true,
      undefined,
      true,
    );
    let incomeKnown = true;
    try {
      addIncome(
        grouped,
        await firstValueFrom(
          this.finance
            .send<PlatformAffiliateIncomeResult>(
              { cmd: PLATFORM_METRICS_RPC.AFFILIATE_INCOME },
              { from, to, groupBy: OFFER },
            )
            .pipe(timeout(incomeTimeoutMs)),
        ),
      );
    } catch (error) {
      incomeKnown = false;
      this.logger.warn(
        `Offer EPC: sotuvchi daromadi olinmadi — ${(error as Error)?.message ?? error}`,
      );
    }
    const rates = new Map<string, OfferSalesRates>();
    for (const [key, counts] of grouped) {
      const { epc, saleRate } = row(key, counts, false, incomeKnown);
      rates.set(key, { epc, saleRate });
    }
    return rates;
  }

  /**
   * Kun, sotuvchi yoki offer kesimi (`perGroup` = false — jami); `affiliateIds` — faqat shu sotuvchilar.
   * `salesOnly` — faqat kliklar, yetkazilgan va rad (EPC va sotilish foizi uchun; BE-11 offerlar katalogi).
   */
  private async funnel(
    range: Date[],
    groupBy: PlatformMetricsGroupBy,
    perGroup: boolean,
    affiliateIds?: string[],
    salesOnly = false,
  ): Promise<Map<string, Counts>> {
    const result = new Map<string, Counts>();
    const at = (key: string) => {
      let counts = result.get(key);
      if (!counts) result.set(key, (counts = empty()));
      return counts;
    };
    // kalit: kun — hodisa vaqtidan (Toshkent), sotuvchi va offer — lid yoki sahifadan
    const key = (ts: string, affiliate: string, product: string) =>
      !perGroup
        ? `'${TOTAL}'`
        : groupBy === DAY
          ? tashkentDay(ts)
          : groupBy === AFFILIATE
            ? `COALESCE(${affiliate}::text, '')`
            : `COALESCE(${product}::text, '')`;
    // sotuvchi filtri — har so‘rovda oxirgi parametr (faqat bog‘langan qiymat)
    const only = (column: string, n: number) =>
      affiliateIds ? ` AND ${column} = ANY($${n}::bigint[])` : '';
    const params = (...values: unknown[]) =>
      affiliateIds ? [...values, affiliateIds] : values;

    for (const row of (await this.db.query(
      `SELECT ${key('c.created_at', 's.affiliate_id', 's.product_id')} AS key, count(*)::int AS n
         FROM lead.click c JOIN lead.stream s ON s.id = c.stream_id
        WHERE c.created_at >= $1 AND c.created_at < $2${only('s.affiliate_id', 3)}
        GROUP BY 1`,
      params(...range),
    )) as Array<{ key: string; n: number }>)
      at(row.key).clicks = row.n;

    const events = salesOnly
      ? (['delivered_at', 'refused_at'] as const)
      : (['confirmed_at', 'delivered_at', 'refused_at'] as const);
    for (const ts of events)
      for (const row of (await this.db.query(
        `SELECT ${key(`l.${ts}`, 'l.affiliate_id', 'l.product_id')} AS key, count(*)::int AS n,
                ${ts === 'delivered_at' ? `COALESCE(sum(${LEAD_GOODS}), 0)::text` : `'0'`} AS goods
           FROM lead.lead l${ts === 'delivered_at' ? LEAD_ITEMS_JOIN : ''}
          WHERE l.is_deleted = false AND l.${ts} >= $1 AND l.${ts} < $2${only('l.affiliate_id', 3)}
          GROUP BY 1`,
        params(...range),
      )) as Array<{ key: string; n: number; goods: string }>) {
        const counts = at(row.key);
        if (ts === 'confirmed_at') counts.confirmed = row.n;
        if (ts === 'refused_at') counts.refused = row.n;
        if (ts === 'delivered_at') {
          counts.delivered = row.n;
          counts.goodsTotal = Number(row.goods);
        }
      }
    if (salesOnly) return result;

    // BE-106: upsell foizi — davrda tasdiqlanganlardan qo‘shimcha tovarlilari (BE-45 `is_upsell`; BE-28 bilan bir xil)
    for (const row of (await this.db.query(
      `SELECT ${key('l.confirmed_at', 'l.affiliate_id', 'l.product_id')} AS key,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM lead.lead_item i WHERE i.lead_id = l.id AND i.is_upsell))::int AS upsold
         FROM lead.lead l
        WHERE l.is_deleted = false AND l.confirmed_at >= $1 AND l.confirmed_at < $2${only('l.affiliate_id', 3)}
        GROUP BY 1`,
      params(...range),
    )) as Array<{ key: string; upsold: number }>)
      at(row.key).upsold = row.upsold;

    for (const row of (await this.db.query(
      `SELECT ${key('l.created_at', 'l.affiliate_id', 'l.product_id')} AS key, count(*)::int AS n,
              count(*) FILTER (WHERE l.status = $3)::int AS invalid,
              count(*) FILTER (WHERE l.status = $4)::int AS duplicates,
              count(*) FILTER (WHERE l.status <> ALL($5::text[]) AND l.review_reason IS NULL)::int AS valid,
              count(*) FILTER (WHERE l.status = $6 AND l.review_reason IS NULL)::int AS no_contact
         FROM lead.lead l
        WHERE l.is_deleted = false AND l.created_at >= $1 AND l.created_at < $2${only('l.affiliate_id', 7)}
        GROUP BY 1`,
      params(
        ...range,
        LeadStatus.INVALID,
        LeadStatus.MERGED,
        NOT_VALID,
        LeadStatus.NO_CONTACT,
      ),
    )) as Array<{
      key: string;
      n: number;
      invalid: number;
      duplicates: number;
      valid: number;
      no_contact: number;
    }>) {
      const counts = at(row.key);
      counts.leads = row.n;
      counts.invalid = row.invalid;
      counts.duplicates = row.duplicates;
      counts.validLeads = row.valid;
      counts.noContact = row.no_contact;
    }

    // birinchi qo‘ng‘iroq: davrda kelgan lid → birinchi urinishgacha (kim bo‘lishidan qat’i nazar), median.
    // Sotuvchi filtrida ichki so‘rov ham faqat shu sotuvchilarning davrdagi lidlari bilan cheklanadi.
    const firstOf = affiliateIds
      ? `WHERE lead_id IN (SELECT id FROM lead.lead
                            WHERE affiliate_id = ANY($3::bigint[]) AND created_at >= $1 AND created_at < $2)`
      : '';
    for (const row of (await this.db.query(
      `SELECT ${key('l.created_at', 'l.affiliate_id', 'l.product_id')} AS key,
              percentile_cont(0.5) WITHIN GROUP (
                ORDER BY extract(epoch FROM f.first_at - l.created_at) / 60) AS median
         FROM lead.lead l
         JOIN (SELECT lead_id, min(created_at) AS first_at FROM lead.lead_attempt ${firstOf} GROUP BY lead_id) f
           ON f.lead_id = l.id
        WHERE l.is_deleted = false AND l.created_at >= $1 AND l.created_at < $2${only('l.affiliate_id', 3)}
        GROUP BY 1`,
      params(...range),
    )) as Array<{ key: string; median: string | number | null }>)
      at(row.key).firstCall =
        row.median === null ? null : Math.round(Number(row.median));

    return result;
  }

  /**
   * Operator kesimi — BE-28 `operatorStats` qoidalari (TC2), operator bo‘yicha guruhlab. `byDay` — kalit Toshkent kuni
   * (urinishlar urinish kunida, tasdiqlar tasdiq kunida); `operatorIds` — faqat shu operatorlar (tashqi so‘rovda).
   */
  private async operators(
    range: Date[],
    byDay: boolean,
    perGroup: boolean,
    operatorIds?: string[],
  ): Promise<Map<string, Counts>> {
    const result = new Map<string, Counts>();
    const at = (key: string) => {
      let counts = result.get(key);
      if (!counts) result.set(key, (counts = empty()));
      return counts;
    };
    const key = (column: string, ts: string) =>
      !perGroup ? `'${TOTAL}'` : byDay ? tashkentDay(ts) : `${column}::text`;
    const only = (column: string, n: number) =>
      operatorIds ? ` AND ${column} = ANY($${n}::bigint[])` : '';
    const params = (...values: unknown[]) =>
      operatorIds ? [...values, operatorIds] : values;
    for (const row of (await this.db.query(
      `SELECT ${key('a.operator_id', 'a.created_at')} AS key, count(*)::int AS attempts,
              count(DISTINCT a.lead_id) FILTER (WHERE l.status <> ALL($3::text[]))::int AS worked
         FROM lead.lead_attempt a JOIN lead.lead l ON l.id = a.lead_id
        WHERE a.created_at >= $1 AND a.created_at < $2 AND a.operator_id IS NOT NULL${only('a.operator_id', 4)}
        GROUP BY 1`,
      params(...range, NOT_VALID),
    )) as Array<{ key: string; attempts: number; worked: number }>) {
      at(row.key).attempts = row.attempts;
      at(row.key).worked = row.worked;
    }
    for (const row of (await this.db.query(
      `SELECT ${key('confirmed_by', 'confirmed_at')} AS key, count(*)::int AS confirmed,
              count(*) FILTER (WHERE delivered_at IS NOT NULL)::int AS delivered,
              count(*) FILTER (WHERE refused_at IS NOT NULL AND delivered_at IS NULL)::int AS refused,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM lead.lead_item i WHERE i.lead_id = lead.id AND i.is_upsell))::int AS upsold
         FROM lead.lead
        WHERE confirmed_by IS NOT NULL AND confirmed_at >= $1 AND confirmed_at < $2 AND is_deleted = false${only('confirmed_by', 3)}
        GROUP BY 1`,
      params(...range),
    )) as Array<{
      key: string;
      confirmed: number;
      delivered: number;
      refused: number;
      upsold: number;
    }>) {
      const counts = at(row.key);
      counts.confirmed = row.confirmed;
      counts.delivered = row.delivered;
      counts.refused = row.refused;
      counts.upsold = row.upsold; // BE-106 (BE-28 operator statistikasi bilan bir xil)
    }
    // o‘z birinchi qo‘ng‘irog‘i: lidning eng birinchi urinishi (kimniki bo‘lishidan qat’i nazar — ichki so‘rov filtrsiz)
    for (const row of (await this.db.query(
      `SELECT ${key('a.operator_id', 'a.created_at')} AS key,
              percentile_cont(0.5) WITHIN GROUP (
                ORDER BY extract(epoch FROM a.created_at - l.created_at) / 60) AS median
         FROM lead.lead_attempt a JOIN lead.lead l ON l.id = a.lead_id
        WHERE a.created_at >= $1 AND a.created_at < $2 AND a.operator_id IS NOT NULL${only('a.operator_id', 3)}
          AND NOT EXISTS (
            SELECT 1 FROM lead.lead_attempt b
             WHERE b.lead_id = a.lead_id
               AND (b.created_at < a.created_at OR (b.created_at = a.created_at AND b.id < a.id)))
        GROUP BY 1`,
      params(...range),
    )) as Array<{ key: string; median: string | number | null }>)
      at(row.key).firstCall =
        row.median === null ? null : Math.round(Number(row.median));
    return result;
  }
}

/** Moliya javobini (sotuvchi daromadi) kesim qatorlariga yozadi; davr jami qaytadi. */
function addIncome(
  grouped: Map<string, Counts>,
  res: PlatformAffiliateIncomeResult,
): number {
  for (const r of res.rows) {
    let counts = grouped.get(r.key);
    if (!counts) grouped.set(r.key, (counts = empty()));
    counts.income = r.amount;
  }
  return res.total;
}
