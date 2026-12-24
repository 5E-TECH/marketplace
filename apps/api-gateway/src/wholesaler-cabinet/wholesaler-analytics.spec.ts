import {
  ForbiddenException,
  HttpException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  LeadRejectReason,
  Role,
  WHOLESALER_ANALYTICS_RPC,
  WHOLESALER_CABINET_RPC,
  WholesalerAnalyticsCell,
  WholesalerAnalyticsQueryDto,
  wholesalerAnalyticsTotal,
  WholesalerRejectReasonsResult,
} from '@app/common';
import { WholesalerAnalyticsCache } from './wholesaler-analytics.cache';
import { WholesalerAnalyticsController } from './wholesaler-analytics.controller';
import { WHOLESALER_ANALYTICS_EXAMPLE } from './wholesaler-analytics.examples';
import { WholesalerProductsController } from './wholesaler-products.controller';
import { WHOLESALER_PRODUCT_SALES_EXAMPLE } from './wholesaler.examples';

const user = { sub: '501', role: Role.WHOLESALER } as never;
const PERIOD = { from: '2027-01-04', to: '2027-01-17' };
const cell = (
  regionSoato: string,
  week: string,
  c: Partial<WholesalerAnalyticsCell>,
): WholesalerAnalyticsCell => ({
  regionSoato,
  week,
  orders: 0,
  delivered: 0,
  refused: 0,
  warehouse: 0,
  transit: 0,
  cancelled: 0,
  ...c,
});
/** Toshkentda 8 yetkazildi, 2 rad (TC1); Andijonda yo‘lda va omborda. */
const CELLS: WholesalerAnalyticsCell[] = [
  cell('1726', '2027-01-04', { orders: 6, delivered: 5, refused: 1 }),
  cell('1726', '2027-01-11', { orders: 4, delivered: 3, refused: 1 }),
  cell('1703', '2027-01-11', {
    orders: 3,
    delivered: 1,
    warehouse: 1,
    transit: 1,
  }),
];
const REJECTS: WholesalerRejectReasonsResult = {
  reasons: [
    { reason: LeadRejectReason.TOO_EXPENSIVE, count: 3 },
    { reason: LeadRejectReason.NOT_NEEDED, count: 2 },
    { reason: LeadRejectReason.BOUGHT_ELSEWHERE, count: 1 },
    { reason: LeadRejectReason.OTHER, count: 0 },
  ],
};
const TREE = [
  { satoCode: '1726', name: 'Toshkent shahri', districts: [] },
  { satoCode: '1703', name: 'Andijon viloyati', districts: [] },
];
/** Seshanba 2027-01-19 12:00 Toshkent; kesh keyingi dushanba 00:00 Toshkent gacha. */
const NOW = new Date('2027-01-19T07:00:00.000Z');
const MONDAY = new Date('2027-01-24T19:00:00.000Z');

/** Mijoz ma’lumoti kaliti: ism, telefon, manzil, tuman, lid/buyurtma ID si. */
const CUSTOMER_KEY =
  /^(name|buyer.*|customer.*|.*phone.*|.*address.*|district.*|lead.*|order(Id|Number)s?)$/i;
function responseKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(responseKeys);
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([key, v]) => [
      key,
      ...responseKeys(v),
    ]);
  return [];
}

function body(error: unknown) {
  const json = jest.fn();
  new AllExceptionsFilter().catch(
    error as HttpException,
    {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({ method: 'GET', url: '/wholesaler/analytics' }),
      }),
    } as never,
  );
  return json.mock.calls[0][0] as {
    statusCode: number;
    details?: Array<{ field: string; error: string }>;
  };
}

