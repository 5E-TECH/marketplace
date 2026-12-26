import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  ADMIN_STREAM_RPC,
  AdminSellerQuality,
  AdminSellerSanctionKind,
  AdminSellerStatus,
  FINANCE_AFFILIATE_ADMIN_RPC,
  IDENTITY_AFFILIATE_RPC,
  IDENTITY_USER_NAMES,
  IdentityAffiliateRow,
  LEAD_ADMIN_SELLER_RPC,
  LEAD_OFFER_AFFILIATES_RPC,
  SelfEmployedStatus,
  SellerSummaryRow,
} from '@app/common';
import { AdminSellersService } from './admin-sellers.service';

type Handler = (data: any) => unknown;
/** RPC stub: `cmd` bo‘yicha javob; handler tashlagan xato RPC xatosi bo‘lib qaytadi. */
function rpc(handlers: Record<string, Handler>) {
  const send = jest.fn((pattern: { cmd: string }, data: unknown) => {
    const handler = handlers[pattern.cmd];
    if (!handler)
      return throwError(() => ({ status: 500, message: pattern.cmd }));
    try {
      return of(handler(data));
    } catch (error) {
      return throwError(() => error);
    }
  });
  return { send };
}
const down = () => {
  throw { status: 503, message: 'servis o‘chiq' };
};
const calls = (client: { send: jest.Mock }, cmd: string) =>
  client.send.mock.calls
    .filter(([pattern]) => pattern.cmd === cmd)
    .map(([, data]) => data);

const FULL_PHONE = '+998901112233';
const NOW = new Date('2026-12-18T10:00:00Z');
const PERIOD = { from: '2026-11-19', to: '2026-12-18' };

const row = (
  id: string,
  over: Partial<IdentityAffiliateRow> = {},
): IdentityAffiliateRow =>
  ({
    id,
    name: `Sotuvchi ${id}`,
    firstName: 'Bobur',
    lastName: null,
    phoneMasked: '****2233',
    isActive: true,
    isBlocked: false,
    createdAt: '2026-10-01T08:00:00.000Z',
    lastLoginAt: null,
    offer: null,
    block: null,
    // identity xatosi bo‘lsa ham to‘liq raqam javobga o‘tmasligi kerak
    phone: FULL_PHONE,
    ...over,
  }) as IdentityAffiliateRow;

const stats = (key: string) => ({
  key,
  clicks: 120,
  leads: 51,
  invalid: 5,
  duplicates: 2,
  validLeads: 44,
  noContact: 3,
  attempts: null,
  worked: null,
  confirmed: 20,
  delivered: 12,
  refused: 2,
  validLeadRate: 86,
  approveRate: 45,
  saleRate: 86,
  lostLeadRate: 7,
  // BE-106: upsell foizi (lead-service qatorida)
  upsellRate: 25,
  firstCallMedianMinutes: 4,
  averageCheck: 262000,
  affiliateIncome: 999,
  epc: 8,
  internal: 'ichki',
});

const summary = (
  id: string,
  over: Partial<SellerSummaryRow> = {},
): SellerSummaryRow =>
  ({
    affiliateId: id,
    streams: 3,
    stoppedStreams: 1,
    sanction: null,
    fraudBlock: null,
    stats: stats(id),
    quality: AdminSellerQuality.OK,
    ...over,
  }) as SellerSummaryRow;

function setup(
  rows: IdentityAffiliateRow[],
  over: {
    identity?: Record<string, Handler>;
    lead?: Record<string, Handler>;
    finance?: Record<string, Handler>;
    summaries?: Record<string, Partial<SellerSummaryRow>>;
  } = {},
) {
  const identity = rpc({
    [IDENTITY_AFFILIATE_RPC.ADMIN_LIST]: (q: {
      ids?: string[];
      blocked?: boolean;
      excludeIds?: string[];
    }) => {
      const items = rows.filter(
        (r) =>
          (q.ids === undefined || q.ids.includes(r.id)) &&
          (q.blocked === undefined || r.isBlocked === q.blocked) &&
          !(q.excludeIds ?? []).includes(r.id),
      );
      return {
        items,
        total: items.length,
        page: 1,
        limit: 20,
        totalPages: items.length ? 1 : 0,
      };
    },
    ...over.identity,
  });
  const lead = rpc({
    [LEAD_ADMIN_SELLER_RPC.SUMMARY]: (q: { affiliateIds: string[] }) =>
      q.affiliateIds.map((id) => summary(id, over.summaries?.[id])),
    ...over.lead,
  });
  const finance = rpc({
    [FINANCE_AFFILIATE_ADMIN_RPC.BALANCES]: (q: { affiliateIds: string[] }) =>
      q.affiliateIds.map((affiliateId) => ({
        affiliateId,
        hold: 130000,
        available: 1200000,
        reserved: 0,
        withdrawable: 1200000,
        internal: 'ichki',
      })),
    [FINANCE_AFFILIATE_ADMIN_RPC.SELF_EMPLOYED_STATUSES]: (q: {
      affiliateIds: string[];
    }) =>
      q.affiliateIds.map((affiliateId) => ({
        affiliateId,
        status: SelfEmployedStatus.VERIFIED,
      })),
    ...over.finance,
  });
  const service = new AdminSellersService(
    identity as never,
    lead as never,
    finance as never,
  );
  return { service, identity, lead, finance };
}

