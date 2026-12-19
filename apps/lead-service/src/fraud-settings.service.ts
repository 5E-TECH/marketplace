import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  FraudSettingCancelInput,
  FraudSettingCancelResultDto,
  FraudSettingKey,
  FraudSettingSetInput,
  FraudSettingSetResultDto,
  FraudSettingStateDto,
  FraudSettingValueDto,
  UserNamesClient,
} from '@app/common';
import {
  checkFraudSettingValue,
  DEFAULT_FRAUD_RULES,
  FRAUD_SETTINGS,
  FraudRules,
  fraudSettingDef,
  FraudSettingRow,
  FraudSettingTimeline,
} from './fraud-settings';
import { effectiveTime, fieldError } from './lead-rule-settings';

/** Qisqa kesh: boshqa nusxada o‘zgartirilgan qiymat shuncha vaqtda ko‘rinadi (shu nusxada — darhol). */
export const FRAUD_RULES_CACHE_MS = 30_000;
/** Soat farqi va so‘rov yo‘li: «hozir» deb yuborilgan vaqt bir necha soniya orqada bo‘lishi mumkin. */
const PAST_TOLERANCE_MS = 60_000;
const HISTORY_LIMIT = 20;
const LOCK_KEY = 'lead.fraud_setting';

const ROW_SELECT = `SELECT key, value, effective_from AS "effectiveFrom", changed_by::text AS "changedBy",
       comment, created_at AS "createdAt"
  FROM lead.fraud_setting
 WHERE cancelled_at IS NULL`;

interface DbRow {
  key: FraudSettingKey;
  value: number;
  effectiveFrom: Date;
  changedBy: string | null;
  comment: string | null;
  createdAt: Date;
}

/**
 * BE-65 (TZ 7-bo‘lim, 6.10 ADM-4; EQ-17 [taklif]): firibgarlik qoidalari raqamlari sozlamasi. Superadmin kuchga kirish
 * vaqti va izoh bilan o‘zgartiradi (audit — gateway). Detektorlar (`FraudService`), lid qabuli (bir IP, qora ro‘yxat)
 * va sotuvchi sifati (`sellerQuality`) qiymatni tekshiruv paytida kuchga kirgan qatordan oladi: ochiq hodisalar va
 * qo‘llangan choralar o‘zgarmaydi, yangi qiymat keyingi tekshiruvdan qo‘llanadi (TC2).
 */
@Injectable()
export class FraudSettingsService {
  private readonly logger = new Logger(FraudSettingsService.name);
  private cached: { timeline: FraudSettingTimeline; loadedAt: number } | null =
    null;
  private loading: Promise<FraudSettingTimeline> | null = null;

