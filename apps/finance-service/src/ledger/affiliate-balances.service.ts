import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  ADMIN_SELLER_RPC_LIMITS,
  AffiliateBalanceRow,
  AffiliateBalancesQuery,
  AffiliateSelfEmployedStatusRow,
  isLeadBigintId,
  moneyFromDb,
  SelfEmployedStatus,
} from '@app/common';
import { OPEN } from './withdrawal.service';

/**
 * RPC yuklamasidagi sotuvchilar: massiv, 1..100 ta, har biri musbat BIGINT ID satri; takrorlar olib tashlanadi
 * (birinchi uchragan tartibda). Mikroservisda ValidationPipe yo‘q — SQL dan oldin shu yerda tekshiriladi (BE-55 §6.4).
 */
export function affiliateIdsOf(
  input: Partial<AffiliateBalancesQuery> | null | undefined,
): string[] {
  const ids: unknown = input?.affiliateIds;
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > ADMIN_SELLER_RPC_LIMITS.batch
  )
    throw new BadRequestException(
      `affiliateIds: 1–${ADMIN_SELLER_RPC_LIMITS.batch} ta sotuvchi ID si`,
    );
  if (!ids.every((id) => isLeadBigintId(id)))
    throw new BadRequestException('affiliateIds noto‘g‘ri');
  return [...new Set(ids as string[])];
}

/**
 * BE-55: «Sotuvchilar» ro‘yxati sahifasi uchun bir nechta sotuvchi balansi va JShShIR maqomi — bitta so‘rovda (N+1 yo‘q).
 * Qoidalar `finance.withdrawal.balance` va `finance.self-employed.current` bilan bir xil (TC7: karta balansi ==
 * kabinet balansi == `finance.account` ustunlari).
 */
@Injectable()
export class AffiliateBalancesService {
  constructor(private readonly db: DataSource) {}

  /**
   * `WithdrawalService.snapshot()` ning ko‘plikdagi nusxasi: hold/available — sotuvchi (AFFILIATE) hisobining kesh
   * ustunlari, band — ochiq (`OPEN`) so‘rovlar summasi, yechish mumkin = max(0, mavjud − band). Hisobi yo‘q — nollar.
   * Bitta SQL — hisob va so‘rovlar bir lahzadagi holatdan o‘qiladi. Javob kiritma tartibida.
   */
  async balances(
    input: Partial<AffiliateBalancesQuery>,
  ): Promise<AffiliateBalanceRow[]> {
    const ids = affiliateIdsOf(input);
    // owner_id va affiliate_id — VARCHAR(64): massiv text[] bo‘lib bog‘lanadi (indeks ishlaydi)
    const rows = (await this.db.query(
      `WITH acc AS (
         SELECT owner_id AS id, hold_balance, available_balance FROM finance.account
          WHERE type = 'AFFILIATE' AND owner_id = ANY($1::text[])
       ), res AS (
         SELECT affiliate_id AS id, SUM(amount) AS reserved FROM finance.withdrawal_request
          WHERE owner_type = 'AFFILIATE' AND affiliate_id = ANY($1::text[]) AND status = ANY($2::text[])
          GROUP BY affiliate_id
       )
       SELECT COALESCE(acc.id, res.id) AS "affiliateId", acc.hold_balance::text AS hold,
              acc.available_balance::text AS available, res.reserved::text AS reserved
         FROM acc FULL JOIN res ON res.id = acc.id`,
      [ids, OPEN],
    )) as Array<{
      affiliateId: string;
      hold: string | null;
      available: string | null;
      reserved: string | null;
    }>;
    const byId = new Map(rows.map((r) => [r.affiliateId, r]));
    return ids.map((affiliateId) => {
      const r = byId.get(affiliateId);
      const available = moneyFromDb(r?.available);
      const reserved = moneyFromDb(r?.reserved);
      return {
        affiliateId,
        hold: moneyFromDb(r?.hold),
        available,
        reserved,
        withdrawable: Math.max(0, available - reserved),
      };
    });
  }

  /**
   * `SelfEmployedService.current().status` ning ko‘plikdagi nusxasi: har sotuvchining oxirgi (id bo‘yicha eng katta)
   * arizasi holati, arizasi yo‘q — NOT_SUBMITTED. Oxirgi qator hech qachon SUPERSEDED emas (ism o‘zgarganda o‘sha
   * tranzaksiyada yangisi ochiladi) — `toInfo` kabi holat o‘zgartirilmay qaytadi.
   */
  async selfEmployedStatuses(
    input: Partial<AffiliateBalancesQuery>,
  ): Promise<AffiliateSelfEmployedStatusRow[]> {
    const ids = affiliateIdsOf(input);
    const rows = (await this.db.query(
      `SELECT DISTINCT ON (affiliate_id) affiliate_id AS "affiliateId", status
         FROM finance.self_employed_application
        WHERE affiliate_id = ANY($1::text[])
        ORDER BY affiliate_id, id DESC`,
      [ids],
    )) as Array<{ affiliateId: string; status: string }>;
    const byId = new Map(rows.map((r) => [r.affiliateId, r.status]));
    return ids.map((affiliateId) => {
      const status = byId.get(affiliateId);
      return {
        affiliateId,
        status:
          status === undefined
            ? SelfEmployedStatus.NOT_SUBMITTED
            : (status as unknown as SelfEmployedStatus),
      };
    });
  }
}
