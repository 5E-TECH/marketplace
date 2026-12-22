import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  activePiiTerms,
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
  MASK_REQUESTS_SQL,
  maskOrderCopies,
  ORDER_PII_DUE_SQL,
} from './order-pii-mask.sql';

export const ORDER_PII_MASK_JOB = 'checkout-pii-mask';
const DAY_MS = 86_400_000;
/** Bitta tranzaksiyadagi buyurtmalar [taklif]. */
export const PII_MASK_BATCH = 200;
/** Bir kechada ko‘pi bilan [taklif]: birinchi yoqilganda yig‘ilib qolgani bir necha kechaga bo‘linadi. */
export const PII_MASK_MAX_PER_RUN = 20_000;
const ID = /^[1-9]\d{0,18}$/;
const MAX_LEAD_IDS = 1_000;

interface DueOrder {
  id: string;
  /** Eski sayt buyurtmasida yo‘q. */
  leadId: string | null;
}

export interface OrderPiiMaskRun {
  id: string;
  now: Date;
  /** Niqoblangan buyurtmalar. */
  orders: number;
  /** Tozalangan nusxalar (hodisa, so‘rov, izoh qatorlari). */
  copies: number;
}

/**
 * BE-127 (TZ T8 «Shaxsiy ma’lumot»): saqlash muddati o‘tgan buyurtmalarda mijoz ismi, telefoni va manzilini niqoblash.
 * - Sukutda O‘CHIQ. Sozlama lead-service da; har partiyadan oldin so‘raladi. Javob yo‘q, o‘chiq yoki muddat bo‘sh —
 *   bitta ham yozuv o‘zgarmaydi.
 * - Summa, holat, sana, tovar va viloyat/tuman saqlanadi — pul yozuvlari va statistika o‘zgarmaydi.
 * - Nizoli buyurtma muddati uzayadi (`ORDER_PII_DUE_SQL`; lid tomonidagi nizo — `HELD_LEADS`).
 * - Niqoblash qaytarilmaydi; takror ishga tushish xavfsiz (`pii_masked_at`).
 */
