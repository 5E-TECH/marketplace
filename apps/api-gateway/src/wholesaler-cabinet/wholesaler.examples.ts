import {
  DeliveryDisplayMode,
  InboundDisputeStatus,
  LeadOrderStatus,
  LotReturnRequestStatus,
  ProductStatus,
  Role,
  ShipmentDisputeDto,
  WholesalerBankChangeViewDto,
  WholesalerChangeCancelResultDto,
  WholesalerChangeChallengeDto,
  WholesalerChangeStatus,
  WholesalerDefectOrigin,
  WholesalerOrdersPageDto,
  WholesalerOrderTab,
  WholesalerReturnActStatus,
  WholesalerReturnKind,
  WholesalerReturnsPageDto,
  WholesalerReturnStage,
  WholesalerLotReturnRequestResultDto,
  WholesalerLotStatus,
  WholesalerMovementActKind,
  WholesalerMovementSourceKind,
  WholesalerMovementType,
  WholesalerPhoneChangeResultDto,
  WholesalerProductCounts,
  WholesalerProductReturnsDto,
  WholesalerProductReturnState,
  WholesalerProductSalesDto,
  WholesalerRequisitesChangeViewDto,
  WholesalerStaleLotsDto,
  WholesalerStockDefectsDto,
  WholesalerStockInProgressDto,
  WholesalerStockLotsDto,
  WholesalerStockMovementsDto,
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

/**
 * BE-25 (FE-23 §7): mahsulot kartasi «Sotuv» — 08.01–14.01: 42 buyurtma = 31 yetkazilgan + 6 rad + 3 omborda + 1 yo‘lda +
 * 1 bekor; davrda 31 tasi yetkazilib yozilgan, L-1031 keyin qaytarilgan — 30 × 140 000.
 */
export const WHOLESALER_PRODUCT_SALES_EXAMPLE: WholesalerProductSalesDto = {
  from: '2027-01-08',
  to: '2027-01-14',
  orders: 42,
  delivered: 31,
  refused: 6,
  saleRate: 84,
  inProgress: { warehouse: 3, transit: 1 },
  cancelled: 1,
  credited: {
    amount: 4200000,
    units: 30,
    unitPrice: 140000,
    reversedOrders: ['L-1031'],
  },
  lifetime: { units: 187, amount: 26180000 },
};

/**
 * BE-25 (FE-23 §7): mahsulot kartasi «Qaytganlar» — eng yangisi tepada: 2 buyurtma omborda saralanmoqda, L-1031 mijoz
 * qaytargan (teskari yozilgan), L-1029 saralanib omborga qaytgan, 2 buyurtma Elchi’da (mijoz olmagan); brak 2.
 */
export const WHOLESALER_PRODUCT_RETURNS_EXAMPLE: WholesalerProductReturnsDto = {
  items: [
    {
      state: WholesalerProductReturnState.SORTING,
      orders: ['L-1056', 'L-1044'],
      at: '2027-01-14T09:43:00.000Z',
      quantity: 2,
      amount: null,
    },
    {
      state: WholesalerProductReturnState.REFUNDED,
      orders: ['L-1031'],
      at: '2027-01-14T07:05:00.000Z',
      quantity: 1,
      amount: 140000,
    },
    {
      state: WholesalerProductReturnState.RESTOCKED,
      orders: ['L-1029'],
      at: '2027-01-14T05:44:00.000Z',
      quantity: 1,
      amount: null,
    },
    {
      state: WholesalerProductReturnState.AT_COURIER,
      orders: ['L-1101', 'L-1078'],
      at: '2027-01-13T08:10:00.000Z',
      quantity: 2,
      amount: null,
    },
  ],
  defective: 2,
};

/**
 * BE-25 (FE-23 §8): partiyalar — muddatli (sotuvdan chiqqan) va muddatsiz qator. `id` — postavka qatori, `number` —
 * postavka raqami, `stockLotId` — admin «Muddat» ro‘yxatidagi partiya ID si (muddatsizda null).
 */
export const WHOLESALER_STOCK_LOTS_EXAMPLE: WholesalerStockLotsDto = {
  items: [
    {
      id: '348',
      number: 'PS-000120',
      stockLotId: '31',
      batch: 'P-2026-11',
      shipmentId: '120',
      productId: '511',
      productName: 'Vitamin kompleksi',
      receivedAt: new Date('2026-10-05T06:40:00.000Z'),
      declared: 60,
      received: 60,
      defective: 0,
      onHand: 60,
      status: WholesalerLotStatus.WITHDRAWN,
      expiryDate: '2027-02-02',
      daysLeft: 57,
      saleUntil: '2026-12-04',
      cell: 'D-01-2',
      expiryWarning: false,
      returnRequest: {
        id: 'RR-000001',
        quantity: 60,
        status: LotReturnRequestStatus.REQUESTED,
        createdAt: new Date('2026-12-07T09:15:00.000Z'),
        pickupDate: null,
      },
    },
    {
      id: '301',
      number: 'PS-000098',
      stockLotId: null,
      batch: null,
      shipmentId: '98',
      productId: '503',
      productName: 'Bolalar termos shishasi',
      receivedAt: new Date('2026-09-12T05:10:00.000Z'),
      declared: 100,
      received: 100,
      defective: 2,
      onHand: 41,
      status: WholesalerLotStatus.ON_SALE,
      expiryDate: null,
      daysLeft: null,
      saleUntil: null,
      cell: 'B-02-1',
      expiryWarning: false,
      returnRequest: null,
    },
  ],
};

/** BE-25 (FE-23 §9): `POST /wholesaler/stock/lots/{id}/return-request` — 201. */
export const WHOLESALER_LOT_RETURN_REQUEST_EXAMPLE: WholesalerLotReturnRequestResultDto =
  {
    id: 'RR-000001',
    lotId: '348',
    quantity: 60,
    status: LotReturnRequestStatus.REQUESTED,
    createdAt: new Date('2026-12-07T09:15:00.000Z'),
    comment: 'Keyingi hafta olib ketamiz',
  };

/**
 * BE-98 (OMB-8): 90 kundan beri sotilmagan partiyalar — birinchisi hali sotilmagan (qabuldan 121 kun), ikkinchisining
 * SKU si oxirgi marta 95 kun oldin sotilgan va qaytarib olish so‘rovi yuborilgan.
 */
export const WHOLESALER_STALE_LOTS_EXAMPLE: WholesalerStaleLotsDto = {
  staleDays: 90,
  items: [
    {
      id: '348',
      number: 'PS-000120',
      stockLotId: null,
      batch: null,
      productId: '511',
      productName: 'Termos 1 l',
      sku: 'TRM-1L',
      variantId: '1311',
      receivedAt: new Date('2026-08-20T06:40:00.000Z'),
      lastSaleAt: null,
      daysWithoutSale: 121,
      onHand: 40,
      totalOnHand: 40,
      expiryDate: null,
      notifiedAt: new Date('2026-12-14T04:00:00.000Z'),
      returnRequest: null,
    },
    {
      id: '352',
      number: 'PS-000124',
      stockLotId: '31',
      batch: 'VD-2026',
      productId: '42',
      productName: 'Vitamin D3',
      sku: 'VIT-D3-60',
      variantId: '842',
      receivedAt: new Date('2026-06-02T07:10:00.000Z'),
      lastSaleAt: new Date('2026-09-15T11:20:00.000Z'),
      daysWithoutSale: 95,
      onHand: 12,
      totalOnHand: 12,
      expiryDate: '2027-11-30',
      notifiedAt: new Date('2026-12-14T04:00:00.000Z'),
      returnRequest: {
        id: 'RR-000007',
        quantity: 12,
        status: LotReturnRequestStatus.REQUESTED,
        createdAt: new Date('2026-12-15T08:30:00.000Z'),
        pickupDate: null,
      },
    },
  ],
};

/** BE-25 (FE-23 §9): brak — qabuldagi va qaytgan posilkadagi; `returnAct` — imzo kutayotgan OT-akt (BE-57), yo‘q — null. */
export const WHOLESALER_STOCK_DEFECTS_EXAMPLE: WholesalerStockDefectsDto = {
  items: [
    {
      id: 'RET-41',
      productId: '502',
      productName: 'Elektr choynak',
      quantity: 1,
      origin: WholesalerDefectOrigin.RETURN,
      shipmentId: null,
      shipmentNumber: null,
      orderNumber: 'L-1284',
      act: { id: 'BA-001284', number: 'BA-001284' },
      at: new Date('2026-12-06T06:05:00.000Z'),
      comment: 'Qadog‘i ezilgan',
    },
    {
      id: 'RCV-301',
      productId: '503',
      productName: 'Bolalar termos shishasi',
      quantity: 2,
      origin: WholesalerDefectOrigin.RECEIVING,
      shipmentId: '98',
      shipmentNumber: 'PS-000098',
      orderNumber: null,
      act: null,
      at: new Date('2026-09-12T05:10:00.000Z'),
      comment: '2 ta shishaning qopqog‘i singan',
    },
  ],
  returnAct: {
    id: 'OT-000001',
    number: 'OT-000001',
    readyAt: '2026-12-18T09:15:00.000Z',
    quantity: 2,
  },
};

/** BE-25 (FE-23 §9): jarayonda — `receiving` hozir doim bo‘sh (ombor sanash jarayonini saqlamaydi). */
export const WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE: WholesalerStockInProgressDto =
  {
    returning: [
      { productId: '501', sorting: 3, atCourier: 2 },
      { productId: '503', sorting: 1, atCourier: 0 },
    ],
    receiving: [],
    reservedOrders: [{ productId: '504', orders: ['L-1232', 'L-1219'] }],
  };

/**
 * BE-25 (FE-23 §9): harakatlar jurnali — chiqim topshirish akti bilan (T-…), qaytganni saralashdagi brak (BA-…), band,
 * qabul (PS-…, partiya bilan) va qabuldagi brak (postavka qatoridan, `RCV-…`). `openNumber` — doim null.
 */
export const WHOLESALER_STOCK_MOVEMENTS_EXAMPLE: WholesalerStockMovementsDto = {
  items: [
    {
      id: '90412',
      at: new Date('2027-01-13T10:10:00.000Z'),
      type: WholesalerMovementType.SHIPPED,
      productId: '501',
      productName: 'Simsiz quloqchinlar',
      quantity: -2,
      onHand: 88,
      reserved: 3,
      lotNumber: null,
      source: {
        kind: WholesalerMovementSourceKind.HANDOVER,
        id: 'T-0042',
        number: 'T-0042',
      },
      act: {
        kind: WholesalerMovementActKind.HANDOVER,
        id: 'T-0042',
        number: 'T-0042',
      },
    },
    {
      id: '90398',
      at: new Date('2027-01-13T05:30:00.000Z'),
      type: WholesalerMovementType.DEFECT,
      productId: '503',
      productName: 'Elektr choynak',
      quantity: 1,
      onHand: 28,
      reserved: 2,
      lotNumber: null,
      source: {
        kind: WholesalerMovementSourceKind.RETURN,
        id: '1031',
        number: 'L-1031',
      },
      act: {
        kind: WholesalerMovementActKind.DEFECT,
        id: 'BA-001031',
        number: 'BA-001031',
      },
    },
    {
      id: '90377',
      at: new Date('2027-01-13T04:47:00.000Z'),
      type: WholesalerMovementType.RESERVED,
      productId: '501',
      productName: 'Simsiz quloqchinlar',
      quantity: 1,
      onHand: 90,
      reserved: 5,
      lotNumber: null,
      source: {
        kind: WholesalerMovementSourceKind.ORDER,
        id: '1250',
        number: 'L-1250',
      },
      act: null,
    },
    {
      id: 'RCV-301',
      at: new Date('2027-01-12T04:40:00.000Z'),
      type: WholesalerMovementType.DEFECT,
      productId: '503',
      productName: 'Elektr choynak',
      quantity: 2,
      onHand: 28,
      reserved: 2,
      lotNumber: 'PS-000110',
      source: {
        kind: WholesalerMovementSourceKind.SHIPMENT,
        id: '110',
        number: 'PS-000110',
      },
      act: {
        kind: WholesalerMovementActKind.RECEIVING,
        id: '110',
        number: 'PS-000110',
      },
    },
    {
      id: '90350',
      at: new Date('2027-01-12T04:40:00.000Z'),
      type: WholesalerMovementType.RECEIVED,
      productId: '503',
      productName: 'Elektr choynak',
      quantity: 18,
      onHand: 28,
      reserved: 2,
      lotNumber: 'PS-000110',
      source: {
        kind: WholesalerMovementSourceKind.SHIPMENT,
        id: '110',
        number: 'PS-000110',
      },
      act: {
        kind: WholesalerMovementActKind.RECEIVING,
        id: '110',
        number: 'PS-000110',
      },
    },
  ],
  handover: {
    last: {
      number: 'T-0042',
      at: new Date('2027-01-13T10:10:00.000Z'),
      quantity: 12,
      parcels: 9,
    },
    openNumber: null,
  },
  truncated: false,
};

/**
 * BE-25 13-tur (FE-23 §10): `POST /wholesaler/profile/requisites-change` — 201; profil javobidagi
 * `requisitesChangeRequest` ham shu shaklda (kabinetda `PENDING` yoki rad etilgani — `REJECTED`, `note`, `decidedAt`).
 * Kim so‘ragani va kim qaror qilgani (xodim) yo‘q.
 */
export const WHOLESALER_REQUISITES_CHANGE_EXAMPLE: WholesalerRequisitesChangeViewDto =
  {
    id: '12',
    status: WholesalerChangeStatus.PENDING,
    name: 'Gadget Trade Group MChJ',
    directorName: 'Karimov Akmal Botirovich',
    address: 'Toshkent, Chilonzor 5',
    file: { id: '17', fileName: 'guvohnoma.pdf' },
    fileName: 'guvohnoma.pdf',
    requestedAt: '2026-12-07T09:15:00.000Z',
    note: null,
    decidedAt: null,
  };

/**
 * BE-25 13-tur (FE-23 §10, FE-25 §8): bank hisobi so‘rovi — profil javobidagi `bankChangeRequest` (admin kartasida faqat
 * `PENDING`). Bank xati (`file`) doim bor.
 */
export const WHOLESALER_BANK_CHANGE_EXAMPLE: WholesalerBankChangeViewDto = {
  id: '13',
  status: WholesalerChangeStatus.PENDING,
  bankName: 'Kapitalbank',
  bankMfo: '00873',
  bankAccount: '20208000405128739001',
  file: { id: '18', fileName: 'bank-xati.pdf' },
  fileName: 'bank-xati.pdf',
  requestedAt: '2026-12-07T09:20:00.000Z',
  note: null,
  decidedAt: null,
};

/**
 * BE-25 13-tur (FE-23 §10): `POST /wholesaler/profile/bank-change` — 201. Kod optovikning o‘z kirish raqamiga
 * (`sentTo` — to‘liq), `expiresAt` — kod muddati (5 daqiqa); `requestId` — tasdiq yo‘li uchun.
 */
export const WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE: WholesalerChangeChallengeDto =
  {
    requestId: '13',
    sentTo: '+998901110015',
    expiresAt: '2026-12-07T09:20:00.000Z',
  };

/** BE-25 13-tur (FE-23 §10): `DELETE /wholesaler/profile/requisites-change|bank-change/{id}` — 200. */
export const WHOLESALER_CHANGE_CANCEL_EXAMPLE: WholesalerChangeCancelResultDto =
  {
    id: '12',
    status: WholesalerChangeStatus.CANCELLED,
  };

/**
 * BE-25 13-tur (FE-23 §10): `POST /wholesaler/profile/phone-change` — 201. Kod YANGI raqamga (`sentTo` — o‘sha raqam,
 * to‘liq), `expiresAt` — kod muddati (5 daqiqa; frontend teskari sanog‘i shundan).
 */
export const WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE: WholesalerChangeChallengeDto =
  {
    requestId: '7',
    sentTo: '+998935554433',
    expiresAt: '2026-12-07T09:20:00.000Z',
  };

/** BE-25 13-tur (FE-23 §10): `POST /wholesaler/profile/phone-change/{id}/confirm` — 200, yangi kirish raqami. */
export const WHOLESALER_PHONE_CHANGE_RESULT_EXAMPLE: WholesalerPhoneChangeResultDto =
  {
    phone: '+998935554433',
  };

/**
 * BE-25 13-tur (FE-23 §6.5): `POST /wholesaler/shipments/{id}/disputes` — 201, kabinet ko‘rinishida: `createdBy`,
 * `createdByName` — null, fayllar yuklangan tartibda (nom — tozalangan, kengaytma tarkibdan aniqlangan turdan), javob
 * hali yo‘q. Kartada (`GET /wholesaler/shipments/{id}` → `dispute`) ham shu shakl.
 */
export const WHOLESALER_SHIPMENT_DISPUTE_EXAMPLE: ShipmentDisputeDto = {
  id: '12',
  number: 'E-000012',
  status: InboundDisputeStatus.OPEN,
  text: 'Qopqoqlar sanalmagan: 2 quti ichida 12 tadan emas, 10 tadan.',
  createdAt: new Date('2027-01-15T06:20:00.000Z'),
  createdBy: null,
  createdByName: null,
  attachments: [
    { id: '31', name: 'qopqoq.jpg', contentType: 'image/jpeg', size: 245678 },
    {
      id: '32',
      name: 'yuk-xati.pdf',
      contentType: 'application/pdf',
      size: 482113,
    },
  ],
  answer: null,
};

/**
 * BE-25 13-tur (FE-23 §6.5): kartadagi javob berilgan e’tiroz — muallif faqat qisqa ism va rol (xodim ID si yo‘q;
 * identity javob bermasa `name` ham null), `actChanged` doim false (akt tuzatish oqimi yo‘q) [taklif].
 */
export const WHOLESALER_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE: ShipmentDisputeDto =
  {
    ...WHOLESALER_SHIPMENT_DISPUTE_EXAMPLE,
    status: InboundDisputeStatus.ANSWERED,
    answer: {
      text: 'Video tekshirildi: 2 dona qadog‘i yirtilgan edi, akt to‘g‘ri.',
      at: new Date('2027-01-16T09:30:00.000Z'),
      author: { id: null, name: 'Nodira K.', role: Role.ADMIN },
      attachments: [
        {
          id: '33',
          name: 'video-kadr.png',
          contentType: 'image/png',
          size: 318204,
        },
      ],
      actChanged: false,
    },
  };

/**
 * BE-61 (OPT-3): «Buyurtmalar» — qator buyurtmadagi optovikning bitta mahsuloti; mijoz ismi, telefoni, manzili va tumani
 * yo‘q, faqat viloyat [taklif]. Filtrsiz `units.DELIVERED` = panel `stockTotals.sold`.
 */
export const WHOLESALER_ORDERS_PAGE_EXAMPLE: WholesalerOrdersPageDto = {
  items: [
    {
      orderId: '1291',
      orderNumber: 'L-1291',
      createdAt: '2027-01-14T08:12:00.000Z',
      productId: '42',
      productName: 'Simsiz quloqchin',
      quantity: 1,
      regionName: 'Samarqand viloyati',
      status: WholesalerOrderTab.TRANSIT,
      orderStatus: LeadOrderStatus.IN_TRANSIT,
      amount: 140000,
    },
    {
      orderId: '1284',
      orderNumber: 'L-1284',
      createdAt: '2027-01-12T10:40:00.000Z',
      productId: '42',
      productName: 'Simsiz quloqchin',
      quantity: 2,
      regionName: 'Toshkent shahri',
      status: WholesalerOrderTab.DELIVERED,
      orderStatus: LeadOrderStatus.REMITTED,
      amount: 280000,
    },
  ],
  total: 12,
  page: 1,
  limit: 20,
  counts: {
    ALL: 12,
    WAREHOUSE: 2,
    TRANSIT: 1,
    DELIVERED: 6,
    REFUSED: 1,
    RETURNED: 1,
    CANCELLED: 1,
  },
  units: {
    ALL: 15,
    WAREHOUSE: 2,
    TRANSIT: 1,
    DELIVERED: 9,
    REFUSED: 1,
    RETURNED: 1,
    CANCELLED: 1,
  },
};

/** BE-61 (OPT-3): «Qaytganlar» — mijoz olmagan, mijoz qaytargan (saralangan) va OT-aktlar. */
export const WHOLESALER_RETURNS_PAGE_EXAMPLE: WholesalerReturnsPageDto = {
  items: [
    {
      orderId: '1302',
      orderNumber: 'L-1302',
      kind: WholesalerReturnKind.REFUSED,
      stage: WholesalerReturnStage.AT_COURIER,
      returnedAt: '2027-01-15T12:05:00.000Z',
      productId: '42',
      productName: 'Simsiz quloqchin',
      quantity: 1,
      regionName: 'Farg‘ona viloyati',
      amount: null,
      sorting: null,
    },
    {
      orderId: '1284',
      orderNumber: 'L-1284',
      kind: WholesalerReturnKind.CUSTOMER_RETURN,
      stage: WholesalerReturnStage.SORTED,
      returnedAt: '2027-01-13T09:00:00.000Z',
      productId: '42',
      productName: 'Simsiz quloqchin',
      quantity: 2,
      regionName: 'Toshkent shahri',
      amount: 280000,
      sorting: {
        restocked: 1,
        defective: 1,
        sortedAt: '2027-01-14T07:30:00.000Z',
        defectAct: 'BA-001284',
        handedToWholesaler: 1,
        returnAct: 'OT-000003',
      },
    },
  ],
  total: 2,
  page: 1,
  limit: 20,
  counts: { ALL: 2, REFUSED: 1, CUSTOMER_RETURN: 1 },
  acts: [
    {
      id: 'OT-000003',
      number: 'OT-000003',
      status: WholesalerReturnActStatus.HANDED,
      createdAt: '2027-01-15T09:00:00.000Z',
      handedAt: '2027-01-16T11:00:00.000Z',
      quantity: 5,
      defective: 3,
      lotReturn: 2,
      lines: 3,
      signed: true,
    },
  ],
};
