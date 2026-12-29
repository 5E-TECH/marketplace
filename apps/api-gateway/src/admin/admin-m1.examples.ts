import {
  AdminShipmentDisputeDto,
  AdminShipmentDisputePageDto,
  InboundDisputeStatus,
  InboundShipmentStatus,
  Role,
} from '@app/common';

/**
 * BE-25 TC3: M1 javob misollari — servislar qaytaradigan haqiqiy shakl bo‘yicha (checkout `seller-orders.service.ts`
 * adminListOrders/adminGetOrder, catalog `product.service.ts` adminList, notification `markAllRead`). Qiymatlar —
 * namunaviy (narx 262 000, yetkazish 30 000 — BE-09 testlaridagi misol).
 */

export const ADMIN_ORDERS_PAGE_EXAMPLE = {
  items: [
    {
      id: '1042',
      buyerName: 'Aziza',
      status: 'CONFIRMED',
      paymentMethod: 'COD',
      totalAmount: 292000,
      deliveryFee: 30000,
      sellersCount: 1,
      shipmentsCount: 1,
      createdAt: '2026-12-01T09:14:00.000Z',
      source: 'LANDING',
      leadId: '7001',
      affiliateId: '77',
      phoneMasked: '****4567',
      // BE-25 (FE-26)
      regionName: 'Toshkent shahri',
      districtName: 'Yunusobod tumani',
      whereDeliver: 'ADDRESS',
      productId: '501',
      productName: 'Simsiz quloqchinlar',
      quantity: 1,
      linesCount: 1,
      streamCode: 'k7m2qa',
      affiliateName: 'Jasur T.',
      statusAt: '2026-12-01T09:14:00.000Z',
      statusDetail: 'bugungi yig‘ish',
      trackNumber: '880113',
      elchiState: 'CREATED',
      confirmedBy: { name: 'Dilnoza R.', at: '2026-12-01T09:14:00.000Z' },
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
  counts: { ALL: 1, CONFIRMED: 1 },
};

export const ADMIN_ORDER_EXAMPLE = {
  id: '1042',
  buyerName: 'Aziza',
  customerId: null,
  status: 'CONFIRMED',
  paymentMethod: 'COD',
  totalAmount: 292000,
  deliveryFee: 30000,
  deliveryAddress: 'Yunusobod tumani, 4-mavze, 12-uy',
  createdAt: '2026-12-01T09:14:00.000Z',
  updatedAt: '2026-12-01T09:20:00.000Z',
  sellerOrders: [
    {
      id: '2051',
      shopId: '12',
      subtotal: 262000,
      deliveryFee: 30000,
      codAmount: 292000,
      status: 'PENDING',
      elchiShipmentId: '880113',
      trackingUrl: null,
      hasQrToken: true,
      items: [
        {
          productId: '501',
          productName: 'Simsiz quloqchinlar',
          variantId: '9001',
          quantity: 1,
          unitPrice: 262000,
          lineTotal: 262000,
          priceSnapshot: {
            sku: 'SQ-501',
            weightGrams: 300,
            basePrice: 150000,
            recommendedPrice: 251000,
            approvedPrice: 251000,
            markup: 11000,
            affiliateFee: 40000,
            callCenterFee: 10000,
            hiddenDelivery: 0,
            platformService: 51000,
          },
        },
      ],
    },
  ],
  lead: {
    source: 'LANDING',
    leadId: '7001',
    streamId: '301',
    affiliateId: '77',
    wholesalerId: '12',
    customerPhone: '+998901234567',
    regionSoato: '1726',
    districtSoato: '1726266',
    whereDeliver: 'ADDRESS',
    deliveryMode: 'SEPARATE',
    deliveryShown: 30000,
    deliveryShownOther: 25000,
    deliveryCost: 30000,
    deliveryEmbedded: 0,
    weightGrams: 300,
    codAmount: 292000,
    confirmedBy: '41',
    addressConfirmedBy: '41',
    statusHistory: [
      {
        fromStatus: null,
        toStatus: 'CONFIRMED',
        accepted: true,
        actorType: 'SYSTEM',
        actorId: null,
        actorRole: null,
        actorName: 'Tizim',
        reason: null,
        createdAt: '2026-12-01T09:14:00.000Z',
      },
    ],
  },
  // BE-25 (FE-26)
  phoneMasked: '****4567',
  statusAt: '2026-12-01T09:14:00.000Z',
  statusDetail: 'bugungi yig‘ish',
  shipDate: '2026-12-01',
  customer: {
    regionName: 'Toshkent shahri',
    districtName: 'Yunusobod tumani',
    addressLine: 'Yunusobod tumani, 4-mavze, 12-uy',
    addressConfirmedBy: {
      name: 'Dilnoza R.',
      at: '2026-12-01T09:12:30.000Z',
    },
    consentAt: '2026-12-01T09:02:00.000Z',
    original: {
      regionName: 'Toshkent shahri',
      districtName: 'Yunusobod tumani',
      addressLine: '4-mavze',
      whereDeliver: 'ADDRESS',
    },
    addressEditedBy: { name: 'Dilnoza R.', at: '2026-12-01T09:12:00.000Z' },
  },
  stream: {
    code: 'k7m2qa',
    affiliateName: 'Jasur T.',
    affiliateId: '77',
    sub1: 'fb-reels-1',
    leadCreatedAt: '2026-12-01T09:02:00.000Z',
  },
  confirmedByActor: { name: 'Dilnoza R.', at: '2026-12-01T09:14:00.000Z' },
  parcel: {
    track: '880113',
    state: 'CREATED',
    error: null,
    act: null,
    label: { printedAt: '2026-12-01T10:40:00.000Z', by: 'Nodira K.', count: 1 },
    lastWebhookAt: null,
  },
  elchiEvents: [],
  picking: {
    by: null,
    wave: '2026-12-01',
    from: null,
    to: null,
    scanned: 0,
    total: 1,
    barcode: 'SQ-501',
    cell: null,
    reservedAt: '2026-12-01T09:14:00.000Z',
    releasedAt: null,
  },
  cancel: null,
  returnRequest: null,
  sms: [
    {
      template: 'order_confirmed',
      title: 'Buyurtma tasdiqlandi',
      at: '2026-12-01T09:14:20.000Z',
      detail: null,
      state: 'SENT',
    },
  ],
  dispute: null,
  postbacks: [],
  /** FE-26: narx nusxasi — `priceSnapshot` va `lead` dagi qiymatlardan (alohida rejim, eshikkacha). */
  pricing: {
    salePrice: 262000,
    approvedPrice: 251000,
    markup: 11000,
    recommendedPrice: 251000,
    recommendedModePrice: 251000,
    approvedAt: '2026-11-28T10:00:00.000Z',
    deliveryMode: 'SEPARATE',
    hiddenDelivery: 0,
    priceAdd: 0,
    visibleCenter: 25000,
    visibleAddress: 30000,
    elchiTariff: 30000,
    split: {
      wholesaler: 150000,
      affiliate: 40000,
      callCenter: 10000,
      platformService: 51000,
    },
  },
};

/** `GET /operator/orders` (BE-25, FE-26): admin ro‘yxati, sotuvchi va sahifasiz. */
export const OPERATOR_ORDERS_PAGE_EXAMPLE = {
  ...ADMIN_ORDERS_PAGE_EXAMPLE,
  items: ADMIN_ORDERS_PAGE_EXAMPLE.items.map((item) => ({
    ...item,
    affiliateId: null,
    affiliateName: null,
    streamCode: null,
  })),
  facets: { products: [{ id: '501', name: 'Simsiz quloqchinlar' }] },
};

/** `GET /operator/orders/{id}`: telefon, narx tarkibi, sotuvchi va sahifa yo‘q. */
export const OPERATOR_ORDER_EXAMPLE = {
  ...ADMIN_ORDER_EXAMPLE,
  sms: undefined,
  sellerOrders: ADMIN_ORDER_EXAMPLE.sellerOrders.map((seller) => ({
    ...seller,
    shopId: null,
    items: seller.items.map((item) => ({ ...item, priceSnapshot: null })),
  })),
  lead: {
    ...ADMIN_ORDER_EXAMPLE.lead,
    customerPhone: null,
    affiliateId: null,
    streamId: null,
    wholesalerId: null,
    deliveryCost: null,
    deliveryEmbedded: null,
  },
  stream: null,
  pricing: null,
};

const PRODUCT_SHOP_EXAMPLE = {
  id: '12',
  ownerUserId: '5003',
  name: 'Optovik MCHJ',
  slug: 'optovik-mchj',
  description: null,
  logoUrl: null,
  bannerUrl: null,
  status: 'ACTIVE',
  phone: '+998712000000',
  regionId: null,
  districtId: null,
  address: null,
  rating: 0,
  ordersCount: 0,
  isFeatured: false,
  elchiMarketId: null,
  createdAt: '2026-11-20T08:00:00.000Z',
  updatedAt: '2026-11-20T08:00:00.000Z',
  isDeleted: false,
};

export const ADMIN_PRODUCTS_PAGE_EXAMPLE = {
  items: [
    {
      id: '501',
      shopId: '12',
      shop: PRODUCT_SHOP_EXAMPLE,
      ownerUserId: '5003',
      categoryId: '3',
      name: 'Simsiz quloqchinlar',
      slug: 'simsiz-quloqchinlar',
      description: 'Kundalik foydalanish uchun simsiz quloqchinlar',
      price: 262000,
      oldPrice: null,
      imageUrl: null,
      images: [],
      attributes: { Aloqa: 'Bluetooth' },
      hasVariants: false,
      status: 'ACTIVE',
      moderationNote: null,
      basePrice: 150000,
      affiliateFee: 40000,
      weightGrams: 300,
      lengthMm: 150,
      widthMm: 100,
      heightMm: 50,
      cpaEnabled: true,
      approvedPrice: 251000,
      priceStatus: 'APPROVED',
      marketTotal: null,
      marketSource: null,
      marketCheckedAt: null,
      isBad: false,
      isBlocked: false,
      blockReason: null,
      mxikCode: null,
      packageCode: null,
      rating: 0,
      expiryTracked: false,
      badByCategory: false,
      createdAt: '2026-11-20T08:10:00.000Z',
      updatedAt: '2026-11-21T10:00:00.000Z',
      isDeleted: false,
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
};

export const ADMIN_STOCK_MOVEMENTS_EXAMPLE = {
  items: [
    {
      id: '9101',
      variantId: '9001',
      productId: '501',
      productName: 'Simsiz quloqchinlar',
      variantName: null,
      sku: 'SQ-501',
      catalogMissing: false,
      shopId: '12',
      warehouseId: '1',
      warehouseName: 'HQ ombor',
      warehouseActive: true,
      type: 'INBOUND',
      quantity: 120,
      onHandAfter: 120,
      reservedAfter: 0,
      referenceType: 'INBOUND_SHIPMENT',
      referenceId: '31',
      reason: 'Postavka № 31',
      actorId: '8',
      createdAt: '2026-11-22T10:00:00.000Z',
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
  warnings: [],
};

/**
 * BE-25 (QA 2026-11-23, 2-tur): audit jurnali — identity `audit.controller.ts` `list` (ActivityLogService.list +
 * `actorName`). Yozuv — `activity_log` qatori (BaseEntity maydonlari bilan).
 */
export const ADMIN_AUDIT_PAGE_EXAMPLE = {
  items: [
    {
      id: '1501',
      actorId: '8',
      actorName: 'Nodira K.',
      action: 'product.reactivate',
      entityType: 'Product',
      entityId: '501',
      meta: { ip: '203.0.113.7' },
      createdAt: '2026-12-01T09:30:00.000Z',
      updatedAt: '2026-12-01T09:30:00.000Z',
      isDeleted: false,
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
};

/** Elchi monitoringi: checkout `admin-integration-query.service.ts` `shipments` (posilka + buyurtma ustunlari). */
export const ADMIN_INTEGRATION_SHIPMENTS_PAGE_EXAMPLE = {
  items: [
    {
      id: '2051',
      salesOrderId: '1042',
      shopId: '12',
      elchiMarketId: '301',
      shipmentId: '880113',
      parcelSeq: 1,
      trackingUrl: null,
      status: 'PENDING',
      subtotal: 262000,
      deliveryFee: 30000,
      codAmount: 292000,
      orderStatus: 'HANDED_TO_ELCHI',
      paymentMethod: 'COD',
      buyerName: 'Aziza',
      deliveryAddress: 'Yunusobod tumani, 4-mavze, 12-uy',
      whereDeliver: 'ADDRESS',
      createdAt: '2026-12-01T09:14:00.000Z',
      updatedAt: '2026-12-01T11:02:00.000Z',
      queue: {
        status: 'CREATED',
        attempts: 2,
        lastError: null,
        lastErrorCode: null,
        lastAttemptAt: '2026-12-01T09:16:30.000Z',
        nextAttemptAt: null,
      },
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
};

/** Elchi webhook tarixi: checkout `admin-integration-query.service.ts` `webhooks` (`payload` — kelgan xabar). */
export const ADMIN_INTEGRATION_WEBHOOKS_PAGE_EXAMPLE = {
  items: [
    {
      id: 'evt_123',
      eventId: 'evt_123',
      shipmentId: '880113',
      sellerOrderId: '2051',
      status: 'sold',
      occurredAt: '2026-12-03T08:00:00.000Z',
      processedAt: '2026-12-03T08:00:01.000Z',
      result: 'APPLIED',
      detail: null,
      orderId: '1042',
      duplicateOf: null,
      payload: {
        eventId: 'evt_123',
        type: 'shipment.status_changed',
        shipmentId: '880113',
        externalOrderId: 'mp-order:1042',
        status: 'sold',
        occurredAt: '2026-12-03T08:00:00.000Z',
      },
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
  counts: {
    ALL: 1,
    APPLIED: 1,
    NOOP: 0,
    REJECTED: 0,
    IGNORED: 0,
    DUPLICATE: 0,
  },
};

/**
 * BE-25 (FE-25): `GET /admin/wholesalers/attention` — [namuna] raqamlar (FrontEnd mock fixturalari shaklida);
 * `WholesalerAttentionService.attention` qaytaradigan shakl.
 */
export const WHOLESALER_ATTENTION_EXAMPLE = [
  {
    kind: 'SHIPMENT_DEFECT',
    id: 'defect-14',
    wholesalerId: '7',
    wholesalerName: '«Toshkent Savdo» MChJ',
    shipmentId: '14',
    shipmentCode: 'PS-000014',
    productName: 'Bolalar termos shishasi',
    declared: 100,
    received: 100,
    defect: 2,
  },
  {
    kind: 'OUT_OF_STOCK',
    id: 'stock-42',
    wholesalerId: '7',
    wholesalerName: '«Toshkent Savdo» MChJ',
    productId: '42',
    productName: 'Elektr choynak',
    onHand: 3,
    reserved: 3,
    blocked: 0,
    incomingCode: 'PS-000015',
    incomingQty: 40,
  },
  {
    kind: 'DEFECT_NOT_RETURNED',
    id: 'returns-7',
    wholesalerId: '7',
    wholesalerName: '«Toshkent Savdo» MChJ',
    quantity: 3,
    fromReceiving: 2,
    receivingCodes: ['PS-000014'],
    fromReturns: 1,
    returnCodes: ['L-1031'],
  },
  {
    kind: 'SETTLEMENT_READY',
    id: 'act-12',
    wholesalerId: '7',
    wholesalerName: '«Toshkent Savdo» MChJ',
    settlementId: '12',
    code: 'AS-000012',
    periodFrom: '2027-01-04',
    periodTo: '2027-01-10',
    amount: 280000,
  },
];

/** BE-25 (FE-25): `GET /admin/wholesalers/:id/acts` — [namuna]; yangisi tepada. */
export const WHOLESALER_ACTS_EXAMPLE = [
  {
    id: 'BA-001031',
    kind: 'DEFECT',
    code: 'BA-001031',
    title: 'Elektr choynak · 1 dona · L-1031',
    at: '2027-01-14T05:30:00.000Z',
    sentAt: null,
  },
  {
    id: 'AS-000012',
    kind: 'SETTLEMENT',
    code: 'AS-000012',
    title: '04.01–10.01.2027 · o‘tkaziladi 280 000 so‘m',
    at: '2027-01-11T04:00:00.000Z',
    sentAt: null,
  },
  {
    id: 'PS-000014',
    kind: 'RECEIVING',
    code: 'PS-000014',
    title: 'Bolalar termos shishasi · farq: 2 brak',
    at: '2026-12-29T05:00:00.000Z',
    sentAt: null,
  },
];

/**
 * BE-25 13-tur (FE-23 §6.5): `GET /admin/inventory/shipment-disputes` — xodimlar paneli: ID lar va to‘liq ismlar
 * (optovik kabinetida — qisqa ism, ID siz). Filtrsiz — ochiqlari tepada.
 */
const ADMIN_SHIPMENT_DISPUTE_OPEN_EXAMPLE: AdminShipmentDisputeDto = {
  id: '13',
  number: 'E-000013',
  status: InboundDisputeStatus.OPEN,
  text: 'Qopqoqlar sanalmagan: 2 quti ichida 12 tadan emas, 10 tadan.',
  createdAt: new Date('2027-01-15T06:20:00.000Z'),
  createdBy: '501',
  createdByName: 'Akmal Karimov',
  attachments: [
    { id: '34', name: 'qopqoq.jpg', contentType: 'image/jpeg', size: 245678 },
  ],
  answer: null,
  shipmentId: '15',
  shipmentNumber: 'PS-000015',
  shipmentStatus: InboundShipmentStatus.DISCREPANCY,
  wholesalerId: '15',
  wholesalerName: 'Gadget Trade MChJ',
  actAt: new Date('2027-01-14T06:40:00.000Z'),
  declaredQty: 63,
  receivedQty: 63,
  defectiveQty: 2,
};

/** `POST /admin/inventory/shipments/{id}/dispute/answer` — 200: javob muallifi ID va to‘liq ism bilan, `actChanged` false. */
export const ADMIN_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE: AdminShipmentDisputeDto =
  {
    ...ADMIN_SHIPMENT_DISPUTE_OPEN_EXAMPLE,
    id: '12',
    number: 'E-000012',
    status: InboundDisputeStatus.ANSWERED,
    attachments: [
      { id: '31', name: 'qopqoq.jpg', contentType: 'image/jpeg', size: 245678 },
      {
        id: '32',
        name: 'yuk-xati.pdf',
        contentType: 'application/pdf',
        size: 482113,
      },
    ],
    answer: {
      text: 'Video tekshirildi: 2 dona qadog‘i yirtilgan edi, akt to‘g‘ri.',
      at: new Date('2027-01-16T09:30:00.000Z'),
      author: { id: '3', name: 'Nodira Karimova', role: Role.ADMIN },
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
    shipmentId: '14',
    shipmentNumber: 'PS-000014',
  };

export const ADMIN_SHIPMENT_DISPUTES_PAGE_EXAMPLE: AdminShipmentDisputePageDto =
  {
    items: [
      ADMIN_SHIPMENT_DISPUTE_OPEN_EXAMPLE,
      ADMIN_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE,
    ],
    total: 2,
    page: 1,
    limit: 20,
  };