@Injectable()
export class OrderPiiMaskService {
  private readonly logger = new Logger(OrderPiiMaskService.name);

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Optional()
    @Inject(RmqClient.IDENTITY)
    private readonly identity?: ClientProxy,
  ) {}

  /** Har kuni Toshkent 03:40 — lead-service (04:10) dan oldin: buyurtmali lid buyurtmasidan keyin niqoblanadi. */
  @Cron('40 3 * * *', {
    name: ORDER_PII_MASK_JOB,
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async daily(): Promise<void> {
    try {
      await this.runDaily();
    } catch (error) {
      this.logger.error(`Niqoblash jarayoni xato: ${(error as Error).message}`);
    }
  }

  /** Bitta nusxada (BE-03). O‘chiq yoki boshqa nusxa ishlayotgan bo‘lsa — null. */
  async runDaily(now = new Date()): Promise<OrderPiiMaskRun | null> {
    if (!(await this.terms())) return null;
    const run = await runAsLeader(this.db, ORDER_PII_MASK_JOB, () =>
      this.mask(now),
    );
    return run.ran ? run.result : null;
  }

  /** lead-service uchun: shu lidlardan qaysilarining buyurtmasi niqoblangan. */
  async maskedLeads(leadIds: unknown): Promise<string[]> {
    const ids = (Array.isArray(leadIds) ? leadIds : [])
      .map(String)
      .filter((id) => ID.test(id))
      .slice(0, MAX_LEAD_IDS);
    if (!ids.length) return [];
    const rows = (await this.db.query(
      `SELECT lead_id::text AS id FROM checkout.sales_order
        WHERE lead_id = ANY($1::bigint[]) AND pii_masked_at IS NOT NULL`,
      [ids],
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  private async mask(now: Date): Promise<OrderPiiMaskRun> {
    const run: OrderPiiMaskRun = {
      id: randomUUID(),
      now,
      orders: 0,
      copies: 0,
    };
    try {
      await this.maskOrders(run);
      await this.maskRequests(run);
    } finally {
      // xato bo‘lsa ham: shu paytgacha niqoblangani auditda ko‘rinsin
      this.audit(run);
    }
    return run;
  }

  /** ID bo‘yicha oldinga: har partiya o‘z tranzaksiyasida. */
  private async maskOrders(run: OrderPiiMaskRun): Promise<void> {
    let after = '0';
    while (run.orders < PII_MASK_MAX_PER_RUN) {
      const terms = await this.terms();
      if (!terms?.orderDays) return;
      const cutoff = cutoffOf(run.now, terms.orderDays);
      const due = (await this.db.query(
        `SELECT o.id::text AS id, o.lead_id::text AS "leadId" FROM checkout.sales_order o
          WHERE ${ORDER_PII_DUE_SQL} AND o.id > $3::bigint
          ORDER BY o.id LIMIT ${PII_MASK_BATCH}`,
        [cutoff, run.now, after],
      )) as DueOrder[];
      if (!due.length) return;
      after = due[due.length - 1].id;
      const ids = await this.withoutHeldLeads(due, cutoff, run.now);
      if (ids === null) return;
      if (ids.length)
        await this.db.transaction((m) =>
          this.maskBatch(m, run, terms, cutoff, ids),
        );
      if (due.length < PII_MASK_BATCH) return;
    }
  }

  private async maskBatch(
    m: EntityManager,
    run: OrderPiiMaskRun,
    terms: PiiRetentionTerms,
    cutoff: Date,
    ids: string[],
  ): Promise<void> {
    // FOR UPDATE — shu buyurtmaga yangi nizo yoki qaytarish so‘rovi (FK) partiya tugaguncha kutadi
    const locked = (await m.query(
      `SELECT o.id::text AS id, o.customer_phone AS phone FROM checkout.sales_order o
        WHERE ${ORDER_PII_DUE_SQL} AND o.id = ANY($3::bigint[])
        ORDER BY o.id FOR UPDATE OF o SKIP LOCKED`,
      [cutoff, run.now, ids],
    )) as Array<{ id: string; phone: string | null }>;
    if (!locked.length) return;
    // shart qulf ostida qayta tekshiriladi: qulfdan oldin ochilgan nizo ham niqoblashni to‘xtatadi
    const masked = returningRows<{ id: string }>(
      await m.query(
        `UPDATE checkout.sales_order o
            SET buyer_name = CASE WHEN o.buyer_name IS NOT NULL THEN '${PII_TEXT_MASK}' END,
                customer_phone = t.token, delivery_address = NULL, pii_masked_at = $2
           FROM unnest($3::bigint[], $4::text[]) AS t(id, token)
          WHERE o.id = t.id AND ${ORDER_PII_DUE_SQL}
          RETURNING o.id::text AS id`,
        [
          cutoff,
          run.now,
          locked.map((row) => row.id),
          locked.map((row) =>
            row.phone ? piiPhoneToken(row.phone, this.secret()) : null,
          ),
        ],
      ),
    ).map((row) => row.id);
    if (!masked.length) return;
    const copies = await maskOrderCopies(m, masked);
    await this.journal(m, run, terms, masked.length, copies);
    run.orders += masked.length;
    run.copies += copies;
  }

  /**
   * Lidi nizoli buyurtmalarsiz (shikoyat, firibgarlik, nizoli qo‘ng‘iroq — lead sxemasida). lead-service javob bermasa —
   * null: hech biri niqoblanmaydi, keyingi kechaga qoladi.
   */
  private async withoutHeldLeads(
    due: DueOrder[],
    cutoff: Date,
    now: Date,
  ): Promise<string[] | null> {
    const leadIds = due.flatMap((row) => (row.leadId ? [row.leadId] : []));
    if (!leadIds.length) return due.map((row) => row.id);
    try {
      const input: PiiHeldLeadsInput = {
        leadIds,
        cutoff: cutoff.toISOString(),
        now: now.toISOString(),
      };
      const held = await sendRpc<string[]>(
        this.lead,
        { cmd: PII_RETENTION_RPC.HELD_LEADS },
        input,
      );
      if (!Array.isArray(held)) throw new Error('kutilmagan javob');
      const heldIds = new Set(held.map(String));
      return due
        .filter((row) => !row.leadId || !heldIds.has(row.leadId))
        .map((row) => row.id);
    } catch (error) {
      this.logger.warn(
        `Buyurtmalar niqoblanmadi — nizoli lidlar ro‘yxati olinmadi: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /** `lead.confirmed` nusxalari — buyurtmasi yaratilmay qolgan lidlarniki ham. */
  private async maskRequests(run: OrderPiiMaskRun): Promise<void> {
    for (let done = 0; done < PII_MASK_MAX_PER_RUN; done += PII_MASK_BATCH) {
      const terms = await this.terms();
      if (!terms) return;
      const changed = await this.db.transaction(async (m) => {
        const count = affectedRows(
          await m.query(MASK_REQUESTS_SQL, [
            terms.leadDays ? cutoffOf(run.now, terms.leadDays) : null,
            PII_MASK_BATCH,
          ]),
        );
        if (count) await this.journal(m, run, terms, 0, count);
        return count;
      });
      run.copies += changed;
      if (changed < PII_MASK_BATCH) return;
    }
  }

  /** Amaldagi muddatlar; o‘chiq, bo‘sh yoki lead-service javob bermasa — null (niqoblanmaydi). */
  private async terms(): Promise<PiiRetentionTerms | null> {
    try {
      return activePiiTerms(
        await sendRpc(this.lead, { cmd: PII_RETENTION_RPC.GET }, {}),
      );
    } catch (error) {
      this.logger.warn(
        `Saqlash muddati sozlamasi olinmadi — niqoblanmaydi: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /** Nechta yozuv o‘zgardi — niqoblash bilan bitta tranzaksiyada (jarayon uzilsa ham son to‘g‘ri). */
  private async journal(
    m: EntityManager,
    run: OrderPiiMaskRun,
    terms: PiiRetentionTerms,
    orders: number,
    copies: number,
  ): Promise<void> {
    await m.query(
      `INSERT INTO checkout.pii_mask_run (id, lead_days, order_days, orders, copies, started_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE
         SET orders = pii_mask_run.orders + EXCLUDED.orders, copies = pii_mask_run.copies + EXCLUDED.copies,
             updated_at = now()`,
      [run.id, terms.leadDays, terms.orderDays, orders, copies, run.now],
    );
  }

  /** Umumiy audit (ADM-6): faqat sonlar. Yetkazilmasa — `pii_mask_run` da bor, xato logda. */
  private audit(run: OrderPiiMaskRun): void {
    if (!run.orders && !run.copies) return;
    this.logger.log(
      `Shaxsiy ma’lumot niqoblandi: ${run.orders} buyurtma, ${run.copies} nusxa`,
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
        meta: { service: 'checkout', orders: run.orders, copies: run.copies },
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

const cutoffOf = (now: Date, days: number) =>
  new Date(now.getTime() - days * DAY_MS);
