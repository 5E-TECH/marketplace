/** BE-74 (TZ T8 «Pul»: har kecha tekshiruv, farq 0). finance → notification: kechki tekshiruvda farq topildi. */
export const BALANCE_CHECK_MISMATCH_EVENT = 'finance.balance-check.mismatch';

/** Oxirgi kechki tekshiruv natijasi (`BalanceCheckService.latest`); hali o‘tmagan — null qaytadi. */
export const BALANCE_CHECK_LATEST_RPC = 'finance.balance-check.latest';

export interface BalanceCheckMismatchEvent {
  /** `balance-check:<tekshiruv ID>` */
  eventId: string;
  checkId: string;
  /** Tekshiruv kuni (Toshkent), YYYY-MM-DD. */
  date: string;
  /** Farqlar moduli yig‘indisi, so‘m. */
  diffAbsTotal: number;
  /** Balansi yozuvlariga mos kelmagan hisoblar. */
  accountCount: number;
  /** Yig‘indisi 0 bo‘lmagan jurnallar. */
  unbalancedJournalCount: number;
  /** Qatorlari sotuv summasiga teng bo‘lmagan jurnallar. */
  grossMismatchCount: number;
}
