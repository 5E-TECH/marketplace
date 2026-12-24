import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  BlacklistEntryDto,
  BlacklistPageDto,
  BlacklistQueryDto,
  BlacklistReleaseDto,
  isLeadBigintId,
  LeadStatus,
  PHONE_UZ_PATTERN,
  plainText,
} from '@app/common';
import {
  COUNTED_REJECTION_SQL,
  COUNTED_REJECTIONS_SQL,
  countRejections,
  REJECTION_COUNT_SQL,
} from './blacklist';
import { BlacklistRelease, LeadHistory } from './entities';
import { LOCK_SPACE_FRAUD } from './fraud.service';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';
import { maskPhone } from './lead-card.service';

const DEFAULT_LIMIT = 20;

/**
 * BE-64: qora ro‘yxat yozuvlari va qo‘lda chiqarish. Qoida (TZ 7, BE-12, BE-35) o‘zgarmaydi — raqamning hisobdagi rad
 * etishlari ≥ `blacklist_rejections` (BE-65 sozlamasi, sukut 2). Chiqarish o‘sha paytdagi rad etilgan lidlarni hisobdan chiqaradi:
 * keyingi lid odatdagidek navbatga tushadi (belgisiz, SMS tanlovi ochiq, choralar tarixiga yangi yozuvsiz), yangi rad
 * etishlar yana sanaladi. Telefon ro‘yxatda niqoblangan (BE-35 choralar tarixi kabi).
 */
@Injectable()
export class BlacklistService {
  constructor(
    private readonly db: DataSource,
    // BE-65: rad soni chegarasi (`blacklist_rejections`) — firibgarlik sozlamasidan
    @Optional() private readonly fraudSettings?: FraudSettingsService,
  ) {}

  private async threshold(): Promise<number> {
    return (await fraudRulesAt(this.fraudSettings, new Date()))
      .blacklistRejections;
  }

  async list(query: BlacklistQueryDto = {}): Promise<BlacklistPageDto> {
    const page = positiveInt(query?.page, 1);
    const limit = Math.min(positiveInt(query?.limit, DEFAULT_LIMIT), 100);
    const phone = query?.phone ?? null;
    if (phone !== null && !PHONE_UZ_PATTERN.test(String(phone)))
      throw new BadRequestException(
        "phone +998XXXXXXXXX formatida bo'lishi kerak",
      );
    const grouped = `
      SELECT l.phone_e164, ${REJECTION_COUNT_SQL} AS rejections, max(l.id) AS last_id,
             array_agg(l.id ORDER BY l.id) AS ids
        FROM ${COUNTED_REJECTIONS_SQL} l
       WHERE ($1::varchar IS NULL OR l.phone_e164 = $1)
       GROUP BY l.phone_e164
      HAVING ${REJECTION_COUNT_SQL} >= $2`;
    const params = [phone, await this.threshold()];
    const [[{ total }], rows] = await Promise.all([
      this.db.query(
        `SELECT count(*)::int AS total FROM (${grouped}) g`,
        params,
      ) as Promise<Array<{ total: number }>>,
      this.db.query(
        `SELECT g.last_id::text AS "leadId", g.phone_e164 AS phone, last.name AS "customerName", g.rejections,
                g.ids::text[] AS "rejectedLeadIds",
                COALESCE(
                  (SELECT max(h.created_at) FROM lead.lead_history h
                    WHERE h.lead_id = ANY (g.ids) AND h.to_status = 'REJECTED'
                      AND h.from_status IS DISTINCT FROM 'REJECTED' AND h.field IS NULL),
                  last.updated_at
                ) AS "lastRejectedAt"
           FROM (${grouped}) g
           JOIN lead.lead last ON last.id = g.last_id
          ORDER BY "lastRejectedAt" DESC, g.last_id DESC
          LIMIT $3 OFFSET $4`,
        [...params, limit, (page - 1) * limit],
      ) as Promise<
        Array<{
          leadId: string;
          phone: string;
          customerName: string;
          rejections: number;
          rejectedLeadIds: string[];
          lastRejectedAt: Date | null;
        }>
      >,
    ]);
    const items: BlacklistEntryDto[] = rows.map((row) => ({
      leadId: row.leadId,
      phoneMasked: maskPhone(row.phone),
      customerName: row.customerName,
      rejections: Number(row.rejections),
      rejectedLeadIds: row.rejectedLeadIds.map(String),
      lastRejectedAt: row.lastRejectedAt
        ? new Date(row.lastRejectedAt).toISOString()
        : null,
    }));
    return {
      items,
      total: Number(total),
      page,
      limit,
      totalPages: total ? Math.ceil(Number(total) / limit) : 0,
    };
  }

