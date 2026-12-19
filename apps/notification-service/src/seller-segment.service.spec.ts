import { BadRequestException } from '@nestjs/common';
import { Observable, of } from 'rxjs';
import {
  AdminSellerQuality,
  LEAD_CATALOG_RPC,
  SELLER_SEGMENT_MAX_RECIPIENTS,
  SELLER_SEGMENT_RPC,
} from '@app/common';
import { SellerSegmentService } from './seller-segment.service';

type Handler = (data: any) => unknown;

function client(handlers: Record<string, Handler>) {
  return {
    send: jest.fn(
      (pattern: { cmd: string }, data: unknown): Observable<unknown> => {
        const handler = handlers[pattern.cmd];
        if (!handler) throw new Error(`kutilmagan RPC ${pattern.cmd}`);
        return of(handler(data));
      },
    ),
  };
}

function setup(
  handlers: {
    identity?: Record<string, Handler>;
    lead?: Record<string, Handler>;
    catalog?: Record<string, Handler>;
  } = {},
) {
  const identity = client({
    [SELLER_SEGMENT_RPC.IDENTITY_IDS]: () => ({ ids: ['1', '2', '3'] }),
    ...handlers.identity,
  });
  const lead = client(handlers.lead ?? {});
  const catalog = client(handlers.catalog ?? {});
  const service = new SellerSegmentService(
    identity as never,
    lead as never,
    catalog as never,
  );
  return { service, identity, lead, catalog };
}

