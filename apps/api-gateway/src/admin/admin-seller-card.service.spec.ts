import { NotFoundException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  ADMIN_STREAM_RPC,
  AdminSellerQuality,
  FINANCE_WITHDRAWAL_RPC,
  IDENTITY_AFFILIATE_RPC,
  LEAD_ADMIN_SELLER_RPC,
  SELF_EMPLOYED_RPC,
} from '@app/common';
import { AdminSellerCardService } from './admin-seller-card.service';

type Handler = (data: any) => unknown;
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
/** `finance.withdrawal.balance` javobi — sotuvchi kabinetidagi bilan bir xil (TC7). */
const LEDGER = {
  hold: 130000,
  available: 1200000,
  reserved: 50000,
  withdrawable: 1150000,
  minAmount: 50000,
  taxPercent: 1,
  twoApprovalAbove: 5000000,
  selfEmployed: true,
  blockReason: null,
};

const seller = {
  id: '42',
  name: 'Bobur Yusupov',
  firstName: 'Bobur',
  lastName: 'Yusupov',
  phoneMasked: '****2233',
  phone: FULL_PHONE,
  isActive: true,
  isBlocked: true,
  createdAt: '2026-10-01T08:00:00.000Z',
  lastLoginAt: null,
  offer: null,
  block: {
    at: '2026-12-10T09:00:00.000Z',
    byId: '7',
    byName: 'Akmal',
    reason: 'Aldovli reklama',
  },
};

function setup(
  over: {
    identity?: Record<string, Handler>;
    lead?: Record<string, Handler>;
    finance?: Record<string, Handler>;
  } = {},
) {
  const identity = rpc({
    [IDENTITY_AFFILIATE_RPC.ADMIN_LIST]: (q: { ids: string[] }) => {
      const items = q.ids.includes('42') ? [seller] : [];
      return { items, total: items.length, page: 1, limit: 1, totalPages: 1 };
    },
    'identity.audit.list': (q: { query: { action: string } }) => ({
      items:
        q.query.action === 'user.block'
          ? [
              {
                id: '11',
                actorId: '7',
                actorName: 'Akmal',
                createdAt: '2026-12-10T09:00:00.000Z',
                meta: { reason: 'Aldovli reklama', ip: '1.2.3.4' },
              },
              {
                id: '5',
                actorId: '7',
                actorName: 'Akmal',
                createdAt: '2026-11-01T09:00:00.000Z',
                meta: { ip: '1.2.3.4' },
              },
            ]
          : [
              {
                id: '8',
                actorId: '1',
                actorName: null,
                createdAt: '2026-11-20T09:00:00.000Z',
                meta: { ip: null },
              },
            ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    }),
    ...over.identity,
  });
  const lead = rpc({
    [LEAD_ADMIN_SELLER_RPC.SUMMARY]: (q: { affiliateIds: string[] }) =>
      q.affiliateIds.map((affiliateId) => ({
        affiliateId,
        streams: 2,
        stoppedStreams: 2,
        sanction: null,
        fraudBlock: null,
        stats: {
          key: affiliateId,
          leads: 0,
          confirmed: 0,
          delivered: 0,
          refused: 0,
        },
        quality: AdminSellerQuality.NOT_RATED,
      })),
    [ADMIN_STREAM_RPC.LIST]: () => ({
      items: [{ id: '3301', code: 'k7Qm2x', affiliateId: '42' }],
      total: 2,
      page: 1,
      limit: 100,
      totalPages: 1,
    }),
    'lead.fraud.actions': () => ({ items: [{ id: '31' }], total: 1 }),
    ...over.lead,
  });
  const finance = rpc({
    [FINANCE_WITHDRAWAL_RPC.BALANCE]: () => LEDGER,
    [FINANCE_WITHDRAWAL_RPC.ADMIN_LIST]: () => ({ items: [], total: 0 }),
    [SELF_EMPLOYED_RPC.CURRENT]: () => ({
      status: 'PENDING',
      pinflLast4: '4018',
      activity: null,
      submittedAt: null,
      checkedAt: null,
    }),
    ...over.finance,
  });
  const service = new AdminSellerCardService(
    identity as never,
    lead as never,
    finance as never,
  );
  return { service, identity, lead, finance };
}

function keys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => keys(v, out));
  else if (value && typeof value === 'object' && !(value instanceof Date))
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      keys(v, out);
    }
  return out;
}

