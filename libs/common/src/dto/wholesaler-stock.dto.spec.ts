import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { LeadOrderStatus } from './order-events.dto';
import {
  defectActNumber,
  handoverActNumber,
  lotReturnRequestNumber,
  movementsView,
  parseStockActFile,
  shippedOrderIds,
  stockReturningByProduct,
  WHOLESALER_RETURN_STAGES,
  wholesalerMovementsInput,
  WholesalerMovementActKind,
  WholesalerMovementSourceKind,
  WholesalerMovementType,
  WholesalerStockLotsQueryDto,
  WholesalerStockMovementDto,
} from './wholesaler-stock.dto';
import { wholesalerReturnActNumber } from './wholesaler-return.dto';

/** BE-25 (FE-23 §8, §9): partiyalar filtri (gateway ValidationPipe, main.ts) va akt fayli nomi. */
describe('WholesalerStockLotsQueryDto', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = (query: Record<string, unknown>) =>
    pipe.transform(query, {
      type: 'query',
      metatype: WholesalerStockLotsQueryDto,
    }) as Promise<WholesalerStockLotsQueryDto>;
  const detailsOf = async (query: Record<string, unknown>) => {
    const error = (await check(query).catch((e: unknown) => e)) as unknown;
    expect(error).toBeInstanceOf(BadRequestException);
    const json = jest.fn();
    new AllExceptionsFilter().catch(
      error as BadRequestException,
      {
        switchToHttp: () => ({
          getResponse: () => ({ status: () => ({ json }) }),
          getRequest: () => ({ method: 'GET', url: '/wholesaler/stock/lots' }),
        }),
      } as never,
    );
    const body = json.mock.calls[0][0] as {
      statusCode: number;
      details: Array<{ field: string; error: string }>;
    };
    expect(body.statusCode).toBe(400);
    return body.details;
  };

  it('productId ixtiyoriy, musbat BIGINT satr', async () => {
    await expect(check({})).resolves.toEqual({});
    await expect(check({ productId: '511' })).resolves.toEqual({
      productId: '511',
    });
  });

  it('noto‘g‘ri productId yoki ortiqcha parametr — 400 details', async () => {
    for (const productId of ['0', 'abc', '-3', '1.5', '99999999999999999999'])
      expect(await detailsOf({ productId })).toEqual([
        { field: 'productId', error: 'productId musbat son bo‘lishi kerak' },
      ]);
    expect(
      (await detailsOf({ status: 'ON_SALE' })).map((d) => d.field),
    ).toEqual(['status']);
  });
});

describe('parseStockActFile', () => {
  it('BA- (brak akti) — buyurtma ID si; .pdf bilan yoki usiz; raqam defectActNumber bilan bir xil', () => {
    expect(parseStockActFile('BA-001284.pdf')).toEqual({
      kind: 'DEFECT',
      orderRef: '1284',
    });
    expect(parseStockActFile('BA-001284')).toEqual({
      kind: 'DEFECT',
      orderRef: '1284',
    });
    expect(parseStockActFile('BA-1234567.pdf')).toEqual({
      kind: 'DEFECT',
      orderRef: '1234567',
    });
    expect(defectActNumber('1284')).toBe('BA-001284');
    expect(parseStockActFile(`${defectActNumber('7')}.pdf`)).toEqual({
      kind: 'DEFECT',
      orderRef: '7',
    });
  });

  it('T- (Elchi’ga topshirish akti) — akt ID si; raqam handoverActNumber bilan bir xil', () => {
    expect(parseStockActFile('T-0042.pdf')).toEqual({
      kind: 'HANDOVER',
      actId: '42',
    });
    expect(parseStockActFile('T-1234567')).toEqual({
      kind: 'HANDOVER',
      actId: '1234567',
    });
    expect(handoverActNumber('42')).toBe('T-0042');
    expect(handoverActNumber('1234567')).toBe('T-1234567');
    expect(parseStockActFile(`${handoverActNumber('9')}.pdf`)).toEqual({
      kind: 'HANDOVER',
      actId: '9',
    });
  });

  it('OT- (BE-57): optovikka topshirish akti — nol bilan yoki nolsiz, `.pdf` siz ham', () => {
    expect(parseStockActFile('OT-000001.pdf')).toEqual({
      kind: 'RETURN_TO_SUPPLIER',
      actId: '1',
    });
    expect(parseStockActFile('OT-0042')).toEqual({
      kind: 'RETURN_TO_SUPPLIER',
      actId: '42',
    });
    expect(
      parseStockActFile(`${wholesalerReturnActNumber('1234567')}.pdf`),
    ).toEqual({ kind: 'RETURN_TO_SUPPLIER', actId: '1234567' });
  });

  it('nol, kichik harf, chiqindi — null (404)', () => {
    for (const file of [
      'OT-000000.pdf',
      'ot-000001.pdf',
      'OT-1a.pdf',
      'OT-99999999999999999999.pdf',
      'OT-1.pdf.pdf',
      'T-000000.pdf',
      't-000042.pdf',
      'T-42a.pdf',
      'T-99999999999999999999.pdf',
      'BA-000000.pdf',
      'ba-001284.pdf',
      'BA-12a.pdf',
      'BA-001284.pdf.pdf',
      'BA-99999999999999999999.pdf',
      '../BA-1.pdf',
      '',
    ])
      expect(parseStockActFile(file)).toBeNull();
  });

  it('RR- (partiyani qaytarib olish so‘rovi) — 6 raqamgacha nol bilan; akt emas — fayl sifatida 404', () => {
    expect(lotReturnRequestNumber('1')).toBe('RR-000001');
    expect(lotReturnRequestNumber('1234567')).toBe('RR-1234567');
    expect(parseStockActFile(`${lotReturnRequestNumber('1')}.pdf`)).toBeNull();
  });
});

