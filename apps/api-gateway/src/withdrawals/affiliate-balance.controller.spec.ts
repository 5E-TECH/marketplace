import { StreamableFile } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  BalanceMovementKind,
  BalanceMovementState,
  FinanceBalanceMovementRow,
  Role,
  ROLES_KEY,
} from '@app/common';
import {
  AffiliateBalanceController,
  toMovement,
} from './affiliate-balance.controller';

const row = (
  over: Partial<FinanceBalanceMovementRow> = {},
): FinanceBalanceMovementRow => ({
  id: '9134',
  kind: BalanceMovementKind.FEE,
  state: BalanceMovementState.HOLD,
  amount: 86250,
  at: new Date('2027-01-14T08:42:00.000Z'),
  leadId: 'L-1183',
  productName: null,
  baseFee: 65000,
  markup: 21250,
  pagePrice: 287000,
  approvedPrice: 262000,
  releasedAt: null,
  originalAmount: null,
  originalAt: null,
  withdrawalId: null,
  cardMask: null,
  taxAmount: null,
  netAmount: null,
  reason: null,
  streamId: '32',
  productId: '88',
  itemCount: 1,
  ...over,
});

const page = (items: FinanceBalanceMovementRow[]) => ({
  items,
  total: items.length,
  page: 1,
  limit: 10,
  totalPages: items.length ? 1 : 0,
});

