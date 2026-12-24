import { ClientProxy } from '@nestjs/microservices';
import { NEVER, of } from 'rxjs';
import { CheckoutDeliveryDestination, LeadStatus } from '@app/common';
import { LeadCardService } from './lead-card.service';

/** Integratsiya umuman javob bermasa ham karta gateway chegarasidan (10 s) ancha oldin SOATO kodi bilan ochiladi. */
describe('LeadCardService: integratsiya jim', () => {
  const at = new Date('2026-12-01T10:00:00Z');
  const lead = {
    id: '1',
    productId: '501',
    operatorId: '41',
    status: LeadStatus.BOOKED,
    phoneE164: '+998901234567',
    salePrice: '100000',
    quantity: 1,
    attempts: 0,
    regionSoato: '1726',
    districtSoato: '1726273',
    addressLine: 'Chilonzor 5',
    whereDeliver: CheckoutDeliveryDestination.CENTER,
    createdAt: at,
  };
  const edit = {
    field: 'district_soato',
    oldValue: { value: '1726266' },
    newValue: { value: '1726273' },
    fromStatus: LeadStatus.BOOKED,
    toStatus: LeadStatus.BOOKED,
    actorId: '41',
    note: null,
    createdAt: at,
  };

  const setup = (history: unknown[]) => {
    const integration = {
      send: jest.fn((_pattern: { cmd: string }, _data: unknown) => NEVER),
    };
    const service = new LeadCardService(
      {
        findOne: async () => lead,
        find: async () => [],
        manager: {
          query: async () => [{ n: 0 }],
          getRepository: () => ({ find: async () => [] }),
        },
      } as never,
      { find: async () => [] } as never,
      { find: async () => history, count: async () => history.length } as never,
      { findOne: async () => null } as never,
      { get: async () => null, list: async () => [] } as never,
      { send: () => of({ deliveryFee: 30_000 }) } as never,
      integration as unknown as ClientProxy,
    );
    return { service, integration };
  };

  const open = async (history: unknown[]) => {
    const { service, integration } = setup(history);
    const started = performance.now();
    const card = await service.forOperator('41', '1');
    return {
      card,
      elapsed: performance.now() - started,
      asked: integration.send.mock.calls.map(([pattern]) => pattern.cmd).sort(),
    };
  };

  it('manzilda nom o‘rniga SOATO kodi, ~2 s ichida', async () => {
    const { card, elapsed, asked } = await open([]);
    expect(asked).toEqual(['integration.geo.resolve-address']);
    expect(card.address).toMatchObject({
      regionName: '1726',
      districtName: '1726273',
      addressLine: 'Chilonzor 5',
    });
    expect(elapsed).toBeLessThan(2_000);
  }, 15_000);

  it('manzil tuzatilgan lid: tarixdagi nomlar bilan kutish qo‘shilmaydi, baribir ~2 s', async () => {
    const { card, elapsed, asked } = await open([edit]);
    expect(asked).toEqual([
      'integration.geo.region-tree',
      'integration.geo.resolve-address',
    ]);
    expect(card.address).toMatchObject({ districtName: '1726273' });
    expect(card.history[0].changes).toEqual([
      { field: 'district', from: '1726266', to: '1726273' },
    ]);
    expect(elapsed).toBeLessThan(2_000);
  }, 15_000);
});
