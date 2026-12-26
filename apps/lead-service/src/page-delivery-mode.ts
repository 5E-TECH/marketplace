import { CatalogOfferSnapshot, DeliveryDisplayMode } from '@app/common';
import { effectiveSalePrice } from './offer-math';

/**
 * BE-102: sinovdagi sahifa uchun offer — tasdiqlangan va eng katta narx rejim farqiga (`priceAdd`) suriladi,
 * ko‘rinadigan yetkazish shu rejimniki. Sotuvchi ustamasi (sotuv − tasdiqlangan) o‘zgarmaydi [taklif].
 * Rejim yo‘q yoki katalog rejim qiymatini bermagan bo‘lsa — offer o‘zgarmaydi (sukut rejimi).
 */
export function offerInMode(
  offer: CatalogOfferSnapshot,
  mode: DeliveryDisplayMode | null | undefined,
): CatalogOfferSnapshot {
  const view = mode ? offer.deliveryModes?.[mode] : undefined;
  if (!view || offer.approvedPrice === null) return offer;
  return {
    ...offer,
    approvedPrice: offer.approvedPrice + view.priceAdd,
    maxSalePrice:
      offer.maxSalePrice === null ? null : offer.maxSalePrice + view.priceAdd,
    centerDeliveryFee: view.centerDeliveryFee,
    addressDeliveryFee: view.addressDeliveryFee,
  };
}

/** Sahifa narxi shu rejimda: sotuvchi tanlagan narx + rejim farqi, katalogning surilgan chegaralari ichida. */
export function salePriceInMode(
  storedPrice: number,
  offer: CatalogOfferSnapshot,
  mode: DeliveryDisplayMode | null | undefined,
): number {
  const view = mode ? offer.deliveryModes?.[mode] : undefined;
  const shifted = offerInMode(offer, mode);
  return effectiveSalePrice(
    storedPrice + (view && offer.approvedPrice !== null ? view.priceAdd : 0),
    shifted,
  );
}
