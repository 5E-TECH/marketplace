/** BE-59: OpenAPI misollari (ombor SKU va yacheykalari). */
const LOT = {
  id: '42',
  batch: 'L-2401',
  expiryDate: '2027-09-30',
  sellableUntil: '2027-08-01',
  quantity: 30,
  cell: 'A-01',
  blocked: false,
};

export const SKU_VIEW_EXAMPLE = {
  variantId: '815',
  productId: '15',
  productName: 'Vitamin C 1000 mg',
  variantName: null,
  sku: 'VITC-1000',
  barcode: null,
  scanCode: 'VITC-1000',
  onHand: 40,
  reserved: 3,
  blocked: 0,
  available: 37,
  cell: 'A-01',
  cells: [
    { code: 'A-01', zone: 'A', quantity: 30, primary: true },
    { code: 'B-02', zone: 'B', quantity: 10, primary: false },
  ],
  lots: [LOT],
  movements: [
    {
      id: '9001',
      type: 'TRANSFER',
      quantity: 10,
      onHandAfter: 40,
      reason: 'Yacheyka A-01 → B-02',
      referenceType: 'CELL_MOVE',
      referenceId: '7',
      actorId: '61',
      createdAt: '2026-12-22T09:15:00.000Z',
    },
  ],
};

export const SKU_LOOKUP_EXAMPLE = {
  type: 'SKU',
  code: 'VITC-1000',
  sku: SKU_VIEW_EXAMPLE,
};

export const CELL_EXAMPLE = {
  id: '7',
  code: 'B-02',
  zone: 'B',
  isActive: true,
  quantity: 10,
  skuCount: 1,
  createdAt: '2026-12-20T05:00:00.000Z',
  updatedAt: '2026-12-20T05:00:00.000Z',
};

export const CELL_LOOKUP_EXAMPLE = {
  type: 'CELL',
  code: 'B-02',
  cell: CELL_EXAMPLE,
  items: [
    {
      variantId: '815',
      productName: 'Vitamin C 1000 mg',
      sku: 'VITC-1000',
      quantity: 10,
      primary: false,
      lots: [],
    },
  ],
};

export const CELLS_PAGE_EXAMPLE = {
  items: [CELL_EXAMPLE],
  total: 1,
  page: 1,
  limit: 50,
};
