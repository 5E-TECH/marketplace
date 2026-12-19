import { of } from 'rxjs';
import { AFFILIATE_MEASURES_RPC, Role, ROLES_KEY } from '@app/common';
import { AffiliateQualityController } from './affiliate-quality.controller';

describe('BE-65 AffiliateQualityController', () => {
  const lead = { send: jest.fn(() => of({ leads: 0 })) };
  const controller = new AffiliateQualityController(lead as never);

  it('faqat sotuvchi (AFFILIATE)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AffiliateQualityController)).toEqual([
      Role.AFFILIATE,
    ]);
  });

  it('TC4: sotuvchi ID si faqat tokendan — lead ga boshqa hech narsa ketmaydi', async () => {
    await controller.quality('42');
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: AFFILIATE_MEASURES_RPC.QUALITY },
      { affiliateId: '42' },
    );
  });
});
