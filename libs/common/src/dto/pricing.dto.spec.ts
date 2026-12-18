import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  ElchiTariffDto,
  PricePolicyDto,
  ProductPricePolicyDto,
} from './pricing.dto';

describe('BE-09 narx DTO', () => {
  // gateway bilan bir xil sozlama (main.ts)
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = (metatype: new () => object, body: object) =>
    pipe.transform(body, { type: 'body', metatype });

  it.each([
    { kSale70: 0 },
    { kSale100: 0 },
    { targetMargin: 0 },
    { markupCapPercent: 50 },
    { adCost: 0 },
  ])(
    'admin mahsulot sozlamasida pul parametri (%j) — 400 (faqat superadmin, TZ 3)',
    async (body) => {
      await expect(check(ProductPricePolicyDto, body)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );

  it('admin mahsulot uchun rejim va ko‘rinadigan summani beradi; null — yuqori darajadan', async () => {
    await expect(
      check(ProductPricePolicyDto, {
        deliveryMode: 'FREE',
        visibleCenter: null,
        comment: 'Admin so‘rovi',
      }),
    ).resolves.toMatchObject({ deliveryMode: 'FREE', visibleCenter: null });
  });

  it('K 2 xonagacha kasr (Narx varag‘idagi aniq qiymat); 3 xona — 400', async () => {
    await expect(
      check(PricePolicyDto, { kSale100: 15231.75, comment: 'Narx varag‘i' }),
    ).resolves.toMatchObject({ kSale100: 15231.75 });
    await expect(
      check(PricePolicyDto, { kSale100: 15231.755, comment: 'Narx varag‘i' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // BE-27 (ADM-6, QA 2026-12-16): har sozlama o‘zgarishi izoh bilan — izohsiz, bo‘sh yoki 3 belgidan qisqa — 400
  it.each([
    ['PricePolicyDto', PricePolicyDto, { kSale70: 29688 }],
    ['ProductPricePolicyDto', ProductPricePolicyDto, { deliveryMode: 'FREE' }],
    [
      'ElchiTariffDto',
      ElchiTariffDto,
      {
        centerBase: 40000,
        baseWeightGrams: 3000,
        perExtraKg: 4000,
        addressExtra: 20000,
      },
    ],
  ] as const)(
    '%s: izoh majburiy (kamida 3 belgi)',
    async (_name, dto, body) => {
      for (const comment of [undefined, '', '   ', 'ab'])
        await expect(
          check(dto, comment === undefined ? body : { ...body, comment }),
        ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        check(dto, { ...body, comment: '  Shodiyor so‘rovi  ' }),
      ).resolves.toMatchObject({ comment: 'Shodiyor so‘rovi' });
    },
  );
});
