import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  CALL_REVIEW_WEEKLY_QUOTA,
  CallEndReason,
  CallReviewCriterionDto,
  CallReviewDto,
  CallReviewErrorCode,
  CallReviewListQueryDto,
  CallReviewPageDto,
  CallReviewQuotaDto,
  CallReviewQuotaQueryDto,
  CallReviewQuotaRowDto,
  CallReviewQuotaShortfallEvent,
  CallReviewScoreDto,
  CallReviewTemplateDto,
  CreateCallReviewDto,
  isLeadBigintId,
  LEAD_EVENTS,
  OutboxEvent,
  Role,
  SetCallReviewTemplateDto,
} from '@app/common';
import {
  addDays,
  normalizeCriteria,
  scoreReview,
  tashkentDayStart,
  tashkentWeekStart,
  weekOfDay,
} from './call-review-score';

const DEFAULT_LIMIT = 20;

/** Baho kim nomidan so‘raladi (gateway tokenidan). */
export interface CallReviewActor {
  userId: string;
  role: Role | string;
}

interface TemplateRow {
  id: string;
  version: number;
  criteria: CallReviewCriterionDto[];
  totalWeight: number;
  createdBy: string | null;
  createdAt: Date;
}

interface ReviewRow {
  id: string;
  callId: string;
  leadId: string;
  operatorId: string;
  reviewerId: string;
  templateId: string;
  templateVersion: number;
  scores: CallReviewScoreDto[];
  total: string;
  comment: string | null;
  weekStart: string;
  createdAt: Date;
  callAt: Date | null;
}

const REVIEW_SELECT = `
  SELECT r.id::text AS id, r.call_id::text AS "callId", r.lead_id::text AS "leadId",
         r.operator_id::text AS "operatorId", r.reviewer_id::text AS "reviewerId",
         r.template_id::text AS "templateId", t.version AS "templateVersion", r.scores, r.total::text AS total,
         r.comment, to_char(r.week_start, 'YYYY-MM-DD') AS "weekStart", r.created_at AS "createdAt",
         c.requested_at AS "callAt"
    FROM lead.call_review r
    JOIN lead.call_review_template t ON t.id = r.template_id
    LEFT JOIN lead.call c ON c.id = r.call_id`;

function validId(value: unknown, field: string): string {
  const id = String(value ?? '');
  if (!isLeadBigintId(id)) throw new NotFoundException(`${field} topilmadi`);
  return id;
}

/**
 * BE-89 (TZ TEL-12): qo‘ng‘iroq sifatini baholash.
 * - Varaqa shabloni — admin kiritadi va o‘zgartiradi; har o‘zgarish yangi versiya (eskisi o‘zgarmaydi), baho yozilgan
 *   versiyaga bog‘lanadi.
 * - Baho — suhbat bo‘lgan va yozuvi bor qo‘ng‘iroqqa bitta; o‘z qo‘ng‘irog‘i baholanmaydi.
 * - Operator faqat o‘z baholarini ko‘radi (boshqasi — 403).
 * - Kvota — Toshkent haftasi (dushanba–yakshanba) bo‘yicha har operatorga kamida 5 baho; hafta tugagach bajarilmagan
 *   bo‘lsa bir marta ogohlantirish (outbox → notification, BE-03 yetakchi qulfi bilan — `CallReviewScheduler`).
 */
@Injectable()
export class CallReviewService {
  constructor(private readonly db: DataSource) {}

  // ------------------------------------------------------------ shablon

  async template(): Promise<CallReviewTemplateDto> {
    const current = await this.currentTemplate(this.db.manager);
    if (!current)
      throw new NotFoundException({
        message: 'Baholash varaqasi hali kiritilmagan — admin kiritadi',
        errorCode: CallReviewErrorCode.TEMPLATE_MISSING,
      });
    return toTemplate(current, true);
  }

  async templateVersions(): Promise<CallReviewTemplateDto[]> {
    const rows = (await this.db.query(
      `SELECT id::text AS id, version, criteria, total_weight AS "totalWeight",
              created_by::text AS "createdBy", created_at AS "createdAt"
         FROM lead.call_review_template ORDER BY version DESC`,
    )) as TemplateRow[];
    return rows.map((row, i) => toTemplate(row, i === 0));
  }

