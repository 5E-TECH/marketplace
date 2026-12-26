import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  BACK_IN_STOCK_RPC,
  RpcHttpExceptionFilter,
  StorefrontProductsQueryDto,
} from '@app/common';
import { CollectionService } from './collection.service';
import { StorefrontService } from './storefront.service';

/** BE-34: asosiy sayt katalogi (ochiq). Eski do‘kon sahifalari (`storefront.shops.*`) BE-34 da olib tashlandi. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class StorefrontController {
  constructor(
    private readonly storefront: StorefrontService,
    private readonly collections: CollectionService,
  ) {}

  @MessagePattern({ cmd: 'storefront.products.list' })
  async list(@Payload() query: StorefrontProductsQueryDto) {
    // BE-136: «Hammasini ko‘rish» — to‘plam mahsulotlari katalogning qolgan filtrlari bilan
    const only = query?.collectionId
      ? await this.collections.activeProductIds(query.collectionId)
      : undefined;
    return this.storefront.listProducts(query ?? {}, only);
  }

  /** BE-136: «Qaytganda xabar bering» — saytda sotuvdagilar va qoldig‘i bor-yo‘qligi. */
  @MessagePattern({ cmd: BACK_IN_STOCK_RPC.AVAILABILITY })
  availability(@Payload() data: { productIds: string[] }) {
    return this.storefront.availability(data?.productIds ?? []);
  }

  @MessagePattern({ cmd: 'storefront.products.get' })
  getProduct(@Payload() data: { id: string }) {
    return this.storefront.getProduct(String(data?.id ?? ''));
  }

  /** checkout savati: tasdiqlangan narx bilan (BE-34). */
  @MessagePattern({ cmd: 'cart.variant.get' })
  cartVariant(@Payload() data: { productId: string; variantId?: string }) {
    return this.storefront.cartVariant(
      String(data?.productId ?? ''),
      data?.variantId ? String(data.variantId) : undefined,
    );
  }
}