describe('stockReturningByProduct (FE-23 §9 in-progress.returning)', () => {
  const variants = [
    { productId: '42', variantId: '842' },
    { productId: '42', variantId: '942' },
    { productId: '43', variantId: '843' },
    { productId: '44', variantId: '844' },
  ];

  it('variantlar mahsulotga yig‘iladi, catalog tartibida; ikkalasi 0 — chiqmaydi', () => {
    expect(
      stockReturningByProduct(variants, [
        { variantId: '844', sorting: 0, atCourier: 3 },
        { variantId: '942', sorting: 2, atCourier: 1 },
        { variantId: '843', sorting: 0, atCourier: 0 },
        { variantId: '842', sorting: 1, atCourier: 0 },
      ]),
    ).toEqual([
      { productId: '42', sorting: 3, atCourier: 1 },
      { productId: '44', sorting: 0, atCourier: 3 },
    ]);
  });

  it('katalogda yo‘q variant, manfiy yoki son bo‘lmagan qiymat — hisobga olinmaydi; takror variant bir marta', () => {
    expect(
      stockReturningByProduct(
        [...variants, { productId: '42', variantId: '842' }],
        [
          { variantId: '899', sorting: 5, atCourier: 5 },
          { variantId: '842', sorting: 2, atCourier: -1 },
          { variantId: '843', sorting: Number.NaN, atCourier: 1 },
        ],
      ),
    ).toEqual([
      { productId: '42', sorting: 2, atCourier: 0 },
      { productId: '43', sorting: 0, atCourier: 1 },
    ]);
    expect(stockReturningByProduct([], [])).toEqual([]);
  });

  it('bosqich: RETURNING — saralanmoqda, REFUSED — Elchi’da; kesishmaydi', () => {
    expect(WHOLESALER_RETURN_STAGES.SORTING).toEqual([
      LeadOrderStatus.RETURNING,
    ]);
    expect(WHOLESALER_RETURN_STAGES.AT_COURIER).toEqual([
      LeadOrderStatus.REFUSED,
    ]);
    const sorting: readonly string[] = WHOLESALER_RETURN_STAGES.SORTING;
    expect(
      WHOLESALER_RETURN_STAGES.AT_COURIER.some((s) => sorting.includes(s)),
    ).toBe(false);
  });
});

