import {
  FulfillmentTaskStatus,
  HandoverActsPage,
  HandoverActView,
  LeadOrderStatus,
  ParcelElchiState,
  PickListPage,
  WarehouseReturnView,
  WholesalerReturnActDto,
  WholesalerReturnActStatus,
  WholesalerReturnBoardDto,
  WholesalerReturnLineDto,
  WholesalerReturnLineSource,
  WholesalerReturnSignedResultDto,
} from '@app/common';

/**
 * BE-25 (TC3): `warehouse/*` javob misollari (OpenAPI, faqat `data` qismi — gateway `{statusCode, message, data}`
 * qobig‘iga o‘raydi). Shakl checkout `FulfillmentService` va `WarehouseReturnsService` javobi bilan bir xil — turi
 * `@app/common` interfeysidan tekshiriladi. Buyurtma raqami — `L-<id>`.
 */

/** `checkout.warehouse.pick-list`: bugungi vazifa va kechagi kundan qolgan (kechikkan) qadoqlangan posilka. */
export const PICK_LIST_EXAMPLE: PickListPage = {
  date: '2026-12-08',
  items: [
    {
      taskId: '305',
      orderId: '1281',
      orderNumber: 'L-1281',
      status: FulfillmentTaskStatus.PACKED,
      pickDate: '2026-12-07',
      overdue: true,
      productName: 'Kollagen kukuni, 300 g',
      sku: 'KOL-300',
      barcode: null,
      quantity: 1,
      pickedQty: 1,
      // BE-34: posilkadagi hamma tovar qatorlari (bitta tovarda — shu qator)
      lines: [
        {
          productName: 'Kollagen kukuni, 300 g',
          sku: 'KOL-300',
          barcode: null,
          quantity: 1,
          pickedQty: 1,
          cell: 'C-03-2',
          weightKg: 0.32,
        },
      ],
      customerName: 'Rustam',
      regionName: 'Buxoro viloyati',
      districtName: 'Buxoro shahri',
      deliveryMode: 'DOOR',
      codAmount: 312000,
      confirmedAt: '2026-12-07T08:55:00.000Z',
      packedAt: '2026-12-07T10:20:00.000Z',
      parcel: {
        elchiState: ParcelElchiState.FAILED,
        shipmentId: null,
        labelReady: false,
        // checkout `ElchiParcelEventsService.onFailed`: «sabab: xabar»
        error:
          'DISTRICT_NOT_FOUND: Tuman topilmadi: SOATO 1726266 (viloyat 1726)',
        qrCodeToken: null,
        seq: 1,
        count: 1,
      },
    },
    {
      taskId: '311',
      orderId: '1290',
      orderNumber: 'L-1290',
      status: FulfillmentTaskStatus.TO_PICK,
      pickDate: '2026-12-08',
      overdue: false,
      productName: 'Vitamin D3 2000 IU, 60 kapsula',
      sku: 'VIT-D3-60',
      barcode: '4780012345678',
      quantity: 2,
      pickedQty: 0,
      lines: [
        {
          productName: 'Vitamin D3 2000 IU, 60 kapsula',
          sku: 'VIT-D3-60',
          barcode: '4780012345678',
          quantity: 2,
          pickedQty: 0,
          cell: 'B-02-1',
          weightKg: 0.15,
        },
      ],
      customerName: 'Dilnoza',
      regionName: 'Toshkent shahri',
      districtName: 'Chilonzor tumani',
      deliveryMode: 'CENTER',
      codAmount: 292000,
      confirmedAt: '2026-12-08T06:40:00.000Z',
      packedAt: null,
      parcel: {
        elchiState: ParcelElchiState.CREATED,
        shipmentId: '987',
        labelReady: true,
        error: null,
        qrCodeToken: 'qr-8f2c1d',
        // BE-95: og‘ir buyurtmaning 1-posilkasi («1/2»)
        seq: 1,
        count: 2,
      },
    },
  ],
  counts: { toPick: 1, picked: 0, packed: 1, overdue: 1 },
  truncated: false,
};

/** `checkout.warehouse.scan`: 2 donadan birinchisi skanerlandi (hamma dona bo‘lsa — `PICKED`). */
export const SCAN_EXAMPLE = {
  taskId: '311',
  orderId: '1290',
  status: FulfillmentTaskStatus.TO_PICK,
  pickedQty: 1,
  quantity: 2,
};

/** `checkout.warehouse.pack`. */
export const PACK_EXAMPLE = {
  taskId: '311',
  orderId: '1290',
  status: FulfillmentTaskStatus.PACKED,
};

/** `checkout.warehouse.handover` / `act-get`: `createdAt` — Toshkent vaqti, «YYYY-MM-DD HH:MI». */
export const HANDOVER_ACT_EXAMPLE: HandoverActView = {
  id: '27',
  parcelCount: 1,
  createdBy: '5',
  createdAt: '2026-12-08 16:20',
  items: [
    {
      parcelId: '1196',
      orderId: '1290',
      shipmentId: '987',
      qrCodeToken: '3e3a70f78d54064348bde43a',
      orderNumber: 'L-1290',
    },
  ],
};

