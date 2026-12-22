import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { Cron } from '@nestjs/schedule';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource, EntityManager } from 'typeorm';
import {
  ELCHI_FORECAST_FAILED_EVENT,
  ELCHI_FORECAST_METHOD,
  ELCHI_FORECAST_RULES,
  ElchiForecastDayDto,
  ElchiForecastDispatchDto,
  ElchiForecastDispatchPageDto,
  ElchiForecastDispatchQueryDto,
  ElchiForecastDispatchStatus,
  ElchiForecastDto,
  ElchiForecastFailedEvent,
  LeadRegionGroupDto,
  OutboxService,
  RmqClient,
  runAsLeader,
  tashkentDate,
} from '@app/common';
import {
  ELCHI_FORECAST_CHANNEL,
  ElchiForecastChannel,
} from './elchi-forecast.channel';

/** Yetakchi qulf va cron nomi (BE-03). */
export const ELCHI_FORECAST_JOB = 'checkout-elchi-forecast';
const GEO_TIMEOUT_MS = 3_000;
const ERROR_MAX = 1000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Prognoz sozlamalari (env dan; testda almashtiriladi). */
export interface ElchiForecastSettings {
  /** Yuborish vaqti, Toshkent kuni boshidan daqiqa. */
  sendMinute: number;
  days: number;
  maxAttempts: number;
  retryMinutes: number;
}

interface DispatchRow {
  date: string;
  channel: string;
  status: ElchiForecastDispatchStatus;
  attempts: number;
  nextDayTotal: number;
  payload: ElchiForecastDto;
  lastError: string | null;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  sentAt: Date | null;
  reference: string | null;
  alertedAt: Date | null;
  createdAt: Date;
}

export interface ElchiForecastTickResult {
  date: string;
  /** Nima bo‘ldi: vaqt kelmagan, allaqachon bor, kanal o‘chiq, yuborildi, qayta urinish, urinishlar tugadi. */
  outcome:
    | 'BEFORE_TIME'
    | 'DONE'
    | 'WAITING'
    | 'SKIPPED'
    | 'SENT'
    | 'RETRY'
    | 'FAILED';
}

/** `YYYY-MM-DD` + n kun (taqvim kuni, UTC da hisob — vaqt zonasi ta’sir qilmaydi). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Toshkent kuni boshidan o‘tgan daqiqalar (Toshkent UTC+5, yozgi vaqt yo‘q). */
export function tashkentMinuteOfDay(at: Date): number {
  return Math.floor(((at.getTime() / 60_000 + 5 * 60) % 1440) + 1440) % 1440;
}

/** Toshkent kuni boshi (UTC lahza). */
const dayStart = (date: string) => new Date(`${date}T00:00:00.000+05:00`);

const SELECT_DISPATCH = `
  SELECT to_char(forecast_date, 'YYYY-MM-DD') AS date, channel, status, attempts,
         next_day_total AS "nextDayTotal", payload, last_error AS "lastError",
         last_attempt_at AS "lastAttemptAt", next_attempt_at AS "nextAttemptAt", sent_at AS "sentAt",
         reference, alerted_at AS "alertedAt", created_at AS "createdAt"
    FROM checkout.elchi_forecast_dispatch`;

const iso = (value: Date | string | null) =>
  value == null ? null : new Date(value).toISOString();

/** `HH:MM` → daqiqa; noto‘g‘ri — sukut (log bilan). */
export function parseSendTime(value: unknown, logger?: Logger): number {
  const raw =
    value == null || value === '' ? ELCHI_FORECAST_RULES.sendTime : value;
  const m = TIME.exec(String(raw).trim());
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  logger?.warn(
    `ELCHI_FORECAST_TIME=${String(value)} noto‘g‘ri (HH:MM) — ${ELCHI_FORECAST_RULES.sendTime}`,
  );
  return parseSendTime(ELCHI_FORECAST_RULES.sendTime);
}

function parseDays(value: unknown, logger?: Logger): number {
  if (value == null || value === '') return ELCHI_FORECAST_RULES.days;
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= ELCHI_FORECAST_RULES.maxDays)
    return n;
  logger?.warn(
    `ELCHI_FORECAST_DAYS=${String(value)} noto‘g‘ri (1–${ELCHI_FORECAST_RULES.maxDays}) — ${ELCHI_FORECAST_RULES.days}`,
  );
  return ELCHI_FORECAST_RULES.days;
}

