import { ServiceUnavailableException } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  CATALOG_DISPLAY_LOOKUP,
  CATALOG_WHOLESALER_PAYMENT_DETAILS,
  CatalogDisplayLookupResult,
  LegalPartyDto,
  sendRpc,
  WholesalerPaymentDetails,
} from '@app/common';

export const CATALOG_UNAVAILABLE =
  'Katalog javob bermadi — nom va rekvizitsiz fayl berilmaydi, qayta urinib ko‘ring';

/**
 * Komitent rekvizitlari va tovar nomlari katalogdan — joriy qiymat (katalogda tarix yo‘q). Katalog javob bermasa —
 * 503. Faqat hujjatga kerakli maydonlar olinadi: bank hisobi, MFO va bank nomi (ichki RPC da bor) javobga chiqmaydi.
 */
export async function legalParties(
  catalog: ClientProxy,
  ids: string[],
  timeoutMs?: number,
): Promise<Map<string, LegalPartyDto>> {
  if (!ids.length) return new Map();
  const details = await ask<WholesalerPaymentDetails[]>(
    catalog,
    CATALOG_WHOLESALER_PAYMENT_DETAILS,
    { ids },
    timeoutMs,
  );
  const parties = new Map<string, LegalPartyDto>(
    details.map((d) => [
      String(d.id),
      {
        id: String(d.id),
        name: d.name?.trim() || null,
        tin: d.tin?.trim() || null,
        contractNumber: d.contractNumber?.trim() || null,
        contractDate: d.contractDate ?? null,
      },
    ]),
  );
  // O‘chirilgan optovik rekvizitlar ro‘yxatida yo‘q, lekin nomi bor — eski davr hujjati nomsiz qolmasin
  const missing = ids.filter((id) => !parties.has(id));
  if (missing.length) {
    const { shops } = await ask<CatalogDisplayLookupResult>(
      catalog,
      CATALOG_DISPLAY_LOOKUP,
      { shopIds: missing },
      timeoutMs,
    );
    for (const shop of shops)
      parties.set(String(shop.id), {
        id: String(shop.id),
        name: shop.name?.trim() || null,
        tin: null,
        contractNumber: null,
        contractDate: null,
      });
  }
  return parties;
}

/** Tovar nomlarini `names` ga qo‘shadi (borlari qayta so‘ralmaydi). */
export async function loadProductNames(
  catalog: ClientProxy,
  ids: Array<string | null>,
  names: Map<string, string | null>,
  timeoutMs?: number,
): Promise<void> {
  const missing = [
    ...new Set(ids.filter((id): id is string => !!id && !names.has(id))),
  ];
  if (!missing.length) return;
  const { products } = await ask<CatalogDisplayLookupResult>(
    catalog,
    CATALOG_DISPLAY_LOOKUP,
    { productIds: missing },
    timeoutMs,
  );
  for (const id of missing) names.set(id, null);
  for (const p of products) names.set(String(p.id), p.name?.trim() || null);
}

async function ask<T>(
  catalog: ClientProxy,
  cmd: string,
  data: unknown,
  timeoutMs?: number,
): Promise<T> {
  try {
    return await sendRpc<T>(catalog, { cmd }, data, timeoutMs);
  } catch {
    throw new ServiceUnavailableException(CATALOG_UNAVAILABLE);
  }
}
