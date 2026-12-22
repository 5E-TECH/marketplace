import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { DataSource, EntityManager } from 'typeorm';
import {
  PHONE_NUMBER_ALERT_EVENT,
  PHONE_NUMBER_AUDIT,
  PhoneNumberAlertEvent,
  PhoneNumberAlertKind,
  recordOutboxEvent,
  RmqClient,
  runAsLeader,
  sendRpc,
} from '@app/common';
import { tashkentDate } from './call-report.service';
import { callStats } from './call-stats';
import {
  PHONE_NUMBER_PROVISIONER,
  PhoneNumberProvisioner,
  ReplacedNumber,
} from './phone-number-provisioner';
import {
  isDuplicateNumber,
  PhoneNumberSetting,
  PhoneNumberService,
  PhoneNumberStatsRow,
  USABLE_NUMBER,
} from './phone-number.service';

export const PHONE_NUMBER_CHECK_JOB = 'lead-phone-number-check';
const NUMBER = /^\+998\d{9}$/;
const ERROR_MAX = 300;

export interface PhoneNumberCheckResult {
  checked: number;
  spam: number;
  replaced: number;
  failed: number;
}

/**
 * Raqamlarning kunlik tekshiruvi (BE-93; TZ TEL-15): javob foizi sozlamadagi chegaradan past raqam «spam» deb
 * belgilanadi va yangi qo‘ng‘iroqlarda ishlatilmaydi; provayder ulangan bo‘lsa (EQ-02) yangi raqamga almashtiriladi.
 * - almashtirish ulanmagan: belgi va adminga xabar (`SPAM`);
 * - almashtirildi: eski raqam `REPLACED`, yangisi to‘plamda, xabar (`REPLACED`);
 * - provayder xatosi: raqam o‘zgarmaydi (spam belgisi bilan qoladi), ogohlantirish (`REPLACE_FAILED`), keyingi kun
 *   qayta uriniladi — admin qo‘lda belgilagan spam raqam ham.
 * Jurnal va xabar (outbox) amal bilan bitta tranzaksiyada; umumiy audit — identity.
 */
@Injectable()
export class PhoneNumberCheckService {
  private readonly logger = new Logger(PhoneNumberCheckService.name);

  constructor(
    private readonly db: DataSource,
    private readonly numbers: PhoneNumberService,
    @Inject(PHONE_NUMBER_PROVISIONER)
    private readonly provisioner: PhoneNumberProvisioner,
    @Optional()
    @Inject(RmqClient.IDENTITY)
    private readonly identity?: ClientProxy,
  ) {}

  /** Bir nusxada (BE-03) va Toshkent kunida bir marta; boshqa nusxa bajargan bo‘lsa — null. */
  async runDaily(now = new Date()): Promise<PhoneNumberCheckResult | null> {
    const run = await runAsLeader(this.db, PHONE_NUMBER_CHECK_JOB, async () => {
      const day = tashkentDate(now);
      const [done] = (await this.db.query(
        `SELECT 1 FROM lead.phone_number_check_run WHERE run_on = $1`,
        [day],
      )) as unknown[];
      if (done) return null;
      const result = await this.check(now);
      await this.db.query(
        `INSERT INTO lead.phone_number_check_run (run_on, result) VALUES ($1, $2::jsonb)`,
        [day, JSON.stringify(result)],
      );
      return result;
    });
    return run.ran ? run.result : null;
  }

  private async check(now: Date): Promise<PhoneNumberCheckResult> {
    const setting = await this.numbers.setting();
    const rows = await this.numbers.rows(now, { where: USABLE_NUMBER });
    const result = { checked: rows.length, spam: 0, replaced: 0, failed: 0 };
    for (const row of rows)
      if (await this.judge(row, setting, now)) result.spam++;
    if (!this.provisioner.isConfigured()) return result;
    const pending = await this.numbers.rows(now, {
      where: `n.status = 'ACTIVE' AND n.spam_at IS NOT NULL`,
    });
    for (const row of pending)
      if (await this.replace(row, now)) result.replaced++;
      else result.failed++;
    return result;
  }

  /** Tekshiruv natijasini yozadi; chegaradan past bo‘lsa — spam (true). */
  private async judge(
    row: PhoneNumberStatsRow,
    setting: PhoneNumberSetting,
    now: Date,
  ): Promise<boolean> {
    const { reached, answered, answerRate } = callStats(row);
    await this.db.query(
      `UPDATE lead.phone_number SET checked_at = $2, checked_reached = $3, checked_answered = $4 WHERE id = $1`,
      [row.id, now, reached, answered],
    );
    if (
      reached < setting.minCalls ||
      answered * 100 >= setting.minAnswerPercent * reached
    )
      return false;
    const reason = `Javob foizi ${answerRate}% (chegara ${setting.minAnswerPercent}%), oxirgi ${setting.windowDays} kunda ${reached} qo‘ng‘iroq`;
    const meta = {
      number: row.number,
      answerRate,
      reached,
      answered,
      minAnswerPercent: setting.minAnswerPercent,
      windowDays: setting.windowDays,
      minCalls: setting.minCalls,
    };
    const marked = await this.db.transaction(async (m) => {
      // admin shu orada holatni o‘zgartirgan bo‘lsa — uning qarori ustun
      const [, count] = (await m.query(
        `UPDATE lead.phone_number n SET spam_at = $2, spam_source = 'AUTO', spam_reason = $3, updated_at = now()
          WHERE n.id = $1 AND ${USABLE_NUMBER}`,
        [row.id, now, reason],
      )) as [unknown, number];
      if (!count) return false;
      await this.log(m, row.id, PHONE_NUMBER_AUDIT.SPAM, meta);
      // almashtirish ulangan bo‘lsa xabarni uning natijasi yuboradi (bitta raqam — bitta xabar)
      if (!this.provisioner.isConfigured())
        await this.alert(m, now, {
          kind: PhoneNumberAlertKind.SPAM,
          phoneNumberId: row.id,
          number: row.number,
          newNumber: null,
          reason,
          error: null,
        });
      return true;
    });
    if (marked) await this.audit(PHONE_NUMBER_AUDIT.SPAM, row.id, meta);
    return marked;
  }

