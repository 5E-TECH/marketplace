import { UserNameRow, UserNamesClient } from '@app/common';

/** Farqi yopilgan qator: sverka posilkasi yoki Elchi tekshiruvi qatori (`resolution.by` — xodim ID si). */
interface Resolvable {
  resolution: { by: string; byName?: string | null } | null;
}

/**
 * FE-19 §2 (R9): farqni yopgan xodimning ismi — `resolution.byName` (identity, bir sahifaga bitta so‘rov). Ism —
 * ko‘rinish ma’lumoti: topilmasa, ism bo‘sh bo‘lsa yoki identity javob bermasa (1,5 s) — null, javob baribir
 * qaytadi. Yopilgan qator bo‘lmasa identity’ga so‘rov yo‘q.
 */
export async function withResolverNames<T extends Resolvable>(
  names: UserNamesClient,
  items: T[],
): Promise<T[]> {
  if (!items.some((item) => item.resolution)) return items;
  const ids = items
    .map((item) => item.resolution?.by)
    .filter((id): id is string => !!id);
  const rows = ids.length
    ? await names.lookup(ids)
    : new Map<string, UserNameRow>();
  return items.map((item) =>
    item.resolution
      ? {
          ...item,
          resolution: {
            ...item.resolution,
            byName: rows.get(String(item.resolution.by))?.name || null,
          },
        }
      : item,
  );
}

/** Bitta qator (yopish javobi) uchun — `withResolverNames` bilan bir xil qoida. */
export async function withResolverName<T extends Resolvable>(
  names: UserNamesClient,
  item: T,
): Promise<T> {
  const [named] = await withResolverNames(names, [item]);
  return named;
}
