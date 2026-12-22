import { ElchiIntegrationService } from './elchi-integration.service';

type AnyMock = Record<string, jest.Mock>;

function makeService(
  overrides: {
    geoRepo?: AnyMock;
    elchi?: AnyMock;
  } = {},
) {
  const geoRepo: AnyMock = {
    findOne: jest.fn(() => Promise.resolve(null)),
    find: jest.fn(() => Promise.resolve([])),
    count: jest.fn(() => Promise.resolve(0)),
    create: jest.fn((x: unknown) => x),
    save: jest.fn((x: unknown) => Promise.resolve(x)),
    ...(overrides.geoRepo ?? {}),
  };
  const elchi: AnyMock = {
    getRegions: jest.fn(() => Promise.resolve([])),
    getDistricts: jest.fn(() => Promise.resolve([])),
    ...(overrides.elchi ?? {}),
  };
  const service = new ElchiIntegrationService(geoRepo as never, elchi as never);
  return { service, geoRepo, elchi };
}

describe('ElchiIntegrationService (C1.6)', () => {
  it('C1.44 TC1/TC2: 181 tuman sync bo‘ladi va har yozuv sato_code bilan saqlanadi', async () => {
    const districts = Array.from({ length: 181 }, (_, index) => ({
      id: String(index + 1),
      name: `Tuman ${index + 1}`,
      region_id: '1',
      sato_code: `1726${String(index + 1).padStart(3, '0')}`,
    }));
    const { service, geoRepo, elchi } = makeService({
      elchi: {
        getRegions: jest.fn(() =>
          Promise.resolve([
            { id: '1', name: 'Toshkent', sato_code: '1726000' },
            { id: '2', name: 'Andijon', sato_code: '1703000' },
          ]),
        ),
        getDistricts: jest.fn(() => Promise.resolve(districts)),
      },
    });

    const res = await service.syncGeoCache();

    expect(res).toEqual({
      regions: 2,
      districts: 181,
      added: 183,
      updated: 0,
      deleted: 0,
    });
    expect(elchi.getRegions).toHaveBeenCalled();
    const saved = geoRepo.save.mock.calls.map((c) => c[0] as any);
    expect(saved).toContainEqual(
      expect.objectContaining({
        kind: 'region',
        elchiId: '1',
        satoCode: '1726000',
      }),
    );
    expect(saved).toContainEqual(
      expect.objectContaining({
        kind: 'district',
        elchiId: '1',
        satoCode: '1726001',
        elchiRegionId: '1',
      }),
    );
    expect(saved.every((row) => Boolean(row.satoCode))).toBe(true);
  });

  it('C1.44 TC3: Elchida yo‘qolgan tuman is_deleted=true bo‘ladi', async () => {
    const removed: any = {
      kind: 'district',
      elchiId: '99',
      name: 'Eski tuman',
      satoCode: '1799999',
      elchiRegionId: '1',
      isDeleted: false,
    };
    const { service, geoRepo } = makeService({
      geoRepo: { find: jest.fn(() => Promise.resolve([removed])) },
      elchi: {
        getRegions: jest.fn(() =>
          Promise.resolve([
            { id: '1', name: 'Toshkent', sato_code: '1726000' },
          ]),
        ),
        getDistricts: jest.fn(() =>
          Promise.resolve([
            {
              id: '10',
              name: 'Chilonzor',
              region_id: '1',
              sato_code: '1726266',
            },
          ]),
        ),
      },
    });

    await expect(service.syncGeoCache()).resolves.toMatchObject({ deleted: 1 });
    expect(removed.isDeleted).toBe(true);
    expect(geoRepo.save).toHaveBeenCalledWith(removed);
  });

  it('C1.44 TC4: Elchidagi yangi tuman cachega qo‘shiladi', async () => {
    const { service, geoRepo } = makeService({
      elchi: {
        getRegions: jest.fn(() =>
          Promise.resolve([
            { id: '1', name: 'Toshkent', sato_code: '1726000' },
          ]),
        ),
        getDistricts: jest.fn(() =>
          Promise.resolve([
            {
              id: '181',
              name: 'Yangihayot',
              region_id: '1',
              sato_code: '1726290',
            },
          ]),
        ),
      },
    });

    await expect(service.syncGeoCache()).resolves.toMatchObject({ added: 2 });
    expect(geoRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'district',
        elchiId: '181',
        name: 'Yangihayot',
        satoCode: '1726290',
        isDeleted: false,
      }),
    );
  });

  it('C1.44: Elchi bo‘sh javobida mavjud cache o‘chirilmaydi', async () => {
    const existing = {
      kind: 'district',
      elchiId: '10',
      isDeleted: false,
    };
    const { service, geoRepo } = makeService({
      geoRepo: { find: jest.fn(() => Promise.resolve([existing])) },
    });

    await expect(service.syncGeoCache()).rejects.toThrow(
      'mavjud cache o‘zgartirilmadi',
    );
    expect(geoRepo.save).not.toHaveBeenCalled();
    expect(existing.isDeleted).toBe(false);
  });

  it('C1.44: kunlik cron geo syncni ishga tushiradi', async () => {
    const { service } = makeService();
    const sync = jest.spyOn(service, 'syncGeoCache').mockResolvedValue({
      regions: 14,
      districts: 181,
      added: 0,
      updated: 0,
      deleted: 0,
    });

    await service.syncGeoCacheDaily();

    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('getRegions keshdan viloyatlar ro‘yxatini oladi', async () => {
    const { service, geoRepo } = makeService({
      geoRepo: {
        find: jest.fn(() =>
          Promise.resolve([
            {
              id: '1',
              elchiId: '1',
              name: 'Toshkent shahri',
              satoCode: '1726000',
            },
            {
              id: '2',
              elchiId: '2',
              name: 'Samarqand viloyati',
              satoCode: '1718000',
            },
          ]),
        ),
      },
    });

    const res = await service.getRegions();
    expect(res).toEqual([
      { id: '1', name: 'Toshkent shahri', satoCode: '1726000' },
      { id: '2', name: 'Samarqand viloyati', satoCode: '1718000' },
    ]);
    expect(geoRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { kind: 'region', isDeleted: false } }),
    );
  });

  it('getDistricts keshdan tumanlar ro‘yxatini oladi', async () => {
    const { service, geoRepo } = makeService({
      geoRepo: {
        find: jest.fn(() =>
          Promise.resolve([
            {
              id: '10',
              elchiId: '10',
              elchiRegionId: '1',
              name: 'Yunusobod tumani',
              satoCode: '1726266',
            },
          ]),
        ),
      },
    });

    const res = await service.getDistricts('1');
    expect(res).toEqual([
      {
        id: '10',
        regionId: '1',
        name: 'Yunusobod tumani',
        satoCode: '1726266',
      },
    ]);
    expect(geoRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          kind: 'district',
          elchiRegionId: '1',
          isDeleted: false,
        },
      }),
    );
  });
});

