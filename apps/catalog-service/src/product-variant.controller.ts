import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CreateProductVariantDto,
  RpcHttpExceptionFilter,
  UpdateProductVariantDto,
  CATALOG_INVENTORY_PRODUCTS,
  CATALOG_VARIANT_BY_CODE,
} from '@app/common';
import { ProductVariantService } from './product-variant.service';

@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ProductVariantController {
  constructor(private readonly variants: ProductVariantService) {}

  @MessagePattern({ cmd: 'product-variant.create' })
  create(
    @Payload()
    data: {
      ownerUserId: string;
      productId: string;
      dto: CreateProductVariantDto;
    },
  ) {
    return this.variants.createVariant(
      data.ownerUserId,
      data.productId,
      data.dto,
    );
  }

  @MessagePattern({ cmd: 'product-variant.list' })
  list(@Payload() data: { ownerUserId: string; productId: string }) {
    return this.variants.getVariants(data.ownerUserId, data.productId);
  }

  @MessagePattern({ cmd: 'product-variant.get-one' })
  getOne(
    @Payload()
    data: {
      ownerUserId: string;
      productId: string;
      variantId: string;
    },
  ) {
    return this.variants.getVariant(
      data.ownerUserId,
      data.productId,
      data.variantId,
    );
  }

  @MessagePattern({ cmd: 'product-variant.update' })
  update(
    @Payload()
    data: {
      ownerUserId: string;
      productId: string;
      variantId: string;
      dto: UpdateProductVariantDto;
    },
  ) {
    return this.variants.updateProductVariant(
      data.ownerUserId,
      data.productId,
      data.variantId,
      data.dto,
    );
  }

  @MessagePattern({ cmd: 'product-variant.delete' })
  remove(
    @Payload()
    data: {
      ownerUserId: string;
      productId: string;
      variantId: string;
    },
  ) {
    return this.variants.deleteProductVariant(
      data.ownerUserId,
      data.productId,
      data.variantId,
    );
  }

  /** BE-17: ombor qabuli — mahsulot → yagona faol variant. */
  @MessagePattern({ cmd: CATALOG_INVENTORY_PRODUCTS })
  inventoryProducts(@Payload() data: { productIds: string[] }) {
    return this.variants.inventoryProducts(data?.productIds ?? []);
  }

  @MessagePattern({ cmd: 'inventory.variant-details' })
  inventoryDetails(
    @Payload() data: { shopId?: string | null; variantIds: string[] },
  ) {
    return this.variants.getInventoryDetails(
      data.shopId ?? null,
      data.variantIds,
    );
  }

  @MessagePattern({ cmd: 'catalog.admin.variant-search' })
  adminVariantSearch(
    @Payload()
    data: {
      search?: string;
      productId?: string;
      wholesalerId?: string;
    },
  ) {
    return this.variants.searchVariantIdsForAdmin(data ?? {});
  }

  /** BE-59 (OMB-2): ombor skani — SKU yoki shtrix-kod bo‘yicha aniq qidiruv. */
  @MessagePattern({ cmd: CATALOG_VARIANT_BY_CODE })
  byCode(@Payload() data: { code: string }) {
    return this.variants.findByCode(data?.code);
  }
}
