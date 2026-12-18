import {
  AdminSellerBalanceDto,
  AdminSellerBlockSource,
  AdminSellerDto,
  IdentityAffiliateRow,
  maskPhone,
  PlatformLeadMetricsRowDto,
  SelfEmployedStatus,
  SellerSummaryRow,
  UserNamesClient,
} from '@app/common';
import { platformRow } from '../metrics/platform-row';
import {
  sellerBlock,
  sellerStatus,
  statusSince,
  toDate,
} from './admin-seller-status';

// BE-55: sotuvchi qatori uch manbadan (identity, lead, finance) aniq maydonlar bilan yig‘iladi — RPC qatorlari
// yoyilmaydi, shuning uchun manbadagi ortiqcha maydon (masalan, to‘liq telefon) javobga o‘tmaydi.

export interface SellerFinance {
  balance: AdminSellerBalanceDto | null;
  selfEmployedStatus: SelfEmployedStatus | null;
}

/** Balansning ro‘yxatdagi to‘rt ustuni (BALANCES qatori yoki `finance.withdrawal.balance`). */
export function sellerBalance(
  value: AdminSellerBalanceDto | null | undefined,
): AdminSellerBalanceDto | null {
  if (!value) return null;
  return {
    hold: value.hold,
    available: value.available,
    reserved: value.reserved,
    withdrawable: value.withdrawable,
  };
}

/** BE-46 AFFILIATE qatori; daromad va EPC bu yerda hisoblanmaydi (null). */
function sellerStats(
  stats: PlatformLeadMetricsRowDto,
  id: string,
): PlatformLeadMetricsRowDto {
  const row = platformRow(stats);
  row.key = row.key || id;
  row.affiliateIncome = null;
  row.epc = null;
  return row;
}

export function adminSellerItem(
  row: IdentityAffiliateRow,
  summary: SellerSummaryRow,
  finance: SellerFinance,
  fraudActorName?: (id: string) => string | null,
): AdminSellerDto {
  const sanction = summary.sanction
    ? { kind: summary.sanction.kind, since: toDate(summary.sanction.since)! }
    : null;
  const status = sellerStatus(row.isBlocked, sanction);
  const block = sellerBlock(row, summary.fraudBlock, fraudActorName);
  return {
    id: String(row.id),
    name: row.name,
    firstName: row.firstName ?? null,
    lastName: row.lastName ?? null,
    // identity niqoblab beradi; qayta niqoblash zararsiz (`****2233` → `****2233`), to‘liq raqam esa o‘tmaydi
    phoneMasked: maskPhone(row.phoneMasked),
    status,
    statusSince: statusSince(status, block, sanction),
    isActive: row.isActive,
    isBlocked: row.isBlocked,
    createdAt: toDate(row.createdAt)!,
    lastLoginAt: toDate(row.lastLoginAt),
    sanction,
    block,
    offer: row.offer
      ? {
          version: row.offer.version,
          acceptedAt: toDate(row.offer.acceptedAt)!,
          current: row.offer.current,
        }
      : null,
    selfEmployedStatus: finance.selfEmployedStatus,
    affiliate: {
      streams: summary.streams,
      stoppedStreams: summary.stoppedStreams,
    },
    stats: sellerStats(summary.stats, String(row.id)),
    quality: summary.quality,
    balance: finance.balance,
  };
}

/** Firibgarlik bloki ko‘rsatiladigan qatorlarda qaror qilgan xodim ismi (best effort: identity javob bermasa null). */
export async function fraudActorNames(
  names: Pick<UserNamesClient, 'lookup'>,
  rows: IdentityAffiliateRow[],
  summary: Map<string, SellerSummaryRow>,
): Promise<(id: string) => string | null> {
  const ids = rows
    .map((row) => sellerBlock(row, summary.get(String(row.id))?.fraudBlock))
    .filter(
      (block) => block?.source === AdminSellerBlockSource.FRAUD && block.byId,
    )
    .map((block) => block!.byId!);
  if (!ids.length) return () => null;
  const found = await names.lookup(ids);
  return (id) => found.get(id)?.name || null;
}
