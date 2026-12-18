import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  LeadRuleSettingCancelInput,
  LeadRuleSettingCancelResultDto,
  LeadRuleSettingKey,
  LeadRuleSettingSetInput,
  LeadRuleSettingSetResultDto,
  LeadRuleSettingStateDto,
  LeadRuleSettingValueDto,
  UserNamesClient,
} from '@app/common';
import {
  checkSettingValue,
  DEFAULT_RULE_TIMELINE,
  DEFAULT_LEAD_RULES,
  effectiveTime,
  fieldError,
  hhmm,
  LEAD_RULE_SETTINGS,
  LeadRuleRow,
  LeadRules,
  LeadRuleTimeline,
  settingDef,
} from './lead-rule-settings';

/** Qisqa kesh: boshqa nusxada o‘zgartirilgan qiymat shuncha vaqtda ko‘rinadi (shu nusxada — darhol). */
export const LEAD_RULES_CACHE_MS = 30_000;
/** Soat farqi va so‘rov yo‘li: «hozir» deb yuborilgan vaqt bir necha soniya orqada bo‘lishi mumkin. */
const PAST_TOLERANCE_MS = 60_000;
const HISTORY_LIMIT = 20;
/** Hamma kalit bitta qulf ostida: oyna boshi va oxiri (3-qoida) birga tekshiriladi. */
const LOCK_KEY = 'lead.lead_rule_setting';

const ROW_SELECT = `SELECT key, value, effective_from AS "effectiveFrom", changed_by::text AS "changedBy",
       comment, created_at AS "createdAt"
  FROM lead.lead_rule_setting
 WHERE cancelled_at IS NULL`;

interface DbRow {
  key: LeadRuleSettingKey;
  value: number;
  effectiveFrom: Date;
  changedBy: string | null;
  comment: string | null;
  createdAt: Date;
}

/**
 * BE-48 (TZ 5-bo‘lim «Raqamlar admin panelda o‘zgartiriladi», 1–8-qoidalar; ADM-2): lid qoidalari va qo‘ng‘iroq vaqti
 * sozlamalari. Navbat, qabul va telefoniya qoidalarni shu yerdan — hodisa paytida kuchga kirgan qiymat bilan — oladi.
 * Yangi qiymat faqat kuchga kirgandan keyingi bron, urinish va arizaga qo‘llanadi: saqlangan `booked_until`,
 * `next_attempt_at`, `expires_at` qayta hisoblanmaydi (mavjud bronlar o‘zgarmaydi, TC1, TC4).
 */
@Injectable()
export class LeadRuleSettingsService {
  private readonly logger = new Logger(LeadRuleSettingsService.name);
  private cached: { timeline: LeadRuleTimeline; loadedAt: number } | null =
    null;
  private loading: Promise<LeadRuleTimeline> | null = null;

