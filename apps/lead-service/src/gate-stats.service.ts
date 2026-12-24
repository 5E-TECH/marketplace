import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  GATE_DEFAULT_WEEKS,
  GATE_MAX_WEEKS,
  GateWeekDto,
  GateWeekValues,
  isPiiPhoneToken,
  MetricsGatesDto,
  MetricsGatesQuery,
  piiPhoneToken,
  PlatformMetricsGroupBy,
  tashkentDate,
} from '@app/common';
import { evaluateGates } from './gate-criteria';
import { tashkentDayStart } from './lead-schedule';
import { percent } from './offer-math';
import { PlatformStatsService } from './platform-stats.service';
import { validDay } from './platform-stats.rows';

const DAY_MS = 86_400_000;
/** «Faol sotuvchilar ulushi» maxraji: platformada kamida 4 hafta (28 kun) ishlagan sotuvchilar [taklif]. */
const ACTIVE_AFFILIATE_TENURE_DAYS = 28;

/** Haftada olgan xaridor (raqam yoki niqob). */
interface Buyer {
  id: string;
  phone: string;
  at: Date;
}

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS)
    .toISOString()
    .slice(0, 10);

/**
 * BE-123 (TZ 10-bo‘lim): darvozalar kuzatuvi — haftalik (Dush–Yak, Toshkent) qiymatlar va A/B mezonlari.
 * Sotuv, tasdiq %, sotilish %, birinchi qo‘ng‘iroq medianasi — BE-46 `PlatformStatsService.platform` jami qatoridan
 * (bir xil ta’riflar, takror yozilmaydi). Faol sotuvchilar va takroriy xarid ulushi — shu yerda [taklif ta’riflar].
 * Hissa va oylik operatsion foyda — xarajat kiritilmaguncha (EQ-21) null («ma’lumot yo‘q»).
 */