describe('ElchiIntegrationService: posilka va parallel geo sync', () => {
  it('posilka so‘rovi (elchi_market_id chaqiruvchidan) Elchi klientiga o‘zgarmay uzatiladi (EQ-19 oqimi)', async () => {
    const createShipment = jest.fn().mockResolvedValue({ shipment_id: '900' });
    const { service } = makeService({ elchi: { createShipment } });
    const body = {
      external_order_id: 'seller-order-9',
      elchi_market_id: '137',
      customer: { name: 'Nodira', phone: '+998901234567' },
      address: 'Toshkent',
      items: [{ name: 'Mahsulot', quantity: 1 }],
      cod_amount: 45000,
    };
    await expect(service.createShipment(body)).resolves.toEqual({
      shipment_id: '900',
    });
    expect(createShipment).toHaveBeenCalledWith(body);
  });

  it('BE-38: parallel syncGeoCache bitta sinxronlashga qo‘shiladi, tugagach yangisi boshlanadi', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { service, elchi } = makeService({
      elchi: {
        getRegions: jest.fn(async () => {
          await gate;
          return [{ id: '1', name: 'Toshkent', sato_code: '1726000' }];
        }),
        getDistricts: jest.fn(async () => [
          { id: '10', name: 'Yunusobod', region_id: '1', sato_code: '1726266' },
        ]),
      },
    });

    const first = service.syncGeoCache();
    const second = service.syncGeoCache();
    expect(second).toBe(first);
    release();
    await Promise.all([first, second]);
    expect(elchi.getRegions).toHaveBeenCalledTimes(1);

    await service.syncGeoCache();
    expect(elchi.getRegions).toHaveBeenCalledTimes(2);
  });

  it('BE-46: ko‘p posilka holati — noto‘g‘ri va takror ID tashlanadi, 100 dan ko‘p — 400, Elchi xatosi matni bilan FAILED', async () => {
    const { service, elchi } = makeService();
    elchi.getShipmentsStatus = jest
      .fn()
      .mockResolvedValueOnce({ items: [], notFound: ['5'], failed: [] })
      .mockRejectedValueOnce(
        new Error('Elchi API POST /partner/shipments/status → 503: down'),
      );
    await expect(
      service.shipmentsStatus({ shipmentIds: ['5', '5', 'x', '', '0'] }),
    ).resolves.toEqual({ items: [], notFound: ['5'], failed: [] });
    expect(elchi.getShipmentsStatus).toHaveBeenLastCalledWith(['5']);
    await expect(
      service.shipmentsStatus({ shipmentIds: ['7', '8'] }),
    ).resolves.toEqual({
      items: [],
      notFound: [],
      failed: [
        {
          shipmentId: '7',
          error: 'Elchi API POST /partner/shipments/status → 503: down',
        },
        {
          shipmentId: '8',
          error: 'Elchi API POST /partner/shipments/status → 503: down',
        },
      ],
    });
    await expect(
      service.shipmentsStatus({
        shipmentIds: Array.from({ length: 101 }, (_, i) => String(i + 1)),
      }),
    ).rejects.toThrow('100 tadan ko‘p');
  });
});