  /** Provayderdan yangi raqam (tranzaksiyadan tashqarida), so‘ng ikkala qator bitta tranzaksiyada. */
  private async replace(row: PhoneNumberStatsRow, now: Date): Promise<boolean> {
    try {
      const next = await this.provisioner.replace({
        // spam belgisi olinib qayta qo‘yilsa — yangi so‘rov, qayta urinishda — o‘sha
        requestId: `phone-number:${row.id}:${row.spamAt!.getTime()}`,
        number: row.number,
        provider: row.provider,
      });
      if (!NUMBER.test(String(next?.number ?? '')))
        throw new Error('provayder yaroqsiz raqam qaytardi');
      await this.saveReplacement(row, next, now);
      return true;
    } catch (error) {
      await this.replaceFailed(
        row,
        isDuplicateNumber(error)
          ? 'provayder to‘plamda bor raqamni qaytardi'
          : String((error as Error)?.message ?? error).slice(0, ERROR_MAX),
        now,
      );
      return false;
    }
  }

  private async saveReplacement(
    row: PhoneNumberStatsRow,
    next: ReplacedNumber,
    now: Date,
  ): Promise<void> {
    const provider = next.provider ?? row.provider;
    const meta = {
      number: row.number,
      newNumber: next.number,
      provider,
      reason: row.spamReason,
    };
    await this.db.transaction(async (m) => {
      const [created] = (await m.query(
        `INSERT INTO lead.phone_number (number, provider) VALUES ($1, $2) RETURNING id::text AS id`,
        [next.number, provider],
      )) as Array<{ id: string }>;
      // provayder eski raqamni allaqachon qaytarib oldi: admin shu orada nima qilgan bo‘lsa ham u endi ishlamaydi
      await m.query(
        `UPDATE lead.phone_number SET status = 'REPLACED', replaced_by_id = $2, replace_error = NULL, updated_at = now()
          WHERE id = $1`,
        [row.id, created.id],
      );
      await this.log(m, row.id, PHONE_NUMBER_AUDIT.REPLACED, meta);
      await this.alert(m, now, {
        kind: PhoneNumberAlertKind.REPLACED,
        phoneNumberId: row.id,
        number: row.number,
        newNumber: next.number,
        reason: row.spamReason,
        error: null,
      });
    });
    await this.audit(PHONE_NUMBER_AUDIT.REPLACED, row.id, meta);
  }

  private async replaceFailed(
    row: PhoneNumberStatsRow,
    error: string,
    now: Date,
  ): Promise<void> {
    this.logger.error(`Raqam ${row.id} almashtirilmadi: ${error}`);
    const meta = { number: row.number, error, reason: row.spamReason };
    await this.db.transaction(async (m) => {
      await m.query(
        `UPDATE lead.phone_number SET replace_error = $2, updated_at = now() WHERE id = $1`,
        [row.id, error],
      );
      await this.log(m, row.id, PHONE_NUMBER_AUDIT.REPLACE_FAILED, meta);
      await this.alert(m, now, {
        kind: PhoneNumberAlertKind.REPLACE_FAILED,
        phoneNumberId: row.id,
        number: row.number,
        newNumber: null,
        reason: row.spamReason,
        error,
      });
    });
    await this.audit(PHONE_NUMBER_AUDIT.REPLACE_FAILED, row.id, meta);
  }

  // ------------------------------------------------------------------ yordamchi

  private async alert(
    m: EntityManager,
    now: Date,
    alert: Omit<PhoneNumberAlertEvent, 'eventId' | 'usable' | 'at'>,
  ): Promise<void> {
    const [{ usable }] = (await m.query(
      `SELECT count(*)::int AS usable FROM lead.phone_number n WHERE ${USABLE_NUMBER}`,
    )) as Array<{ usable: number }>;
    await recordOutboxEvent(m, 'lead', {
      aggregateType: 'phone_number',
      aggregateId: alert.phoneNumberId,
      eventType: PHONE_NUMBER_ALERT_EVENT,
      payload: { ...alert, usable, at: now.toISOString() },
    });
  }

  private async log(
    m: EntityManager,
    phoneNumberId: string,
    action: string,
    meta: Record<string, unknown>,
  ): Promise<void> {
    await m.query(
      `INSERT INTO lead.phone_number_log (phone_number_id, action, meta) VALUES ($1, $2, $3::jsonb)`,
      [phoneNumberId, action, JSON.stringify(meta)],
    );
  }

  /** Umumiy audit (ADM-6), bir marta qayta uriniladi; baribir yozilmasa — `phone_number_log` da bor, xato logda. */
  private async audit(
    action: string,
    entityId: string,
    meta: Record<string, unknown>,
  ): Promise<void> {
    if (!this.identity) return;
    for (let attempt = 1; attempt <= 2; attempt++)
      try {
        await sendRpc(
          this.identity,
          { cmd: 'identity.audit.log' },
          {
            actorId: null,
            action,
            entityType: PHONE_NUMBER_AUDIT.ENTITY,
            entityId,
            meta,
          },
        );
        return;
      } catch (error) {
        if (attempt === 2)
          this.logger.error(
            `Audit yozilmadi (${action}, raqam ${entityId}): ${(error as Error)?.message}`,
          );
      }
  }
}
