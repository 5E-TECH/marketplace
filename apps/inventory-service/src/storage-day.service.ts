import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import {
  recordOutboxEvent,
  runAsLeader,
  STALE_LOT_DAYS,
  STORAGE_DAILY_EVENT,
  StorageDailyEvent,
  StorageDailyEventLot,
  storageReference,
  StockMovementType,
} from '@app/common';
import { StaleLotsService } from './stale-lots.service';
import { TODAY_SQL } from './stock-lots';

const LEADER = 'inventory-storage-day';
/** O‘tkazib yuborilgan kunlar shuncha kun orqaga to‘ldiriladi [taklif]; undan eskisi uchun haq olinmaydi. */
export const STORAGE_BACKFILL_DAYS = 31;

export interface StorageDayRun {
  /** Shu ishda to‘liq sanalgan kunlar (`YYYY-MM-DD`). */
  days: string[];
  /** Hodisa yozilgan (optovik, kun) juftliklari soni. */
  events: number;
}

/**
 * BE-118 (TZ 6.6 OMB-9): pullik saqlash uchun kunlik son. Har Toshkent kuni sotilmayotgan partiyalar (`StaleLotsService` —
 * BE-98 ta’rifi, o‘sha hisob) optovik bo‘yicha bitta `inventory.storage.daily` hodisasiga yoziladi; narx va summa — finance
 * da. Narx kiritilmagan bo‘lsa ham sanaladi, moliya unda hech narsa yozmaydi.
 *
 * Bir kun bir marta: `storage_day_count` (kun + optovik — PRIMARY KEY) va outbox hodisasi bitta tranzaksiyada. Ish har
 * soatda uyg‘onadi, kun sanalgan bo‘lsa chiqib ketadi; hamma optovik yozilgandagina kun `storage_day` da yopiladi — yarim
 * yiqilgan kun keyingi soatda qolganlari bilan tugatiladi.
 *
 * O‘tkazib yuborilgan kun (servis o‘chiq turgan) keyin to‘ldiriladi: 90 kun o‘sha kunga nisbatan sanaladi, dona esa —
 * hozir ham turgan va o‘sha kundan beri kirim bo‘lmagani. Ya’ni aniq turgan dona olinadi, ortiqcha hisoblanmaydi [taklif].
 */
@Injectable()
export class StorageDayService {
  private readonly logger = new Logger(StorageDayService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly staleLots: StaleLotsService,
  ) {}