  /** Yangi versiya: oldingisi o‘zgarmaydi (eski baholar o‘z varaqasi bilan qoladi). */
  async setTemplate(
    dto: SetCallReviewTemplateDto,
    actorId: string,
  ): Promise<CallReviewTemplateDto> {
    const criteria = normalizeCriteria(dto?.criteria);
    const totalWeight = criteria.reduce((sum, c) => sum + c.weight, 0);
    const createdBy = isLeadBigintId(String(actorId ?? ''))
      ? String(actorId)
      : null;
    return this.db.transaction(async (m) => {
      // ikki admin bir vaqtda saqlasa — versiyalar ketma-ket
      await m.query(
        `SELECT pg_advisory_xact_lock(hashtext('lead.call_review_template'))`,
      );
      const [row] = (await m.query(
        `INSERT INTO lead.call_review_template (version, criteria, total_weight, created_by)
         SELECT COALESCE(max(version), 0) + 1, $1::jsonb, $2, $3 FROM lead.call_review_template
         RETURNING id::text AS id, version, criteria, total_weight AS "totalWeight",
                   created_by::text AS "createdBy", created_at AS "createdAt"`,
        [JSON.stringify(criteria), totalWeight, createdBy],
      )) as TemplateRow[];
      return toTemplate(row, true);
    });
  }

  // ------------------------------------------------------------ baho

  async create(
    input: { callId: string; actorId: string; dto: CreateCallReviewDto },
    now: Date = new Date(),
  ): Promise<CallReviewDto> {
    const callId = validId(input?.callId, 'Qo‘ng‘iroq');
    const reviewerId = String(input?.actorId ?? '');
    if (!isLeadBigintId(reviewerId))
      throw new ForbiddenException('Baholovchi aniqlanmadi');
    const dto = input?.dto ?? ({} as CreateCallReviewDto);
    if (!isLeadBigintId(String(dto.templateId ?? '')))
      throw new BadRequestException('templateId — varaqa id si majburiy');
    const comment = dto.comment?.trim() || null;
    let id: string;
    try {
      id = await this.db.transaction(async (m) => {
        const [call] = (await m.query(
          `SELECT id::text AS id, lead_id::text AS "leadId", operator_id::text AS "operatorId",
                  end_reason AS "endReason", recording_ref AS "recordingRef",
                  recording_expired_at AS "recordingExpiredAt"
             FROM lead.call WHERE id = $1`,
          [callId],
        )) as Array<{
          id: string;
          leadId: string;
          operatorId: string;
          endReason: string | null;
          recordingRef: string | null;
          recordingExpiredAt: Date | null;
        }>;
        if (!call) throw new NotFoundException('Qo‘ng‘iroq topilmadi');
        if (call.operatorId === reviewerId)
          throw new ForbiddenException(
            'O‘z qo‘ng‘irog‘ingizni baholay olmaysiz',
          );
        if (
          call.endReason !== CallEndReason.ANSWERED ||
          !call.recordingRef ||
          call.recordingExpiredAt
        )
          throw new ConflictException({
            message:
              'Faqat suhbat bo‘lgan va yozuvi saqlangan qo‘ng‘iroq baholanadi',
            errorCode: CallReviewErrorCode.NOT_REVIEWABLE,
          });
        const template = await this.currentTemplate(m);
        if (!template)
          throw new ConflictException({
            message: 'Baholash varaqasi hali kiritilmagan — admin kiritadi',
            errorCode: CallReviewErrorCode.TEMPLATE_MISSING,
          });
        if (dto.templateId !== template.id)
          throw new ConflictException({
            message:
              'Varaqa o‘zgargan — yangi varaqani ochib, qaytadan baholang',
            errorCode: CallReviewErrorCode.TEMPLATE_CHANGED,
          });
        const scored = scoreReview(template.criteria, dto.scores);
        const [row] = (await m.query(
          `INSERT INTO lead.call_review
             (call_id, lead_id, operator_id, reviewer_id, template_id, scores, total, comment, week_start, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
           RETURNING id::text AS id`,
          [
            call.id,
            call.leadId,
            call.operatorId,
            reviewerId,
            template.id,
            JSON.stringify(scored.scores),
            scored.total,
            comment,
            tashkentWeekStart(now),
            now,
          ],
        )) as Array<{ id: string }>;
        return row.id;
      });
    } catch (error) {
      const e = error as { code?: string; driverError?: { code?: string } };
      if ((e?.driverError?.code ?? e?.code) === '23505')
        throw new ConflictException({
          message: 'Bu qo‘ng‘iroq allaqachon baholangan',
          errorCode: CallReviewErrorCode.EXISTS,
        });
      throw error;
    }
    return toReview(await this.row(id));
  }

