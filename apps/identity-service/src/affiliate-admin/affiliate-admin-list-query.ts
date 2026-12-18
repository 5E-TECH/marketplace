import { BadRequestException } from '@nestjs/common';
import {
  ADMIN_SELLER_RPC_LIMITS,
  ErrorCode,
  hasNulChar,
  isLeadBigintId,
} from '@app/common';

/** `identity.affiliate.admin-list` yuklamasi tekshirilgandan keyin (§3.4, §6.4). */
export interface AffiliateAdminListFilter {
  /** Trim qilingan, bo‘sh emas; yo‘q — qidiruvsiz. */
  search?: string;
  searchIds: string[];
  /** Berilsa — faqat shular ([] — bo‘sh sahifa, SQL yo‘q). */
  ids?: string[];
  excludeIds: string[];
  blocked?: boolean;
  page: number;
  limit: number;
}

const SEARCH_MAX = 100;
const LIMIT_MAX = 100;
const LIMIT_DEFAULT = 20;

function fieldError(field: string, message: string) {
  return new BadRequestException({
    message,
    errorCode: ErrorCode.VALIDATION_ERROR,
    details: [{ field, error: message }],
  });
}

/** ID massivi: har element musbat bigint satr, takrorlar olib tashlanadi, `max` dan oshsa — 400. */
function idsOf(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value))
    throw fieldError(field, `${field} ID lar massivi bo‘lishi kerak`);
  if (!value.every((id) => isLeadBigintId(id)))
    throw fieldError(field, `${field} — har biri musbat son bo‘lishi kerak`);
  const ids = [...new Set(value as string[])];
  if (ids.length > max)
    throw fieldError(field, `${field} ${max} tadan oshmasin`);
  return ids;
}

function intOf(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined || value === null) return fallback;
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max)
    throw fieldError(field, `${field} ${min}..${max} oralig‘idagi butun son`);
  return n;
}

/** Microservice da ValidationPipe yo‘q — yuklama SQL dan oldin shu yerda tekshiriladi; buzilsa 400. */
export function parseAffiliateAdminList(
  data: unknown,
): AffiliateAdminListFilter {
  const p = (
    data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  ) as Record<string, unknown>;
  let search: string | undefined;
  if (p.search !== undefined && p.search !== null) {
    if (typeof p.search !== 'string')
      throw fieldError('search', 'search matn bo‘lishi kerak');
    search = p.search.trim();
    if (search.length > SEARCH_MAX)
      throw fieldError('search', `search ${SEARCH_MAX} belgidan oshmasin`);
    if (hasNulChar(search))
      throw fieldError('search', 'search da NUL belgisi bo‘lmasin');
  }
  if (
    p.blocked !== undefined &&
    p.blocked !== null &&
    typeof p.blocked !== 'boolean'
  )
    throw fieldError('blocked', 'blocked true yoki false bo‘lishi kerak');
  const opt = (value: unknown, field: string, max: number) =>
    value === undefined || value === null
      ? undefined
      : idsOf(value, field, max);
  return {
    search: search || undefined,
    searchIds:
      opt(p.searchIds, 'searchIds', ADMIN_SELLER_RPC_LIMITS.searchIds) ?? [],
    ids: opt(p.ids, 'ids', ADMIN_SELLER_RPC_LIMITS.filterIds),
    excludeIds:
      opt(p.excludeIds, 'excludeIds', ADMIN_SELLER_RPC_LIMITS.filterIds) ?? [],
    blocked: typeof p.blocked === 'boolean' ? p.blocked : undefined,
    page: intOf(p.page, 'page', 1, Number.MAX_SAFE_INTEGER, 1),
    limit: intOf(p.limit, 'limit', 1, LIMIT_MAX, LIMIT_DEFAULT),
  };
}

/** Qidiruv matnidan ID: `U-123` yoki `123` (katta-kichik harf farqsiz); bo‘lmasa null. */
export function searchIdOf(search: string): string | null {
  const match = /^(?:u-?)?(\d{1,19})$/i.exec(search.trim());
  return match && isLeadBigintId(match[1]) ? match[1] : null;
}

/** LIKE uchun `\`, `%`, `_` ekranlanadi (catalog/lead servislaridagi kabi). */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
