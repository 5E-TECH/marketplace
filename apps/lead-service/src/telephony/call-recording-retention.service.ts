import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  CallErrorCode,
  CallRecordingCopyStatus,
  CallRecordingDisputeReason,
  CallRecordingRetentionDto,
  CallRecordingSource,
  ElchiStatusConflictEvent,
  encryptRecording,
  LeadOrderStatus,
  OrderDisputeOpenedEvent,
  OrderStatusChangedEvent,
  parseRecordingKey,
  processOnce,
  RECORDING_DISPUTE_KEEP_YEARS,
  RECORDING_RETENTION_MAX_DAYS,
  RECORDING_RETENTION_MIN_DAYS,
  RECORDING_STORE,
  RecordingKey,
  RecordingObjectStore,
  RecordingRetentionSettingDto,
  RmqClient,
  runAsLeader,
  sendRpc,
  sha256Hex,
} from '@app/common';
import {
  enqueueCopies,
  RECORDING_LIVE,
  RETENTION_COLUMNS,
  retentionView,
  RetentionRow,
} from './call-recording-retention.sql';
import { RecordingGoneError, TelephonyProvider } from './telephony.provider';

const ID = /^[1-9]\d{0,18}$/;
const BATCH = 100;
/** Nusxa urinishlari: 1, 2, 4 … daqiqa, ko‘pi bilan 6 soat; shundan keyin FAILED [taklif]. */
const MAX_COPY_ATTEMPTS = 20;
const MAX_BACKOFF_MINUTES = 360;
export const RETENTION_JOB = 'lead-call-recording-retention';
export const COPY_JOB = 'lead-call-recording-copy';
const DISPUTE_CONSUMER = 'lead.call-recording-dispute';
const CONFLICT_CONSUMER = 'lead.call-recording-elchi-conflict';
/** Shu holatlar qaytarish so‘rovi (BE-44) — qo‘ng‘iroq yozuvi nizoli. */
const DISPUTE_ORDER_STATUSES: ReadonlySet<LeadOrderStatus> = new Set([
  LeadOrderStatus.RETURN_REQUESTED,
]);

export interface RetentionRunResult {
  disputed: number;
  copied: number;
  expired: number;
}

/**
 * Qo‘ng‘iroq yozuvini saqlash (BE-52; TZ TEL-6, T4 `call_recording`, T6 «Yozuv»):
 * - oddiy yozuv `recording_retention_days` (sukut 90) saqlanadi, keyin havolasi o‘chiriladi va auditga yoziladi;
 * - nizo (qaytarish so‘rovi, admin belgilagan buyurtma nizosi, Elchi ziddiyati, firibgarlik, admin qo‘lda) — lidning
 *   hamma qo‘ng‘irog‘i 1 yil saqlanadi va yozuvning o‘z nusxasi provayderdan yuklanib, AES-256-GCM bilan shifrlangan
 *   holda yopiq MinIO ga qo‘yiladi (tinglash avval shundan);
 * - jarayonlar bitta nusxada (`runAsLeader`, BE-03).
 * Provayder (EQ-02) hali tanlanmagan: yuklash umumiy `GET {TELEPHONY_API_URL}/recordings/{ref}` shakli bilan.
 */
@Injectable()
export class CallRecordingRetentionService {
  private readonly logger = new Logger(CallRecordingRetentionService.name);
  private readonly key: RecordingKey | null;

  constructor(
    private readonly db: DataSource,
    private readonly provider: TelephonyProvider,
    config: ConfigService,
    @Inject(RECORDING_STORE) private readonly store: RecordingObjectStore,
    @Optional()
    @Inject(RmqClient.IDENTITY)
    private readonly identity?: ClientProxy,
  ) {
    this.key = parseRecordingKey(
      config.get<string>('CALL_RECORDING_ENCRYPTION_KEY'),
    );
  }

  // ------------------------------------------------------------------ sozlama