@Injectable()
export class GateStatsService {
  constructor(
    private readonly db: DataSource,
    private readonly platformStats: PlatformStatsService,
    // BE-127: telefon niqobi kaliti
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** Bugungi Toshkent kuni (testlarda almashtiriladi). */
  protected today(): string {
    return tashkentDate(new Date());
  }

  async gates(input: MetricsGatesQuery): Promise<MetricsGatesDto> {
    const count = input?.weeks ?? GATE_DEFAULT_WEEKS;
    if (!Number.isInteger(count) || count < 1 || count > GATE_MAX_WEEKS)
      throw new BadRequestException(
        `weeks: 1..${GATE_MAX_WEEKS} butun son kerak`,
      );
    const yesterday = addDays(this.today(), -1);
    let to =
      input?.to !== undefined && input?.to !== null
        ? validDay(input.to, 'to')
        : yesterday;
    if (to > yesterday) to = yesterday; // joriy (tugamagan) hafta kirmaydi
    // oxirgi to‘liq hafta — `to` dan kech bo‘lmagan yakshanba
    const dow = new Date(`${to}T00:00:00Z`).getUTCDay(); // 0 — yakshanba
    const lastSunday = addDays(to, -dow);
    const weeks: GateWeekDto[] = [];
    for (let i = count - 1; i >= 0; i--) {
      const sunday = addDays(lastSunday, -7 * i);
      weeks.push({ from: addDays(sunday, -6), to: sunday });
    }
    const values: GateWeekValues[] = [];
    for (const week of weeks) values.push(await this.week(week));
    return { weeks, gates: evaluateGates(weeks, values) };
  }

  private async week(week: GateWeekDto): Promise<GateWeekValues> {
    const { totals } = await this.platformStats.platform({
      from: week.from,
      to: week.to,
      groupBy: PlatformMetricsGroupBy.DAY,
      income: 'skip',
    });
    const start = tashkentDayStart(week.from);
    const end = tashkentDayStart(week.to, 1);
    return {
      // sotuv — mijoz olgan buyurtma (BE-46 `delivered`, yetkazilgan kunida), 7 kunga o‘rtacha, 1 kasr
      salesPerDay: Math.round((totals.delivered / 7) * 10) / 10,
      approveRate: totals.approveRate,
      saleRate: totals.saleRate,
      contribution: null, // EQ-21: xarajat ma’lumoti yo‘q
      activeAffiliateShare: await this.activeAffiliateShare(start, end),
      firstCallMedianMinutes: totals.firstCallMedianMinutes,
      repeatPurchaseShare: await this.repeatPurchaseShare(start, end),
      operatingProfit: null, // EQ-21: xarajat ma’lumoti yo‘q
    };
  }

  /**
   * [taklif] Faol sotuvchilar ulushi: maxraj — birinchi oqimi (stream) hafta oxiridan kamida 28 kun oldin yaratilgan
   * sotuvchilar («4 haftadan keyin»); surat — ulardan haftada kamida bitta lid kelganlari (BE-87 «faol» kabi: lidi bor).
   * Maxraj 0 bo‘lsa — null («ma’lumot yo‘q»).
   */
  private async activeAffiliateShare(
    start: Date,
    end: Date,
  ): Promise<number | null> {
    const [r] = (await this.db.query(
      `WITH cohort AS (
         SELECT affiliate_id FROM lead.stream
          GROUP BY affiliate_id
         HAVING min(created_at) <= $2::timestamptz - make_interval(days => $3::int)
       )
       SELECT count(*)::int AS total,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM lead.lead l
                 WHERE l.affiliate_id = c.affiliate_id AND l.is_deleted = false
                   AND l.created_at >= $1 AND l.created_at < $2))::int AS active
         FROM cohort c`,
      [start, end, ACTIVE_AFFILIATE_TENURE_DAYS],
    )) as Array<{ total: number; active: number }>;
    return percent(r.active, r.total);
  }

  /**
   * [taklif; yakuniy ta’rif EQ-21 da] Takroriy xarid ulushi: haftada yetkazilgan (mijoz olgan) buyurtmalardan shu
   * telefon raqami (`phone_e164`) avval ham mijoz olgan buyurtmasi bor bo‘lganlari, %. Yetkazilgan yo‘q — null.
   */
  private async repeatPurchaseShare(
    start: Date,
    end: Date,
  ): Promise<number | null> {
    const [r] = (await this.db.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM lead.lead p
                 WHERE p.phone_e164 = l.phone_e164 AND p.id <> l.id AND p.is_deleted = false
                   AND p.delivered_at IS NOT NULL
                   AND (p.delivered_at < l.delivered_at OR (p.delivered_at = l.delivered_at AND p.id < l.id))))::int AS repeat
         FROM lead.lead l
        WHERE l.is_deleted = false AND l.delivered_at >= $1 AND l.delivered_at < $2`,
      [start, end],
    )) as Array<{ total: number; repeat: number }>;
    return percent(
      Number(r.repeat) + (await this.repeatOfMasked(start, end)),
      r.total,
    );
  }

  /**
   * BE-127: ikki xariddan biri niqoblangan (`phone_e164` da niqob), ikkinchisi yo‘q — yuqoridagi tenglik topmaydi. Niqob
   * barqaror: to‘liq raqamniki hisoblab solishtiriladi, ikki yo‘nalishda ham (avvalgisi eskirgan; yoki avvalgisi nizo
   * sababli hali niqoblanmagan). Jarayon hech qachon yoqilmagan bo‘lsa — 0 (bo‘sh indeks bo‘yicha bitta so‘rov).
   */
  private async repeatOfMasked(start: Date, end: Date): Promise<number> {
    const [masked] = (await this.db.query(
      `SELECT 1 FROM lead.lead WHERE pii_masked_at IS NOT NULL LIMIT 1`,
    )) as unknown[];
    if (!masked || !this.config) return 0;
    const secret = this.config.getOrThrow<string>(
      'INTEGRATION_CREDENTIAL_SECRET',
    );
    // haftada olganlardan avvalgi xaridi shu ko‘rinishdagi raqam bilan topilmaganlari
    const buyers = (await this.db.query(
      `SELECT l.id::text AS id, l.phone_e164 AS phone, l.delivered_at AS at FROM lead.lead l
        WHERE l.is_deleted = false AND l.delivered_at >= $1 AND l.delivered_at < $2
          AND NOT EXISTS (
            SELECT 1 FROM lead.lead p
             WHERE p.phone_e164 = l.phone_e164 AND p.id <> l.id AND p.is_deleted = false
               AND p.delivered_at IS NOT NULL
               AND (p.delivered_at < l.delivered_at OR (p.delivered_at = l.delivered_at AND p.id < l.id)))`,
      [start, end],
    )) as Buyer[];
    const tokens = buyers.filter((b) => isPiiPhoneToken(b.phone));
    return (
      (await this.repeatByPhone(
        buyers
          .filter((b) => !isPiiPhoneToken(b.phone))
          .map((b) => ({ ...b, phone: piiPhoneToken(b.phone, secret) })),
      )) + (await this.repeatByPhone(await this.rawPhones(tokens, secret)))
    );
  }

  /** Niqobli xaridorlarning hali niqoblanmagan avvalgi xaridi bo‘lsa — o‘sha to‘liq raqam bilan (oxirgi 4 raqam orqali). */
  private async rawPhones(buyers: Buyer[], secret: string): Promise<Buyer[]> {
    if (!buyers.length) return [];
    const rows = (await this.db.query(
      `SELECT DISTINCT p.phone_e164 AS phone FROM lead.lead p
        WHERE p.pii_masked_at IS NULL AND p.is_deleted = false AND p.delivered_at IS NOT NULL
          AND right(p.phone_e164, 4) = ANY($1::text[])`,
      [[...new Set(buyers.map((b) => b.phone.slice(-4)))]],
    )) as Array<{ phone: string }>;
    const raw = new Map(
      rows.map((row) => [piiPhoneToken(row.phone, secret), row.phone]),
    );
    return buyers.flatMap((b) => {
      const phone = raw.get(b.phone);
      return phone ? [{ ...b, phone }] : [];
    });
  }

  /** Shu raqam (yoki niqob) bilan avvalroq olgan xaridorlar soni. */
  private async repeatByPhone(buyers: Buyer[]): Promise<number> {
    if (!buyers.length) return 0;
    const [r] = (await this.db.query(
      `SELECT count(*)::int AS repeat
         FROM unnest($1::bigint[], $2::text[], $3::timestamptz[]) AS l(id, phone, at)
        WHERE EXISTS (
          SELECT 1 FROM lead.lead p
           WHERE p.phone_e164 = l.phone AND p.is_deleted = false
             AND (p.delivered_at < l.at OR (p.delivered_at = l.at AND p.id < l.id)))`,
      [
        buyers.map((b) => b.id),
        buyers.map((b) => b.phone),
        buyers.map((b) => new Date(b.at).toISOString()),
      ],
    )) as Array<{ repeat: number }>;
    return Number(r.repeat);
  }
}
