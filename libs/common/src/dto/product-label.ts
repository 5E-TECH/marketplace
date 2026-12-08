/** Birinchi tovar nomining eng ko‘p uzunligi (« +N» qo‘shilgandan keyin ham ustun — VARCHAR(300) — sig‘adi). */
const FIRST_NAME_MAX = 255;

/**
 * FE-19: posilka tavsifi — buyurtmaning birinchi tovari (tovar qatorlari tartibida), ko‘p qatorli buyurtmada « +N»
 * (N — qolgan qatorlar soni), masalan `Simsiz quloqchin +1`. Checkout (Elchi tekshiruvi) va finance (`order_fact`)
 * bir qoida bilan yozadi. Nom bo‘sh bo‘lsa — null.
 */
export function productLabel(
  name: string | null | undefined,
  lines: number,
): string | null {
  const first = String(name ?? '')
    .trim()
    .slice(0, FIRST_NAME_MAX)
    .trim();
  if (!first) return null;
  // SQL COUNT satr bo‘lib kelishi mumkin ('2') — son qilib olinadi; noto‘g‘ri qiymatda « +N» qo‘shilmaydi
  const count = Number(lines);
  const others = Number.isSafeInteger(count) ? count - 1 : 0;
  return others > 0 ? `${first} +${others}` : first;
}
