import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { LeadOrderStatus, runAsLeader } from '@app/common';
import {
  LeadOrderStatusService,
  SYSTEM_ACTOR,
} from './lead-order-status.service';
import {
  firstDeliveredAtSql,
  isReturnWindowOver,
  returnWindowDays,
} from './return-window';

/** Jadvalli ish nomi va yetakchi qulf kaliti (BE-03). */
export const ORDER_SETTLE_JOB = 'checkout-lead-order-settle';
/** Bir so‘rovda olinadigan nomzodlar [taklif]. */
export const ORDER_SETTLE_BATCH = 200;
/**
 * Bir ishga tushishda ko‘pi bilan [taklif]: qolgani keyingi soatda (deploydan keyingi birinchi ishga tushish eski
 * REMITTED buyurtmalarni ham shu yo‘l bilan yopadi — bir yo‘la ko‘p bo‘lsa, bir necha soatga bo‘linadi).
 */
export const ORDER_SETTLE_MAX_PER_RUN = 5_000;

export interface OrderSettleRun {
  /** «Yopildi» ga o‘tkazilgan buyurtmalar. */
  settled: number;
  /** Qulf ostida qayta tekshiruvda o‘tmagan (holat o‘zgargan — masalan, qaytarish so‘rovi) yoki xato bergan nomzodlar. */
  skipped: number;
  /** Ishlatilgan qaytarish muddati, kun (`RETURN_WINDOW_DAYS`). */
  windowDays: number;
  /** Chegara tugadi — qolgan nomzodlar keyingi ishga tushishda. */
  more: boolean;
}

/**
 * BE-69 (TZ T5, EQ-18 [taklif — B variant]): «Pul o‘tkazildi» (REMITTED) buyurtma qaytarish muddati (EQ-10,
 * `RETURN_WINDOW_DAYS`) tugagach «Yopildi» (SETTLED) bo‘ladi.
 *
 * - Shart: buyurtma REMITTED (Elchi pulni o‘tkazgan, ochiq qaytarish so‘rovi yo‘q — u RETURN_REQUESTED holatida) va
 *   birinchi yetkazilgandan `RETURN_WINDOW_DAYS × 24` soat o‘tgan. Muddat ta’rifi qaytarish so‘rovi tekshiruvi bilan bir
 *   (`return-window.ts`): muddat ichida qaytarish mumkin, tugagach — yopiladi; oraliq yo‘q.
 * - Har soatda (hh:05), bitta nusxada (`runAsLeader`). Har buyurtma o‘z tranzaksiyasida: qator qulflanadi, holat va muddat
 *   qulf ostida qayta tekshiriladi (qaytarish so‘rovi yoki boshqa nusxa bilan poyga — bitta o‘tish), o‘tish
 *   `applyTransition` bilan — holat jurnali (aktor SYSTEM, sabab) va `order.status.changed` outbox orqali.
 * - Takror ishga tushish xavfsiz: yopilgan buyurtma nomzod emas; qulf ostidagi tekshiruv ikkinchi o‘tish yaratmaydi.
 * - Deploydan keyin mavjud REMITTED buyurtmalar alohida skriptsiz shu ish bilan yopiladi (birinchi ishga tushishda,
 *   ko‘p bo‘lsa — `ORDER_SETTLE_MAX_PER_RUN` dan soatma-soat).
 * - Nomzodlar `idx_checkout_sales_order_open_lead` (BE-96, ochiq lid buyurtmalari) qisman indeksi bo‘yicha: yopilgan
 *   buyurtma undan chiqadi, indeks kichik qoladi.
 */
@Injectable()
export class LeadOrderSettleService {
  private readonly logger = new Logger(LeadOrderSettleService.name);
  /** Hozirgi vaqt (testda almashtiriladi). */
  clock: () => Date = () => new Date();

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly statuses: LeadOrderStatusService,
  ) {}

  @Cron('0 5 * * * *', { name: ORDER_SETTLE_JOB, waitForCompletion: true })
  async hourly(): Promise<void> {
    const run = await runAsLeader(this.dataSource, ORDER_SETTLE_JOB, () =>
      this.settleDue(),
    );
    if (run.ran && (run.result.settled || run.result.skipped))
      this.logger.log(
        `«Yopildi»: ${run.result.settled} ta buyurtma (muddat ${run.result.windowDays} kun)` +
          (run.result.skipped ? `, o‘tkazilmadi: ${run.result.skipped}` : '') +
          (run.result.more ? ', qolgani keyingi soatda' : ''),
      );
  }

  /** Muddati tugagan REMITTED buyurtmalarni yopadi (cron yoki test). */
  async settleDue(
    now: Date = this.clock(),
    limit = ORDER_SETTLE_MAX_PER_RUN,
  ): Promise<OrderSettleRun> {
    const days = returnWindowDays(this.config);
    let settled = 0;
    let skipped = 0;
    let afterId = '0';
    for (;;) {
      const room = limit - settled - skipped;
      if (room <= 0) return { settled, skipped, windowDays: days, more: true };
      const due = (await this.dataSource.query(
        `SELECT o.id::text AS id
           FROM checkout.sales_order o
          WHERE o.source IS NOT NULL AND o.status = 'REMITTED' AND o.id > $3::bigint
            AND ${firstDeliveredAtSql('o.id')} + make_interval(hours => 24 * $2::int) < $1
          ORDER BY o.id
          LIMIT $4`,
        [now, days, afterId, Math.min(ORDER_SETTLE_BATCH, room)],
      )) as Array<{ id: string }>;
      for (const { id } of due) {
        afterId = id;
        if (await this.settleOne(id, days, now)) settled++;
        else skipped++;
      }
      if (due.length < Math.min(ORDER_SETTLE_BATCH, room))
        return { settled, skipped, windowDays: days, more: false };
    }
  }

  /**
   * Bitta buyurtma: qulf ostida holat (REMITTED) va muddat qayta tekshiriladi, keyin «Yopildi». Kutilmagan xato
   * boshqa buyurtmalarni to‘xtatmaydi — logga yoziladi, keyingi soatda qayta urinadi.
   */
  private async settleOne(
    orderId: string,
    days: number,
    now: Date,
  ): Promise<boolean> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const [order] = (await manager.query(
          `SELECT o.status, ${firstDeliveredAtSql('o.id')} AS "deliveredAt"
             FROM checkout.sales_order o
            WHERE o.id = $1 AND o.source IS NOT NULL
            FOR UPDATE OF o`,
          [orderId],
        )) as Array<{ status: LeadOrderStatus; deliveredAt: Date | null }>;
        if (
          order?.status !== LeadOrderStatus.REMITTED ||
          !order.deliveredAt ||
          !isReturnWindowOver(new Date(order.deliveredAt), days, now)
        )
          return false;
        await this.statuses.applyTransition(manager, {
          orderId,
          to: LeadOrderStatus.SETTLED,
          actor: SYSTEM_ACTOR,
          reason: `Qaytarish muddati (${days} kun) tugadi — avtomatik yopildi`,
        });
        return true;
      });
    } catch (error) {
      this.logger.error(
        `Buyurtma ${orderId} «Yopildi» ga o‘tmadi: ${(error as Error).message}`,
      );
      return false;
    }
  }
}
