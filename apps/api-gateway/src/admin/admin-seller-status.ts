import { BadRequestException } from '@nestjs/common';
import {
  ADMIN_SELLER_DEFAULT_DAYS,
  ADMIN_SELLER_MAX_DAYS,
  AdminSellerBlockDto,
  AdminSellerBlockSource,
  AdminSellerSanctionKind,
  AdminSellerStatus,
  IdentityAffiliateListQuery,
  IdentityAffiliateRow,
  SellerSanctionsQuery,
  SellerSummaryRow,
  tashkentDate,
} from '@app/common';

// BE-55: «Sotuvchilar» ro‘yxati va kartasi uchun sof funksiyalar — holat ustunligi, blok manbai, holat qachondan,
// filtrdan identity cheklovlari va davr. RPC chaqirmaydi (servislar shu yerdan foydalanadi).

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** ISO vaqtni solishtirish uchun; o‘qib bo‘lmasa — eng eski. */
const time = (value: string | Date | null | undefined): number => {
  const t = value == null ? NaN : new Date(value).getTime();
  return Number.isNaN(t) ? -Infinity : t;
};

/** RPC dagi ISO satr → Date (JSON da yana ISO); yo‘q — null. */
export const toDate = (value: string | Date | null | undefined): Date | null =>
  value == null ? null : new Date(value);

/** Holat ustunligi: bloklangan > jazo (HOLD yoki WARNING — lead-service bittasini beradi) > faol. */
export function sellerStatus(
  isBlocked: boolean,
  sanction: { kind: AdminSellerSanctionKind } | null | undefined,
): AdminSellerStatus {
  if (isBlocked) return AdminSellerStatus.BLOCKED;
  if (sanction?.kind === AdminSellerSanctionKind.HOLD)
    return AdminSellerStatus.HOLD;
  if (sanction?.kind === AdminSellerSanctionKind.WARNING)
    return AdminSellerStatus.WARNING;
  return AdminSellerStatus.ACTIVE;
}

/**
 * Blok (faqat bloklangan sotuvchida): identity auditidagi admin bloki; firibgarlik qarori (BLOCK_AFFILIATE) undan
 * yangiroq bo‘lsa — o‘sha. Ikkalasi ham yo‘q (audit yozilmagan) — manba ADMIN, qolgani null.
 * `fraudActorName` — qaror qilgan xodim ismi (bo‘lmasa null).
 */
export function sellerBlock(
  row: Pick<IdentityAffiliateRow, 'isBlocked' | 'block'>,
  fraudBlock: SellerSummaryRow['fraudBlock'] | undefined,
  fraudActorName: (id: string) => string | null = () => null,
): AdminSellerBlockDto | null {
  if (!row.isBlocked) return null;
  const admin = row.block ?? null;
  const fraud = fraudBlock ?? null;
  if (fraud && (!admin || time(fraud.at) > time(admin.at)))
    return {
      at: toDate(fraud.at),
      by: fraud.by ? fraudActorName(String(fraud.by)) : null,
      byId: fraud.by ? String(fraud.by) : null,
      reason: fraud.reason ?? null,
      source: AdminSellerBlockSource.FRAUD,
    };
  return {
    at: toDate(admin?.at),
    by: admin?.byName ?? null,
    byId: admin?.byId != null ? String(admin.byId) : null,
    reason: admin?.reason ?? null,
    source: AdminSellerBlockSource.ADMIN,
  };
}

/** Holat qachondan: bloklangan — blok vaqti, HOLD/WARNING — jazo boshlangani, faol — null. */
export function statusSince(
  status: AdminSellerStatus,
  block: Pick<AdminSellerBlockDto, 'at'> | null,
  sanction: { since: string | Date } | null | undefined,
): Date | null {
  if (status === AdminSellerStatus.BLOCKED) return block?.at ?? null;
  if (status === AdminSellerStatus.HOLD || status === AdminSellerStatus.WARNING)
    return toDate(sanction?.since);
  return null;
}

