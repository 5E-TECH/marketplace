import { EntityManager } from 'typeorm';
import { ProductBannedMarkDto } from '@app/common';

export interface BannedCategoryRow {
  id: string;
  name: string;
  reason: string;
  categoryId: string;
}

export interface CategoryParentRow {
  id: string;
  parentId: string | null;
}

/**
 * BE-64 (TC4): toifa taqiqlangan bo‘lsa — shu toifa va ichki toifalaridagi mahsulot belgi bilan chiqadi. Eng yaqin
 * taqiqlangan ota toifa olinadi (toifa belgilari kabi meros, `category-flags.ts`); sikl bo‘lsa to‘xtaydi.
 */
export function resolveBannedCategories(
  categories: CategoryParentRow[],
  banned: BannedCategoryRow[],
): (categoryId: string | null | undefined) => ProductBannedMarkDto | null {
  if (!banned.length) return () => null;
  const parentOf = new Map(
    categories.map((row) => [
      String(row.id),
      row.parentId ? String(row.parentId) : null,
    ]),
  );
  const byCategory = new Map(
    banned.map((row) => [
      String(row.categoryId),
      {
        id: String(row.id),
        name: row.name,
        reason: row.reason,
        categoryId: String(row.categoryId),
      },
    ]),
  );
  const cache = new Map<string, ProductBannedMarkDto | null>();
  return (categoryId) => {
    if (!categoryId) return null;
    const start = String(categoryId);
    if (cache.has(start)) return cache.get(start)!;
    let mark: ProductBannedMarkDto | null = null;
    const seen = new Set<string>();
    for (
      let id: string | null | undefined = start;
      id && !seen.has(id);
      id = parentOf.get(id)
    ) {
      seen.add(id);
      mark = byCategory.get(id) ?? null;
      if (mark) break;
    }
    cache.set(start, mark);
    return mark;
  };
}

/** Faol (o‘chirilmagan) toifali yozuvlar; yo‘q bo‘lsa toifalar o‘qilmaydi (EQ-10 kelguncha ro‘yxat bo‘sh). */
export async function loadBannedCategories(
  manager: EntityManager,
): Promise<
  (categoryId: string | null | undefined) => ProductBannedMarkDto | null
> {
  const banned = (await manager.query(
    `SELECT id::text AS id, name, reason, category_id::text AS "categoryId"
       FROM catalog.banned_item
      WHERE NOT is_deleted AND category_id IS NOT NULL`,
  )) as BannedCategoryRow[];
  if (!banned.length) return () => null;
  const categories = (await manager.query(
    `SELECT id::text AS id, parent_id::text AS "parentId" FROM catalog.category`,
  )) as CategoryParentRow[];
  return resolveBannedCategories(categories, banned);
}
