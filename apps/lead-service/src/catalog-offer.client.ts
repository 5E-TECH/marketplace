import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  CatalogOfferListQuery,
  CatalogOfferSnapshot,
  CatalogOrderSnapshotItem,
  CatalogOrderSnapshotMany,
  LEAD_CATALOG_RPC,
  LEAD_ORDER_RPC,
  RmqClient,
  sendRpc,
} from '@app/common';

/**
 * Katalogdan offer ma’lumoti (BE-11). Katalog handlerlari — BE-07, BE-09 (Dilshod).
 * `timeoutMs` — faqat ko‘rsatish uchun (lid kartasi va ro‘yxati): berilmasa `RPC_TIMEOUT_MS`. Javobi saqlanadigan yoki
 * qarorga ta’sir qiladigan chaqiruvda (tasdiq, tovar qo‘shish, lid qabuli, `/quote`) qisqartirilmaydi — sekin
 * katalogda tekshiruv o‘tkazib yuborilmasin.
 */
@Injectable()
export class CatalogOfferClient {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  get(
    productId: string,
    timeoutMs?: number,
  ): Promise<CatalogOfferSnapshot | null> {
    return sendRpc(
      this.catalog,
      { cmd: LEAD_CATALOG_RPC.OFFER_GET },
      { productId },
      timeoutMs,
    );
  }

  list(
    query: CatalogOfferListQuery,
    timeoutMs?: number,
  ): Promise<CatalogOfferSnapshot[]> {
    return sendRpc(
      this.catalog,
      { cmd: LEAD_CATALOG_RPC.OFFER_LIST },
      query,
      timeoutMs,
    );
  }

  /** BE-34: saytdan buyurtma SMS matni uchun posilka yetkazishi — buyurtma bilan bir xil hisob. */
  orderSnapshotMany(
    items: CatalogOrderSnapshotItem[],
    whereDeliver: string,
    timeoutMs?: number,
  ): Promise<CatalogOrderSnapshotMany> {
    return sendRpc(
      this.catalog,
      { cmd: LEAD_ORDER_RPC.CATALOG_SNAPSHOT_MANY },
      { items, whereDeliver },
      timeoutMs,
    );
  }
}