  @Cron('0 20 * * * *', {
    name: LEADER,
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async hourly(): Promise<void> {
    const run = await this.run();
    if (run?.events)
      this.logger.log(
        `Saqlash kunlari sanaldi: ${run.days.join(', ')} — ${run.events} hodisa`,
      );
  }

  /** Bugun va o‘tkazib yuborilgan kunlar; boshqa nusxa ishlayotgan bo‘lsa — null. */
  async run(): Promise<StorageDayRun | null> {
    const lead = await runAsLeader(this.dataSource, LEADER, () =>
      this.countMissing(),
    );
    return lead.ran ? lead.result : null;
  }

  private async countMissing(): Promise<StorageDayRun> {
    // bugundan orqaga: avval aniq (bugungi) son, keyin to‘ldirish. Birinchi ishga tushishda — faqat bugun
    const missing = (await this.dataSource.query(
      `SELECT to_char(${TODAY_SQL} - n, 'YYYY-MM-DD') AS day, n > 0 AS backfill
         FROM generate_series(0, LEAST($1::int, ${TODAY_SQL} - COALESCE(
                (SELECT MIN(day) FROM inventory.storage_day), ${TODAY_SQL}))) AS n
        WHERE NOT EXISTS (SELECT 1 FROM inventory.storage_day d WHERE d.day = ${TODAY_SQL} - n)
        ORDER BY n`,
      [STORAGE_BACKFILL_DAYS],
    )) as Array<{ day: string; backfill: boolean }>;
    const run: StorageDayRun = { days: [], events: 0 };
    for (const { day, backfill } of missing) {
      const { events, complete } = await this.countDay(day, backfill);
      run.events += events;
      if (complete) run.days.push(day);
    }
    return run;
  }

  private async countDay(
    day: string,
    backfill: boolean,
  ): Promise<{ events: number; complete: boolean }> {
    const manager = this.dataSource.manager;
    const stale = await this.staleLots.staleLots(manager, {
      wholesalerId: null,
      productId: null,
      day,
    });
    const added = backfill
      ? await this.addedSince(manager, day, [
          ...new Set(stale.map((lot) => lot.variantId)),
        ])
      : new Map<string, number>();
    const byWholesaler = new Map<string, StorageDailyEventLot[]>();
    for (const lot of stale) {
      const quantity = lot.totalOnHand - (added.get(lot.variantId) ?? 0);
      if (quantity <= 0) continue;
      const lots = byWholesaler.get(lot.wholesalerId) ?? [];
      lots.push({
        lotId: lot.id,
        lotNumber: lot.number,
        productId: lot.productId,
        productName: lot.productName,
        sku: lot.sku,
        quantity,
      });
      byWholesaler.set(lot.wholesalerId, lots);
    }
    let events = 0;
    let complete = true;
    for (const [wholesalerId, lots] of byWholesaler) {
      try {
        const written = await this.dataSource.transaction((m) =>
          recordStorageDay(m, { wholesalerId, day, lots, backfill }),
        );
        if (written) events++;
      } catch (error) {
        complete = false;
        this.logger.error(
          `Saqlash kuni ${day}: optovik ${wholesalerId} yozilmadi, keyingi soatda qayta — ${(error as Error)?.message}`,
        );
      }
    }
    if (complete)
      await this.dataSource.query(
        `INSERT INTO inventory.storage_day (day) VALUES ($1::date) ON CONFLICT (day) DO NOTHING`,
        [day],
      );
    return { events, complete };
  }

  /**
   * `day` boshidan beri qoldiqqa qo‘shilgan dona (qaytgan posilka, qo‘lda kirim, musbat tuzatish) — variant bo‘yicha.
   * Yangi postavka kirmaydi: u o‘z partiyasida turadi, eski partiya qoldig‘ini oshirmaydi.
   */
  private async addedSince(
    manager: EntityManager,
    day: string,
    variantIds: string[],
  ): Promise<Map<string, number>> {
    if (!variantIds.length) return new Map();
    const rows = (await manager.query(
      `SELECT variant_id::text AS "variantId", SUM(quantity)::int AS quantity
         FROM inventory.stock_movement
        WHERE variant_id = ANY($1::bigint[]) AND quantity > 0 AND type = ANY($2::text[])
          AND reference_type IS DISTINCT FROM 'INBOUND_SHIPMENT'
          AND created_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
        GROUP BY variant_id`,
      [
        variantIds,
        [
          StockMovementType.INBOUND,
          StockMovementType.RETURN,
          StockMovementType.ADJUST,
        ],
        day,
      ],
    )) as Array<{ variantId: string; quantity: number }>;
    return new Map(rows.map((r) => [r.variantId, Number(r.quantity)]));
  }
}

/**
 * Bitta optovikning bir kuni — chaqiruvchi tranzaksiyasida: belgi va outbox hodisasi birga. Kun allaqachon sanalgan
 * bo‘lsa — false, hech narsa yozilmaydi.
 */
export async function recordStorageDay(
  manager: EntityManager,
  input: {
    wholesalerId: string;
    day: string;
    lots: StorageDailyEventLot[];
    backfill: boolean;
  },
): Promise<boolean> {
  const { wholesalerId, day, lots } = input;
  const inserted = (await manager.query(
    `INSERT INTO inventory.storage_day_count (day, wholesaler_id, lots, quantity, backfilled)
     VALUES ($1::date, $2, $3, $4, $5)
     ON CONFLICT (day, wholesaler_id) DO NOTHING RETURNING day`,
    [
      day,
      wholesalerId,
      lots.length,
      lots.reduce((sum, lot) => sum + lot.quantity, 0),
      input.backfill,
    ],
  )) as unknown[];
  if (!inserted.length) return false;
  const payload: StorageDailyEvent = {
    eventId: storageReference(wholesalerId, day),
    wholesalerId,
    day,
    staleDays: STALE_LOT_DAYS,
    lots,
  };
  await recordOutboxEvent(manager, 'inventory', {
    // `wholesaler` dan alohida agregat: kutib qolgan boshqa xabar saqlash hodisasini to‘smasin
    aggregateType: 'wholesaler_storage',
    aggregateId: wholesalerId,
    eventType: STORAGE_DAILY_EVENT,
    payload,
  });
  return true;
}
