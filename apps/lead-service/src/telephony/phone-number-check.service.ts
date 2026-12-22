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
  PhoneNumberRejectedError,
  ReplacedNumber,
} from './phone-number-provisioner';
import {
  PhoneNumberSetting,
  PhoneNumberService,
  PhoneNumberStatsRow,
  USABLE_NUMBER,
} from './phone-number.service';

export const PHONE_NUMBER_CHECK_JOB = 'lead-phone-number-check';
const NUMBER = /^\+998\d{9}$/;
const ERROR_MAX = 300;
const PROVIDER_MAX = 50;
/** Osilib qolgan qo‘ng‘iroq tranzaksiyasi raqam qatorini ushlab tursa — shu raqam xato, qolganlari tekshiriladi. */
const LOCK_TIMEOUT = '5s';
/** Provayderda almashtiriladigan raqam: spam, lekin admin o‘chirib qo‘ymagan. */
const PENDING_REPLACEMENT = `n.status = 'ACTIVE' AND n.spam_at IS NOT NULL AND n.deleted_at IS NULL`;

export interface PhoneNumberCheckResult {
  checked: number;
  spam: number;
  replaced: number;
  /** Provayder almashtirmadi yoki yangi raqam saqlanmadi. */
  failed: number;
  /** Bizdagi xato (baza): raqam tekshirilmay qoldi. */
  errors: number;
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
      // tekshirilmay qolgan raqam bor — kun yopilmaydi, keyingi soat qayta (spam va so‘ralganlari takrorlanmaydi)
      if (result.errors) return result;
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
    const result: PhoneNumberCheckResult = {
      checked: rows.length,
      spam: 0,
      replaced: 0,
      failed: 0,
      errors: 0,
    };
    // bitta raqamdagi xato qolganlarini to‘xtatmaydi
    const each = async (
      list: PhoneNumberStatsRow[],
      work: (row: PhoneNumberStatsRow) => Promise<void>,
    ) => {
      for (const row of list)
        try {
          await work(row);
        } catch (error) {
          result.errors++;
          this.logger.error(
            `Raqam ${row.id} tekshirilmadi: ${errorText(error)}`,
          );
        }
    };
    await each(rows, async (row) => {
      if (await this.judge(row, setting, now)) result.spam++;
    });
    if (!this.provisioner.isConfigured()) return result;
    // avval natijasi noma’lum qolgan so‘rovlar: provayder bo‘shatgan raqamni boshqasiga berib yuborishi mumkin
    for (const requested of ['IS NOT NULL', 'IS NULL'])
      await each(
        await this.numbers.rows(now, {
          where: `${PENDING_REPLACEMENT} AND n.replace_requested_at ${requested}`,
        }),
        async (row) => {
          const replaced = await this.replace(row, now);
          if (replaced) result.replaced++;
          else if (replaced === false) result.failed++;
        },
      );
    return result;
  }

  /** Tekshiruv natijasini yozadi; chegaradan past bo‘lsa — spam (true). */
  private async judge(
    row: PhoneNumberStatsRow,
    setting: PhoneNumberSetting,
    now: Date,
  ): Promise<boolean> {
    const { reached, answered, answerRate } = callStats(row);
    const low =
      reached >= setting.minCalls &&
      answered * 100 < setting.minAnswerPercent * reached;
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
    const marked = await this.transaction(async (m) => {
      await m.query(
        `UPDATE lead.phone_number SET checked_at = $2, checked_reached = $3, checked_answered = $4 WHERE id = $1`,
        [row.id, now, reached, answered],
      );
      if (!low) return false;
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

  /**
   * Provayderdan yangi raqam (tranzaksiyadan tashqarida), so‘ng ikkala qator bitta tranzaksiyada. Oldin raqam band
   * qilinadi (`replace_requested_at`): admin shu orada belgini olgan yoki raqamni o‘chirgan bo‘lsa provayderga
   * borilmaydi, so‘rov ketgach esa natija aniq bo‘lguncha admin uni o‘zgartira olmaydi (409). false — almashtirilmadi;
   * null — so‘rov kerak emas (admin o‘zgartirgan, bugun so‘ralgan yoki boshqa nusxa yakunlagan).
   */
  private async replace(
    row: PhoneNumberStatsRow,
    now: Date,
  ): Promise<boolean | null> {
    const [[claim]] = await this.transaction(
      (m) =>
        // qayta urinishda vaqt birinchi so‘rovniki bo‘lib qoladi
        m.query(
          `UPDATE lead.phone_number n SET replace_requested_at = COALESCE(n.replace_requested_at, now())
            WHERE n.id = $1 AND ${PENDING_REPLACEMENT} AND n.replace_attempted_on IS DISTINCT FROM $2::date
            RETURNING n.spam_at AS "spamAt", n.spam_reason AS "spamReason"`,
          [row.id, tashkentDate(now)],
        ) as Promise<
          [Array<Pick<PhoneNumberStatsRow, 'spamAt' | 'spamReason'>>, number]
        >,
    );
    if (!claim) return null;
    const current = { ...row, ...claim };
    let newNumber: string | null = null;
    try {
      const next = await this.provisioner.replace({
        // spam belgisi olinib qayta qo‘yilsa — yangi so‘rov, qayta urinishda — o‘sha
        requestId: `phone-number:${row.id}:${claim.spamAt!.getTime()}`,
        number: row.number,
        provider: row.provider,
      });
      const number = `+${String(next?.number ?? '').replace(/[\s()+-]/g, '')}`;
      if (!NUMBER.test(number))
        throw new Error(
          `provayder yaroqsiz raqam qaytardi: ${String(next?.number)}`,
        );
      if (number === row.number)
        throw new PhoneNumberRejectedError('provayder o‘sha raqamni qaytardi');
      newNumber = number;
      return (await this.saveReplacement(current, { ...next, number }, now))
        ? true
        : null;
    } catch (error) {
      // `newNumber` bor — provayder raqamni bergan, saqlash o‘tmagan: yangi raqam jurnal va xabarda ko‘rinsin
      await this.replaceFailed(current, error, newNumber, now);
      return false;
    }
  }

  private async saveReplacement(
    row: PhoneNumberStatsRow,
    next: ReplacedNumber,
    now: Date,
  ): Promise<boolean> {
    const provider =
      cleanText(next.provider ?? row.provider ?? '', PROVIDER_MAX) || null;
    const meta = {
      number: row.number,
      newNumber: next.number,
      provider,
      reason: row.spamReason,
    };
    const saved = await this.transaction(async (m) => {
      if (!(await this.lockOpen(m, row.id))) return false;
      // raqam to‘plamda bo‘lishi mumkin: admin uni provayder kabinetida ko‘rib o‘zi qo‘shgan yoki u avvaldan bor
      await m.query(
        `INSERT INTO lead.phone_number (number, provider) VALUES ($1, $2)
         ON CONFLICT (number) WHERE deleted_at IS NULL AND status <> 'REPLACED' DO NOTHING`,
        [next.number, provider],
      );
      // So‘rovdan oldin o‘chiq yoki spam bo‘lgan raqamni provayder qaytadan yangi qilib berdi — navbatga toza kiradi.
      // So‘rovdan keyingi holat (admin qarori, yangi spam) va o‘zining ochiq almashtirish so‘rovi saqlanadi
      await m.query(
        `UPDATE lead.phone_number n SET status = 'ACTIVE', spam_at = NULL, spam_source = NULL, spam_reason = NULL,
                replace_error = NULL, replace_attempted_on = NULL, stats_from = now(), updated_at = now()
          WHERE n.number = $1 AND n.deleted_at IS NULL AND n.status <> 'REPLACED' AND NOT (${USABLE_NUMBER})
            AND n.replace_requested_at IS NULL
            AND n.updated_at < (SELECT replace_requested_at FROM lead.phone_number WHERE id = $2)`,
        [next.number, row.id],
      );
      await m.query(
        `UPDATE lead.phone_number SET status = 'REPLACED', replace_error = NULL, replace_requested_at = NULL,
                updated_at = now(), replaced_by_id = (
                  SELECT id FROM lead.phone_number WHERE number = $2 AND deleted_at IS NULL AND status <> 'REPLACED')
          WHERE id = $1`,
        [row.id, next.number],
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
      return true;
    });
    if (saved) await this.audit(PHONE_NUMBER_AUDIT.REPLACED, row.id, meta);
    return saved;
  }

  /**
   * `newNumber` — provayder bergan, lekin saqlanmagan raqam. Aniq rad (`PhoneNumberRejectedError`) — raqam bo‘shaydi;
   * boshqa xatoda natija noma’lum, raqam band qoladi va ertaga o‘sha so‘rov bilan aniqlanadi.
   */
  private async replaceFailed(
    row: PhoneNumberStatsRow,
    cause: unknown,
    newNumber: string | null,
    now: Date,
  ): Promise<void> {
    const error = errorText(cause);
    this.logger.error(
      `Raqam ${row.id} almashtirilmadi${newNumber ? ` (provayder bergan raqam: ${newNumber})` : ''}: ${error}`,
    );
    const meta = {
      number: row.number,
      newNumber,
      error,
      reason: row.spamReason,
    };
    const saved = await this.transaction(async (m) => {
      if (!(await this.lockOpen(m, row.id))) return false;
      await m.query(
        `UPDATE lead.phone_number SET replace_error = $2, replace_attempted_on = $3::date, updated_at = now(),
                replace_requested_at = CASE WHEN $4 THEN NULL ELSE replace_requested_at END WHERE id = $1`,
        [
          row.id,
          error,
          tashkentDate(now),
          cause instanceof PhoneNumberRejectedError,
        ],
      );
      await this.log(m, row.id, PHONE_NUMBER_AUDIT.REPLACE_FAILED, meta);
      await this.alert(m, now, {
        kind: PhoneNumberAlertKind.REPLACE_FAILED,
        phoneNumberId: row.id,
        number: row.number,
        newNumber,
        reason: row.spamReason,
        error,
      });
      return true;
    });
    if (saved)
      await this.audit(PHONE_NUMBER_AUDIT.REPLACE_FAILED, row.id, meta);
  }

  /** Almashtirish hali yakunlanmagan: yetakchi qulfi uzilib qolgan bo‘lsa, uni boshqa nusxa yakunlagan bo‘lishi mumkin. */
  private async lockOpen(m: EntityManager, id: string): Promise<boolean> {
    const rows = (await m.query(
      `SELECT 1 FROM lead.phone_number WHERE id = $1 AND status <> 'REPLACED' FOR UPDATE`,
      [id],
    )) as unknown[];
    return rows.length > 0;
  }

  // ------------------------------------------------------------------ yordamchi

  private transaction<T>(work: (m: EntityManager) => Promise<T>): Promise<T> {
    return this.db.transaction(async (m) => {
      await m.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
      return work(m);
    });
  }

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

/** Boshqaruv belgilari va yarim emoji (kesilgan surrogat) siz: Postgres `jsonb` ularni qabul qilmaydi. */
function cleanText(value: unknown, max: number): string {
  return String(value)
    .slice(0, max)
    .replace(/[\p{Cc}\p{Cs}]+/gu, ' ')
    .trim();
}

function errorText(error: unknown): string {
  return cleanText((error as Error)?.message ?? error, ERROR_MAX);
}