/** `checkout.warehouse.acts` (BE-25, FE-17 «Oldingi aktlar»): yangisi tepada, har akt — karta bilan bir xil shakl. */
export const HANDOVER_ACTS_PAGE_EXAMPLE: HandoverActsPage = {
  items: [HANDOVER_ACT_EXAMPLE],
  total: 1,
  page: 1,
  limit: 20,
};

/** `checkout.warehouse.returns`: «Qaytmoqda» holatidagi lid posilkalari (eng eskisi birinchi, 200 tagacha). */
export const RETURNS_EXAMPLE: WarehouseReturnView[] = [
  {
    orderId: '1284',
    status: LeadOrderStatus.RETURNING,
    parcelId: '1190',
    shipmentId: '975',
    trackingUrl: 'https://elchi.uz/track/975',
    updatedAt: new Date('2026-12-07T13:05:00.000Z'),
    items: [
      {
        variantId: '901',
        productName: 'Vitamin D3 2000 IU, 60 kapsula',
        sku: 'VIT-D3-60',
        barcode: '4780012345678',
        quantity: 2,
      },
    ],
  },
];

// ---------------------------------------------------------------- BE-57: optovikka topshirish (OT-akt)

const OT_DEFECT_LINE: WholesalerReturnLineDto = {
  id: 'RCV-348',
  source: WholesalerReturnLineSource.INBOUND,
  productName: 'Kollagen kukuni, 300 g',
  sku: 'KOL-300',
  barcode: '4780012345678',
  lot: 'PS-000098 · P-2026-11',
  basis: 'PS-000098',
  basisAt: new Date('2026-12-05T06:40:00.000Z'),
  orderId: null,
  note: '3 tasi qadog‘i yirtilgan',
  quantity: 3,
  pickupDate: null,
  variantId: '901',
};

const OT_LOT_RETURN_LINE: WholesalerReturnLineDto = {
  id: 'RR-000007',
  source: WholesalerReturnLineSource.LOT_RETURN,
  productName: 'Vitamin D3, 60 kapsula',
  sku: 'VIT-D3-60',
  barcode: 'VIT-D3-60',
  lot: 'PS-000101 · D3-2026-10',
  basis: 'RR-000007',
  basisAt: new Date('2026-12-15T08:00:00.000Z'),
  orderId: null,
  note: 'Qaytarib olish so‘rovi RR-000007 · sotuvdagi partiya, brak emas · olib ketish 20.12.2026',
  quantity: 5,
  pickupDate: '2026-12-20',
  variantId: '912',
};

/** `POST /warehouse/wholesaler-returns/acts` javobi — imzo kutayotgan akt (2 qator, 8 dona). */
export const WHOLESALER_RETURN_ACT_EXAMPLE: WholesalerReturnActDto = {
  id: 'OT-000001',
  number: 'OT-000001',
  wholesalerId: '15',
  wholesalerName: 'Gadget Trade MChJ',
  status: WholesalerReturnActStatus.AWAITING_SIGNATURE,
  createdAt: new Date('2026-12-18T09:15:00.000Z'),
  createdBy: 'Jasur T.',
  createdById: '61',
  handedAt: null,
  handedBy: null,
  handedById: null,
  representative: null,
  proxyNo: null,
  objection: null,
  cancelledAt: null,
  totalQuantity: 8,
  defectQuantity: 3,
  lotReturnQuantity: 5,
  signedScan: null,
  lines: [OT_LOT_RETURN_LINE, OT_DEFECT_LINE],
};

/** `POST …/acts/{id}/handover` javobi — topshirilgan akt (takroriy chaqiruv — o‘sha akt). */
export const WHOLESALER_RETURN_HANDED_EXAMPLE: WholesalerReturnActDto = {
  ...WHOLESALER_RETURN_ACT_EXAMPLE,
  status: WholesalerReturnActStatus.HANDED,
  handedAt: new Date('2026-12-20T07:30:00.000Z'),
  handedBy: 'Jasur T.',
  handedById: '61',
  representative: 'Karimov Akmal',
  proxyNo: '17/12',
};

/** `GET /warehouse/wholesaler-returns` — sahifa. */
export const WHOLESALER_RETURN_BOARD_EXAMPLE: WholesalerReturnBoardDto = {
  ready: [
    {
      wholesalerId: '22',
      wholesalerName: 'Vita Opt MChJ',
      lines: [
        {
          ...OT_DEFECT_LINE,
          id: 'RET-41',
          source: WholesalerReturnLineSource.RETURN,
          lot: null,
          basis: 'BA-001284',
          orderId: '1284',
          note: 'Qopqog‘i singan',
          quantity: 1,
          variantId: '930',
        },
      ],
    },
  ],
  acts: [WHOLESALER_RETURN_ACT_EXAMPLE],
  upcoming: [],
  sortingReturns: 4,
  handed: [],
  truncated: false,
};

/** `POST …/acts/{id}/signed` javobi. */
export const WHOLESALER_RETURN_SIGNED_EXAMPLE: WholesalerReturnSignedResultDto =
  {
    id: 'OT-000001',
    signedScan: {
      fileName: 'OT-000001-imzoli.pdf',
      contentType: 'application/pdf',
      size: 182044,
      uploadedAt: new Date('2026-12-20T07:41:00.000Z'),
    },
  };