describe('BE-25 / FE-07: sotuvchi balans harakatlari va kvitansiya (gateway)', () => {
  const make = () => {
    const finance = { send: jest.fn((..._a: unknown[]): unknown => of({})) };
    const lead = { send: jest.fn((..._a: unknown[]): unknown => of({})) };
    const catalog = { send: jest.fn((..._a: unknown[]): unknown => of({})) };
    const c = new AffiliateBalanceController(
      finance as never,
      lead as never,
      catalog as never,
    );
    return { c, finance, lead, catalog };
  };

  it('faqat AFFILIATE roli', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AffiliateBalanceController)).toEqual([
      Role.AFFILIATE,
    ]);
  });

  it('sotuvchi ID si tokendan; sahifa, hajm va filtrlar finance ga; kod va nom to‘ldiriladi', async () => {
    const { c, finance, lead, catalog } = make();
    finance.send.mockReturnValueOnce(
      of(
        page([
          row(),
          row({
            id: '9135',
            streamId: '33',
            productId: '89',
            itemCount: 3,
            productName: null,
          }),
          row({ id: '9136', productName: 'Choynak', productId: '90' }),
          row({
            id: '9137',
            kind: BalanceMovementKind.WITHDRAWAL,
            state: BalanceMovementState.PAID,
            streamId: null,
            productId: null,
            leadId: null,
            itemCount: 0,
          }),
        ]),
      ),
    );
    lead.send.mockReturnValueOnce(of({ '32': 'k7m2qa', '33': 'p9x4ab' }));
    catalog.send.mockReturnValueOnce(
      of({
        products: [
          { id: '88', name: 'Simsiz quloqchinlar' },
          { id: '89', name: 'Fen' },
        ],
      }),
    );
    const result = await c.movements('42', {
      page: 1,
      limit: 500,
      state: 'HOLD' as never,
      from: '2027-01-01',
      to: '2027-01-14',
    });
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: 'finance.affiliate.movements' },
      {
        affiliateId: '42',
        page: 1,
        limit: 100,
        state: 'HOLD',
        streamId: null,
        from: '2027-01-01',
        to: '2027-01-14',
      },
    );
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: 'lead.stream.codes' },
      { ids: ['32', '33'] },
    );
    // nomi buyurtma faktida bor qator (90) katalogdan so‘ralmaydi
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: 'catalog.display.lookup' },
      { productIds: ['88', '89'] },
    );
    expect(
      result.items.map((i) => [i.id, i.streamCode, i.productName]),
    ).toEqual([
      ['9134', 'k7m2qa', 'Simsiz quloqchinlar'],
      ['9135', 'p9x4ab', 'Fen +2'],
      ['9136', 'k7m2qa', 'Choynak'],
      ['9137', null, null],
    ]);
    for (const item of result.items) {
      expect(item).not.toHaveProperty('streamId');
      expect(item).not.toHaveProperty('productId');
      expect(item).not.toHaveProperty('itemCount');
    }
    expect(result).toMatchObject({ total: 4, page: 1, limit: 10 });
  });

  it('streamCode: lead dan o‘z sahifasi ID si; finance ga ID bilan, kod qayta so‘ralmaydi', async () => {
    const { c, finance, lead } = make();
    lead.send.mockReturnValueOnce(of({ id: '32' }));
    finance.send.mockReturnValueOnce(of(page([row({ productName: 'Fen' })])));
    const result = await c.movements('42', { streamCode: 'k7m2qa' });
    expect(lead.send).toHaveBeenCalledTimes(1);
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: 'lead.stream.id-by-code' },
      { affiliateId: '42', code: 'k7m2qa' },
    );
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: 'finance.affiliate.movements' },
      expect.objectContaining({
        affiliateId: '42',
        page: 1,
        limit: 10,
        streamId: '32',
      }),
    );
    expect(result.items[0].streamCode).toBe('k7m2qa');
  });

  it('boshqa sotuvchining yoki yo‘q sahifa kodi — bo‘sh ro‘yxat, finance ga bormaydi', async () => {
    const { c, finance, lead } = make();
    lead.send.mockReturnValueOnce(of({ id: null }));
    await expect(
      c.movements('42', { streamCode: 'zzzzzz', page: 3, limit: 20 }),
    ).resolves.toEqual({
      items: [],
      total: 0,
      page: 3,
      limit: 20,
      totalPages: 0,
    });
    expect(finance.send).not.toHaveBeenCalled();
  });

  it('lead yoki katalog javob bermasa — ro‘yxat baribir chiqadi (kod va nom null)', async () => {
    const { c, finance, lead, catalog } = make();
    finance.send.mockReturnValueOnce(of(page([row()])));
    lead.send.mockReturnValueOnce(throwError(() => new Error('timeout')));
    catalog.send.mockReturnValueOnce(throwError(() => new Error('timeout')));
    const result = await c.movements('42', {});
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: '9134',
      streamCode: null,
      productName: null,
    });
  });

  it('bo‘sh sahifa — lead va katalogga so‘rov yo‘q', async () => {
    const { c, finance, lead, catalog } = make();
    finance.send.mockReturnValueOnce(of(page([])));
    await expect(c.movements('42', {})).resolves.toMatchObject({
      items: [],
      total: 0,
    });
    expect(lead.send).not.toHaveBeenCalled();
    expect(catalog.send).not.toHaveBeenCalled();
  });

  it('kvitansiya: sotuvchi ID si tokendan, PDF fayl nomi bilan', async () => {
    const { c, finance } = make();
    const pdf = Buffer.from('%PDF-1.3 test');
    finance.send.mockReturnValueOnce(
      of({
        fileName: 'kvitansiya_12.pdf',
        contentType: 'application/pdf',
        base64: pdf.toString('base64'),
      }),
    );
    const file = await c.receipt('42', '12', {
      setHeader: jest.fn(),
    } as never);
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: 'finance.withdrawal.receipt' },
      { affiliateId: '42', id: '12' },
    );
    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="kvitansiya_12.pdf"',
      length: pdf.length,
    });
  });

  it('toMovement: nom buyurtma faktida bo‘lsa katalog nomi ishlatilmaydi; kodsiz sahifa — null', () => {
    const names = new Map([['88', 'Katalog nomi']]);
    expect(
      toMovement(row({ productName: 'Fakt nomi' }), new Map(), names),
    ).toMatchObject({ productName: 'Fakt nomi', streamCode: null });
    expect(
      toMovement(row({ itemCount: 0 }), new Map([['32', 'k7m2qa']]), names),
    ).toMatchObject({ productName: 'Katalog nomi', streamCode: 'k7m2qa' });
  });
});
