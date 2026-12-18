import type {
  AdminSellerQuality,
  AdminSellerSanctionKind,
} from './admin-seller.dto';
import type { PlatformLeadMetricsRowDto } from './platform-metrics.dto';
import type { SelfEmployedStatus } from './self-employed.dto';

// BE-55: «Sotuvchilar» ro‘yxati uchun servislararo RPC lar (dekoratorsiz shakllar). Har servis o‘z ma’lumotini beradi,
// gateway birlashtiradi (ADR 0001). Servislarda ValidationPipe yo‘q — har handler yuklamani o‘zi tekshiradi.

/** lead-service: jazolar va davr ko‘rsatkichlari. */
export const LEAD_ADMIN_SELLER_RPC = {
  SANCTIONS: 'lead.admin.sellers.sanctions',
  SUMMARY: 'lead.admin.sellers.summary',
} as const;

/** identity-service: sotuvchilar (AFFILIATE) sahifasi — niqoblangan telefon, oferta, oxirgi kirish, blok. */
export const IDENTITY_AFFILIATE_RPC = {
  ADMIN_LIST: 'identity.affiliate.admin-list',
} as const;

/** finance-service: bir nechta sotuvchi balansi va JShShIR maqomi (bitta so‘rovda). */
export const FINANCE_AFFILIATE_ADMIN_RPC = {
  BALANCES: 'finance.affiliate.balances',
  SELF_EMPLOYED_STATUSES: 'finance.affiliate.self-employed-statuses',
} as const;

/** RPC yuklama chegaralari (oshsa — 400). */
export const ADMIN_SELLER_RPC_LIMITS = {
  /** SUMMARY, BALANCES, SELF_EMPLOYED_STATUSES — bir sahifa. */
  batch: 100,
  /** identity ids / excludeIds va SANCTIONS affiliateIds. */
  filterIds: 10_000,
  /** identity searchIds (sahifa kodi bo‘yicha topilganlar). */
  searchIds: 10,
  /** lead.stats.platform affiliateIds / operatorIds. */
  platformIds: 1_000,
} as const;

export interface SellerSanctionsQuery {
  /** Berilmasa — hamma jazolangan sotuvchi; [] — hech kim. */
  affiliateIds?: string[];
  kind?: AdminSellerSanctionKind;
}

/** Bir sotuvchiga bitta qator: faol ushlab turish bo‘lsa HOLD, aks holda 30 kun ichidagi WARN — WARNING. */
export interface SellerSanctionRow {
  affiliateId: string;
  kind: AdminSellerSanctionKind;
  /** ISO 8601. */
  since: string;
}

export interface SellerSummaryQuery {
  /** 1..100 ta. */
  affiliateIds: string[];
  /** Toshkent kuni YYYY-MM-DD (kiradi). */
  from: string;
  to: string;
}

export interface SellerSummaryRow {
  affiliateId: string;
  streams: number;
  stoppedStreams: number;
  sanction: { kind: AdminSellerSanctionKind; since: string } | null;
  /** Oxirgi BLOCK_AFFILIATE chorasi (firibgarlik qarori); blokdan chiqarilgan bo‘lsa ham qoladi. */
  fraudBlock: { at: string; by: string | null; reason: string } | null;
  /** BE-46 `platform({groupBy: AFFILIATE, affiliateIds})` qatori; faoliyat bo‘lmasa nol qator. */
  stats: PlatformLeadMetricsRowDto;
  quality: AdminSellerQuality;
}

export interface IdentityAffiliateListQuery {
  search?: string;
  /** Sahifa kodi bo‘yicha topilgan sotuvchilar (≤10) — `search` bilan YOKI. */
  searchIds?: string[];
  /** Faqat shular ([] — bo‘sh sahifa). */
  ids?: string[];
  /** Shulardan tashqari. */
  excludeIds?: string[];
  blocked?: boolean;
  page?: number;
  limit?: number;
}

export interface IdentityAffiliateRow {
  id: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  /** `****2233`; to‘liq telefon bu RPC da yo‘q. */
  phoneMasked: string | null;
  isActive: boolean;
  isBlocked: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  offer: { version: string; acceptedAt: string; current: boolean } | null;
  /** Faqat bloklanganda: oxirgi `user.block` audit yozuvi (undan keyin `user.unblock` bo‘lmasa). */
  block: {
    at: string;
    byId: string | null;
    byName: string | null;
    reason: string | null;
  } | null;
}

export interface IdentityAffiliatePage {
  items: IdentityAffiliateRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface AffiliateBalancesQuery {
  /** 1..100 ta. */
  affiliateIds: string[];
}

/** `finance.withdrawal.balance` bilan bir xil qoidalar (kesh ustunlari + ochiq so‘rovlar). */
export interface AffiliateBalanceRow {
  affiliateId: string;
  hold: number;
  available: number;
  reserved: number;
  withdrawable: number;
}

export interface AffiliateSelfEmployedStatusRow {
  affiliateId: string;
  /** `finance.self-employed.current` bilan bir xil; ariza yo‘q — NOT_SUBMITTED. */
  status: SelfEmployedStatus;
}