  async setting(): Promise<RecordingRetentionSettingDto> {
    const [row] = (await this.db.query(
      `SELECT retention_days AS "retentionDays", updated_by::text AS "updatedBy", updated_at AS "updatedAt"
         FROM lead.call_recording_setting WHERE id = 1`,
    )) as Array<{
      retentionDays: number;
      updatedBy: string | null;
      updatedAt: Date;
    }>;
    return {
      retentionDays: Number(row.retentionDays),
      disputeKeepDays: 365 * RECORDING_DISPUTE_KEEP_YEARS,
      updatedBy: row.updatedBy,
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  /** Superadmin (gateway): faqat yangi yozuvlarga qo‘llanadi (TC3). Javobda avvalgi qiymat — audit uchun. */
  async setSetting(
    retentionDays: number,
    actorId: string,
  ): Promise<{
    before: RecordingRetentionSettingDto;
    after: RecordingRetentionSettingDto;
  }> {
    const days = Number(retentionDays);
    if (
      !Number.isInteger(days) ||
      days < RECORDING_RETENTION_MIN_DAYS ||
      days > RECORDING_RETENTION_MAX_DAYS
    )
      throw new BadRequestException({
        message: [
          `retentionDays ${RECORDING_RETENTION_MIN_DAYS}–${RECORDING_RETENTION_MAX_DAYS} oralig‘ida butun son`,
        ],
      });
    const actor = this.id(actorId);
    const before = await this.db.transaction(async (m) => {
      const [old] = (await m.query(
        `SELECT retention_days AS days FROM lead.call_recording_setting WHERE id = 1 FOR UPDATE`,
      )) as Array<{ days: number }>;
      await m.query(
        `UPDATE lead.call_recording_setting SET retention_days = $1, updated_by = $2, updated_at = now() WHERE id = 1`,
        [days, actor],
      );
      await this.log(m, null, 'retention.set', actor, {
        before: Number(old.days),
        after: days,
      });
      return Number(old.days);
    });
    const after = await this.setting();
    return { before: { ...after, retentionDays: before }, after };
  }

  // ------------------------------------------------------------------ nizo

  /** Admin qo‘lda (gateway: ADMIN, SUPERADMIN). */
  async setDispute(
    callId: string,
    note: string,
    actorId: string,
    now = new Date(),
  ): Promise<CallRecordingRetentionDto> {
    const id = this.id(callId);
    const actor = this.id(actorId);
    const text = String(note ?? '').trim();
    if (text.length < 3 || text.length > 300)
      throw new BadRequestException({ message: ['note 3–300 belgi'] });
    await this.db.transaction(async (m) => {
      const marked = await this.markCalls(
        m,
        [id],
        CallRecordingDisputeReason.ADMIN,
        now,
        { note: text, actorId: actor },
      );
      if (!marked.found) throw new NotFoundException('Qo‘ng‘iroq topilmadi');
    });
    return this.retention(id);
  }

  /** Nizo belgisini olish: muddat yana oddiy; o‘z nusxasi muddat tugaganda kunlik jarayonda o‘chadi. */
  async clearDispute(
    callId: string,
    actorId: string,
  ): Promise<CallRecordingRetentionDto> {
    const id = this.id(callId);
    const actor = this.id(actorId);
    await this.db.transaction(async (m) => {
      const [row] = (await m.query(
        `SELECT dispute_reason AS reason, dispute_until AS until FROM lead.call WHERE id = $1 FOR UPDATE`,
        [id],
      )) as Array<{ reason: string | null; until: Date | null }>;
      if (!row) throw new NotFoundException('Qo‘ng‘iroq topilmadi');
      if (!row.reason)
        throw new ConflictException({
          message: 'Qo‘ng‘iroq nizoli emas',
          errorCode: CallErrorCode.CALL_DISPUTE_MISSING,
        });
      await m.query(
        `UPDATE lead.call SET dispute_reason = NULL, dispute_note = NULL, dispute_by = NULL, dispute_at = NULL,
                dispute_until = NULL, dispute_cleared_at = now(), updated_at = now() WHERE id = $1`,
        [id],
      );
      // hali yuklanmagan nusxa endi kerak emas
      await m.query(
        `DELETE FROM lead.call_recording WHERE call_id = $1 AND status = 'PENDING'`,
        [id],
      );
      await this.log(m, id, 'dispute.clear', actor, {
        reason: row.reason,
        until: row.until,
      });
    });
    return this.retention(id);
  }

  /** BE-44: `order.status.changed` — qaytarish so‘rovi. `LeadOrderService` tranzaksiyasi ichida (bir marta). */
  async onOrderStatus(
    manager: EntityManager,
    event: Pick<OrderStatusChangedEvent, 'status' | 'occurredAt' | 'orderId'>,
    leadId: string,
  ): Promise<void> {
    if (!DISPUTE_ORDER_STATUSES.has(event.status)) return;
    const at = new Date(event.occurredAt);
    await this.markLead(
      manager,
      leadId,
      CallRecordingDisputeReason.RETURN_REQUESTED,
      Number.isNaN(at.getTime()) ? new Date() : at,
      { orderId: String(event.orderId) },
    );
  }

  /** checkout: admin buyurtmani «nizoli» deb belgiladi — shu buyurtma lidining qo‘ng‘iroqlari. */
  async onOrderDisputeOpened(event: OrderDisputeOpenedEvent): Promise<void> {
    if (!event?.eventId) return;
    await processOnce(
      this.db,
      {
        table: 'lead.processed_event',
        consumer: DISPUTE_CONSUMER,
        eventId: event.eventId,
      },
      async (m) => {
        const leadId = await this.leadOfOrder(m, event.orderId, event.leadId);
        if (!leadId) return;
        const at = new Date(event.openedAt);
        await this.markLead(
          m,
          leadId,
          CallRecordingDisputeReason.ORDER_DISPUTE,
          Number.isNaN(at.getTime()) ? new Date() : at,
          { orderId: String(event.orderId) },
        );
      },
    );
  }

  /** BE-21: Elchi ziddiyati (`elchi.status.conflict`). */
  async onElchiConflict(event: ElchiStatusConflictEvent): Promise<void> {
    if (!event?.eventId) return;
    await processOnce(
      this.db,
      {
        table: 'lead.processed_event',
        consumer: CONFLICT_CONSUMER,
        eventId: event.eventId,
      },
      async (m) => {
        const leadId = await this.leadOfOrder(m, event.orderId, null);
        if (!leadId) return;
        const at = new Date(event.occurredAt);
        await this.markLead(
          m,
          leadId,
          CallRecordingDisputeReason.ELCHI_CONFLICT,
          Number.isNaN(at.getTime()) ? new Date() : at,
          { orderId: String(event.orderId), elchiStatus: event.elchiStatus },
        );
      },
    );
  }

  /**
   * BE-35: lidga bog‘langan firibgarlik hodisasi (har qanday holatda — ochiq yoki hal qilingan: dalil saqlanadi).
   * Bitta hodisa bir marta: belgilangan qo‘ng‘iroqlar qayta belgilanmaydi.
   */
  async markFraudDisputes(now = new Date()): Promise<number> {
    return this.db.transaction(async (m) => {
      const rows = (await m.query(
        `SELECT c.id::text AS id, min(f.detected_at) AS at, min(f.id)::text AS "incidentId"
           FROM lead.call c JOIN lead.fraud_incident f ON f.lead_id = c.lead_id
          WHERE c.dispute_at IS NULL AND c.recording_expired_at IS NULL
            -- admin nizoni olgan bo‘lsa, undan oldingi hodisa qayta belgilamaydi
            AND (c.dispute_cleared_at IS NULL OR f.detected_at > c.dispute_cleared_at)
          GROUP BY c.id ORDER BY c.id LIMIT 1000`,
      )) as Array<{ id: string; at: Date; incidentId: string }>;
      let marked = 0;
      for (const row of rows) {
        const at = new Date(row.at) > now ? now : new Date(row.at);
        marked += (
          await this.markCalls(
            m,
            [row.id],
            CallRecordingDisputeReason.FRAUD,
            at,
            {
              meta: { fraudIncidentId: row.incidentId },
            },
          )
        ).marked;
      }
      return marked;
    });
  }

  // ------------------------------------------------------------------ jarayonlar

  /** Kunlik jarayon (TEL-6): nizolarni yangilash, nusxalar, muddati o‘tganlarni o‘chirish — bitta nusxada (TC4). */
  async runDaily(now = new Date()): Promise<RetentionRunResult | null> {
    const run = await runAsLeader(this.db, RETENTION_JOB, async () => {
      const disputed = await this.markFraudDisputes(now);
      const copied = await this.copyPending(now);
      const expired = await this.expire(now);
      return { disputed, copied, expired };
    });
    return run.ran ? run.result : null;
  }

  /** Tez-tez (nizoli yozuv provayder o‘chirmasdan oldin nusxalansin). */
  async runCopies(now = new Date()): Promise<number | null> {
    const run = await runAsLeader(this.db, COPY_JOB, async () => {
      await this.markFraudDisputes(now);
      return this.copyPending(now);
    });
    return run.ran ? run.result : null;
  }

  /**
   * Navbatdagi nusxalar: provayderdan yuklash → sha256 → shifrlash → MinIO. Kalit yoki provayder sozlanmagan bo‘lsa —
   * kutadi (navbatda qoladi). Qator qulfi (`SKIP LOCKED`) bilan: ikki nusxa bir yozuvni ikki marta yuklamaydi.
   */
  async copyPending(now = new Date()): Promise<number> {
    if (!this.key) {
      this.logger.warn(
        'CALL_RECORDING_ENCRYPTION_KEY yo‘q — nizoli yozuv nusxasi olinmaydi',
      );
      return 0;
    }
    if (!this.provider.isConfigured()) return 0;
    let copied = 0;
    for (;;) {
      const done = await this.db.transaction(async (m) => {
        const [row] = (await m.query(
          `SELECT r.call_id::text AS "callId", r.attempts, c.recording_ref AS ref
             FROM lead.call_recording r JOIN lead.call c ON c.id = r.call_id
            WHERE r.status = 'PENDING' AND r.next_attempt_at <= GREATEST($1::timestamptz, now())
            ORDER BY r.next_attempt_at, r.call_id LIMIT 1
            FOR UPDATE OF r SKIP LOCKED`,
          [now],
        )) as Array<{ callId: string; attempts: number; ref: string | null }>;
        if (!row) return null;
        await this.copyOne(m, row, now);
        return row.callId;
      });
      if (!done) return copied;
      copied++;
    }
  }

  /** Muddati o‘tgan yozuvlar: havola (va o‘z nusxasi) o‘chiriladi, jurnal va audit. */
  async expire(now = new Date()): Promise<number> {
    let expired = 0;
    /** MinIO dan o‘chirilmagan — shu yurishda qayta olinmaydi, keyingi kun yana urinadi. */
    const skipped: string[] = [];
    for (;;) {
      const batch = await this.db.transaction(async (m) => {
        const rows = (await m.query(
          `SELECT c.id::text AS id, c.recording_ref AS ref, GREATEST(c.retain_until, c.dispute_until) AS until,
                  r.object_key AS "objectKey", r.status AS "copyStatus"
             FROM lead.call c LEFT JOIN lead.call_recording r ON r.call_id = c.id
            WHERE c.recording_ready_at IS NOT NULL AND c.recording_expired_at IS NULL
              AND GREATEST(c.retain_until, c.dispute_until) <= $1
              AND c.id <> ALL($2::bigint[])
            ORDER BY c.id LIMIT ${BATCH}
            FOR UPDATE OF c SKIP LOCKED`,
          [now, skipped],
        )) as Array<{
          id: string;
          ref: string | null;
          until: Date;
          objectKey: string | null;
          copyStatus: CallRecordingCopyStatus | null;
        }>;
        const done: typeof rows = [];
        for (const row of rows) {
          if (
            row.objectKey &&
            row.copyStatus === CallRecordingCopyStatus.STORED
          )
            try {
              await this.store.remove(row.objectKey);
            } catch (error) {
              skipped.push(row.id);
              this.logger.error(
                `Muddati o‘tgan yozuv nusxasi o‘chirilmadi (qo‘ng‘iroq ${row.id}): ${(error as Error)?.message}`,
              );
              continue;
            }
          done.push(row);
          await m.query(
            `UPDATE lead.call SET recording_ref = NULL, recording_expired_at = $2, updated_at = now() WHERE id = $1`,
            [row.id, now],
          );
          await m.query(
            `UPDATE lead.call_recording SET status = 'DELETED', deleted_at = $2, updated_at = now()
              WHERE call_id = $1`,
            [row.id, now],
          );
          await this.log(m, row.id, 'expire', null, {
            keepUntil: new Date(row.until).toISOString(),
            ownCopy: row.copyStatus === CallRecordingCopyStatus.STORED,
          });
        }
        return { rows: done, selected: rows.length };
      });
      expired += batch.rows.length;
      for (const row of batch.rows)
        this.forwardAudit('call.recording.expired', row.id, {
          keepUntil: new Date(row.until).toISOString(),
          ownCopy: row.copyStatus === CallRecordingCopyStatus.STORED,
        });
      if (batch.selected < BATCH) return expired;
    }
  }

  // ------------------------------------------------------------------ tinglash

  /** Gateway: avval o‘z nusxasi, bo‘lmasa provayder kaliti; muddati o‘tgan — 404. */
  async source(callId: string): Promise<CallRecordingSource> {
    const id = this.id(callId);
    const [row] = (await this.db.query(
      `SELECT c.recording_ref AS ref, c.recording_ready_at AS "readyAt",
              (${RECORDING_LIVE.replace(/\b(recording_expired_at|retain_until|dispute_until)\b/g, 'c.$1')}) AS live,
              r.status AS "copyStatus", r.object_key AS "objectKey", r.content_type AS "contentType",
              r.size_bytes AS "sizeBytes", r.sha256, r.key_version AS "keyVersion"
         FROM lead.call c LEFT JOIN lead.call_recording r ON r.call_id = c.id WHERE c.id = $1`,
      [id],
    )) as Array<{
      ref: string | null;
      readyAt: Date | null;
      live: boolean;
      copyStatus: CallRecordingCopyStatus | null;
      objectKey: string | null;
      contentType: string | null;
      sizeBytes: string | null;
      sha256: string | null;
      keyVersion: number | null;
    }>;
    if (!row) throw new NotFoundException('Qo‘ng‘iroq topilmadi');
    if (row.readyAt && !row.live)
      throw new NotFoundException({
        message: 'Yozuvning saqlash muddati tugagan',
        errorCode: CallErrorCode.RECORDING_EXPIRED,
      });
    const copy =
      row.copyStatus === CallRecordingCopyStatus.STORED
        ? {
            objectKey: row.objectKey!,
            contentType: row.contentType ?? 'audio/mpeg',
            sizeBytes: Number(row.sizeBytes),
            sha256: row.sha256!,
            keyVersion: Number(row.keyVersion),
          }
        : null;
    if (!copy && (!row.readyAt || !row.ref))
      throw new NotFoundException({
        message: 'Yozuv yo‘q yoki hali tayyor emas',
        errorCode: CallErrorCode.RECORDING_NOT_READY,
      });
    return { recordingRef: row.ref, copy };
  }

  async retention(callId: string): Promise<CallRecordingRetentionDto> {
    const [row] = (await this.db.query(
      `SELECT ${RETENTION_COLUMNS} FROM lead.call c
         LEFT JOIN lead.call_recording cr ON cr.call_id = c.id WHERE c.id = $1`,
      [this.id(callId)],
    )) as RetentionRow[];
    if (!row) throw new NotFoundException('Qo‘ng‘iroq topilmadi');
    return retentionView(row);
  }

  // ------------------------------------------------------------------ yordamchi

  private async copyOne(
    m: EntityManager,
    row: { callId: string; attempts: number; ref: string | null },
    now: Date,
  ): Promise<void> {
    const attempts = row.attempts + 1;
    const fail = async (status: CallRecordingCopyStatus, error: string) => {
      const backoff = Math.min(2 ** (attempts - 1), MAX_BACKOFF_MINUTES);
      await m.query(
        `UPDATE lead.call_recording SET status = $2, attempts = $3, last_error = $4,
                next_attempt_at = $5::timestamptz + make_interval(mins => $6::int), updated_at = now()
          WHERE call_id = $1`,
        [row.callId, status, attempts, error.slice(0, 300), now, backoff],
      );
      if (status === CallRecordingCopyStatus.FAILED) {
        await this.log(m, row.callId, 'copy.failed', null, { error, attempts });
        this.logger.error(
          `Nizoli yozuv nusxasi olinmadi (qo‘ng‘iroq ${row.callId}): ${error}`,
        );
      }
    };
    if (!row.ref)
      return fail(CallRecordingCopyStatus.FAILED, 'yozuv kaliti yo‘q');
    let fetched: { body: Buffer; contentType: string };
    try {
      fetched = await this.provider.fetchRecording(row.ref);
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      return fail(
        error instanceof RecordingGoneError || attempts >= MAX_COPY_ATTEMPTS
          ? CallRecordingCopyStatus.FAILED
          : CallRecordingCopyStatus.PENDING,
        message,
      );
    }
    const sha256 = sha256Hex(fetched.body);
    const encrypted = encryptRecording(fetched.body, this.key!, row.callId);
    const objectKey = `calls/${row.callId}/${randomUUID()}.elcr`;
    try {
      await this.store.put(objectKey, encrypted);
    } catch (error) {
      return fail(
        attempts >= MAX_COPY_ATTEMPTS
          ? CallRecordingCopyStatus.FAILED
          : CallRecordingCopyStatus.PENDING,
        `MinIO: ${(error as Error)?.message}`,
      );
    }
    await m.query(
      `UPDATE lead.call_recording SET status = 'STORED', object_key = $2, content_type = $3, size_bytes = $4,
              sha256 = $5, key_version = $6, attempts = $7, last_error = NULL, stored_at = $8, updated_at = now()
        WHERE call_id = $1`,
      [
        row.callId,
        objectKey,
        fetched.contentType,
        fetched.body.length,
        sha256,
        this.key!.version,
        attempts,
        now,
      ],
    );
    await this.log(m, row.callId, 'copy.stored', null, {
      sha256,
      sizeBytes: fetched.body.length,
      contentType: fetched.contentType,
    });
  }

  /** Lidning hamma qo‘ng‘irog‘i; BE-141: «Takror» bilan yopilgan bog‘langan ariza kartasidan qilingani ham — suhbat bitta. */
  private async markLead(
    m: EntityManager,
    leadId: string,
    reason: CallRecordingDisputeReason,
    at: Date,
    meta: Record<string, unknown>,
  ): Promise<number> {
    if (!ID.test(String(leadId))) return 0;
    const ids = (
      (await m.query(
        `SELECT id::text AS id FROM lead.call
          WHERE lead_id = $1
             OR lead_id IN (SELECT id FROM lead.lead WHERE merged_into_id = $1 AND closed_as_repeat)`,
        [leadId],
      )) as Array<{ id: string }>
    ).map((r) => r.id);
    return (
      await this.markCalls(m, ids, reason, at, { meta: { ...meta, leadId } })
    ).marked;
  }

  /**
   * Nizo belgisi: `dispute_until = at + 1 yil`; allaqachon nizoli bo‘lsa — muddat faqat uzayadi (sabab birinchisi
   * qoladi). Muddati tugab o‘chirilgan yozuv qaytmaydi.
   */
  private async markCalls(
    m: EntityManager,
    callIds: string[],
    reason: CallRecordingDisputeReason,
    at: Date,
    extra: { note?: string; actorId?: string; meta?: Record<string, unknown> },
  ): Promise<{ found: boolean; marked: number }> {
    if (!callIds.length) return { found: false, marked: 0 };
    const until = new Date(at);
    until.setUTCFullYear(until.getUTCFullYear() + RECORDING_DISPUTE_KEEP_YEARS);
    const rows = (await m.query(
      `UPDATE lead.call SET
          dispute_reason = COALESCE(dispute_reason, $2),
          dispute_note = CASE WHEN dispute_reason IS NULL THEN $3 ELSE dispute_note END,
          dispute_by = CASE WHEN dispute_reason IS NULL THEN $4::bigint ELSE dispute_by END,
          dispute_at = COALESCE(dispute_at, $5),
          dispute_until = GREATEST(dispute_until, $6::timestamptz),
          updated_at = now()
        WHERE id = ANY($1::bigint[])
          AND (dispute_until IS NULL OR dispute_until < $6::timestamptz)
        RETURNING id::text AS id`,
      [callIds, reason, extra.note ?? null, extra.actorId ?? null, at, until],
    )) as [Array<{ id: string }>, number] | Array<{ id: string }>;
    const updated = (Array.isArray(rows[0]) ? rows[0] : rows) as Array<{
      id: string;
    }>;
    const marked = updated.map((r) => r.id);
    let found = marked.length > 0;
    if (!found) {
      const [exists] = (await m.query(
        `SELECT 1 FROM lead.call WHERE id = ANY($1::bigint[]) LIMIT 1`,
        [callIds],
      )) as unknown[];
      found = Boolean(exists);
    }
    await enqueueCopies(m, marked);
    for (const id of marked)
      await this.log(m, id, 'dispute.set', extra.actorId ?? null, {
        reason,
        until: until.toISOString(),
        ...(extra.note ? { note: extra.note } : {}),
        ...extra.meta,
      });
    // admin amali gateway auditida; tizim belgilagani — identity auditiga ham
    if (!extra.actorId)
      for (const id of marked)
        this.forwardAudit('call.recording.dispute', id, {
          reason,
          until: until.toISOString(),
          ...extra.meta,
        });
    return { found, marked: marked.length };
  }

  private async leadOfOrder(
    m: EntityManager,
    orderId: unknown,
    leadId: unknown,
  ): Promise<string | null> {
    if (leadId !== null && leadId !== undefined && ID.test(String(leadId)))
      return String(leadId);
    if (!ID.test(String(orderId ?? ''))) return null;
    const [row] = (await m.query(
      `SELECT id::text AS id FROM lead.lead WHERE order_id = $1 LIMIT 1`,
      [String(orderId)],
    )) as Array<{ id: string }>;
    return row?.id ?? null;
  }

  /** Jurnal (bazada, amal bilan bitta tranzaksiyada) — yozuv bo‘yicha ishonchli iz. */
  private async log(
    m: Pick<EntityManager, 'query'>,
    callId: string | null,
    action: string,
    actorId: string | null,
    meta: Record<string, unknown>,
  ): Promise<void> {
    await m.query(
      `INSERT INTO lead.call_recording_log (call_id, action, actor_id, meta) VALUES ($1, $2, $3, $4::jsonb)`,
      [callId, action, actorId, JSON.stringify(meta)],
    );
  }

  /** Tizim amali umumiy auditga (identity, ADM-6) ham — yetkazilmasa jurnalda bor, xato logda. */
  private forwardAudit(
    action: string,
    callId: string,
    meta: Record<string, unknown>,
  ): void {
    if (!this.identity) return;
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      { actorId: null, action, entityType: 'Call', entityId: callId, meta },
    ).catch((error: Error) =>
      this.logger.error(
        `Yozuv amali auditga yuborilmadi (${action}, qo‘ng‘iroq ${callId}): ${error?.message}`,
      ),
    );
  }

  private id(value: unknown): string {
    const id = String(value ?? '');
    if (!ID.test(id)) throw new NotFoundException('Topilmadi');
    return id;
  }
}
