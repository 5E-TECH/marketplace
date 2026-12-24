import {
  nextTashkentWeek,
  WholesalerAnalyticsCell,
  WholesalerRejectReasonsResult,
} from '@app/common';

/** Bir vaqtda saqlanadigan javoblar chegarasi [taklif]: kalit — optovik × mahsulot × davr; eskisi birinchi chiqadi. */
export const WHOLESALER_ANALYTICS_CACHE_MAX = 500;

/** Tahlil manbalari: checkout kataklari va operator rad sabablari. */
export interface WholesalerAnalyticsData {
  cells: WholesalerAnalyticsCell[];
  operatorRejects: WholesalerRejectReasonsResult['reasons'];
}

export interface WholesalerAnalyticsSnapshot extends WholesalerAnalyticsData {
  generatedAt: Date;
  refreshAt: Date;
}

/**
 * BE-99 (OPT-5) «haftalik yangilanadi» [taklif]: hisoblangan sonlar keyingi dushanba 00:00 (Toshkent) gacha saqlanadi —
 * shu hafta ichida bir xil so‘rovga (optovik, mahsulot, davr) bir xil javob, `generatedAt` — sonlar qaysi vaqtdagi.
 * Gateway xotirasida (prod’da bitta nusxa; `ProductResultsCache` naqshi). Xato saqlanmaydi (keyingi so‘rov qayta
 * hisoblaydi); bir vaqtdagi bir xil so‘rovlar bitta hisobni kutadi. Egalik keshdan oldin har so‘rovda tekshiriladi.
 */
export class WholesalerAnalyticsCache {
  private readonly entries = new Map<string, WholesalerAnalyticsSnapshot>();
  private readonly pending = new Map<
    string,
    Promise<WholesalerAnalyticsSnapshot>
  >();

  constructor(private readonly now: () => Date = () => new Date()) {}

  get(
    key: string,
    load: () => Promise<WholesalerAnalyticsData>,
  ): Promise<WholesalerAnalyticsSnapshot> {
    const now = this.now();
    const hit = this.entries.get(key);
    if (hit && now.getTime() < hit.refreshAt.getTime())
      return Promise.resolve(hit);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = load()
        .then((data) => {
          const snapshot: WholesalerAnalyticsSnapshot = {
            cells: data.cells,
            operatorRejects: data.operatorRejects,
            generatedAt: now,
            refreshAt: nextTashkentWeek(now),
          };
          this.store(key, snapshot);
          return snapshot;
        })
        .finally(() => this.pending.delete(key));
      this.pending.set(key, pending);
    }
    return pending;
  }

  /** Saqlangan javoblar soni (test va kuzatuv uchun). */
  get size(): number {
    return this.entries.size;
  }

  private store(key: string, snapshot: WholesalerAnalyticsSnapshot): void {
    const at = snapshot.generatedAt.getTime();
    this.entries.delete(key);
    for (const [k, v] of this.entries)
      if (v.refreshAt.getTime() <= at) this.entries.delete(k);
    while (this.entries.size >= WHOLESALER_ANALYTICS_CACHE_MAX) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, snapshot);
  }
}