/**
 * BE-101 (TZ 6.7 ELC-7, 11-bo‘lim): Elchi quvvat prognozi.
 *
 * Prognoz (viloyat × kun) [taklif usul]: ertangi kunga — tasdiqlangan, hali Elchi’ga topshirilmagan lid buyurtmalari
 * (CONFIRMED, PICKING, PACKED); har bir kunga — oxirgi 4 hafta haftaning shu kunidagi yangi buyurtmalar o‘rtachasi
 * (bekor qilinganlar kirmaydi), yuqoriga yaxlitlanadi. Kunlar: ertaga + 2 [taklif].
 *
 * Yuborish: har 5 daqiqada tekshiriladi; Toshkent vaqti `ELCHI_FORECAST_TIME` (sukut 18:00 [taklif]) dan o‘tgan bo‘lsa
 * — bitta nusxada (yetakchi qulf, BE-03) kunning qatori yaratiladi (prognoz nusxasi muzlatiladi) va kanal orqali
 * yuboriladi. Kalit — kun: yuborilgan (`SENT`), urinishi tugagan (`FAILED`) yoki kanal o‘chiq (`SKIPPED`) kun qayta
 * yuborilmaydi. Kanal xatosi — `retryMinutes` dan keyin qayta urinish; `maxAttempts` tugasa — `FAILED` va adminga xabar
 * (outbox → notification-service, bitta tranzaksiyada).
 */