  /** Bitta baho. Operator faqat o‘zinikini ko‘radi — boshqasi 403 (TC3). */
  async get(input: {
    id: string;
    actor: CallReviewActor;
  }): Promise<CallReviewDto> {
    const actor = input?.actor;
    if (!actor?.userId || !actor.role)
      throw new ForbiddenException('Ruxsat yo‘q');
    const operator = actor.role === Role.OPERATOR_LEAD;
    const id = isLeadBigintId(String(input?.id ?? ''))
      ? String(input.id)
      : null;
    const [row] = id
      ? ((await this.db.query(`${REVIEW_SELECT} WHERE r.id = $1`, [
          id,
        ])) as ReviewRow[])
      : [];
    // operatorga yo‘q va boshqaniki bir xil (403) — boshqa baholar borligi bilinmasin
    if (operator && row?.operatorId !== actor.userId)
      throw new ForbiddenException('Faqat o‘z baholaringizni ko‘ra olasiz');
    if (!row) throw new NotFoundException('Baho topilmadi');
    return toReview(row);
  }

  /**
   * Ro‘yxat (yangisi birinchi). `ownerId` berilsa (operator yo‘li) — faqat shu operator baholari; filtrdagi
   * `operatorId` e’tiborga olinmaydi.
   */
  async list(input: {
    query: CallReviewListQueryDto;
    ownerId?: string;
  }): Promise<CallReviewPageDto> {
    const q = input?.query ?? {};
    const page = Math.max(1, Math.trunc(Number(q.page)) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Math.trunc(Number(q.limit)) || DEFAULT_LIMIT),
    );
    const where: string[] = [];
    const params: unknown[] = [];
    const operatorId =
      input?.ownerId !== undefined ? String(input.ownerId) : q.operatorId;
    if (input?.ownerId !== undefined && !isLeadBigintId(operatorId ?? ''))
      throw new ForbiddenException('Operator aniqlanmadi');
    if (operatorId) {
      params.push(validId(operatorId, 'Operator'));
      where.push(`r.operator_id = $${params.length}`);
    }
    if (q.week) {
      params.push(weekOfDay(q.week));
      where.push(`r.week_start = $${params.length}::date`);
    }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [{ total }] = (await this.db.query(
      `SELECT count(*)::int AS total FROM lead.call_review r ${filter}`,
      params,
    )) as Array<{ total: number }>;
    const rows = (await this.db.query(
      `${REVIEW_SELECT} ${filter}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      params,
    )) as ReviewRow[];
    return {
      items: rows.map(toReview),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  // ------------------------------------------------------------ kvota

  /**
   * Haftalik kvota (TEL-12): shu haftada suhbat bo‘lgan qo‘ng‘irog‘i yoki bahosi bor har operator [taklif] — baholar soni,
   * bajarildimi, o‘rtacha ball. Hafta tugagan va < 5 — `warning`. Avval bajarilmaganlar, keyin operator raqami.
   */
  async quota(
    query: CallReviewQuotaQueryDto = {},
    now: Date = new Date(),
  ): Promise<CallReviewQuotaDto> {
    const weekStart = query?.week
      ? weekOfDay(query.week)
      : tashkentWeekStart(now);
    const operatorId = query?.operatorId
      ? validId(query.operatorId, 'Operator')
      : null;
    return this.quotaOf(this.db.manager, weekStart, operatorId, now);
  }

  /**
   * Hafta yakuni (yetakchi nusxada, `CallReviewScheduler`): o‘tgan hafta uchun bir marta — belgi va (bajarilmagan
   * operator bo‘lsa) ogohlantirish hodisasi bitta tranzaksiyada. Qayta ishga tushsa hech narsa yozmaydi.
   */
  async runWeekly(now: Date = new Date()): Promise<{
    weekStart: string;
    recorded: boolean;
    shortfall: number;
  }> {
    const weekStart = addDays(tashkentWeekStart(now), -7);
    const [done] = (await this.db.query(
      `SELECT 1 FROM lead.call_review_quota_run WHERE week_start = $1`,
      [weekStart],
    )) as unknown[];
    if (done) return { weekStart, recorded: false, shortfall: 0 };
    return this.db.transaction(async (m) => {
      const quota = await this.quotaOf(m, weekStart, null, now);
      // Hafta boshida varaqa bo‘lmagan (funksiya yoqilishidan oldingi yoki admin varaqani hafta o‘rtasida kiritgan)
      // hafta — belgi yoziladi, ogohlantirish yo‘q: baholab bo‘lmagan haftaga soxta «0/5» chiqmasin [taklif]
      const [active] = (await m.query(
        `SELECT 1 FROM lead.call_review_template WHERE created_at <= $1 LIMIT 1`,
        [tashkentDayStart(weekStart)],
      )) as unknown[];
      const short = active ? quota.operators.filter((o) => !o.done) : [];
      const inserted = (await m.query(
        `INSERT INTO lead.call_review_quota_run (week_start, required, operators, shortfall)
         VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (week_start) DO NOTHING RETURNING week_start`,
        [
          weekStart,
          quota.required,
          quota.operatorsTotal,
          JSON.stringify(
            short.map((o) => ({
              operatorId: o.operatorId,
              reviews: o.reviews,
            })),
          ),
        ],
      )) as unknown[];
      if (!inserted.length)
        return { weekStart, recorded: false, shortfall: short.length };
      if (short.length) {
        const payload: CallReviewQuotaShortfallEvent = {
          eventId: `call-review-quota:${weekStart}`,
          weekStart,
          weekEnd: quota.weekEnd,
          required: quota.required,
          operators: short.map((o) => ({
            operatorId: o.operatorId,
            reviews: o.reviews,
          })),
          at: now.toISOString(),
        };
        const repo = m.getRepository(OutboxEvent);
        await repo.save(
          repo.create({
            aggregateType: 'call_review_quota',
            aggregateId: weekStart,
            eventType: LEAD_EVENTS.CALL_REVIEW_QUOTA_SHORTFALL,
            payload: payload as unknown as Record<string, unknown>,
          }),
        );
      }
      return { weekStart, recorded: true, shortfall: short.length };
    });
  }

  private async quotaOf(
    m: EntityManager,
    weekStart: string,
    operatorId: string | null,
    now: Date,
  ): Promise<CallReviewQuotaDto> {
    const weekEnd = addDays(weekStart, 6);
    const from = tashkentDayStart(weekStart);
    const to = tashkentDayStart(addDays(weekStart, 7));
    const rows = (await m.query(
      `WITH calls AS (
         SELECT operator_id, count(*)::int AS answered FROM lead.call
          WHERE end_reason = $4 AND requested_at >= $1 AND requested_at < $2
            AND ($5::bigint IS NULL OR operator_id = $5::bigint)
          GROUP BY operator_id
       ), reviews AS (
         SELECT operator_id, count(*)::int AS reviews, round(avg(total), 2)::float8 AS average
           FROM lead.call_review
          WHERE week_start = $3::date AND ($5::bigint IS NULL OR operator_id = $5::bigint)
          GROUP BY operator_id
       )
       SELECT COALESCE(c.operator_id, r.operator_id)::text AS "operatorId",
              COALESCE(r.reviews, 0) AS reviews, r.average, COALESCE(c.answered, 0) AS answered
         FROM calls c FULL JOIN reviews r ON r.operator_id = c.operator_id`,
      [from, to, weekStart, CallEndReason.ANSWERED, operatorId],
    )) as Array<{
      operatorId: string;
      reviews: number;
      average: number | null;
      answered: number;
    }>;
    const closed = now.getTime() >= to.getTime();
    const required = CALL_REVIEW_WEEKLY_QUOTA;
    const operators: CallReviewQuotaRowDto[] = rows
      .map((row) => {
        const done = row.reviews >= required;
        return {
          operatorId: row.operatorId,
          reviews: row.reviews,
          required,
          done,
          missing: Math.max(0, required - row.reviews),
          averageScore: row.average === null ? null : Number(row.average),
          answeredCalls: row.answered,
          warning: closed && !done,
        };
      })
      .sort(
        (a, b) =>
          Number(a.done) - Number(b.done) ||
          (BigInt(a.operatorId) < BigInt(b.operatorId) ? -1 : 1),
      );
    return {
      weekStart,
      weekEnd,
      required,
      closed,
      operators,
      operatorsTotal: operators.length,
      operatorsDone: operators.filter((o) => o.done).length,
    };
  }

  private async currentTemplate(m: EntityManager): Promise<TemplateRow | null> {
    const [row] = (await m.query(
      `SELECT id::text AS id, version, criteria, total_weight AS "totalWeight",
              created_by::text AS "createdBy", created_at AS "createdAt"
         FROM lead.call_review_template ORDER BY version DESC LIMIT 1`,
    )) as TemplateRow[];
    return row ?? null;
  }

  private async row(id: string): Promise<ReviewRow> {
    const [row] = (await this.db.query(`${REVIEW_SELECT} WHERE r.id = $1`, [
      id,
    ])) as ReviewRow[];
    if (!row) throw new NotFoundException('Baho topilmadi');
    return row;
  }
}

function toTemplate(row: TemplateRow, current: boolean): CallReviewTemplateDto {
  return {
    id: row.id,
    version: row.version,
    criteria: row.criteria,
    totalWeight: row.totalWeight,
    current,
    createdBy: row.createdBy,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function toReview(row: ReviewRow): CallReviewDto {
  return {
    id: row.id,
    callId: row.callId,
    leadId: row.leadId,
    operatorId: row.operatorId,
    reviewerId: row.reviewerId,
    templateId: row.templateId,
    templateVersion: row.templateVersion,
    scores: row.scores,
    total: Number(row.total),
    comment: row.comment,
    weekStart: row.weekStart,
    createdAt: new Date(row.createdAt).toISOString(),
    callAt: row.callAt ? new Date(row.callAt).toISOString() : null,
  };
}
