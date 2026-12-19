import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  BroadcastContact,
  isLeadBigintId,
  Role,
  SellerSegmentIdentityQuery,
} from '@app/common';
import { In, Repository } from 'typeorm';
import { User } from '../entities/user.entity';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Lid tomonidan keladigan `ids` / `excludeIds` chegarasi (oshsa — 400). */
export const SEGMENT_FILTER_IDS_MAX = 100_000;
/** Bir bo‘lak aloqasi (notification 50 tadan so‘raydi). */
export const CONTACTS_BATCH_MAX = 500;

const bad = (message: string) => new BadRequestException(message);

/** Toshkent kuni (UTC+5, yozgi vaqt yo‘q) boshlanishi; `addDays` — shuncha kun keyingisi. */
function tashkentDayStart(value: unknown, field: string, addDays = 0): Date {
  const day = String(value);
  const at = new Date(`${day}T00:00:00+05:00`);
  if (!DAY.test(day) || Number.isNaN(at.getTime()))
    throw bad(`${field} YYYY-MM-DD sana bo‘lsin`);
  return new Date(at.getTime() + addDays * DAY_MS);
}

function idList(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value)) throw bad(`${field} ro‘yxat bo‘lsin`);
  if (value.length > max) throw bad(`${field} ${max} tadan oshmasin`);
  const ids = value.map(String);
  if (!ids.every(isLeadBigintId)) throw bad(`${field} musbat sonlar bo‘lsin`);
  return [...new Set(ids)];
}

/**
 * Ommaviy xabar qabul qiluvchilari. BE-87 (ADM-7): faqat sotuvchilar (AFFILIATE) — faol, bloklanmagan,
 * o‘chirilmagan; segmentning identity qismi — ro‘yxatdan o‘tgan sana (Toshkent kuni) va lid tomonidan kelgan
 * `ids` / `excludeIds`. Platforma xodimlari va optoviklar kirmaydi. Aloqa (telefon, e-pochta) yuborish paytida
 * bo‘lak-bo‘lak beriladi — shu orada bloklangan sotuvchiga xabar ketmaydi.
 */
@Injectable()
export class BroadcastRecipientsService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  /** Segmentdagi sotuvchilar id’lari, o‘sish tartibida (son bo‘yicha). */
  async segment(input: unknown): Promise<{ ids: string[] }> {
    const query = (input ?? {}) as SellerSegmentIdentityQuery;
    const from =
      query.registeredFrom == null
        ? null
        : tashkentDayStart(query.registeredFrom, 'registeredFrom');
    const to =
      query.registeredTo == null
        ? null
        : tashkentDayStart(query.registeredTo, 'registeredTo', 1);
    if (from && to && from >= to)
      throw bad('registeredFrom registeredTo dan katta bo‘lmasin');
    const only =
      query.ids == null
        ? null
        : idList(query.ids, 'ids', SEGMENT_FILTER_IDS_MAX);
    const exclude =
      query.excludeIds == null
        ? []
        : idList(query.excludeIds, 'excludeIds', SEGMENT_FILTER_IDS_MAX);
    if (only && !only.length) return { ids: [] };

    const qb = this.base('u').select('u.id', 'id');
    if (from) qb.andWhere('u.createdAt >= :from', { from });
    if (to) qb.andWhere('u.createdAt < :to', { to });
    if (only) qb.andWhere('u.id = ANY(:only::bigint[])', { only });
    if (exclude.length)
      qb.andWhere('NOT (u.id = ANY(:exclude::bigint[]))', { exclude });
    const rows = await qb.orderBy('u.id', 'ASC').getRawMany<{ id: string }>();
    return { ids: rows.map((row) => String(row.id)) };
  }

  /** Bo‘lakdagi sotuvchilar aloqasi — faqat hali faol, bloklanmagan, o‘chirilmaganlari. */
  async contacts(input: unknown): Promise<BroadcastContact[]> {
    const ids = idList(
      (input as { ids?: unknown } | null)?.ids,
      'ids',
      CONTACTS_BATCH_MAX,
    );
    if (!ids.length) return [];
    const rows = await this.users.find({
      select: { id: true, phone: true, email: true },
      where: {
        id: In(ids),
        role: Role.AFFILIATE,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      },
      order: { id: 'ASC' },
    });
    return rows.map((row) => ({
      id: String(row.id),
      phone: row.phone,
      email: row.email ?? null,
    }));
  }

  private base(alias: string) {
    return this.users
      .createQueryBuilder(alias)
      .where(`${alias}.role = :role`, { role: Role.AFFILIATE })
      .andWhere(`${alias}.isActive = true`)
      .andWhere(`${alias}.isBlocked = false`)
      .andWhere(`${alias}.isDeleted = false`);
  }
}