  constructor(
    private readonly db: DataSource,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  /** `at` paytida amaldagi qoidalar. */
  async rulesAt(at: Date = new Date()): Promise<LeadRules> {
    return (await this.timeline()).at(at);
  }

  /** Hamma qator (rejalashtirilganlar bilan) — qisqa keshdan. */
  async timeline(): Promise<LeadRuleTimeline> {
    if (this.cached && Date.now() - this.cached.loadedAt < LEAD_RULES_CACHE_MS)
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
            `Lid qoidalari o‘qilmadi, oldingisi ishlatiladi: ${(error as Error)?.message}`,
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

  async list(now = new Date()): Promise<LeadRuleSettingStateDto[]> {
    const timeline = await this.load();
    const name = this.names
      ? await this.names.resolve(timeline.rows.map((r) => r.changedBy))
      : null;
    const view = (row: LeadRuleRow): LeadRuleSettingValueDto => ({
      value: row.value,
      effectiveFrom: row.effectiveFrom.toISOString(),
      changedBy: row.changedBy ? `user:${row.changedBy}` : null,
      changedByName: row.changedBy && name ? name(row.changedBy) : null,
      comment: row.comment,
      createdAt: row.createdAt.toISOString(),
    });
    return LEAD_RULE_SETTINGS.map((def) => {
      const own = timeline.rowsOf(def.key);
      const past = own
        .filter((r) => r.effectiveFrom.getTime() <= now.getTime())
        .reverse();
      return {
        key: def.key,
        rule: def.rule,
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

  /**
   * Yangi qiymat (kuchga kirish vaqti bilan). Tekshiruv: kalit chegarasi (TC5), vaqt o‘tmishda emas, izoh, 3-qoida
   * oynasi (boshi oxiridan oldin — shu vaqtdan va keyingi rejalashtirilganlarda ham).
   */
  async set(
    input: LeadRuleSettingSetInput,
  ): Promise<LeadRuleSettingSetResultDto> {
    const def = settingDef(input?.key);
    const value = checkSettingValue(def, input?.value);
    const now = new Date();
    const requested = effectiveTime(input?.effectiveFrom, now);
    if (requested.getTime() < now.getTime() - PAST_TOLERANCE_MS)
      throw fieldError(
        'effectiveFrom',
        'o‘tmishda bo‘lmaydi — o‘tgan bron va urinishlar o‘zgarmaydi',
      );
    // bir necha soniya orqada kelgan «hozir» — hozirdan
    const at = new Date(Math.max(requested.getTime(), now.getTime()));
    const actorId = actorOf(input?.actorId);
    const comment = commentOf(input?.comment);

    const result = await this.db.transaction(async (m) => {
      const timeline = await this.locked(m);
      const before = timeline.valueAt(def.key, at);
      const next = timeline.with({
        key: def.key,
        value,
        effectiveFrom: at,
        changedBy: actorId,
        comment,
        createdAt: now,
      });
      assertWindow(next, at, def.key);
      const inserted = (await m.query(
        `INSERT INTO lead.lead_rule_setting (key, value, effective_from, changed_by, comment)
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
    input: LeadRuleSettingCancelInput,
  ): Promise<LeadRuleSettingCancelResultDto> {
    const def = settingDef(input?.key);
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
      const next = timeline.without(def.key, at);
      assertWindow(next, at, def.key);
      await m.query(
        `UPDATE lead.lead_rule_setting
            SET cancelled_at = now(), cancelled_by = $3, cancel_comment = $4
          WHERE key = $1 AND effective_from = $2 AND cancelled_at IS NULL`,
        [def.key, at, actorId, comment],
      );
      return {
        key: def.key,
        ...plainView(row),
        restoredValue: next.valueAt(def.key, at),
      };
    });
    this.invalidate();
    return result;
  }

  private async load(manager?: EntityManager): Promise<LeadRuleTimeline> {
    const rows = (await (manager ?? this.db).query(ROW_SELECT)) as DbRow[];
    return new LeadRuleTimeline(rows.map(rowOf));
  }

  private async locked(m: EntityManager): Promise<LeadRuleTimeline> {
    await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [LOCK_KEY]);
    return this.load(m);
  }
}

/** Sozlama servisi ulanmagan (alohida testlar) — kod sukuti. */
export async function leadRulesAt(
  service: LeadRuleSettingsService | undefined,
  at: Date,
): Promise<LeadRules> {
  return service ? service.rulesAt(at) : { ...DEFAULT_LEAD_RULES };
}

export async function leadRuleTimeline(
  service: LeadRuleSettingsService | undefined,
): Promise<LeadRuleTimeline> {
  return service ? service.timeline() : DEFAULT_RULE_TIMELINE;
}

function rowOf(row: DbRow): LeadRuleRow {
  return {
    key: row.key,
    value: Number(row.value),
    effectiveFrom: new Date(row.effectiveFrom),
    changedBy: row.changedBy ?? null,
    comment: row.comment ?? null,
    createdAt: new Date(row.createdAt),
  };
}

function plainView(row: LeadRuleRow): LeadRuleSettingValueDto {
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

/** 3-qoida: oyna boshi oxiridan oldin — o‘zgarish vaqtidan va keyingi rejalashtirilganlarda ham. */
function assertWindow(
  timeline: LeadRuleTimeline,
  from: Date,
  key: LeadRuleSettingKey,
): void {
  const conflict = timeline.windowConflict(from);
  if (!conflict) return;
  const field =
    key === LeadRuleSettingKey.CALL_WINDOW_START ||
    key === LeadRuleSettingKey.CALL_WINDOW_END
      ? key
      : LeadRuleSettingKey.CALL_WINDOW_END;
  throw fieldError(
    field,
    `qo‘ng‘iroq oynasi boshi oxiridan oldin bo‘lishi kerak: ${hhmm(conflict.start)}–${hhmm(conflict.end)} ` +
      `(${conflict.at.toISOString()} dan)`,
  );
}
