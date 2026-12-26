import { EntityManager } from 'typeorm';
import { LeadOrderStatus, OrderParcelPart } from '@app/common';

/**
 * BE-95 (TZ 6.5 BUY-5): og‘ir buyurtmani ikki posilkaga bo‘lish.
 *
 * Chegara — `ORDER_SPLIT_WEIGHT_GRAMS` sozlamasi (EQ-28 javobi kutilmoqda). Bo‘sh yoki noto‘g‘ri — bo‘linmaydi
 * (BE-95 gacha bo‘lgan xatti-harakat). Bo‘lish buyurtma yaratilganda (operator tasdig‘idan keyin) — Elchi posilkasi
 * shu zahoti navbatga tushadi, qadoqlashgacha kutilmaydi.
 */
export const ORDER_SPLIT_WEIGHT_ENV = 'ORDER_SPLIT_WEIGHT_GRAMS';

/** Bo‘lingan buyurtmadagi posilkalar soni (BUY-5: ikki posilka). */
export const SPLIT_PARCEL_COUNT = 2;

/** Sozlamadagi chegara, gramm; yo‘q, bo‘sh yoki musbat butun son emas — null (bo‘linmaydi). */
export function splitWeightLimit(
  env: Record<string, string | undefined> = process.env,
): number | null {
  const raw = String(env[ORDER_SPLIT_WEIGHT_ENV] ?? '').trim();
  // Joi tekshiruvi bilan bir xil: butun son (masalan, «20000.0» ham), 1 dan katta
  const value = raw ? Number(raw) : NaN;
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

export interface SplitLineInput {
  /** Bitta dona og‘irligi, gramm (katalogdan; yo‘q bo‘lsa 0). */
  weightGrams: number;
  quantity: number;
}

/** Posilkadagi tovar qatori: buyurtma qatori indeksi va shu posilkaga tushgan dona. */
export interface SplitShare {
  index: number;
  quantity: number;
}

/**
 * Bo‘lish rejasi [taklif]: jami og‘irlik chegaradan oshsa (va kamida 2 dona bo‘lsa) — ikki posilka. Donalar og‘iridan
 * boshlab navbat bilan yengil posilkaga tushadi (teng bo‘lsa — 1-posilkaga): ikki posilka og‘irligi imkon qadar teng,
 * bitta qatorning donalari ikki posilkaga bo‘linishi mumkin. Har posilkada qatorlar buyurtmadagi tartibda.
 * Bo‘linmasa — null.
 */
export function planParcelSplit(
  lines: readonly SplitLineInput[],
  limitGrams: number | null,
): SplitShare[][] | null {
  if (!limitGrams) return null;
  const weightOf = (line: SplitLineInput) =>
    Math.max(0, Number(line.weightGrams) || 0);
  const total = lines.reduce(
    (sum, line) => sum + weightOf(line) * line.quantity,
    0,
  );
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  if (total <= limitGrams || units < SPLIT_PARCEL_COUNT) return null;
  const order = lines
    .map((line, index) => ({ index, weight: weightOf(line) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  const weights = new Array<number>(SPLIT_PARCEL_COUNT).fill(0);
  const counts = new Array<number>(SPLIT_PARCEL_COUNT).fill(0);
  const shares = Array.from(
    { length: SPLIT_PARCEL_COUNT },
    () => new Map<number, number>(),
  );
  for (const { index, weight } of order)
    for (let unit = 0; unit < lines[index].quantity; unit++) {
      // yengil posilka; og‘irlik teng bo‘lsa (masalan, og‘irliksiz tovar) — kam donali, so‘ng 1-posilka
      let target = 0;
      for (let p = 1; p < SPLIT_PARCEL_COUNT; p++)
        if (
          weights[p] < weights[target] ||
          (weights[p] === weights[target] && counts[p] < counts[target])
        )
          target = p;
      weights[target] += weight;
      counts[target] += 1;
      shares[target].set(index, (shares[target].get(index) ?? 0) + 1);
    }
  if (shares.some((share) => share.size === 0)) return null;
  return shares.map((share) =>
    [...share.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, quantity]) => ({ index, quantity })),
  );
}

/**
 * Posilkalar puli [taklif]: har posilkada o‘z tovarlari summasi, yetkazish haqi — 1-posilkada. COD jami buyurtma COD
 * iga teng (farq bo‘lsa 1-posilkaga).
 */
export function splitParcelMoney(
  goods: number[],
  deliveryFee: number,
  orderCod: number,
): Array<{ subtotal: number; deliveryFee: number; cod: number }> {
  const parts = goods.map((subtotal, index) => ({
    subtotal,
    deliveryFee: index === 0 ? deliveryFee : 0,
    cod: subtotal + (index === 0 ? deliveryFee : 0),
  }));
  const rest = parts.slice(1).reduce((sum, part) => sum + part.cod, 0);
  parts[0].cod = orderCod - rest;
  return parts;
}

/** Elchi olib kelgan oldinga holatlar tartibi — bo‘lingan buyurtma eng orqadagi posilka bo‘yicha yuradi. */
const PROGRESS: readonly LeadOrderStatus[] = [
  LeadOrderStatus.IN_TRANSIT,
  LeadOrderStatus.DELIVERED,
  LeadOrderStatus.REMITTED,
];

const rankOf = (status: LeadOrderStatus | null | undefined) =>
  status ? PROGRESS.indexOf(status) : -1;

/** Posilka necha bo‘lakli buyurtmaga tegishli (1 — bo‘linmagan). */
export async function parcelCountOf(
  manager: EntityManager,
  orderId: string,
): Promise<number> {
  const [row] = (await manager.query(
    `SELECT COALESCE(MAX(parcel_count), 1)::int AS count
       FROM checkout.parcel WHERE sales_order_id = $1`,
    [orderId],
  )) as Array<{ count: number }>;
  return Number(row?.count ?? 1);
}

/**
 * Elchi webhooki (BE-21) bo‘lingan buyurtma uchun: oldinga holat (yo‘lda, yetkazildi, pul o‘tkazildi) avval shu
 * posilkaga yoziladi, buyurtma esa ENG ORQADA qolgan posilka holatiga o‘tadi [taklif: ikkalasi yetkazilganda
 * «Yetkazildi»; qoida EQ-28 dan keyin aniqlashadi]. Ikkinchi posilkadan hali xabar bo‘lmasa — null (holatga ta’siri
 * yo‘q, NOOP). Boshqa maqsadlar (rad, qaytish, bekor) va bo‘linmagan buyurtma — o‘zgarmaydi.
 * Chaqiruvchi buyurtma qatorini qulflagan bo‘lishi kerak (posilkalar shu qulf ostida).
 */
export async function gateSplitTarget(
  manager: EntityManager,
  input: {
    orderId: string;
    parcelId: string;
    target: LeadOrderStatus | null;
    /** Buyurtmaning hozirgi holati. */
    current: LeadOrderStatus;
  },
): Promise<LeadOrderStatus | null> {
  const { orderId, parcelId, target, current } = input;
  if (target === LeadOrderStatus.CANCELLED)
    // bitta posilka allaqachon Elchi’da — buyurtma bekor qilinmaydi (band bo‘shab qolmasin); holat o‘zgarmaydi
    return (await splitPartlyHandedOver(manager, orderId)) ? null : target;
  if (rankOf(target) < 0) return target;
  if ((await parcelCountOf(manager, orderId)) < 2) return target;
  // posilka holati faqat oldinga (kech kelgan «yo‘lda» yetkazilganini orqaga surmaydi)
  await manager.query(
    `UPDATE checkout.parcel
        SET elchi_progress = $2, updated_at = now()
      WHERE id = $1
        AND COALESCE(array_position($3::text[], elchi_progress), 0) < array_position($3::text[], $2::text)`,
    [parcelId, target, PROGRESS],
  );
  const rows = (await manager.query(
    `SELECT elchi_progress AS progress FROM checkout.parcel
      WHERE sales_order_id = $1 ORDER BY parcel_seq`,
    [orderId],
  )) as Array<{ progress: LeadOrderStatus | null }>;
  const slowest = Math.min(...rows.map((row) => rankOf(row.progress)));
  if (slowest < 0) return null;
  // buyurtma allaqachon shu bosqichda yoki oldinda (admin yoki qaytarish rad etilganda qo‘yilgan) — orqaga emas, NOOP
  if (rankOf(current) >= slowest) return current;
  return PROGRESS[slowest];
}

/**
 * Bo‘lingan buyurtmaning bir posilkasi Elchi’ga topshirilgan (vazifa HANDED_OVER), buyurtma esa hali «Qadoqlandi» —
 * bekor qilish rad etiladi: band butunicha bo‘shab, Elchi’dagi tovar «omborda» bo‘lib qolardi [taklif; ega qarori].
 */
export async function splitPartlyHandedOver(
  manager: EntityManager,
  orderId: string,
): Promise<boolean> {
  const rows = (await manager.query(
    `SELECT 1 FROM checkout.fulfillment_task t
       JOIN checkout.parcel p ON p.id = t.parcel_id
      WHERE t.order_id = $1 AND p.parcel_count > 1 AND t.status = 'HANDED_OVER'
      LIMIT 1`,
    [orderId],
  )) as unknown[];
  return rows.length > 0;
}

export interface ParcelPaid {
  elchiStatus: 'paid' | 'partly_paid';
  collectedFromCustomer: number;
  elchiFee: number;
  marketPaidAmount: number;
}

/**
 * Elchi pul xabari (`paid` / `partly_paid`) bo‘lingan buyurtmada: summa shu posilkaga yoziladi, moliyaga esa buyurtma
 * bo‘yicha BITTA yig‘ma summa — hamma posilka puli kelganda (moliya buyurtma kutgan summa bilan solishtiradi, BE-22;
 * moliya kodi o‘zgarmaydi). Natija: undefined — bo‘linmagan buyurtma (oldingi yo‘l); null — boshqa posilka puli
 * kutilmoqda (moliyaga hech narsa); aks holda — yig‘ma. Chaqiruvchi buyurtma qatorini qulflagan.
 */
export async function splitPaidTotal(
  manager: EntityManager,
  input: { orderId: string; shipmentId: string; paid: ParcelPaid },
): Promise<ParcelPaid | null | undefined> {
  const { orderId, shipmentId, paid } = input;
  if ((await parcelCountOf(manager, orderId)) < 2) return undefined;
  await manager.query(
    `UPDATE checkout.parcel SET elchi_paid = $3::jsonb, updated_at = now()
      WHERE sales_order_id = $1 AND elchi_shipment_id = $2::bigint`,
    [orderId, shipmentId, JSON.stringify(paid)],
  );
  const rows = (await manager.query(
    `SELECT elchi_paid AS paid FROM checkout.parcel
      WHERE sales_order_id = $1 ORDER BY parcel_seq`,
    [orderId],
  )) as Array<{ paid: ParcelPaid | null }>;
  if (rows.some((row) => !row.paid)) return null;
  const sum = (key: keyof Omit<ParcelPaid, 'elchiStatus'>) =>
    rows.reduce((total, row) => total + Number(row.paid![key] ?? 0), 0);
  return {
    elchiStatus: rows.every((row) => row.paid!.elchiStatus === 'paid')
      ? 'paid'
      : 'partly_paid',
    collectedFromCustomer: sum('collectedFromCustomer'),
    elchiFee: sum('elchiFee'),
    marketPaidAmount: sum('marketPaidAmount'),
  };
}

/**
 * Ombor (BE-19) bo‘lingan buyurtmada: buyurtma holati faqat hamma posilka shu bosqichga yetganda o‘zgaradi —
 * «Qadoqlandi» ikkala posilka qadoqlanganda, «Elchi’ga topshirildi» ikkalasi topshirilganda (band chiqimga bir marta).
 * `exceptTaskIds` — hozir shu bosqichga o‘tkazilayotgan vazifalar. Chaqiruvchi buyurtma qatorini qulflagan.
 */
export async function otherTasksBehind(
  manager: EntityManager,
  orderId: string,
  exceptTaskIds: string[],
  reached: readonly string[],
): Promise<boolean> {
  const rows = (await manager.query(
    `SELECT 1 FROM checkout.fulfillment_task
      WHERE order_id = $1 AND id <> ALL($2::bigint[])
        AND status <> ALL($3::text[]) AND status <> 'CANCELLED'
      LIMIT 1`,
    [orderId, exceptTaskIds, reached],
  )) as unknown[];
  return rows.length > 0;
}

/** Posilka tartib raqami matni: «1/2»; bo‘linmagan posilka — null. */
export function parcelLabel(seq: number, count: number): string | null {
  return count > 1 ? `${seq}/${count}` : null;
}

/**
 * `order.status.changed.parcels` (BE-95): bo‘lingan buyurtmaning har posilkasi tovarlari va COD i — Elchi har biriga
 * alohida posilka yaratadi. Bo‘linmagan buyurtma — undefined (hodisa shakli o‘zgarmaydi).
 */
export async function orderParcelParts<Item>(
  manager: EntityManager,
  orderId: string,
  itemsOf: (parcelId: string) => Promise<Item[]>,
): Promise<
  Array<Omit<OrderParcelPart, 'items'> & { items: Item[] }> | undefined
> {
  const parcels = (await manager.query(
    `SELECT id::text AS id, parcel_seq AS seq, parcel_count AS count,
            cod_amount::text AS cod, delivery_fee::text AS "deliveryFee"
       FROM checkout.parcel
      WHERE sales_order_id = $1 AND parcel_count > 1
      ORDER BY parcel_seq`,
    [orderId],
  )) as Array<{
    id: string;
    seq: number;
    count: number;
    cod: string | null;
    deliveryFee: string | null;
  }>;
  if (parcels.length < 2) return undefined;
  const parts: Array<Omit<OrderParcelPart, 'items'> & { items: Item[] }> = [];
  for (const parcel of parcels)
    parts.push({
      seq: Number(parcel.seq),
      count: Number(parcel.count),
      items: await itemsOf(parcel.id),
      codAmount: Number(parcel.cod ?? 0),
      deliveryCost: Number(parcel.deliveryFee ?? 0),
    });
  return parts;
}
