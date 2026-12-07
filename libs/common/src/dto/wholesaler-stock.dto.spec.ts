import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { LeadOrderStatus } from './order-events.dto';
import {
  defectActNumber,
  parseStockActFile,
  stockReturningByProduct,
  WHOLESALER_RETURN_STAGES,
  WholesalerStockLotsQueryDto,
} from './wholesaler-stock.dto';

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
    expect(parseStockActFile(`${defectActNumber('7')}.pdf`)?.orderRef).toBe(
      '7',
    );
  });

  it('T-, OT-, nol, kichik harf, chiqindi — null (404)', () => {
    for (const file of [
      'T-000042.pdf',
      'OT-0001.pdf',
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