/** Javobning hamma darajasidagi kalitlar. */
function keys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => keys(v, out));
  else if (value && typeof value === 'object' && !(value instanceof Date))
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      keys(v, out);
    }
  return out;
}

describe('BE-55: admin sotuvchilar ro‘yxati (gateway yig‘ishi)', () => {
  it('yig‘ish: identity sahifasi → lead SUMMARY + finance; qator aniq maydonlar bilan, davr sukut 30 kun', async () => {
    const { service, identity, lead, finance } = setup([
      row('42', {
        offer: {
          version: '1.1',
          acceptedAt: '2026-11-02T08:00:00.000Z',
          current: true,
        },
        lastLoginAt: '2026-12-17T08:00:00.000Z',
      }),
    ]);
    const page = await service.list({}, NOW);

    expect(calls(identity, IDENTITY_AFFILIATE_RPC.ADMIN_LIST)).toEqual([
      { page: 1, limit: 20 },
    ]);
    expect(calls(lead, LEAD_ADMIN_SELLER_RPC.SANCTIONS)).toEqual([]);
    expect(calls(lead, LEAD_ADMIN_SELLER_RPC.SUMMARY)).toEqual([
      { affiliateIds: ['42'], ...PERIOD },
    ]);
    expect(calls(finance, FINANCE_AFFILIATE_ADMIN_RPC.BALANCES)).toEqual([
      { affiliateIds: ['42'] },
    ]);
    const { internal: _ignored, ...expectedStats } = stats('42');
    expect(JSON.parse(JSON.stringify(page))).toEqual({
      items: [
        {
          id: '42',
          name: 'Sotuvchi 42',
          firstName: 'Bobur',
          lastName: null,
          phoneMasked: '****2233',
          status: 'ACTIVE',
          statusSince: null,
          isActive: true,
          isBlocked: false,
          createdAt: '2026-10-01T08:00:00.000Z',
          lastLoginAt: '2026-12-17T08:00:00.000Z',
          sanction: null,
          block: null,
          offer: {
            version: '1.1',
            acceptedAt: '2026-11-02T08:00:00.000Z',
            current: true,
          },
          selfEmployedStatus: 'VERIFIED',
          affiliate: { streams: 3, stoppedStreams: 1 },
          stats: { ...expectedStats, affiliateIncome: null, epc: null },
          quality: 'OK',
          balance: {
            hold: 130000,
            available: 1200000,
            reserved: 0,
            withdrawable: 1200000,
          },
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
      period: PERIOD,
      unavailable: [],
    });
  });

  it('niqob: ro‘yxat JSON ida to‘liq telefon ham, `phone` kaliti ham yo‘q (identity xato qilib to‘liq raqam bersa ham)', async () => {
    const { service } = setup([
      row('42'),
      row('43', { phoneMasked: '+998907776655' }),
    ]);
    const page = await service.list({}, NOW);
    const json = JSON.stringify(page);
    expect(json).not.toContain(FULL_PHONE);
    expect(json).not.toContain('998907776655');
    expect(keys(page)).not.toContain('phone');
    expect(page.items.map((i) => i.phoneMasked)).toEqual([
      '****2233',
      '****6655',
    ]);
  });

  it('TC5: status=BLOCKED — identity `blocked: true`, faqat bloklanganlar; jazolar so‘ralmaydi', async () => {
    const { service, identity, lead } = setup(
      [
        row('42'),
        row('43', {
          isBlocked: true,
          block: {
            at: '2026-12-01T10:00:00.000Z',
            byId: '7',
            byName: 'Akmal',
            reason: 'Aldov',
          },
        }),
      ],
      {
        summaries: {
          '43': {
            sanction: {
              kind: AdminSellerSanctionKind.HOLD,
              since: '2026-11-01T00:00:00.000Z',
            },
          },
        },
      },
    );
    const page = await service.list({ status: AdminSellerStatus.BLOCKED }, NOW);
    expect(calls(identity, IDENTITY_AFFILIATE_RPC.ADMIN_LIST)).toEqual([
      { blocked: true, page: 1, limit: 20 },
    ]);
    expect(calls(lead, LEAD_ADMIN_SELLER_RPC.SANCTIONS)).toEqual([]);
    expect(page.items.map((i) => [i.id, i.status])).toEqual([
      ['43', 'BLOCKED'],
    ]);
    expect(page.items[0].statusSince).toEqual(
      new Date('2026-12-01T10:00:00.000Z'),
    );
    expect(page.items[0].block).toMatchObject({
      by: 'Akmal',
      byId: '7',
      reason: 'Aldov',
      source: 'ADMIN',
    });
  });

  it('HOLD/WARNING — faqat shu jazolilar (`ids`, blocked:false); ACTIVE — jazolilar chiqariladi (`excludeIds`)', async () => {
    const sanctions = jest.fn((q: { kind?: string }) =>
      q.kind === 'HOLD'
        ? [
            {
              affiliateId: '42',
              kind: 'HOLD',
              since: '2026-12-02T00:00:00.000Z',
            },
          ]
        : [
            {
              affiliateId: '42',
              kind: 'HOLD',
              since: '2026-12-02T00:00:00.000Z',
            },
            {
              affiliateId: '44',
              kind: 'WARNING',
              since: '2026-12-05T00:00:00.000Z',
            },
          ],
    );
    const { service, identity } = setup([row('42'), row('43'), row('44')], {
      lead: { [LEAD_ADMIN_SELLER_RPC.SANCTIONS]: sanctions },
      summaries: {
        '42': {
          sanction: {
            kind: AdminSellerSanctionKind.HOLD,
            since: '2026-12-02T00:00:00.000Z',
          },
        },
      },
    });
    const hold = await service.list({ status: AdminSellerStatus.HOLD }, NOW);
    expect(hold.items.map((i) => [i.id, i.status, i.statusSince])).toEqual([
      ['42', 'HOLD', new Date('2026-12-02T00:00:00.000Z')],
    ]);
    const active = await service.list(
      { status: AdminSellerStatus.ACTIVE },
      NOW,
    );
    expect(active.items.map((i) => [i.id, i.status])).toEqual([
      ['43', 'ACTIVE'],
    ]);
    expect(sanctions.mock.calls.map(([q]) => q)).toEqual([
      { kind: 'HOLD' },
      {},
    ]);
    expect(calls(identity, IDENTITY_AFFILIATE_RPC.ADMIN_LIST)).toEqual([
      { ids: ['42'], blocked: false, page: 1, limit: 20 },
      { excludeIds: ['42', '44'], blocked: false, page: 1, limit: 20 },
    ]);
  });

  it('jazolilar yo‘q yoki mahsulot kesishmasi bo‘sh — bo‘sh sahifa, identity so‘ralmaydi', async () => {
    const { service, identity, lead } = setup([row('42')], {
      lead: {
        [LEAD_ADMIN_SELLER_RPC.SANCTIONS]: () => [
          {
            affiliateId: '42',
            kind: 'WARNING',
            since: '2026-12-02T00:00:00.000Z',
          },
        ],
        [LEAD_OFFER_AFFILIATES_RPC]: () => ['77'],
      },
    });
    const page = await service.list(
      { status: AdminSellerStatus.WARNING, productId: '501', page: 2 },
      NOW,
    );
    expect(page).toEqual({
      items: [],
      total: 0,
      page: 2,
      limit: 20,
      totalPages: 0,
      period: PERIOD,
      unavailable: [],
    });
    expect(calls(lead, LEAD_OFFER_AFFILIATES_RPC)).toEqual([
      { productId: '501' },
    ]);
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('filtr 10000 dan ortiq ID ga yoyilsa — 400 (identity so‘ralmaydi, RPC 500 bermaydi)', async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => String(i + 1));
    const holds = many(10_001).map((affiliateId) => ({
      affiliateId,
      kind: 'HOLD',
      since: '2026-12-02T00:00:00.000Z',
    }));
    const { service, identity } = setup([row('42')], {
      lead: {
        [LEAD_ADMIN_SELLER_RPC.SANCTIONS]: () => holds,
        [LEAD_OFFER_AFFILIATES_RPC]: () => many(10_001),
      },
    });
    for (const [query, field] of [
      [{ status: AdminSellerStatus.HOLD }, 'status'],
      [{ status: AdminSellerStatus.ACTIVE }, 'status'],
      [{ productId: '501' }, 'productId'],
    ] as const) {
      const error = (await service
        .list(query, NOW)
        .catch((e: unknown) => e)) as HttpException;
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        details: [
          {
            field,
            error:
              'Filtr juda keng — qidiruv yoki boshqa filtr bilan toraytiring',
          },
        ],
      });
    }
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('qidiruv: 6 belgili kod — sahifa egasi `searchIds` ga, matn ham identity ga; boshqa matnda sahifa so‘ralmaydi', async () => {
    const list = jest.fn(() => ({ items: [{ affiliateId: '42' }], total: 1 }));
    const { service, identity } = setup([row('42')], {
      lead: { [ADMIN_STREAM_RPC.LIST]: list },
    });
    await service.list({ search: 'k7Qm2x' }, NOW);
    await service.list({ search: 'Bobur' }, NOW);
    expect(list.mock.calls).toEqual([
      [{ query: { code: 'k7Qm2x', limit: 1 } }],
    ]);
    expect(calls(identity, IDENTITY_AFFILIATE_RPC.ADMIN_LIST)).toEqual([
      { search: 'k7Qm2x', searchIds: ['42'], page: 1, limit: 20 },
      { search: 'Bobur', page: 1, limit: 20 },
    ]);
  });

  it.each([
    [
      'jazolar',
      { status: AdminSellerStatus.ACTIVE },
      LEAD_ADMIN_SELLER_RPC.SANCTIONS,
    ],
    ['mahsulot', { productId: '501' }, LEAD_OFFER_AFFILIATES_RPC],
    ['sahifa kodi', { search: 'k7Qm2x' }, ADMIN_STREAM_RPC.LIST],
  ])(
    'filtr qurishda lead xatosi (%s) — 503, filtrsiz ro‘yxat yo‘q (identity so‘ralmaydi)',
    async (_name, query, cmd) => {
      const { service, identity } = setup([row('42')], {
        lead: { [cmd]: down },
      });
      const error = await service.list(query, NOW).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(identity.send).not.toHaveBeenCalled();
    },
  );

  it('finance ishlamasa — balans va JShShIR null, `unavailable: [finance]`; bittasi ishlamasa faqat o‘sha null', async () => {
    const both = setup([row('42')], {
      finance: {
        [FINANCE_AFFILIATE_ADMIN_RPC.BALANCES]: down,
        [FINANCE_AFFILIATE_ADMIN_RPC.SELF_EMPLOYED_STATUSES]: down,
      },
    });
    const page = await both.service.list({}, NOW);
    expect(page.unavailable).toEqual(['finance']);
    expect(page.items[0]).toMatchObject({
      balance: null,
      selfEmployedStatus: null,
      status: 'ACTIVE',
    });

    const one = setup([row('42')], {
      finance: { [FINANCE_AFFILIATE_ADMIN_RPC.BALANCES]: down },
    });
    const partial = await one.service.list({}, NOW);
    expect(partial.unavailable).toEqual(['finance']);
    expect(partial.items[0]).toMatchObject({
      balance: null,
      selfEmployedStatus: 'VERIFIED',
    });
  });

  it('lead SUMMARY majburiy: xato — xato; qator yetishmasa — 503', async () => {
    const failing = setup([row('42')], {
      lead: { [LEAD_ADMIN_SELLER_RPC.SUMMARY]: down },
    });
    const error = await failing.service.list({}, NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(503);

    const partial = setup([row('42'), row('43')], {
      lead: { [LEAD_ADMIN_SELLER_RPC.SUMMARY]: () => [summary('42')] },
    });
    await expect(partial.service.list({}, NOW)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('bo‘sh identity sahifasi — lead va finance so‘ralmaydi', async () => {
    const { service, lead, finance } = setup([]);
    const page = await service.list({ search: 'yo‘q' }, NOW);
    expect(page.items).toEqual([]);
    expect(lead.send).not.toHaveBeenCalled();
    expect(finance.send).not.toHaveBeenCalled();
  });

  it('firibgarlik bloki yangiroq — manba FRAUD, qaror qilgan xodim ismi identity dan', async () => {
    const { service, identity } = setup(
      [
        row('43', {
          isBlocked: true,
          block: {
            at: '2026-12-01T10:00:00.000Z',
            byId: '7',
            byName: 'Akmal',
            reason: null,
          },
        }),
      ],
      {
        identity: {
          [IDENTITY_USER_NAMES]: (q: { ids: string[] }) =>
            q.ids.map((id) => ({ id, name: 'Dilnoza', role: 'ADMIN' })),
        },
        summaries: {
          '43': {
            fraudBlock: {
              at: '2026-12-05T10:00:00.000Z',
              by: '9',
              reason: 'Soxta tasdiq',
            },
          },
        },
      },
    );
    const page = await service.list({}, NOW);
    expect(page.items[0].block).toEqual({
      at: new Date('2026-12-05T10:00:00.000Z'),
      by: 'Dilnoza',
      byId: '9',
      reason: 'Soxta tasdiq',
      source: 'FRAUD',
    });
    expect(page.items[0].statusSince).toEqual(
      new Date('2026-12-05T10:00:00.000Z'),
    );
    expect(calls(identity, IDENTITY_USER_NAMES)).toEqual([{ ids: ['9'] }]);
  });
});