/** BE-25 (FE-23 §9): harakatlar jurnali — ichki RPC kirishi va gateway ko‘rinishi. */
describe('wholesalerMovementsInput (inventory RPC kirishi)', () => {
  const ok = {
    wholesalerId: '15',
    variants: [{ variantId: '842' }],
    from: '2027-01-08',
    to: '2027-01-14',
  };
  const detailsOf = (input: unknown) => {
    try {
      wholesalerMovementsInput(input);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      return (
        (error as BadRequestException).getResponse() as {
          details: Array<{ field: string }>;
        }
      ).details.map((d) => d.field);
    }
    throw new Error('400 kutilgan edi');
  };

  it('to‘g‘ri kirish — type va productId berilmasa null; variantlar ro‘yxat emas — []', () => {
    expect(wholesalerMovementsInput(ok)).toEqual({
      ...ok,
      type: null,
      productId: null,
    });
    expect(
      wholesalerMovementsInput({
        ...ok,
        variants: 'x',
        type: 'SHIPPED',
        productId: '42',
      }),
    ).toEqual({
      ...ok,
      variants: [],
      type: WholesalerMovementType.SHIPPED,
      productId: '42',
    });
    // chegara: 92 kun — o‘tadi
    expect(wholesalerMovementsInput({ ...ok, from: '2026-10-15' }).from).toBe(
      '2026-10-15',
    );
  });

  it('noto‘g‘ri optovik, davr, type yoki productId — 400 details', () => {
    expect(detailsOf(undefined)).toEqual(['wholesalerId']);
    expect(detailsOf({ ...ok, wholesalerId: '0' })).toEqual(['wholesalerId']);
    expect(detailsOf({ ...ok, from: '2027-02-30' })).toEqual(['from']);
    expect(detailsOf({ ...ok, from: '2027-01-15' })).toEqual(['from']);
    expect(detailsOf({ ...ok, from: '2026-10-14' })).toEqual(['to']);
    expect(detailsOf({ ...ok, type: 'COMMIT' })).toEqual(['type']);
    expect(detailsOf({ ...ok, productId: 'abc' })).toEqual(['productId']);
  });
});

describe('movementsView va shippedOrderIds (gateway: chiqim → topshirish akti)', () => {
  const at = new Date('2027-01-13T10:00:00.000Z');
  const row = (
    id: string,
    type: WholesalerMovementType,
    source: WholesalerStockMovementDto['source'],
  ): WholesalerStockMovementDto => ({
    id,
    at,
    type,
    productId: '42',
    productName: 'Mahsulot 42',
    quantity: -1,
    onHand: 5,
    reserved: 0,
    lotNumber: null,
    source,
    act: null,
  });
  const order = (id: string) => ({
    kind: WholesalerMovementSourceKind.ORDER,
    id,
    number: `L-${id}`,
  });
  const items = [
    row('5', WholesalerMovementType.SHIPPED, order('1262')),
    row('4', WholesalerMovementType.SHIPPED, order('1263')),
    row('3', WholesalerMovementType.SHIPPED, order('1262')),
    row('2', WholesalerMovementType.RELEASED, order('1264')),
    row('1', WholesalerMovementType.RETURNED, {
      kind: WholesalerMovementSourceKind.RETURN,
      id: '1265',
      number: 'L-1265',
    }),
  ];

  it('shippedOrderIds — faqat buyurtma manbali chiqimlar, takrorsiz, jurnal tartibida', () => {
    expect(shippedOrderIds(items)).toEqual(['1262', '1263']);
    expect(shippedOrderIds([])).toEqual([]);
  });

  it('aktdagi buyurtma chiqimi — manba va hujjat T-; aktsizi, band/qaytish — o‘zgarmaydi; last — T- raqami, Date', () => {
    const view = movementsView(
      { items, truncated: true },
      {
        last: {
          actId: '42',
          at: '2027-01-13T10:10:00.000Z',
          quantity: 7,
          parcels: 3,
        },
        orders: [
          { orderId: '1262', actId: '42' },
          { orderId: '1264', actId: '41' },
        ],
      },
    );
    const t42 = { id: 'T-0042', number: 'T-0042' };
    expect(view.items.map((i) => [i.id, i.source, i.act])).toEqual([
      [
        '5',
        { kind: WholesalerMovementSourceKind.HANDOVER, ...t42 },
        { kind: WholesalerMovementActKind.HANDOVER, ...t42 },
      ],
      ['4', order('1263'), null],
      [
        '3',
        { kind: WholesalerMovementSourceKind.HANDOVER, ...t42 },
        { kind: WholesalerMovementActKind.HANDOVER, ...t42 },
      ],
      ['2', order('1264'), null],
      ['1', items[4].source, null],
    ]);
    expect(view.items[0]).toMatchObject({ quantity: -1, onHand: 5, at });
    expect(view.handover).toEqual({
      last: {
        number: 'T-0042',
        at: new Date('2027-01-13T10:10:00.000Z'),
        quantity: 7,
        parcels: 3,
      },
      openNumber: null,
    });
    expect(view.truncated).toBe(true);
  });

  it('checkout javobi yo‘q (null) yoki akt yo‘q — chiqim buyurtma bilan, last null, openNumber doim null', () => {
    for (const handovers of [null, { last: null, orders: [] }])
      expect(movementsView({ items, truncated: false }, handovers)).toEqual({
        items,
        handover: { last: null, openNumber: null },
        truncated: false,
      });
  });
});