describe('BE-55: admin sotuvchi kartasi', () => {
  it('yig‘ish: identity ro‘yxat RPC si (ids), har blok o‘z manbasidan; to‘g‘ri yuklamalar', async () => {
    const { service, identity, lead, finance } = setup();
    const card = await service.card('42', {}, NOW);

    expect(calls(identity, IDENTITY_AFFILIATE_RPC.ADMIN_LIST)).toEqual([
      { ids: ['42'], page: 1, limit: 1 },
    ]);
    expect(calls(lead, LEAD_ADMIN_SELLER_RPC.SUMMARY)).toEqual([
      { affiliateIds: ['42'], ...PERIOD },
    ]);
    expect(calls(lead, ADMIN_STREAM_RPC.LIST)).toEqual([
      { query: { affiliateId: '42', limit: 100 } },
    ]);
    expect(calls(lead, 'lead.fraud.actions')).toEqual([
      { query: { affiliateId: '42', limit: 20 } },
    ]);
    expect(calls(finance, FINANCE_WITHDRAWAL_RPC.ADMIN_LIST)).toEqual([
      { query: { affiliateId: '42', page: 1, limit: 10 } },
    ]);
    expect(calls(finance, FINANCE_WITHDRAWAL_RPC.BALANCE)).toEqual([
      { affiliateId: '42' },
    ]);
    expect(calls(finance, SELF_EMPLOYED_RPC.CURRENT)).toEqual([
      { affiliateId: '42' },
    ]);
    expect(calls(identity, 'identity.audit.list').map((q) => q.query)).toEqual([
      { action: 'user.block', entityType: 'User', entityId: '42', limit: 20 },
      { action: 'user.unblock', entityType: 'User', entityId: '42', limit: 20 },
    ]);

    expect(card.period).toEqual(PERIOD);
    expect(card.unavailable).toEqual([]);
    expect(card.streams).toEqual([
      { id: '3301', code: 'k7Qm2x', affiliateId: '42' },
    ]);
    expect(card.streamsTotal).toBe(2);
    expect(card.measures).toEqual({ items: [{ id: '31' }], total: 1 });
    expect(card.withdrawals).toEqual({ items: [], total: 0 });
    expect(card.selfEmployed?.status).toBe('PENDING');
    expect(card.seller).toMatchObject({
      id: '42',
      status: 'BLOCKED',
      selfEmployedStatus: 'PENDING',
      affiliate: { streams: 2, stoppedStreams: 2 },
      block: { by: 'Akmal', byId: '7', source: 'ADMIN' },
    });
  });

  it('TC7: balans — `finance.withdrawal.balance` ning o‘zi; `seller.balance` shu to‘rt ustun', async () => {
    const { service } = setup();
    const card = await service.card('42', {}, NOW);
    expect(card.balance).toEqual(LEDGER);
    expect(card.seller.balance).toEqual({
      hold: LEDGER.hold,
      available: LEDGER.available,
      reserved: LEDGER.reserved,
      withdrawable: LEDGER.withdrawable,
    });
  });

  it('blok tarixi: ikki ro‘yxat yangisi oldin, sabab `meta.reason` dan, kim — ism', async () => {
    const { service } = setup();
    const card = await service.card('42', {}, NOW);
    expect(JSON.parse(JSON.stringify(card.blocks))).toEqual([
      {
        action: 'BLOCK',
        at: '2026-12-10T09:00:00.000Z',
        by: 'Akmal',
        byId: '7',
        reason: 'Aldovli reklama',
      },
      {
        action: 'UNBLOCK',
        at: '2026-11-20T09:00:00.000Z',
        by: null,
        byId: '1',
        reason: null,
      },
      {
        action: 'BLOCK',
        at: '2026-11-01T09:00:00.000Z',
        by: 'Akmal',
        byId: '7',
        reason: null,
      },
    ]);
  });

  it('404 «Sotuvchi topilmadi» — identity bo‘sh sahifa bersa (409 emas); boshqa manbalar so‘ralmaydi', async () => {
    const { service, lead, finance } = setup();
    const error = await service.card('99', {}, NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).message).toBe('Sotuvchi topilmadi');
    expect(lead.send).not.toHaveBeenCalled();
    expect(finance.send).not.toHaveBeenCalled();
  });

  it('niqob: karta JSON ida to‘liq telefon ham, `phone` kaliti ham yo‘q', async () => {
    const { service } = setup();
    const card = await service.card('42', {}, NOW);
    expect(JSON.stringify(card)).not.toContain(FULL_PHONE);
    expect(keys(card)).not.toContain('phone');
    expect(card.seller.phoneMasked).toBe('****2233');
  });

  it('ixtiyoriy manbalar ishlamasa — blok null (sahifalar — bo‘sh), nomi `unavailable` da; karta ochiladi', async () => {
    const { service } = setup({
      finance: {
        [FINANCE_WITHDRAWAL_RPC.BALANCE]: down,
        [FINANCE_WITHDRAWAL_RPC.ADMIN_LIST]: down,
        [SELF_EMPLOYED_RPC.CURRENT]: down,
      },
      lead: { [ADMIN_STREAM_RPC.LIST]: down, 'lead.fraud.actions': down },
      identity: { 'identity.audit.list': down },
    });
    const card = await service.card('42', {}, NOW);
    expect(card.unavailable).toEqual([
      'balance',
      'streams',
      'withdrawals',
      'measures',
      'blocks',
      'selfEmployed',
    ]);
    expect(card).toMatchObject({
      balance: null,
      streams: [],
      streamsTotal: 0,
      withdrawals: null,
      measures: null,
      blocks: null,
      selfEmployed: null,
    });
    expect(card.seller).toMatchObject({
      balance: null,
      selfEmployedStatus: null,
    });
  });

  it('identity va lead SUMMARY majburiy — xatosi kartani ochmaydi', async () => {
    const identityDown = setup({
      identity: { [IDENTITY_AFFILIATE_RPC.ADMIN_LIST]: down },
    });
    await expect(
      identityDown.service.card('42', {}, NOW),
    ).rejects.toMatchObject({ status: 503 });
    const leadDown = setup({ lead: { [LEAD_ADMIN_SELLER_RPC.SUMMARY]: down } });
    await expect(leadDown.service.card('42', {}, NOW)).rejects.toMatchObject({
      status: 503,
    });
  });

  it('davr ro‘yxatdagi qoida bilan: faqat from — 400', async () => {
    const { service, identity } = setup();
    await expect(
      service.card('42', { from: '2026-12-01' }, NOW),
    ).rejects.toMatchObject({ status: 400 });
    expect(identity.send).not.toHaveBeenCalled();
  });
});
