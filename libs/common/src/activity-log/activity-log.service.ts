import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { ActivityLog } from './activity-log.entity';

export interface ActivityLogInput {
  actorId?: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  meta?: unknown;
}

/** Audit filtri: ekran (`list`) va eksport (BE-79) bir xil filtr bilan ishlaydi. */
export interface ActivityLogFilter {
  actorId?: string;
  action?: string;
  /** BE-27: ob’ekt turi va ID si bo‘yicha (masalan, «shu mahsulot auditi» — FE-12). */
  entityType?: string;
  entityId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface ActivityLogQuery extends ActivityLogFilter {
  page?: number;
  limit?: number;
}

const BIGINT_ID = /^[1-9]\d{0,18}$/;
const BIGINT_MAX = BigInt('9223372036854775807');
const isBigintId = (value: unknown): boolean => {
  const text =
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return BIGINT_ID.test(text) && BigInt(text) <= BIGINT_MAX;
};

@Injectable()
export class ActivityLogService {
  constructor(
    @InjectRepository(ActivityLog)
    private readonly repo: Repository<ActivityLog>,
  ) {}

  log(input: ActivityLogInput): Promise<ActivityLog> {
    return this.repo.save(this.repo.create(input));
  }

  /** C6.3 — audit jurnalini actor/action/sana bo'yicha o'qish. */
  async list(query: ActivityLogQuery) {
    const page = Math.max(1, Number(query?.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query?.limit ?? 20)));
    if (
      !Number.isSafeInteger(page) ||
      !Number.isInteger(limit) ||
      !Number.isSafeInteger((page - 1) * limit)
    ) {
      throw new BadRequestException('Sahifalash qiymatlari noto‘g‘ri');
    }
    const qb = this.filtered(query);
    qb.orderBy('log.created_at', 'DESC')
      .addOrderBy('log.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /**
   * BE-79 (TC1): eksportga tushadigan yozuvlar soni — ekran (`list`) filtri bilan, eksport so‘ralgan vaqtgacha
   * (`until`) yozilganlar. Shu vaqtgacha ekrandagi `total` bilan bir xil.
   */
  async exportCount(query: ActivityLogFilter, until: Date): Promise<number> {
    return this.untilFiltered(query, until).getCount();
  }

  /**
   * BE-79: eksport bo‘lagi — ekran tartibida (yangisi tepada: vaqt, keyin ID). Keyingi bo‘lak `afterId` yozuvidan
   * keyin boshlanadi (kursor — shu yozuvning bazadagi aniq vaqti, mikrosekundlari bilan).
   */
  async exportChunk(
    query: ActivityLogFilter,
    until: Date,
    afterId: string | null,
    size: number,
  ): Promise<ActivityLog[]> {
    if (afterId !== null && !isBigintId(afterId))
      throw new BadRequestException('afterId musbat bigint bo‘lishi kerak');
    const qb = this.untilFiltered(query, until)
      .orderBy('log.created_at', 'DESC')
      .addOrderBy('log.id', 'DESC')
      .take(size);
    if (afterId)
      qb.andWhere(
        `(log.created_at, log.id) < (SELECT c.created_at, c.id FROM ${this.repo.metadata.tablePath} c WHERE c.id = :afterId)`,
        { afterId },
      );
    return qb.getMany();
  }

  private untilFiltered(
    query: ActivityLogFilter,
    until: Date,
  ): SelectQueryBuilder<ActivityLog> {
    if (!(until instanceof Date) || !Number.isFinite(until.getTime()))
      throw new BadRequestException('until vaqti noto‘g‘ri');
    return this.filtered(query).andWhere('log.created_at <= :until', {
      until,
    });
  }

  /** Ekran va eksport filtri (BE-79 TC1: ikkalasi shu bitta joydan). Noto‘g‘ri qiymat bazaga yetib bormaydi. */
  private filtered(query: ActivityLogFilter): SelectQueryBuilder<ActivityLog> {
    if (query?.actorId !== undefined && !isBigintId(query.actorId)) {
      throw new BadRequestException('actorId musbat bigint bo‘lishi kerak');
    }
    const dateFrom = query?.dateFrom ? new Date(query.dateFrom) : undefined;
    const dateTo = query?.dateTo ? new Date(query.dateTo) : undefined;
    // PostgreSQL mikrosekundlarni saqlaydi: butun kun uchun keyingi kun
    // boshlanishidan kichik qiymatlarni olamiz, oxirgi millisekund bilan cheklamaymiz.
    const dateToIsDay = query?.dateTo?.length === 10;
    if (dateTo && dateToIsDay) dateTo.setUTCDate(dateTo.getUTCDate() + 1);
    if (
      (dateFrom && !Number.isFinite(dateFrom.getTime())) ||
      (dateTo && !Number.isFinite(dateTo.getTime())) ||
      (dateFrom &&
        dateTo &&
        (dateToIsDay ? dateFrom >= dateTo : dateFrom > dateTo))
    ) {
      throw new BadRequestException('Sana oralig‘i noto‘g‘ri');
    }
    const qb = this.repo
      .createQueryBuilder('log')
      .where('log.is_deleted = FALSE');

    if (query?.actorId) {
      qb.andWhere('log.actor_id = :actorId', { actorId: query.actorId });
    }
    if (query?.action?.trim()) {
      qb.andWhere('log.action = :action', { action: query.action.trim() });
    }
    if (query?.entityType?.trim()) {
      // aniq moslik — (entity_type, entity_id) indeksi ishlaydi; turlar gateway’dagi kabi: Product, User, FinanceSetting
      qb.andWhere('log.entity_type = :entityType', {
        entityType: query.entityType.trim(),
      });
    }
    if (query?.entityId?.trim()) {
      qb.andWhere('log.entity_id = :entityId', {
        entityId: query.entityId.trim(),
      });
    }
    if (dateFrom) {
      qb.andWhere('log.created_at >= :dateFrom', {
        dateFrom,
      });
    }
    if (dateTo) {
      qb.andWhere(`log.created_at ${dateToIsDay ? '<' : '<='} :dateTo`, {
        dateTo,
      });
    }
    return qb;
  }
}
