import { of } from 'rxjs';
import { AFFILIATE_MEASURES_RPC, Role, ROLES_KEY } from '@app/common';
import { AffiliateMeasuresController } from './affiliate-measures.controller';

describe('BE-66 AffiliateMeasuresController', () => {
  const lead = { send: jest.fn(() => of({ items: [], total: 0 })) };
  const controller = new AffiliateMeasuresController(lead as never);

  beforeEach(() => lead.send.mockClear());

  it('faqat sotuvchi (AFFILIATE)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AffiliateMeasuresController)).toEqual(
      [Role.AFFILIATE],
    );
  });

  it('TC8: sotuvchi ID si faqat tokendan — so‘rovdagi begona maydonlar lead ga ketmaydi', async () => {
    await controller.history('42', {
      page: 2,
      limit: 5,
      affiliateId: '43',
    } as never);
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: AFFILIATE_MEASURES_RPC.HISTORY },
      { affiliateId: '42', query: { page: 2, limit: 5 } },
    );
    await controller.overview('42');
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: AFFILIATE_MEASURES_RPC.OVERVIEW },
      { affiliateId: '42' },
    );
  });
});
