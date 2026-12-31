import { of, throwError } from 'rxjs';
import {
  IDENTITY_AFFILIATE_RPC,
  Role,
  ROLES_KEY,
  SELLER_RATINGS_RPC,
  SellerRatingSourceRow,
} from '@app/common';
import { AdminSellerRatingsController } from './admin-seller-ratings.controller';

const src = (
  affiliateId: string,
  quality: SellerRatingSourceRow['quality'],
  validRate: number | null,
  extra: Partial<SellerRatingSourceRow> = {},
): SellerRatingSourceRow => ({
  affiliateId,
  day: '2027-01-13',
  leads: 60,
  validLeads: 30,
  confirmed: 10,
  delivered: 5,
  refused: 2,
  validRate,
  confirmRate: 30,
  saleRate: 70,
  quality,
  lowReasons: [],
  incidentId: null,
  sanction: null,
  previous: null,
  lowDays: 0,
  ...extra,
});

const day = {
  day: '2027-01-13',
  latest: '2027-01-13',
  computedAt: '2027-01-14T00:40:00.000Z',
  rules: {
    windowDays: 7,
    minLeads: 50,
    validPercent: 60,
    confirmPercent: 25,
    salePercent: null,
  },
  rows: [
    src('101', 'OK', 80, { leads: 90 }),
    src('102', 'LOW', 50, { sanction: 'WARNING', lowDays: 4 }),
    src('103', 'NOT_RATED', null),
    src('104', 'LOW', 40, { sanction: 'HOLD', lowDays: 1 }),
  ],
};

const person = (id: string, name: string, isBlocked = false) => ({
  id,
  name,
  phoneMasked: `****0${id}`,
  isBlocked,
});

function setup(identity?: jest.Mock) {
  const lead = jest.fn(() => of(day));
  const ident =
    identity ??
    jest.fn((_p: unknown, q: { search?: string }) =>
      of({
        items: q.search
          ? [person('102', 'Diyor Saidov')]
          : [
              person('101', 'Aziz'),
              person('102', 'Diyor Saidov'),
              person('103', 'Bek'),
              person('104', 'Olim', true),
            ],
      }),
    );
  return {
    controller: new AdminSellerRatingsController(
      { send: lead } as never,
      { send: ident } as never,
    ),
    lead,
    identity: ident,
  };
}

describe('AdminSellerRatingsController (BE-143, FE-58 §3.1)', () => {
  it('rollar: ADMIN, SUPERADMIN', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminSellerRatingsController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
  });

  it('sukut tartibi: past, hisoblanmagan, me’yorda; ism va blok identity dan, BLOCKED ustun (TC1)', async () => {
    const { controller, lead, identity } = setup();
    const r = await controller.list({ day: '2027-01-13' });
    expect(lead).toHaveBeenCalledWith(
      { cmd: SELLER_RATINGS_RPC.DAY },
      { day: '2027-01-13' },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: IDENTITY_AFFILIATE_RPC.ADMIN_LIST },
      expect.objectContaining({
        ids: ['101', '102', '103', '104'],
        limit: 100,
      }),
    );
    expect(r.items.map((i) => [i.affiliateId, i.sanction])).toEqual([
      ['104', 'BLOCKED'],
      ['102', 'WARNING'],
      ['103', null],
      ['101', null],
    ]);
    expect(r.items[1]).toMatchObject({
      name: 'Diyor Saidov',
      phoneMasked: '****0102',
    });
    expect(r.counts).toEqual({ ALL: 4, OK: 1, LOW: 2, NOT_RATED: 1 });
    expect(r).toMatchObject({
      day: '2027-01-13',
      latest: '2027-01-13',
      total: 4,
      totalPages: 1,
    });
  });

  it('filtrlar: sifat va jazo (sonlar filtrdan oldin), qidiruv (sonlar qidiruvdan keyin), saralash', async () => {
    const { controller } = setup();
    const low = await controller.list({ quality: 'LOW', sanction: 'NONE' });
    expect(low.items).toEqual([]);
    expect(low.counts.ALL).toBe(4);
    expect(
      (await controller.list({ sanction: 'BLOCKED' })).items.map(
        (i) => i.affiliateId,
      ),
    ).toEqual(['104']);
    const found = await controller.list({ search: 'Diyor' });
    expect(found.items.map((i) => i.affiliateId)).toEqual(['102']);
    expect(found.counts).toEqual({ ALL: 1, OK: 0, LOW: 1, NOT_RATED: 0 });
    expect(
      (await controller.list({ sort: 'leads' })).items[0].affiliateId,
    ).toBe('101');
    expect(
      (await controller.list({ sort: 'lowDays' })).items[0].affiliateId,
    ).toBe('102');
    expect(
      (await controller.list({ sort: 'validRate' })).items.map(
        (i) => i.affiliateId,
      ),
    ).toEqual(['104', '102', '101', '103']);
    const paged = await controller.list({ page: 2, limit: 3 });
    expect(paged).toMatchObject({ total: 4, totalPages: 2 });
    expect(paged.items).toHaveLength(1);
  });

  it('identity javob bermasa — raqamlar ko‘rinadi, ism null; qidiruvda xato qaytadi', async () => {
    const { controller } = setup(
      jest.fn(() => throwError(() => new Error('down'))),
    );
    const r = await controller.list({});
    expect(r.items).toHaveLength(4);
    expect(r.items.every((i) => i.name === null)).toBe(true);
    await expect(controller.list({ search: 'Diyor' })).rejects.toBeDefined();
  });
});