  /**
   * Lid raqamini qora ro‘yxatdan chiqarish: hisobdagi rad etilgan lidlar yoziladi (keyin sanalmaydi), tanlangan lid
   * tarixida izoh. Raqam ro‘yxatda bo‘lmasa — 409. Lid qabuli (BE-35 `onBlacklisted`) bilan bir qulf — poygada
   * yozuvlar aralashmaydi.
   */
  async release(
    leadId: string,
    actorId: string,
    reasonInput: string,
  ): Promise<BlacklistReleaseDto> {
    if (!isLeadBigintId(String(leadId ?? '')))
      throw new NotFoundException('Lid topilmadi');
    if (!isLeadBigintId(String(actorId ?? '')))
      throw new BadRequestException('Admin aniqlanmadi');
    const reason =
      typeof reasonInput === 'string' ? plainText(reasonInput) : '';
    if (reason.length < 3)
      throw new BadRequestException(
        'Chiqarish sababi majburiy (kamida 3 belgi)',
      );
    if (reason.length > 500)
      throw new BadRequestException('Sabab 500 belgidan oshmasin');

    const threshold = await this.threshold();
    return this.db.transaction(async (m) => {
      const [lead] = (await m.query(
        `SELECT id::text AS id, phone_e164 AS phone, status FROM lead.lead WHERE id = $1 AND NOT is_deleted`,
        [leadId],
      )) as Array<{ id: string; phone: string; status: LeadStatus }>;
      if (!lead) throw new NotFoundException('Lid topilmadi');
      await m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        LOCK_SPACE_FRAUD,
        `phone:${lead.phone}`,
      ]);
      const counted = (await m.query(
        `SELECT l.id::text AS id FROM lead.lead l WHERE l.phone_e164 = $1 AND ${COUNTED_REJECTION_SQL} ORDER BY l.id`,
        [lead.phone],
      )) as Array<{ id: string }>;
      const rejections = await countRejections(m, lead.phone);
      if (rejections < threshold)
        throw new ConflictException(
          `Raqam qora ro‘yxatda emas (hisobdagi rad etishlar: ${rejections})`,
        );
      const ids = counted.map((row) => row.id);
      const repo = m.getRepository(BlacklistRelease);
      const saved = await repo.save(
        repo.create({
          phoneE164: lead.phone,
          leadId: lead.id,
          leadIds: ids,
          rejections: ids.length,
          reason,
          actorId: String(actorId),
        }),
      );
      const history = m.getRepository(LeadHistory);
      await history.save(
        history.create({
          leadId: lead.id,
          fromStatus: lead.status,
          toStatus: lead.status,
          actorId: String(actorId),
          field: 'blacklist_release',
          oldValue: { rejections: ids.length, leadIds: ids },
          newValue: { rejections: 0 },
          note: `Qora ro‘yxatdan qo‘lda chiqarildi (${ids.length} marta rad etgan): ${reason}`,
        }),
      );
      return {
        id: String(saved.id),
        leadId: lead.id,
        phoneMasked: maskPhone(lead.phone),
        rejections: ids.length,
        releasedLeadIds: ids,
        reason,
        releasedAt: new Date(saved.createdAt).toISOString(),
      };
    });
  }
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}