export interface SellerPeriod {
  from: string;
  to: string;
}

const invalid = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

function validDay(value: string, field: string): string {
  const d = new Date(`${value}T00:00:00Z`);
  if (
    !DAY.test(value) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== value
  )
    throw invalid(field, `${field} YYYY-MM-DD sana`);
  return value;
}

/**
 * Davr (Toshkent kunlari, ikkalasi kiradi): berilmasa — bugun va oldingi 29 kun; `from` va `to` faqat birga;
 * ko‘pi bilan 92 kun. Xato — 400 va maydon nomi (`details`).
 */
export function sellerPeriod(
  query: { from?: string | null; to?: string | null },
  now: Date = new Date(),
): SellerPeriod {
  const from = query.from ?? undefined;
  const to = query.to ?? undefined;
  if (from === undefined && to === undefined) {
    const today = tashkentDate(now);
    return { from: addDays(today, 1 - ADMIN_SELLER_DEFAULT_DAYS), to: today };
  }
  if (from === undefined) throw invalid('from', 'from va to birga beriladi');
  if (to === undefined) throw invalid('to', 'from va to birga beriladi');
  validDay(from, 'from');
  validDay(to, 'to');
  if (from > to) throw invalid('from', 'from to dan katta bo‘lmasin');
  const days =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS +
    1;
  if (days > ADMIN_SELLER_MAX_DAYS)
    throw invalid('to', `Davr ${ADMIN_SELLER_MAX_DAYS} kundan oshmasin`);
  return { from, to };
}

/** Holat filtri uchun lead-service dan qaysi jazolar so‘raladi: HOLD/WARNING — shu tur, ACTIVE — hammasi (chiqarish uchun). */
export function sanctionsQueryOf(
  status: AdminSellerStatus | undefined,
): SellerSanctionsQuery | null {
  if (status === AdminSellerStatus.HOLD)
    return { kind: AdminSellerSanctionKind.HOLD };
  if (status === AdminSellerStatus.WARNING)
    return { kind: AdminSellerSanctionKind.WARNING };
  if (status === AdminSellerStatus.ACTIVE) return {};
  return null;
}

export type SellerConstraints = Pick<
  IdentityAffiliateListQuery,
  'ids' | 'excludeIds' | 'blocked' | 'searchIds'
>;

const unique = (ids: string[]) => [...new Set(ids.map(String))];

/**
 * Filtr → identity cheklovlari: BLOCKED — `blocked: true`; HOLD/WARNING — faqat shu jazoli sotuvchilar; ACTIVE —
 * jazolilar chiqariladi (ikkalasida `blocked: false`). Mahsulot — shu mahsulotda sahifasi borlar bilan kesishma.
 * `ids: []` — bo‘sh sahifa (identity so‘ralmaydi).
 */
export function sellerConstraints(input: {
  status?: AdminSellerStatus;
  sanctioned: string[] | null;
  productAffiliates: string[] | null;
  searchIds: string[] | null;
}): SellerConstraints {
  const out: SellerConstraints = {};
  if (input.status === AdminSellerStatus.BLOCKED) out.blocked = true;
  else if (input.status) out.blocked = false;
  if (
    input.status === AdminSellerStatus.HOLD ||
    input.status === AdminSellerStatus.WARNING
  )
    out.ids = unique(input.sanctioned ?? []);
  if (input.status === AdminSellerStatus.ACTIVE && input.sanctioned?.length)
    out.excludeIds = unique(input.sanctioned);
  if (input.productAffiliates) {
    const product = new Set(input.productAffiliates.map(String));
    out.ids = out.ids
      ? out.ids.filter((id) => product.has(id))
      : unique(input.productAffiliates);
  }
  if (input.searchIds?.length) out.searchIds = unique(input.searchIds);
  return out;
}