  constructor(
    private readonly db: DataSource,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  /** `at` paytida amaldagi qoidalar. */
  async rulesAt(at: Date = new Date()): Promise<FraudRules> {
    return (await this.timeline()).at(at);
  }

  /** Hamma qator (rejalashtirilganlar bilan) — qisqa keshdan. */
  async timeline(): Promise<FraudSettingTimeline> {
    if (this.cached && Date.now() - this.cached.loadedAt < FRAUD_RULES_CACHE_MS)
      return this.cached.timeline;
    this.loading ??= this.load()
      .then((timeline) => {
        this.cached = { timeline, loadedAt: Date.now() };
        return timeline;
      })
      .catch((error: unknown) => {
        // baza bir lahza javob bermasa — oxirgi o‘qilgan qiymatlar bilan davom etadi
        if (this.cached) {
          this.logger.warn(
            `Firibgarlik qoidalari o‘qilmadi, oldingisi ishlatiladi: ${(error as Error)?.message}`,
          );
          return this.cached.timeline;
        }
        throw error;
      })
      .finally(() => (this.loading = null));
    return this.loading;
  }

  /** Shu nusxadagi keshni tashlash (o‘zgarishdan keyin; testlar). */
  invalidate(): void {
    this.cached = null;
  }

  async list(now = new Date()): Promise<FraudSettingStateDto[]> {
    const timeline = await this.load();
    const name = this.names
      ? await this.names.resolve(timeline.rows.map((r) => r.changedBy))
      : null;
    const view = (row: FraudSettingRow): FraudSettingValueDto => ({
      ...plainView(row),
      changedByName: row.changedBy && name ? name(row.changedBy) : null,
    });
    return FRAUD_SETTINGS.map((def) => {
      const own = timeline.rowsOf(def.key);
      const past = own
        .filter((r) => r.effectiveFrom.getTime() <= now.getTime())
        .reverse();
      return {
        key: def.key,
        group: def.group,
        unit: def.unit,
        min: def.min,
        max: def.max,
        defaultValue: def.defaultValue,
        value: timeline.valueAt(def.key, now),
        current: past[0] ? view(past[0]) : null,
        scheduled: own
          .filter((r) => r.effectiveFrom.getTime() > now.getTime())
          .map(view),
        history: past.slice(1, 1 + HISTORY_LIMIT).map(view),
      };
    });
  }

  /** Yangi qiymat (kuchga kirish vaqti bilan). Tekshiruv: kalit chegarasi, vaqt o‘tmishda emas, izoh. */
  async set(input: FraudSettingSetInput): Promise<FraudSettingSetResultDto> {
    const def = fraudSettingDef(input?.key);
    const value = checkFraudSettingValue(def, input?.value);
    const now = new Date();
    const requested = effectiveTime(input?.effectiveFrom, now);
    if (requested.getTime() < now.getTime() - PAST_TOLERANCE_MS)
      throw fieldError(
        'effectiveFrom',
        'o‘tmishda bo‘lmaydi — o‘tgan tekshiruv va choralar o‘zgarmaydi',
      );
    // bir necha soniya orqada kelgan «hozir» — hozirdan
    const at = new Date(Math.max(requested.getTime(), now.getTime()));
    const actorId = actorOf(input?.actorId);
    const comment = commentOf(input?.comment);

    const result = await this.db.transaction(async (m) => {
      const timeline = await this.locked(m);
      const before = timeline.valueAt(def.key, at);
      const inserted = (await m.query(
        `INSERT INTO lead.fraud_setting (key, value, effective_from, changed_by, comment)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (key, effective_from) WHERE cancelled_at IS NULL DO NOTHING
         RETURNING id`,
        [def.key, value, at, actorId, comment],
      )) as unknown[];
      if (!inserted.length)
        throw new ConflictException(
          'Shu vaqtga bu sozlama allaqachon kiritilgan',
        );
      return {
        key: def.key,
        before,
        after: value,
        effectiveFrom: at.toISOString(),
        laterScheduled: timeline
          .rowsOf(def.key)
          .filter((r) => r.effectiveFrom.getTime() > at.getTime())
          .map(plainView),
      };
    });
    this.invalidate();
    return result;
  }

  /** Hali kuchga kirmagan qiymatni bekor qilish: qator qoladi (`cancelled_*`), qoidalarda ishlatilmaydi. */
  async cancel(
    input: FraudSettingCancelInput,
  ): Promise<FraudSettingCancelResultDto> {
    const def = fraudSettingDef(input?.key);
    const now = new Date();
    const at = effectiveTime(input?.effectiveFrom, now);
    const actorId = actorOf(input?.actorId);
    const comment = commentOf(input?.comment);
    const result = await this.db.transaction(async (m) => {
      const timeline = await this.locked(m);
      const row = timeline
        .rowsOf(def.key)
        .find((r) => r.effectiveFrom.getTime() === at.getTime());
      if (!row || row.effectiveFrom.getTime() <= now.getTime())
        throw new NotFoundException(
          'Rejalashtirilgan qiymat topilmadi yoki allaqachon kuchga kirgan',
        );
      await m.query(
        `UPDATE lead.fraud_setting
            SET cancelled_at = now(), cancelled_by = $3, cancel_comment = $4
          WHERE key = $1 AND effective_from = $2 AND cancelled_at IS NULL`,
        [def.key, at, actorId, comment],
      );
      return {
        key: def.key,
        ...plainView(row),
        restoredValue: timeline.without(def.key, at).valueAt(def.key, at),
      };
    });
    this.invalidate();
    return result;
  }

  private async load(manager?: EntityManager): Promise<FraudSettingTimeline> {
    const rows = (await (manager ?? this.db).query(ROW_SELECT)) as DbRow[];
    return new FraudSettingTimeline(rows.map(rowOf));
  }

  private async locked(m: EntityManager): Promise<FraudSettingTimeline> {
    await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [LOCK_KEY]);
    return this.load(m);
  }
}

/**
 * Sozlama servisi ulanmagan (alohida testlar) — kod sukuti. Baza vaqtincha javob bermasa ham (birinchi o‘qishda) — kod
 * sukuti: lid qabuli va tekshiruv sozlama jadvali tufayli to‘xtamasin.
 */
export async function fraudRulesAt(
  service: FraudSettingsService | undefined,
  at: Date,
): Promise<FraudRules> {
  if (!service) return { ...DEFAULT_FRAUD_RULES };
  try {
    return await service.rulesAt(at);
  } catch {
    return { ...DEFAULT_FRAUD_RULES };
  }
}

function rowOf(row: DbRow): FraudSettingRow {
  return {
    key: row.key,
    value: Number(row.value),
    effectiveFrom: new Date(row.effectiveFrom),
    changedBy: row.changedBy ?? null,
    comment: row.comment ?? null,
    createdAt: new Date(row.createdAt),
  };
}

function plainView(row: FraudSettingRow): FraudSettingValueDto {
  return {
    value: row.value,
    effectiveFrom: row.effectiveFrom.toISOString(),
    changedBy: row.changedBy ? `user:${row.changedBy}` : null,
    changedByName: null,
    comment: row.comment,
    createdAt: row.createdAt.toISOString(),
  };
}

function actorOf(raw: unknown): string {
  const actorId = String(raw ?? '');
  if (!/^[1-9]\d{0,18}$/.test(actorId))
    throw fieldError('actorId', 'kim o‘zgartirgani noma’lum');
  return actorId;
}

function commentOf(raw: unknown): string {
  const comment = String(raw ?? '').trim();
  if (comment.length < 3 || comment.length > 500)
    throw fieldError('comment', 'izoh majburiy (3–500 belgi)');
  return comment;
}
