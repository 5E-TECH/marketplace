import { UserNamesClient } from '@app/common';

/** catalog admin javobidagi foydalanuvchi ID lari (`select: false` ustunlar — faqat admin ro‘yxati va kartasi). */
export interface ProductPeopleIds {
  statusChangedById?: string | null;
  createdById?: string | null;
}

export type WithProductPeople<T> = T & {
  statusChangedBy: string | null;
  createdByName: string | null;
};

/**
 * BE-25 (FE-12 §1, FE-25 §9): admin mahsulot ro‘yxati va kartasiga — holatni o‘zgartirgan va kiritgan foydalanuvchi
 * ismi (identity, bir sahifaga bitta so‘rov). Ism — ko‘rinish ma’lumoti: identity javob bermasa (1,5 s) yoki ID yo‘q
 * (tizim, eski yozuv) — null, javob baribir qaytadi. Optovik kabinetiga chiqmaydi.
 */
export async function withProductPeople<T extends ProductPeopleIds>(
  names: UserNamesClient,
  items: T[],
): Promise<Array<WithProductPeople<T>>> {
  const rows = await names.lookup(
    items.flatMap((item) => [item.statusChangedById, item.createdById]),
  );
  const nameOf = (id: string | null | undefined) =>
    id ? (rows.get(String(id))?.name ?? null) : null;
  return items.map((item) => ({
    ...item,
    statusChangedBy: nameOf(item.statusChangedById),
    createdByName: nameOf(item.createdById),
  }));
}
