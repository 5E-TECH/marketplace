import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import {
  defectActNumber,
  parseStockActFile,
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
