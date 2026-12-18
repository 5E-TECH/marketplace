import { In, Repository } from 'typeorm';
import { Click, Lead } from './entities';

export interface StreamCounts {
  clicks: number;
  leads: number;
}

/**
 * Sahifa bo‘yicha hamma vaqtdagi kliklar va lidlar (o‘chirilgan lid sanalmaydi). Natija `streamIds` tartibida;
 * ma’lumoti yo‘q sahifa — nol. Sotuvchi «Mening sahifalarim» (BE-11) va admin sahifalar ro‘yxati (BE-55) bir xil.
 */
export async function streamCounts(
  clicks: Repository<Click>,
  leads: Repository<Lead>,
  streamIds: string[],
): Promise<StreamCounts[]> {
  if (!streamIds.length) return [];
  const [clickRows, leadRows] = await Promise.all([
    clicks
      .createQueryBuilder('c')
      .select('c.stream_id', 'streamId')
      .addSelect('COUNT(*)::int', 'n')
      .where({ streamId: In(streamIds) })
      .groupBy('c.stream_id')
      .getRawMany<{ streamId: string; n: number }>(),
    leads
      .createQueryBuilder('l')
      .select('l.stream_id', 'streamId')
      .addSelect('COUNT(*)::int', 'n')
      .where({ streamId: In(streamIds), isDeleted: false })
      .groupBy('l.stream_id')
      .getRawMany<{ streamId: string; n: number }>(),
  ]);
  const clickBy = new Map(clickRows.map((r) => [String(r.streamId), r.n]));
  const leadBy = new Map(leadRows.map((r) => [String(r.streamId), r.n]));
  return streamIds.map((id) => ({
    clicks: clickBy.get(String(id)) ?? 0,
    leads: leadBy.get(String(id)) ?? 0,
  }));
}