@Injectable()
export class ElchiForecastService {
  private readonly logger = new Logger(ElchiForecastService.name);
  /** Joriy vaqt (testda almashtiriladi). */
  clock: () => Date = () => new Date();
  settings: ElchiForecastSettings;

  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
    @Inject(ELCHI_FORECAST_CHANNEL)
    private readonly channel: ElchiForecastChannel,
    @Optional() config?: ConfigService,
    @Optional()
    @Inject(RmqClient.INTEGRATION)
    private readonly integration?: ClientProxy,
  ) {
    this.settings = {
      sendMinute: parseSendTime(
        config?.get<string>('ELCHI_FORECAST_TIME'),
        this.logger,
      ),
      days: parseDays(config?.get<string>('ELCHI_FORECAST_DAYS'), this.logger),
      maxAttempts: ELCHI_FORECAST_RULES.maxAttempts,
      retryMinutes: ELCHI_FORECAST_RULES.retryMinutes,
    };
  }

  /** Admin: hozirgi prognoz (saqlanmaydi, yuborilmaydi). */
  preview(): Promise<ElchiForecastDto> {
    return this.compute(this.dataSource.manager, this.clock());
  }

  /** Admin: yuborish tarixi — yangisi tepada. */
  async dispatches(
    query: ElchiForecastDispatchQueryDto = {},
  ): Promise<ElchiForecastDispatchPageDto> {
    const page = this.positive(query?.page, 1, 1_000_000);
    const limit = this.positive(query?.limit, 20, 100);
    const [{ total }] = (await this.dataSource.query(
      `SELECT count(*)::int AS total FROM checkout.elchi_forecast_dispatch`,
    )) as Array<{ total: number }>;
    const rows = (await this.dataSource.query(
      `${SELECT_DISPATCH} ORDER BY forecast_date DESC LIMIT $1 OFFSET $2`,
      [limit, (page - 1) * limit],
    )) as DispatchRow[];
    return {
      items: rows.map((row) => this.view(row)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /** Har 5 daqiqada; vaqt kelgan bo‘lsa — bitta nusxada (BE-03). */
  @Cron('0 */5 * * * *', {
    name: ELCHI_FORECAST_JOB,
    timeZone: 'Asia/Tashkent',
  })
  async scheduled(): Promise<void> {
    if (tashkentMinuteOfDay(this.clock()) < this.settings.sendMinute) return;
    try {
      await runAsLeader(this.dataSource, ELCHI_FORECAST_JOB, () => this.tick());
    } catch (error) {
      this.logger.error(
        `Elchi prognozi: jarayon xatosi — ${(error as Error).message}`,
      );
    }
  }

  /**
   * Bir qadam: kunning qatori (bo‘lmasa — prognoz bilan yaratiladi) va kerak bo‘lsa — bitta yuborish urinishi.
   * Qayta chaqirish xavfsiz: yakunlangan kun (SENT, FAILED, SKIPPED) o‘zgarmaydi.
   */
  async tick(): Promise<ElchiForecastTickResult> {
    const now = this.clock();
    const date = tashkentDate(now);
    if (tashkentMinuteOfDay(now) < this.settings.sendMinute)
      return { date, outcome: 'BEFORE_TIME' };

    let row = await this.load(date);
    if (!row) {
      const forecast = await this.compute(this.dataSource.manager, now);
      const enabled = this.channel.enabled;
      await this.dataSource.query(
        `INSERT INTO checkout.elchi_forecast_dispatch
           (forecast_date, channel, status, next_day_total, payload, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT (forecast_date) DO NOTHING`,
        [
          date,
          this.channel.name.slice(0, 20),
          enabled
            ? ElchiForecastDispatchStatus.PENDING
            : ElchiForecastDispatchStatus.SKIPPED,
          forecast.days[0]?.total ?? 0,
          JSON.stringify(forecast),
          now,
        ],
      );
      row = (await this.load(date))!;
      if (!enabled && row.status === ElchiForecastDispatchStatus.SKIPPED) {
        this.logger.log(
          `Elchi prognozi (${date}): kanal o‘chiq — saqlandi, yuborilmadi (ertaga ${row.nextDayTotal} ta)`,
        );
        return { date, outcome: 'SKIPPED' };
      }
    }
    if (row.status !== ElchiForecastDispatchStatus.PENDING)
      return { date, outcome: 'DONE' };
    if (row.nextAttemptAt && new Date(row.nextAttemptAt) > now)
      return { date, outcome: 'WAITING' };
    return this.attempt(row, now);
  }

  /** Bitta yuborish urinishi; holat faqat kutilgan qatorga yoziladi (urinishlar soni bo‘yicha). */
  private async attempt(
    row: DispatchRow,
    now: Date,
  ): Promise<ElchiForecastTickResult> {
    const date = row.date;
    const attempts = row.attempts + 1;
    try {
      const result = await this.channel.send(row.payload);
      await this.dataSource.query(
        `UPDATE checkout.elchi_forecast_dispatch
            SET status = 'SENT', attempts = $2, sent_at = $3, last_attempt_at = $3, next_attempt_at = NULL,
                reference = $4, channel = $5, updated_at = $3
          WHERE forecast_date = $1 AND status = 'PENDING' AND attempts = $6`,
        [
          date,
          attempts,
          now,
          result?.reference ? String(result.reference).slice(0, 200) : null,
          this.channel.name.slice(0, 20),
          row.attempts,
        ],
      );
      this.logger.log(
        `Elchi prognozi (${date}) yuborildi: ${this.channel.name}, ertaga ${row.nextDayTotal} ta`,
      );
      return { date, outcome: 'SENT' };
    } catch (error) {
      const message =
        String((error as Error)?.message ?? error).slice(0, ERROR_MAX) ||
        'noma’lum xato';
      if (attempts < this.settings.maxAttempts) {
        await this.dataSource.query(
          `UPDATE checkout.elchi_forecast_dispatch
              SET attempts = $2, last_error = $3, last_attempt_at = $4, next_attempt_at = $5, updated_at = $4
            WHERE forecast_date = $1 AND status = 'PENDING' AND attempts = $6`,
          [
            date,
            attempts,
            message,
            now,
            new Date(now.getTime() + this.settings.retryMinutes * 60_000),
            row.attempts,
          ],
        );
        this.logger.warn(
          `Elchi prognozi (${date}): kanal xatosi, urinish ${attempts}/${this.settings.maxAttempts} — ${message}`,
        );
        return { date, outcome: 'RETRY' };
      }
      await this.dataSource.transaction(async (manager) => {
        const updated = (await manager.query(
          `UPDATE checkout.elchi_forecast_dispatch
              SET status = 'FAILED', attempts = $2, last_error = $3, last_attempt_at = $4, next_attempt_at = NULL,
                  alerted_at = $4, updated_at = $4
            WHERE forecast_date = $1 AND status = 'PENDING' AND attempts = $5
          RETURNING forecast_date`,
          [date, attempts, message, now, row.attempts],
        )) as [unknown[], number] | unknown[];
        const rows = Array.isArray(updated[0]) ? updated[0] : updated;
        if (!(rows as unknown[]).length) return;
        await this.alert(manager, {
          eventId: `elchi-forecast-failed:${date}`,
          date,
          channel: this.channel.name,
          attempts,
          error: message,
          occurredAt: now.toISOString(),
        });
      });
      this.logger.error(
        `Elchi prognozi (${date}) yuborilmadi: ${attempts} urinish — ${message}; adminga xabar`,
      );
      return { date, outcome: 'FAILED' };
    }
  }

  private alert(
    manager: EntityManager,
    event: ElchiForecastFailedEvent,
  ): Promise<unknown> {
    return this.outbox.record(
      {
        aggregateType: 'elchi_forecast',
        aggregateId: event.date,
        eventType: ELCHI_FORECAST_FAILED_EVENT,
        payload: event as unknown as Record<string, unknown>,
      },
      manager,
    );
  }

  /**
   * Prognoz: `days` kun (ertadan), har birida viloyatlar. O‘rtacha — kun − 7·j (j = 1..weeks) Toshkent kunlaridagi
   * yangi lid buyurtmalari (bekor qilinganlar kirmaydi) / weeks. Ertangi kunga tasdiqlangan, hali topshirilmagan
   * buyurtmalar qo‘shiladi.
   */
  async compute(manager: EntityManager, now: Date): Promise<ElchiForecastDto> {
    const today = tashkentDate(now);
    const weeks = ELCHI_FORECAST_RULES.weeks;
    const dates = Array.from({ length: this.settings.days }, (_, i) =>
      addDays(today, i + 1),
    );
    const pendingRows = (await manager.query(
      `SELECT region_soato AS region, count(*)::int AS n
         FROM checkout.sales_order
        WHERE source IS NOT NULL AND region_soato IS NOT NULL AND status = ANY($1::text[])
        GROUP BY region_soato`,
      [[...ELCHI_FORECAST_RULES.pendingStatuses]],
    )) as Array<{ region: string; n: number }>;
    // eng erta kerakli kun: ertaga − 7·weeks; eng kechi: oxirgi kun − 7 (< bugun, maxDays ≤ 6)
    const from = addDays(dates[0], -7 * weeks);
    const to = addDays(dates[dates.length - 1], -7);
    const historyRows = (await manager.query(
      `SELECT to_char(created_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day,
              region_soato AS region, count(*)::int AS n
         FROM checkout.sales_order
        WHERE source IS NOT NULL AND region_soato IS NOT NULL
          AND status <> ALL($3::text[])
          AND created_at >= $1 AND created_at < $2
        GROUP BY 1, 2`,
      [
        dayStart(from),
        dayStart(addDays(to, 1)),
        [...ELCHI_FORECAST_RULES.historyExcluded],
      ],
    )) as Array<{ day: string; region: string; n: number }>;

    const pending = new Map(pendingRows.map((r) => [r.region, Number(r.n)]));
    const history = new Map<string, number>();
    const regions = new Set<string>(pending.keys());
    for (const r of historyRows) {
      history.set(`${r.day}|${r.region}`, Number(r.n));
      regions.add(r.region);
    }
    const names = regions.size ? await this.regionNames() : new Map();
    const ordered = [...regions].sort();

    const days: ElchiForecastDayDto[] = dates.map((date, index) => {
      const rows = ordered.map((region) => {
        let sum = 0;
        for (let j = 1; j <= weeks; j++)
          sum += history.get(`${addDays(date, -7 * j)}|${region}`) ?? 0;
        const average = Math.round((sum / weeks) * 100) / 100;
        const p = index === 0 ? (pending.get(region) ?? 0) : 0;
        return {
          regionSoato: region,
          regionName: names.get(region) ?? null,
          pending: p,
          average,
          forecast: p + Math.ceil(sum / weeks),
        };
      });
      return {
        date,
        total: rows.reduce((acc, r) => acc + r.forecast, 0),
        regions: rows,
      };
    });
    return {
      key: `elchi-forecast:${today}`,
      asOfDate: today,
      generatedAt: now.toISOString(),
      method: ELCHI_FORECAST_METHOD,
      weeks,
      days,
    };
  }

  /** Viloyat nomlari (Elchi geo keshi, BE-38); javob bo‘lmasa — bo‘sh (prognoz nomsiz). */
  private async regionNames(): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    if (!this.integration) return names;
    try {
      const tree = await firstValueFrom(
        this.integration
          .send<LeadRegionGroupDto[]>(
            { cmd: 'integration.geo.region-tree' },
            {},
          )
          .pipe(timeout(GEO_TIMEOUT_MS)),
      );
      for (const region of tree ?? [])
        names.set(String(region.satoCode), region.name);
    } catch (error) {
      this.logger.warn(
        `Elchi prognozi: viloyat nomlari olinmadi — ${(error as Error).message}`,
      );
    }
    return names;
  }

  private async load(date: string): Promise<DispatchRow | null> {
    const [row] = (await this.dataSource.query(
      `${SELECT_DISPATCH} WHERE forecast_date = $1`,
      [date],
    )) as DispatchRow[];
    return row ?? null;
  }

  private view(row: DispatchRow): ElchiForecastDispatchDto {
    return {
      date: row.date,
      status: row.status,
      channel: row.channel,
      attempts: Number(row.attempts),
      lastError: row.lastError,
      lastAttemptAt: iso(row.lastAttemptAt),
      nextAttemptAt: iso(row.nextAttemptAt),
      sentAt: iso(row.sentAt),
      reference: row.reference,
      alertedAt: iso(row.alertedAt),
      nextDayTotal: Number(row.nextDayTotal),
      forecast: row.payload,
      createdAt: iso(row.createdAt)!,
    };
  }

  private positive(value: unknown, fallback: number, max: number): number {
    const n = Math.trunc(Number(value));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
  }
}