describe('BE-87 SellerSegmentService (notification)', () => {
  describe('normalize — mikroservisda ValidationPipe yo‘q', () => {
    const { service } = setup();

    it('bo‘sh segment — hamma faol sotuvchi; kalitlar tartibi barqaror, bo‘sh qiymatlar tushadi', () => {
      expect(service.normalize(undefined)).toEqual({});
      expect(
        service.normalize({
          registeredTo: '2026-12-18',
          quality: AdminSellerQuality.OK,
          categoryId: 12,
          activeDays: '7',
          registeredFrom: '',
        }),
      ).toStrictEqual({
        activeDays: 7,
        categoryId: '12',
        quality: AdminSellerQuality.OK,
        registeredTo: '2026-12-18',
      });
      expect(
        Object.keys(
          service.normalize({
            registeredTo: '2026-12-18',
            registeredFrom: '2026-12-01',
            activeDays: 3,
          }),
        ),
      ).toEqual(['activeDays', 'registeredFrom', 'registeredTo']);
    });

    it.each([
      [{ activeDays: 0 }],
      [{ activeDays: 91 }],
      [{ activeDays: 1.5 }],
      [{ categoryId: 'abc' }],
      [{ quality: 'GOOD' }],
      [{ registeredFrom: '2026-02-30' }],
      [{ registeredFrom: '18.12.2026' }],
      [{ registeredFrom: '2026-12-19', registeredTo: '2026-12-18' }],
      ['sotuvchilar'],
    ])('%j — 400', (segment) => {
      expect(() => service.normalize(segment)).toThrow(BadRequestException);
    });
  });

  it('faqat sana sharti — lid va katalog so‘ralmaydi, identity ga ids: null', async () => {
    const { service, identity, lead, catalog } = setup();
    await expect(
      service.resolve({ registeredFrom: '2026-12-01' }),
    ).resolves.toEqual(['1', '2', '3']);
    expect(lead.send).not.toHaveBeenCalled();
    expect(catalog.send).not.toHaveBeenCalled();
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: SELLER_SEGMENT_RPC.IDENTITY_IDS },
      {
        registeredFrom: '2026-12-01',
        registeredTo: undefined,
        ids: null,
        excludeIds: [],
      },
    );
  });

  it('kategoriya → katalog mahsulotlari → lid (faollik, sifat) → identity (include/exclude)', async () => {
    const { service, identity, lead, catalog } = setup({
      catalog: {
        [SELLER_SEGMENT_RPC.CATEGORY_PRODUCTS]: () => ({
          productIds: ['501', '502'],
        }),
      },
      lead: {
        [SELLER_SEGMENT_RPC.LEAD_AFFILIATES]: () => ({
          include: ['2', '3'],
          exclude: [],
        }),
      },
      identity: {
        [SELLER_SEGMENT_RPC.IDENTITY_IDS]: () => ({ ids: ['3'] }),
      },
    });
    await expect(
      service.resolve({
        activeDays: 7,
        categoryId: '12',
        quality: AdminSellerQuality.OK,
      }),
    ).resolves.toEqual(['3']);
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: SELLER_SEGMENT_RPC.CATEGORY_PRODUCTS },
      { categoryId: '12' },
    );
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: SELLER_SEGMENT_RPC.LEAD_AFFILIATES },
      {
        activeDays: 7,
        productIds: ['501', '502'],
        quality: AdminSellerQuality.OK,
      },
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: SELLER_SEGMENT_RPC.IDENTITY_IDS },
      expect.objectContaining({ ids: ['2', '3'], excludeIds: [] }),
    );
  });

  it('lid tomoni hech kimni bermasa — identity so‘ralmaydi, 0', async () => {
    const { service, identity } = setup({
      lead: {
        [SELLER_SEGMENT_RPC.LEAD_AFFILIATES]: () => ({
          include: [],
          exclude: [],
        }),
      },
    });
    await expect(service.resolve({ activeDays: 7 })).resolves.toEqual([]);
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('NOT_RATED — baholanganlar identity da chiqariladi', async () => {
    const { service, identity } = setup({
      lead: {
        [SELLER_SEGMENT_RPC.LEAD_AFFILIATES]: () => ({
          include: null,
          exclude: ['1'],
        }),
      },
    });
    await service.resolve({ quality: AdminSellerQuality.NOT_RATED });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: SELLER_SEGMENT_RPC.IDENTITY_IDS },
      expect.objectContaining({ ids: null, excludeIds: ['1'] }),
    );
  });

  it(`${SELLER_SEGMENT_MAX_RECIPIENTS} dan ortiq sotuvchi — 400`, async () => {
    const { service } = setup({
      identity: {
        [SELLER_SEGMENT_RPC.IDENTITY_IDS]: () => ({
          ids: Array.from(
            { length: SELLER_SEGMENT_MAX_RECIPIENTS + 1 },
            (_, i) => String(i + 1),
          ),
        }),
      },
    });
    await expect(service.resolve({})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('offer: sotuvchilarga ochiq — nomi bilan; yopiq, olib tashlangan yoki yo‘q — 400', async () => {
    const offers: Record<string, unknown> = {
      '501': {
        productId: '501',
        name: 'Quloqchin',
        cpaAvailable: true,
        withdrawn: false,
      },
      '502': {
        productId: '502',
        name: 'Yopiq',
        cpaAvailable: false,
        withdrawn: false,
      },
      '503': {
        productId: '503',
        name: 'Olingan',
        cpaAvailable: true,
        withdrawn: true,
      },
    };
    const { service } = setup({
      catalog: {
        [LEAD_CATALOG_RPC.OFFER_GET]: (data: { productId: string }) =>
          offers[data.productId] ?? null,
      },
    });
    await expect(service.offer(null)).resolves.toBeNull();
    await expect(service.offer('501')).resolves.toEqual({
      id: '501',
      name: 'Quloqchin',
    });
    for (const id of ['502', '503', '504'])
      await expect(service.offer(id)).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });

  it('aloqa: bo‘sh bo‘lak — RPC yo‘q; javob id bo‘yicha xarita', async () => {
    const { service, identity } = setup({
      identity: {
        [SELLER_SEGMENT_RPC.IDENTITY_CONTACTS]: () => [
          { id: '2', phone: '+998900000002', email: null },
        ],
      },
    });
    await expect(service.contacts([])).resolves.toEqual(new Map());
    expect(identity.send).not.toHaveBeenCalled();
    const contacts = await service.contacts(['1', '2']);
    expect([...contacts.keys()]).toEqual(['2']);
  });
});
