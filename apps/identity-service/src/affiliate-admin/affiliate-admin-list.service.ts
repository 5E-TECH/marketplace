import { Injectable, NotFoundException } from '@nestjs/common';
import {
  IdentityAffiliatePage,
  IdentityAffiliateRow,
  LegalDocumentDto,
  LegalDocumentType,
  maskPhone,
  Role,
} from '@app/common';
import { DataSource } from 'typeorm';
import { AffiliateAuthService } from '../affiliate-auth/affiliate-auth.service';
import {
  AffiliateAdminListFilter,
  likePattern,
  searchIdOf,
} from './affiliate-admin-list-query';

type AffiliateSqlRow = {
  id: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  isActive: boolean;
  isBlocked: boolean;
  createdAt: Date;
  lastLoginAt: Date | null;
  blockAction: string | null;
  blockAt: Date | null;
  blockById: string | null;
  blockByName: string | null;
  blockReason: string | null;
};

type OfferRow = { userId: string; version: string; acceptedAt: Date };

/** Telefon raqamlari bo‘yicha qidiruv shu uzunlikdan (to‘liq raqam niqoblangan — qisqa bo‘lak bermaymiz). */
const PHONE_SEARCH_MIN_DIGITS = 4;

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

/**
 * BE-55 (§3.4): admin «Sotuvchilar» sahifasi uchun identity qismi — AFFILIATE lar (o‘chirilmagan) filtr, qidiruv va
 * sahifa bilan. Telefon faqat niqoblangan (`phoneMasked`), `phone` kaliti umuman yo‘q. Oferta — oxirgi qabul qilingan
 * versiya va u joriymi; blok — oxirgi `user.block` audit yozuvi. Hammasi to‘plam so‘rovlari (N+1 emas), joriy oferta
 * sahifaga bir marta o‘qiladi.
 */
