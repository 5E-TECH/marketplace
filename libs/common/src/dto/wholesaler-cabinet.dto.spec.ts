import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import {
  WholesalerProductsQueryDto,
  WholesalerProductTab,
} from './wholesaler-cabinet.dto';

/** BE-25 (FE-23 §4): optovik mahsulotlar ro‘yxati filtrlari — gateway ValidationPipe (main.ts) va xato `details` i. */
describe('WholesalerProductsQueryDto', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = (query: Record<string, unknown>) =>
    pipe.transform(query, {
      type: 'query',
      metatype: WholesalerProductsQueryDto,
    }) as Promise<WholesalerProductsQueryDto>;
  /** 400 javobidagi `details[].field` — AllExceptionsFilter orqali (frontend shuni o‘qiydi). */
  const fieldsOf = async (query: Record<string, unknown>) => {
    const error = (await check(query).catch((e: unknown) => e)) as unknown;
    expect(error).toBeInstanceOf(BadRequestException);
    const json = jest.fn();
    new AllExceptionsFilter().catch(
      error as BadRequestException,
      {
        switchToHttp: () => ({
          getResponse: () => ({ status: () => ({ json }) }),
          getRequest: () => ({ method: 'GET', url: '/wholesaler/products' }),
        }),
      } as never,
    );
    const body = json.mock.calls[0][0] as {
      statusCode: number;
      details: Array<{ field: string }>;
    };
    expect(body.statusCode).toBe(400);
    return [...new Set(body.details.map((d) => d.field))];
  };

  it('yorliq, qidiruv (bo‘shliqlarsiz) va kategoriya; sahifa raqamga o‘giriladi; hammasi ixtiyoriy', async () => {
    await expect(
      check({
        status: 'ACTIVE',
        q: '  Termos 1 l ',
        categoryId: '3',
        page: '2',
        limit: '100',
      }),
    ).resolves.toMatchObject({
      status: WholesalerProductTab.ACTIVE,
      q: 'Termos 1 l',
      categoryId: '3',
      page: 2,
      limit: 100,
    });
    await expect(check({})).resolves.toEqual({});
    for (const status of Object.values(WholesalerProductTab))
      await expect(check({ status })).resolves.toMatchObject({ status });
    // 255 belgi bo‘shliqlar olib tashlangach hisoblanadi
    await expect(check({ q: ` ${'a'.repeat(255)} ` })).resolves.toMatchObject({
      q: 'a'.repeat(255),
    });
  });

  it.each([
    // holat emas, yorliq: qoldig‘i tugagan — ACTIVE da
    ['status=OUT_OF_STOCK', 'status', { status: 'OUT_OF_STOCK' }],
    ['status=active', 'status', { status: 'active' }],
    ['q — 256 belgi', 'q', { q: 'a'.repeat(256) }],
    ['q — ro‘yxat', 'q', { q: ['termos', 'choynak'] }],
    ['categoryId=0', 'categoryId', { categoryId: '0' }],
    ['categoryId=abc', 'categoryId', { categoryId: 'abc' }],
    [
      'categoryId > bigint',
      'categoryId',
      { categoryId: '9223372036854775808' },
    ],
    ['limit=101', 'limit', { limit: '101' }],
    // boshqa optovik — so‘rovdan olinmaydi
    ['shopId', 'shopId', { shopId: '7' }],
  ])('%s — 400, details[%s]', async (_label, field, query) => {
    await expect(fieldsOf(query)).resolves.toEqual([field]);
  });
});
