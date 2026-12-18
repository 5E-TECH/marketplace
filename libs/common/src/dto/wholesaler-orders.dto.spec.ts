import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { LeadOrderStatus } from './order-events.dto';
import {
  WHOLESALER_ORDER_TAB_STATUSES,
  WholesalerOrderInspection,
  wholesalerOrdersInput,
  wholesalerOrdersPeriod,
  WholesalerOrdersQueryDto,
  WholesalerOrderTab,
  WholesalerReturnKind,
  WholesalerReturnOrderRow,
  wholesalerReturnsListInput,
  WholesalerReturnsQueryDto,
  WholesalerReturnStage,
  wholesalerReturnsView,
} from './wholesaler-orders.dto';

/** BE-61 (OPT-3): optovik buyurtmalari va qaytganlari — umumiy qoidalar va gateway ValidationPipe (main.ts). */
describe('BE-61: wholesaler-orders.dto', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const query = <T>(metatype: new () => T, value: Record<string, unknown>) =>
    pipe.transform(value, { type: 'query', metatype }) as Promise<T>;
  const messages = async <T>(
    metatype: new () => T,
    value: Record<string, unknown>,
  ): Promise<string[]> => {
    const error = (await query(metatype, value).catch(
      (e: unknown) => e,
    )) as BadRequestException;
    expect(error).toBeInstanceOf(BadRequestException);
    return (error.getResponse() as { message: string[] }).message;
  };
  const detailsOf = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      return (
        (e as BadRequestException).getResponse() as {
          details: Array<{ field: string }>;
        }
      ).details.map((d) => d.field);
    }
    throw new Error('xato kutilgan edi');
  };

  it('yorliqlar T5 holatlarini to‘liq va takrorsiz qoplaydi (qaytish yo‘li — jurnal bo‘yicha)', () => {
    const all = Object.values(WHOLESALER_ORDER_TAB_STATUSES).flat();
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual(Object.values(LeadOrderStatus).sort());
  });

  it('so‘rov: hammasi ixtiyoriy; sahifa, yorliq, davr, mahsulot tekshiriladi', async () => {
    await expect(query(WholesalerOrdersQueryDto, {})).resolves.toEqual({});
    await expect(
      query(WholesalerOrdersQueryDto, {
        status: 'DELIVERED',
        from: '2027-01-01',
        to: '2027-01-31',
        productId: '42',
        page: '2',
        limit: '50',
      }),
    ).resolves.toMatchObject({ page: 2, limit: 50, status: 'DELIVERED' });
    expect(
      await messages(WholesalerOrdersQueryDto, {
        status: 'SOLD',
        from: '2027-02-30',
        productId: 'abc',
        limit: '101',
        page: '0',
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining('status —'),
        'from YYYY-MM-DD sana bo‘lishi kerak',
        'productId musbat son bo‘lishi kerak',
        'limit 100 dan oshmasin',
        'page kamida 1',
      ]),
    );
    expect(
      await messages(WholesalerOrdersQueryDto, { wholesalerId: '16' }),
    ).toEqual(['property wholesalerId should not exist']);
    expect(await messages(WholesalerReturnsQueryDto, { kind: 'X' })).toEqual([
      expect.stringContaining('kind —'),
    ]);
    await expect(
      query(WholesalerReturnsQueryDto, { kind: 'CUSTOMER_RETURN' }),
    ).resolves.toEqual({ kind: 'CUSTOMER_RETURN' });
  });

  it('davr: ixtiyoriy, from ≤ to; bo‘sh qiymat — chegarasiz', () => {
    expect(wholesalerOrdersPeriod(undefined, undefined)).toEqual({
      from: null,
      to: null,
    });
    expect(wholesalerOrdersPeriod('2027-01-01', '')).toEqual({
      from: '2027-01-01',
      to: null,
    });
    expect(wholesalerOrdersPeriod('2027-01-05', '2027-01-05')).toEqual({
      from: '2027-01-05',
      to: '2027-01-05',
    });
    expect(
      detailsOf(() => wholesalerOrdersPeriod('2027-01-06', '2027-01-05')),
    ).toEqual(['from']);
    expect(detailsOf(() => wholesalerOrdersPeriod(null, '2027-13-01'))).toEqual(
      ['to'],
    );
  });

  it('ichki kirish: standart sahifa, null filtrlar; noto‘g‘ri qiymat — details', () => {
    expect(wholesalerOrdersInput({ wholesalerId: '15' })).toEqual({
      wholesalerId: '15',
      status: null,
      productId: null,
      from: null,
      to: null,
      page: 1,
      limit: 20,
    });
    expect(
      wholesalerReturnsListInput({
        wholesalerId: '15',
        kind: 'REFUSED',
        page: 3,
        limit: 5,
      }),
    ).toMatchObject({ kind: 'REFUSED', page: 3, limit: 5 });
    expect(detailsOf(() => wholesalerOrdersInput({}))).toEqual([
      'wholesalerId',
    ]);
    expect(
      detailsOf(() => wholesalerOrdersInput({ wholesalerId: '15', limit: 0 })),
    ).toEqual(['limit']);
    expect(
      detailsOf(() => wholesalerOrdersInput({ wholesalerId: '15', page: 1.5 })),
    ).toEqual(['page']);
    expect(
      detailsOf(() =>
        wholesalerOrdersInput({ wholesalerId: '15', status: 'X' }),
      ),
    ).toEqual(['status']);
  });

  describe('wholesalerReturnsView', () => {
    const row = (
      over: Partial<WholesalerReturnOrderRow> = {},
    ): WholesalerReturnOrderRow => ({
      orderId: '1284',
      orderNumber: 'L-1284',
      kind: WholesalerReturnKind.CUSTOMER_RETURN,
      stage: WholesalerReturnStage.SORTED,
      returnedAt: '2027-01-13T09:00:00.000Z',
      productId: '42',
      productName: 'Quloqchin',
      quantity: 3,
      regionName: 'Toshkent shahri',
      amount: 420000,
      variantIds: ['842', '942'],
      ...over,
    });
    const inspection = (
      over: Partial<WholesalerOrderInspection> = {},
    ): WholesalerOrderInspection => ({
      orderRef: '1284',
      variantId: '842',
      sellable: 1,
      defective: 1,
      inspectedAt: '2027-01-14T07:30:00.000Z',
      handed: 0,
      act: null,
      ...over,
    });
    const page = (items: WholesalerReturnOrderRow[]) => ({
      items,
      total: items.length,
      page: 1,
      limit: 20,
      counts: { ALL: items.length, REFUSED: 0, CUSTOMER_RETURN: items.length },
    });

    it('SORTED qatorda shu mahsulot variantlari yig‘indisi; brak bo‘lsa BA-, oxirgi OT-akt; variantIds chiqmaydi', () => {
      const view = wholesalerReturnsView(
        page([row()]),
        [
          inspection(),
          inspection({
            variantId: '942',
            sellable: 0,
            defective: 1,
            inspectedAt: '2027-01-14T08:00:00.000Z',
            handed: 1,
            act: 'OT-000003',
          }),
          // boshqa buyurtma va boshqa (so‘ralmagan) variant — kirmaydi
          inspection({ orderRef: '1290', defective: 9 }),
          inspection({ variantId: '1842', defective: 9 }),
        ],
        [],
      );
      expect(view.items).toEqual([
        {
          orderId: '1284',
          orderNumber: 'L-1284',
          kind: 'CUSTOMER_RETURN',
          stage: 'SORTED',
          returnedAt: '2027-01-13T09:00:00.000Z',
          productId: '42',
          productName: 'Quloqchin',
          quantity: 3,
          regionName: 'Toshkent shahri',
          amount: 420000,
          sorting: {
            restocked: 1,
            defective: 2,
            sortedAt: '2027-01-14T08:00:00.000Z',
            defectAct: 'BA-001284',
            handedToWholesaler: 1,
            returnAct: 'OT-000003',
          },
        },
      ]);
      expect(JSON.stringify(view)).not.toContain('variantIds');
    });

    it('brak yo‘q — BA- null; saralanmagan yoki natija topilmagan — sorting null; bo‘sh javob', () => {
      const view = wholesalerReturnsView(
        page([
          row({ orderId: '1', variantIds: ['842'] }),
          row({ orderId: '2', stage: WholesalerReturnStage.SORTING }),
          row({ orderId: '3' }),
        ]),
        [
          inspection({ orderRef: '1', defective: 0, sellable: 2 }),
          inspection({ orderRef: '2' }),
        ],
        [],
      );
      expect(view.items.map((r) => r.sorting)).toEqual([
        {
          restocked: 2,
          defective: 0,
          sortedAt: '2027-01-14T07:30:00.000Z',
          defectAct: null,
          handedToWholesaler: 0,
          returnAct: null,
        },
        null,
        null,
      ]);
      expect(
        wholesalerReturnsView(undefined as never, undefined as never, []),
      ).toEqual({
        items: [],
        total: 0,
        page: 1,
        limit: 20,
        counts: { ALL: 0, REFUSED: 0, CUSTOMER_RETURN: 0 },
        acts: [],
      });
    });
  });

  it('yorliq enum qiymatlari frontend bilan kelishilgan kalitlar', () => {
    expect(Object.values(WholesalerOrderTab)).toEqual([
      'WAREHOUSE',
      'TRANSIT',
      'DELIVERED',
      'REFUSED',
      'RETURNED',
      'CANCELLED',
    ]);
  });
});
