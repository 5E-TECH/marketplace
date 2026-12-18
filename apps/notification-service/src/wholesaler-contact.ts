import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { sendRpc } from '@app/common';

/** Optovik (`catalog.shop`): telefon va kabinet egasi (BE-30 gacha egasi yo‘q — faqat SMS). */
export interface WholesalerContact {
  id: string;
  name: string | null;
  phone: string | null;
  ownerUserId: string | null;
}

/**
 * Optovik kontakti (`catalog.shop.get-by-id`). Optovik yo‘q (4xx) — null, xabar tashlanadi; katalog ishlamasa — xato
 * qaytadi (notification navbatida qayta urinish yo‘q — hodisa DLQ ga, `ops:rmq-dlq-replay` bilan qaytariladi).
 * Kabinet xabarlari (BE-47) va optovikka topshirish xabarlari (BE-57) uchun umumiy.
 */
export async function wholesalerContact(
  catalog: ClientProxy,
  id: string,
  logger: Logger,
): Promise<WholesalerContact | null> {
  try {
    const shop = await sendRpc<WholesalerContact>(
      catalog,
      { cmd: 'catalog.shop.get-by-id' },
      { shopId: String(id) },
    );
    return {
      id: String(shop.id),
      name: shop.name ?? null,
      phone: shop.phone ?? null,
      ownerUserId: shop.ownerUserId == null ? null : String(shop.ownerUserId),
    };
  } catch (error) {
    const status = Number((error as { status?: number })?.status ?? 0);
    if (status >= 400 && status < 500) {
      logger.warn(`Optovik topilmadi (${id})`);
      return null;
    }
    throw error;
  }
}
