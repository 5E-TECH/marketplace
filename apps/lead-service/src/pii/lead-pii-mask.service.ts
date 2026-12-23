import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  affectedRows,
  PII_RETENTION_AUDIT,
  PII_RETENTION_ENTITY,
  PII_RETENTION_RPC,
  PII_TEXT_MASK,
  PiiHeldLeadsInput,
  piiPhoneToken,
  PiiRetentionTerms,
  returningRows,
  RmqClient,
  runAsLeader,
  sendRpc,
} from '@app/common';
import {
  COMPLAINT_CONTACT_SQL,
  FRAUD_COPIES_SQL,
  LEAD_PII_HELD_SQL,
  LeadPiiKind,
  leadPiiDueSql,
  maskLeadCopies,
} from './lead-pii-mask.sql';
import { PiiRetentionSettingService } from './pii-retention-setting.service';

export const LEAD_PII_MASK_JOB = 'lead-pii-mask';
const DAY_MS = 86_400_000;
/** Bitta tranzaksiyadagi lidlar [taklif]. */
export const PII_MASK_BATCH = 200;
/** Bir kechada ko‘pi bilan [taklif]: birinchi yoqilganda yig‘ilib qolgani bir necha kechaga bo‘linadi. */
export const PII_MASK_MAX_PER_RUN = 20_000;

export interface LeadPiiMaskRun {
  id: string;
  now: Date;
  /** Niqoblangan lidlar. */
  leads: number;
  /** Tozalangan nusxalar (tarix, hodisa, jurnal, izoh qatorlari). */
  copies: number;
}

/**
 * BE-127 (TZ T8 «Shaxsiy ma’lumot»): saqlash muddati o‘tgan lidlarda mijoz ismi, telefoni va manzilini niqoblash.
 * - Sukutda O‘CHIQ: sozlama yoqilib, muddat berilmaguncha (EQ-35) bitta ham yozuv o‘zgarmaydi. Sozlama har partiyadan
 *   oldin qayta o‘qiladi — o‘chirilsa, jarayon keyingi partiyadan oldin to‘xtaydi.
 * - Lid qatori, holati, summalari, sanalari va viloyat/tumani saqlanadi — statistika o‘zgarmaydi.
 * - Buyurtmali lid faqat checkout buyurtmani niqoblagandan keyin (nizo, holat va muddat qoidasi o‘sha yerda — bitta
 *   joyda); checkout javob bermasa — bu lidlar keyingi kechaga qoladi.
 * - Niqoblash qaytarilmaydi; takror ishga tushish xavfsiz (`pii_masked_at`).
 */