describe('BE-99 (OPT-5): GET /wholesaler/analytics — gateway', () => {
  const reply = (value: unknown) =>
    value instanceof Error ? throwError(() => value) : of(value);

  const make = (
    options: {
      product?: Record<string, unknown>;
      productError?: Error;
      me?: Record<string, unknown> | Error;
      variants?: Array<{ productId: string }>;
      cells?: WholesalerAnalyticsCell[] | Error;
      rejects?: WholesalerRejectReasonsResult | Error;
      tree?: unknown;
      now?: { value: Date };
    } = {},
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === WHOLESALER_CABINET_RPC.PRODUCT_GET)
          return options.productError
            ? throwError(() => options.productError)
            : of(options.product ?? { id: '42', shopId: '15', basePrice: 1 });
        if (pattern.cmd === WHOLESALER_CABINET_RPC.ME)
          return reply(options.me ?? { id: '15', status: 'ACTIVE' });
        if (pattern.cmd === WHOLESALER_CABINET_RPC.VARIANTS)
          return of(
            options.variants ?? [
              { productId: '42' },
              { productId: '42' },
              { productId: '43' },
            ],
          );
        throw new Error(`kutilmagan: ${pattern.cmd}`);
      }),
    };
    const checkout = {
      send: jest.fn(() =>
        reply(
          options.cells instanceof Error
            ? options.cells
            : { cells: options.cells ?? CELLS },
        ),
      ),
    };
    const lead = { send: jest.fn(() => reply(options.rejects ?? REJECTS)) };
    const integration = {
      send: jest.fn(() =>
        reply(options.tree === undefined ? TREE : options.tree),
      ),
    };
    const controller = new WholesalerAnalyticsController(
      catalog as never,
      checkout as never,
      lead as never,
      integration as never,
    );
    const clock = options.now ?? { value: NOW };
    Object.assign(controller, {
      cache: new WholesalerAnalyticsCache(() => clock.value),
    });
    return { controller, catalog, checkout, lead, integration, clock };
  };

  it('TC1: viloyat kesimi — Toshkentda 8 yetkazildi, 2 rad → 80%; nomlar Elchi hududlaridan; mahsulot kartasi egaligi', async () => {
    const { controller, catalog, checkout, lead } = make();
    const result = await controller.analytics(
      { ...PERIOD, productId: '42' },
      user,
    );
    expect(result.regions).toEqual([
      {
        regionSoato: '1726',
        regionName: 'Toshkent shahri',
        orders: 10,
        delivered: 8,
        refused: 2,
        saleRate: 80,
      },
      {
        regionSoato: '1703',
        regionName: 'Andijon viloyati',
        orders: 3,
        delivered: 1,
        refused: 0,
        saleRate: 100,
      },
    ]);
    expect(result).toMatchObject({
      ...PERIOD,
      productId: '42',
      generatedAt: NOW.toISOString(),
      refreshAt: MONDAY.toISOString(),
    });
    // egalik — mahsulot kartasi bilan bir xil RPC; optovik — mahsulot egasi, so‘rovdan olinmaydi
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.PRODUCT_GET },
      { ownerUserId: '501', productId: '42' },
    );
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ANALYTICS_RPC.ORDERS },
      { wholesalerId: '15', productIds: ['42'], ...PERIOD },
    );
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ANALYTICS_RPC.REJECT_REASONS },
      { productIds: ['42'], ...PERIOD },
    );
  });

  it('sotilish % va sonlar `:id/sales` bilan bir xil: o‘sha checkout guruhlari mahsulot kartasida ham, tahlilda ham', async () => {
    const { controller } = make();
    const analytics = await controller.analytics(
      { ...PERIOD, productId: '42' },
      user,
    );
    // mahsulot kartasi «Sotuv» — checkout `productOrders` natijasi = shu kataklar yig‘indisi (checkout integratsiya
    // testi bitta SQL ekanini tekshiradi)
    const sales = await new WholesalerProductsController(
      {
        send: jest.fn(() => of({ id: '42', shopId: '15', basePrice: 1 })),
      } as never,
      { send: jest.fn() } as never,
      { send: jest.fn(() => of(wholesalerAnalyticsTotal(CELLS))) } as never,
      {
        send: jest.fn(() =>
          of({
            credited: {
              amount: 0,
              units: 0,
              unitPrice: null,
              reversedOrders: [],
            },
            lifetime: { units: 0, amount: 0 },
          }),
        ),
      } as never,
      { send: jest.fn() } as never,
    ).sales('42', PERIOD, user);
    expect(analytics.total).toEqual({
      orders: sales.orders,
      delivered: sales.delivered,
      refused: sales.refused,
      saleRate: sales.saleRate,
      inProgress: sales.inProgress,
      cancelled: sales.cancelled,
    });
    expect(analytics.total.saleRate).toBe(82); // 9 ÷ (9 + 2)
    // haftalar va viloyatlar yig‘indisi — jami
    for (const rows of [analytics.weeks, analytics.regions])
      expect(
        rows.reduce(
          (a, r) => [a[0] + r.orders, a[1] + r.delivered, a[2] + r.refused],
          [0, 0, 0],
        ),
      ).toEqual([13, 9, 2]);
    expect(analytics.weeks.map((w) => [w.week, w.saleRate])).toEqual([
      ['2027-01-04', 83],
      ['2027-01-11', 80],
    ]);
  });

  it('TC2: rad sabablari — operator sabablari va Elchi rad, ulush yig‘indisi 100', async () => {
    const { controller } = make();
    const { rejectReasons } = await controller.analytics(
      { ...PERIOD, productId: '42' },
      user,
    );
    expect(rejectReasons).toMatchObject({ total: 8, operator: 6, elchi: 2 });
    expect(
      rejectReasons.items.map((r) => [r.reason, r.source, r.count, r.share]),
    ).toEqual([
      ['TOO_EXPENSIVE', 'OPERATOR', 3, 38],
      ['NOT_NEEDED', 'OPERATOR', 2, 25],
      ['BOUGHT_ELSEWHERE', 'OPERATOR', 1, 12],
      ['OTHER', 'OPERATOR', 0, 0],
      ['ELCHI_REFUSED', 'ELCHI', 2, 25],
    ]);
    expect(rejectReasons.items.reduce((s, r) => s + (r.share ?? 0), 0)).toBe(
      100,
    );
  });

  it('TC3: boshqa optovik mahsuloti — 403, yo‘q yoki o‘chirilgan — 404; checkout va lid servisi so‘ralmaydi', async () => {
    for (const [error, status] of [
      [new ForbiddenException('Boshqa optovikning mahsuloti'), 403],
      [new NotFoundException('Mahsulot topilmadi'), 404],
    ] as const) {
      const { controller, checkout, lead } = make({ productError: error });
      await expect(
        controller.analytics({ ...PERIOD, productId: '43' }, user),
      ).rejects.toMatchObject({ status });
      expect(checkout.send).not.toHaveBeenCalled();
      expect(lead.send).not.toHaveBeenCalled();
    }
  });

  it('TC3: keshdagi javob ham egalikdan keyin — mahsulot boshqa optovikka o‘tsa, shu hafta ichida ham 403', async () => {
    const { controller, catalog, checkout } = make();
    await controller.analytics({ ...PERIOD, productId: '42' }, user);
    catalog.send.mockImplementation(() =>
      throwError(() => new ForbiddenException('Boshqa optovikning mahsuloti')),
    );
    await expect(
      controller.analytics({ ...PERIOD, productId: '42' }, user),
    ).rejects.toMatchObject({ status: 403 });
    expect(checkout.send).toHaveBeenCalledTimes(1);
  });

  it('productId siz — foydalanuvchining optovigi va uning mahsulotlari (takrorsiz); optovik yozuvi yo‘q — 403', async () => {
    const { controller, catalog, checkout, lead } = make();
    const result = await controller.analytics(PERIOD, user);
    expect(result.productId).toBeNull();
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.ME },
      { ownerUserId: '501' },
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.VARIANTS },
      { wholesalerId: '15' },
    );
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ANALYTICS_RPC.ORDERS },
      { wholesalerId: '15', productIds: ['42', '43'], ...PERIOD },
    );
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ANALYTICS_RPC.REJECT_REASONS },
      { productIds: ['42', '43'], ...PERIOD },
    );

    const none = make({ me: new NotFoundException('Optovik topilmadi') });
    await expect(none.controller.analytics(PERIOD, user)).rejects.toMatchObject(
      { status: 403 },
    );
    expect(none.checkout.send).not.toHaveBeenCalled();
  });

  it('mahsuloti yo‘q optovik — nollar (5 rad qatori, bo‘sh haftalar), checkout va lid servisi so‘ralmaydi', async () => {
    const { controller, checkout, lead, integration } = make({ variants: [] });
    const result = await controller.analytics(PERIOD, user);
    expect(result.total).toEqual({
      orders: 0,
      delivered: 0,
      refused: 0,
      saleRate: null,
      inProgress: { warehouse: 0, transit: 0 },
      cancelled: 0,
    });
    expect(result.regions).toEqual([]);
    expect(result.weeks).toHaveLength(2);
    expect(result.rejectReasons.items).toHaveLength(5);
    expect(checkout.send).not.toHaveBeenCalled();
    expect(lead.send).not.toHaveBeenCalled();
    expect(integration.send).not.toHaveBeenCalled();
  });

  it('javobda mijoz ma’lumoti yo‘q — ism, telefon, manzil, tuman, lid va buyurtma raqami', async () => {
    const { controller } = make();
    const result = await controller.analytics(
      { ...PERIOD, productId: '42' },
      user,
    );
    expect(responseKeys(result).filter((k) => CUSTOMER_KEY.test(k))).toEqual(
      [],
    );
    // shartnoma namunasi ham
    expect(
      responseKeys(WHOLESALER_ANALYTICS_EXAMPLE).filter((k) =>
        CUSTOMER_KEY.test(k),
      ),
    ).toEqual([]);
  });

  it('haftalik kesh: hafta ichida bir xil so‘rov qayta hisoblanmaydi; keyingi dushanba 00:00 (Toshkent) dan — yangisi', async () => {
    const now = { value: NOW };
    const { controller, checkout, lead } = make({ now });
    const query = { ...PERIOD, productId: '42' };
    const first = await controller.analytics(query, user);
    now.value = new Date('2027-01-24T18:59:59.999Z'); // yakshanba 23:59:59 Toshkent
    const same = await controller.analytics(query, user);
    expect(same).toEqual(first);
    expect(checkout.send).toHaveBeenCalledTimes(1);
    expect(lead.send).toHaveBeenCalledTimes(1);

    // boshqa davr yoki boshqa mahsulot — alohida kalit
    await controller.analytics({ ...query, to: '2027-01-16' }, user);
    await controller.analytics(PERIOD, user);
    expect(checkout.send).toHaveBeenCalledTimes(3);

    now.value = MONDAY;
    const next = await controller.analytics(query, user);
    expect(checkout.send).toHaveBeenCalledTimes(4);
    expect(next.generatedAt).toBe(MONDAY.toISOString());
    expect(next.refreshAt).toBe('2027-01-31T19:00:00.000Z');
  });

  it('bir vaqtdagi bir xil so‘rovlar bitta hisobni kutadi', async () => {
    const { controller, checkout } = make();
    const query = { ...PERIOD, productId: '42' };
    const [a, b] = await Promise.all([
      controller.analytics(query, user),
      controller.analytics(query, user),
    ]);
    expect(a).toEqual(b);
    expect(checkout.send).toHaveBeenCalledTimes(1);
  });

  it('qisman javob yo‘q: checkout yoki lid servisi javob bermasa — 5xx va keshga yozilmaydi', async () => {
    for (const fail of [
      { cells: new Error('checkout yo‘q') },
      { rejects: new Error('lid servisi yo‘q') },
    ]) {
      const { controller, checkout } = make(fail);
      const error = (await controller
        .analytics({ ...PERIOD, productId: '42' }, user)
        .catch((e: unknown) => e)) as HttpException;
      expect(error).toBeInstanceOf(HttpException);
      expect(error.getStatus()).toBe(500);
      expect((controller.cache as WholesalerAnalyticsCache).size).toBe(0);
      expect(checkout.send).toHaveBeenCalledTimes(1);
    }
  });

  it('viloyat nomi olinmasa — regionName null, sonlar baribir', async () => {
    const { controller } = make({ tree: new Error('integration yo‘q') });
    const result = await controller.analytics(
      { ...PERIOD, productId: '42' },
      user,
    );
    expect(result.regions.map((r) => [r.regionSoato, r.regionName])).toEqual([
      ['1726', null],
      ['1703', null],
    ]);
    expect(result.regions[0].saleRate).toBe(80);
  });

  it('davr: from > to yoki 366 kundan uzun — 400 details, hech qaysi servis so‘ralmaydi', async () => {
    const { controller, catalog, checkout } = make();
    for (const [query, field] of [
      [{ from: '2027-01-18', to: '2027-01-17' }, 'from'],
      [{ from: '2026-01-01', to: '2027-01-17' }, 'to'],
    ] as const) {
      const error = await controller
        .analytics(query, user)
        .catch((e: unknown) => e);
      expect(body(error)).toMatchObject({
        statusCode: 400,
        details: [{ field }],
      });
    }
    expect(catalog.send).not.toHaveBeenCalled();
    expect(checkout.send).not.toHaveBeenCalled();
  });

  it('so‘rov parametrlari (global ValidationPipe): from/to majburiy sana, productId musbat son', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const details = async (query: Record<string, unknown>) =>
      body(
        await pipe
          .transform(query, {
            type: 'query',
            metatype: WholesalerAnalyticsQueryDto,
          })
          .catch((e: unknown) => e),
      ).details;
    expect(await details({ to: '2027-01-17' })).toEqual([
      { field: 'from', error: 'from YYYY-MM-DD sana bo‘lishi kerak' },
    ]);
    expect(await details({ ...PERIOD, productId: 'abc' })).toEqual([
      { field: 'productId', error: 'productId musbat son bo‘lishi kerak' },
    ]);
    expect(await details({ ...PERIOD, wholesalerId: '16' })).toEqual([
      expect.objectContaining({ field: 'wholesalerId' }),
    ]);
    await expect(
      pipe.transform(
        { ...PERIOD, productId: '42' },
        { type: 'query', metatype: WholesalerAnalyticsQueryDto },
      ),
    ).resolves.toMatchObject({ productId: '42' });
  });

  it('shartnoma namunasi izchil: jami — mahsulot kartasi «Sotuv» namunasi; viloyat va haftalar yig‘indisi — jami; ulush 100', () => {
    const e = WHOLESALER_ANALYTICS_EXAMPLE;
    const s = WHOLESALER_PRODUCT_SALES_EXAMPLE;
    expect(e.total).toEqual({
      orders: s.orders,
      delivered: s.delivered,
      refused: s.refused,
      saleRate: s.saleRate,
      inProgress: s.inProgress,
      cancelled: s.cancelled,
    });
    for (const rows of [e.regions, e.weeks])
      expect(
        rows.reduce(
          (a, r) => [a[0] + r.orders, a[1] + r.delivered, a[2] + r.refused],
          [0, 0, 0],
        ),
      ).toEqual([e.total.orders, e.total.delivered, e.total.refused]);
    expect(e.rejectReasons.items.reduce((a, r) => a + (r.share ?? 0), 0)).toBe(
      100,
    );
    expect(e.rejectReasons.elchi).toBe(e.total.refused);
  });
});