@Injectable()
export class AffiliateAdminListService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly affiliateAuth: AffiliateAuthService,
  ) {}

  async list(filter: AffiliateAdminListFilter): Promise<IdentityAffiliatePage> {
    const { page, limit } = filter;
    const empty = { items: [], total: 0, page, limit, totalPages: 0 };
    if (filter.ids && !filter.ids.length) return empty;

    const params: unknown[] = [Role.AFFILIATE];
    const param = (value: unknown) => `$${params.push(value)}`;
    const where = [`u.role = $1`, `u.is_deleted = FALSE`];
    if (filter.ids) where.push(`u.id = ANY(${param(filter.ids)}::bigint[])`);
    if (filter.excludeIds.length)
      where.push(`NOT (u.id = ANY(${param(filter.excludeIds)}::bigint[]))`);
    if (filter.blocked !== undefined)
      where.push(`u.is_blocked = ${param(filter.blocked)}`);
    const search = this.searchSql(filter, param);
    if (search) where.push(search);
    const whereSql = where.join(' AND ');

    const [{ total }] = (await this.dataSource.query(
      `SELECT count(*)::int AS total FROM identity.users u WHERE ${whereSql}`,
      params,
    )) as Array<{ total: number }>;
    if (!total) return empty;

    const rows = (await this.dataSource.query(
      `SELECT u.id::text AS id, u.name, u.first_name AS "firstName", u.last_name AS "lastName",
              u.phone, u.is_active AS "isActive", u.is_blocked AS "isBlocked", u.created_at AS "createdAt",
              (SELECT max(s.created_at) FROM identity.auth_session s WHERE s.user_id = u.id)
                AS "lastLoginAt",
              b.action AS "blockAction", b.created_at AS "blockAt", b.actor_id::text AS "blockById",
              a.name AS "blockByName", b.meta ->> 'reason' AS "blockReason"
         FROM identity.users u
         LEFT JOIN LATERAL (
           SELECT l.action, l.created_at, l.actor_id, l.meta
             FROM identity.activity_log l
            WHERE l.entity_type = 'User' AND l.entity_id = u.id::text
              AND l.action IN ('user.block', 'user.unblock')
            ORDER BY l.created_at DESC, l.id DESC
            LIMIT 1
         ) b ON u.is_blocked
         LEFT JOIN identity.users a ON a.id = b.actor_id
        WHERE ${whereSql}
        ORDER BY u.created_at DESC, u.id DESC
        LIMIT ${param(limit)} OFFSET ${param((page - 1) * limit)}`,
      params,
    )) as AffiliateSqlRow[];

    const offers = await this.offers(rows.map((row) => row.id));
    const doc = rows.length ? await this.currentOffer() : null;
    return {
      items: rows.map((row) => this.item(row, offers.get(row.id), doc)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Qidiruv: ism (`ILIKE`, LIKE belgilari ekranlangan) YOKI telefon raqamlari (≥4 raqam) YOKI ID (`U-123`/`123`)
   * YOKI sahifa kodi bo‘yicha topilgan `searchIds`.
   */
  private searchSql(
    filter: AffiliateAdminListFilter,
    param: (value: unknown) => string,
  ): string | null {
    const or: string[] = [];
    const text = filter.search;
    if (text) {
      or.push(`u.name ILIKE ${param(likePattern(text))} ESCAPE '\\'`);
      const digits = text.replace(/\D/g, '');
      if (digits.length >= PHONE_SEARCH_MIN_DIGITS)
        or.push(`u.phone LIKE ${param(`%${digits}%`)}`);
      const id = searchIdOf(text);
      if (id) or.push(`u.id = ${param(id)}::bigint`);
    }
    if (filter.searchIds.length)
      or.push(`u.id = ANY(${param(filter.searchIds)}::bigint[])`);
    return or.length ? `(${or.join(' OR ')})` : null;
  }

  /** Har sotuvchining oxirgi qabul qilgan oferta versiyasi — bitta so‘rov. */
  private async offers(userIds: string[]): Promise<Map<string, OfferRow>> {
    if (!userIds.length) return new Map();
    const rows = (await this.dataSource.query(
      `SELECT DISTINCT ON (user_id) user_id::text AS "userId", version, accepted_at AS "acceptedAt"
         FROM identity.user_agreement
        WHERE type = $1 AND user_id = ANY($2::bigint[])
        ORDER BY user_id, accepted_at DESC, id DESC`,
      [LegalDocumentType.AFFILIATE_OFFER, userIds],
    )) as OfferRow[];
    return new Map(rows.map((row) => [row.userId, row]));
  }

  /** Joriy oferta (AffiliateAuthService orqali, sahifaga bir marta); hujjat yo‘q (404) — null. */
  private async currentOffer(): Promise<LegalDocumentDto | null> {
    try {
      return await this.affiliateAuth.legalDocument(
        LegalDocumentType.AFFILIATE_OFFER,
      );
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  }

  private item(
    row: AffiliateSqlRow,
    offer: OfferRow | undefined,
    doc: LegalDocumentDto | null,
  ): IdentityAffiliateRow {
    const blocked = row.isBlocked && row.blockAction === 'user.block';
    return {
      id: row.id,
      name: row.name,
      firstName: row.firstName ?? null,
      lastName: row.lastName ?? null,
      phoneMasked: maskPhone(row.phone),
      isActive: row.isActive,
      isBlocked: row.isBlocked,
      createdAt: iso(row.createdAt)!,
      lastLoginAt: iso(row.lastLoginAt),
      offer: offer
        ? {
            version: offer.version,
            acceptedAt: iso(offer.acceptedAt)!,
            // matn e’lon qilinmagan (yoki hujjat yo‘q) — qabul qilingani yetarli
            current:
              doc === null ||
              doc.sections.length === 0 ||
              offer.version === doc.version,
          }
        : null,
      block: blocked
        ? {
            at: iso(row.blockAt)!,
            byId: row.blockById ?? null,
            byName: row.blockByName ?? null,
            reason: row.blockReason ?? null,
          }
        : null,
    };
  }
}