@Injectable()
export class LeadPiiMaskService {
  private readonly logger = new Logger(LeadPiiMaskService.name);

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly settings: PiiRetentionSettingService,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Optional()
    @Inject(RmqClient.IDENTITY)
    private readonly identity?: ClientProxy,
  ) {}

  /** Kunlik jarayon — bitta nusxada (BE-03). O‘chiq yoki boshqa nusxa ishlayotgan bo‘lsa — null. */
  async runDaily(now = new Date()): Promise<LeadPiiMaskRun | null> {
    if (!(await this.settings.terms())) return null;
    const run = await runAsLeader(this.db, LEAD_PII_MASK_JOB, () =>
      this.mask(now),
    );
    return run.ran ? run.result : null;
  }

  /** checkout uchun: shu lidlardan qaysilari nizoli — ularning buyurtmasi ham niqoblanmaydi. */
  async heldLeads(input: PiiHeldLeadsInput): Promise<string[]> {
    const cutoff = new Date(input?.cutoff);
    const now = new Date(input?.now);
    if (
      !Array.isArray(input?.leadIds) ||
      Number.isNaN(cutoff.getTime()) ||
      Number.isNaN(now.getTime())
    )
      throw new BadRequestException('leadIds, cutoff va now kerak');
    const rows = (await this.db.query(
      `SELECT l.id::text AS id FROM lead.lead l WHERE l.id = ANY($3::bigint[]) AND ${LEAD_PII_HELD_SQL}`,
      [cutoff, now, input.leadIds],
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  private async mask(now: Date): Promise<LeadPiiMaskRun> {
    const run: LeadPiiMaskRun = { id: randomUUID(), now, leads: 0, copies: 0 };
    try {
      await this.pass(run, 'closed');
      await this.pass(run, 'ordered');
      await this.maskSharedRecords(run);
    } finally {
      // xato bo‘lsa ham: shu paytgacha niqoblangani auditda ko‘rinsin
      this.audit(run);
    }
    return run;
  }

  /** ID bo‘yicha oldinga: har partiya o‘z tranzaksiyasida. */
  private async pass(run: LeadPiiMaskRun, kind: LeadPiiKind): Promise<void> {
    let after = '0';
    while (run.leads < PII_MASK_MAX_PER_RUN) {
      const terms = await this.settings.terms();
      const days = kind === 'closed' ? terms?.leadDays : terms?.orderDays;
      if (!terms || !days) return;
      const cutoff = new Date(run.now.getTime() - days * DAY_MS);
      const due = (
        (await this.db.query(
          `SELECT l.id::text AS id FROM lead.lead l
            WHERE ${leadPiiDueSql(kind)} AND l.id > $3::bigint
            ORDER BY l.id LIMIT ${PII_MASK_BATCH}`,
          [cutoff, run.now, after],
        )) as Array<{ id: string }>
      ).map((row) => row.id);
      if (!due.length) return;
      after = due[due.length - 1];
      const ids = kind === 'ordered' ? await this.withMaskedOrder(due) : due;
      if (ids === null) return;
      if (ids.length)
        await this.db.transaction((m) =>
          this.maskBatch(m, run, terms, kind, cutoff, ids),
        );
      if (due.length < PII_MASK_BATCH) return;
    }
  }

  private async maskBatch(
    m: EntityManager,
    run: LeadPiiMaskRun,
    terms: PiiRetentionTerms,
    kind: LeadPiiKind,
    cutoff: Date,
    ids: string[],
  ): Promise<void> {
    const locked = (await m.query(
      `SELECT l.id::text AS id, l.phone_e164 AS phone FROM lead.lead l
        WHERE ${leadPiiDueSql(kind)} AND l.id = ANY($3::bigint[])
        ORDER BY l.id FOR UPDATE OF l SKIP LOCKED`,
      [cutoff, run.now, ids],
    )) as Array<{ id: string; phone: string }>;
    if (!locked.length) return;
    // shart qulf ostida qayta tekshiriladi: oradagi shikoyat, nizo yoki qayta ochish niqoblashni to‘xtatadi
    const masked = returningRows<{ id: string }>(
      await m.query(
        `UPDATE lead.lead l
            SET name = '${PII_TEXT_MASK}', phone_e164 = t.token, address_line = NULL, pii_masked_at = $2
           FROM unnest($3::bigint[], $4::text[]) AS t(id, token)
          WHERE l.id = t.id AND ${leadPiiDueSql(kind)}
          RETURNING l.id::text AS id`,
        [
          cutoff,
          run.now,
          locked.map((row) => row.id),
          locked.map((row) => piiPhoneToken(row.phone, this.secret())),
        ],
      ),
    ).map((row) => row.id);
    if (!masked.length) return;
    const copies = await maskLeadCopies(m, masked);
    await this.journal(m, run, terms, masked.length, copies);
    run.leads += masked.length;
    run.copies += copies;
  }

  /**
   * Bir nechta lidga tegishli yozuvlar: raqam bo‘yicha (qora ro‘yxat chorasi va undan chiqarish) va firibgarlik dalili —
   * shu raqamning yoki dalildagi lidlarning hammasi niqoblangach. Ochiq lidi bor raqam yozuvi tegilmaydi.
   */
  private async maskSharedRecords(run: LeadPiiMaskRun): Promise<void> {
    const terms = await this.settings.terms();
    if (!terms) return;
    const days = [terms.leadDays, terms.orderDays].filter((d) => d !== null);
    const cutoff = new Date(run.now.getTime() - Math.min(...days) * DAY_MS);
    await this.db.transaction(async (m) => {
      const phones = (
        (await m.query(
          `SELECT p.phone FROM (
             SELECT target_id AS phone FROM lead.fraud_action WHERE target_type = 'PHONE' AND target_id LIKE '+%'
             UNION SELECT phone_e164 FROM lead.blacklist_release WHERE phone_e164 LIKE '+%') p
            WHERE NOT EXISTS (SELECT 1 FROM lead.lead l WHERE l.phone_e164 = p.phone)`,
        )) as Array<{ phone: string }>
      ).map((row) => row.phone);
      const tokens = phones.map((phone) => piiPhoneToken(phone, this.secret()));
      let copies = 0;
      if (phones.length)
        for (const [table, column] of [
          ['fraud_action', 'target_id'],
          ['blacklist_release', 'phone_e164'],
        ])
          copies += affectedRows(
            await m.query(
              `UPDATE lead.${table} r SET ${column} = t.token
                 FROM unnest($1::text[], $2::text[]) AS t(phone, token)
                WHERE r.${column} = t.phone
                  AND EXISTS (SELECT 1 FROM lead.lead l WHERE l.phone_e164 = t.token)`,
              [phones, tokens],
            ),
          );
      for (const sql of [...FRAUD_COPIES_SQL, COMPLAINT_CONTACT_SQL])
        copies += affectedRows(await m.query(sql, [cutoff]));
      if (!copies) return;
      await this.journal(m, run, terms, 0, copies);
      run.copies += copies;
    });
  }

  /** Buyurtmasi niqoblangan lidlar; checkout javob bermasa — null (keyingi kechaga qoladi). */
  private async withMaskedOrder(leadIds: string[]): Promise<string[] | null> {
    try {
      const masked = await sendRpc<string[]>(
        this.checkout,
        { cmd: PII_RETENTION_RPC.MASKED_LEADS },
        { leadIds },
      );
      const allowed = new Set(Array.isArray(masked) ? masked.map(String) : []);
      return leadIds.filter((id) => allowed.has(id));
    } catch (error) {
      this.logger.warn(
        `Buyurtmali lidlar niqoblanmadi — checkout javob bermadi: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /** Nechta yozuv o‘zgardi — niqoblash bilan bitta tranzaksiyada (jarayon uzilsa ham son to‘g‘ri). */
  private async journal(
    m: EntityManager,
    run: LeadPiiMaskRun,
    terms: PiiRetentionTerms,
    leads: number,
    copies: number,
  ): Promise<void> {
    await m.query(
      `INSERT INTO lead.pii_mask_run (id, lead_days, order_days, leads, copies, started_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE
         SET leads = pii_mask_run.leads + EXCLUDED.leads, copies = pii_mask_run.copies + EXCLUDED.copies,
             updated_at = now()`,
      [run.id, terms.leadDays, terms.orderDays, leads, copies, run.now],
    );
  }

  /** Umumiy audit (ADM-6): faqat sonlar. Yetkazilmasa — `pii_mask_run` da bor, xato logda. */
  private audit(run: LeadPiiMaskRun): void {
    if (!run.leads && !run.copies) return;
    this.logger.log(
      `Shaxsiy ma’lumot niqoblandi: ${run.leads} lid, ${run.copies} nusxa`,
    );
    if (!this.identity) return;
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: null,
        action: PII_RETENTION_AUDIT.RUN,
        entityType: PII_RETENTION_ENTITY,
        entityId: run.id,
        meta: { service: 'lead', leads: run.leads, copies: run.copies },
      },
    ).catch((error: Error) =>
      this.logger.error(
        `Niqoblash auditga yuborilmadi (${run.id}): ${error?.message}`,
      ),
    );
  }

  private secret(): string {
    return this.config.getOrThrow<string>('INTEGRATION_CREDENTIAL_SECRET');
  }
}
