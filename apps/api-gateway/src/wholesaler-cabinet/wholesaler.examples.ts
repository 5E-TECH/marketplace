import {
  DeliveryDisplayMode,
  ProductStatus,
  Role,
  WholesalerProductCounts,
} from '@app/common';
import { ADMIN_PRODUCTS_PAGE_EXAMPLE } from '../admin/admin-m1.examples';

/**
 * BE-25 (QA 2026-11-23, 2-tur): optovik kabineti javob misollari (BE-30). catalog `wholesaler-cabinet.service.ts`:
 * `createProduct`, `getProduct` va `listProducts` mahsulot qatorini (`Product`, `shop` bog‘lanishisiz) qaytaradi —
 * admin ro‘yxatidagi qator maydonlari, bozor narxisiz. Taklif qilingan mahsulot admin tasdig‘igacha `PENDING_REVIEW`,
 * `price` = bazaviy narx; sotuvchi haqi (A) va sotuv narxini admin belgilaydi (`product.service.ts` `createForShop`).
 */
const {
  shop: _shop,
  // BE-25: bozor narxi va admin belgilari optovikka berilmaydi
  marketTotal: _market,
  marketSource: _source,
  marketCheckedAt: _checkedAt,
  expiryTracked: _expiry,
  badByCategory: _bad,
  ...ADMIN_PRODUCT_ROW
} = ADMIN_PRODUCTS_PAGE_EXAMPLE.items[0];

/**
 * BE-25 (FE-23 §4, §7): holat vaqtlari, kim kiritgani (faqat rol — xodim ID si va ismi yo‘q), mijoz narxi (admin
 * ro‘yxatidagi `listPrice` bilan bir xil) va sotuvchi qo‘ya oladigan eng yuqori narx (joriy tasdiq bo‘lmasa — null).
 */
export const WHOLESALER_PRODUCT_EXAMPLE = {
  ...ADMIN_PRODUCT_ROW,
  status: ProductStatus.PENDING_REVIEW,
  // rasm majburiy (`createForShop`): `imageUrl` — birinchi rasm, `images` — galereya
  imageUrl:
    'https://api.elchimarket.uz/media/marketplace-media/products/1764000000000-uuid.jpg',
  images: [
    'https://api.elchimarket.uz/media/marketplace-media/products/1764000000000-uuid.jpg',
  ],
  price: ADMIN_PRODUCT_ROW.basePrice,
  affiliateFee: null,
  approvedPrice: null,
  priceStatus: null,
  submittedAt: ADMIN_PRODUCT_ROW.createdAt,
  statusChangedAt: ADMIN_PRODUCT_ROW.createdAt,
  createdByRole: Role.WHOLESALER,
  updatedAt: ADMIN_PRODUCT_ROW.createdAt,
  // tasdiqlanmagan — tavsiya narx (`recommended: true`)
  listPrice: {
    customer: 251000,
    recommended: true,
    delivery: 30000,
    deliveryMode: DeliveryDisplayMode.PARTIAL,
  },
  maxSalePrice: null,
};

export const WHOLESALER_PRODUCT_COUNTS_EXAMPLE: WholesalerProductCounts = {
  ALL: 1,
  PENDING_REVIEW: 1,
  ACTIVE: 0,
  REJECTED: 0,
  BLOCKED: 0,
  DRAFT: 0,
  ARCHIVED: 0,
};

export const WHOLESALER_PRODUCTS_PAGE_EXAMPLE = {
  items: [WHOLESALER_PRODUCT_EXAMPLE],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
  counts: WHOLESALER_PRODUCT_COUNTS_EXAMPLE,
};
