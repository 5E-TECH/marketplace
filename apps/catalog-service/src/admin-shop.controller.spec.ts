import { AdminShopController } from './admin-shop.controller';
import { AdminShopService } from './admin-shop.service';

describe('AdminShopController', () => {
  it('C6.6 feature RMQ so‘rovini servicega uzatadi', async () => {
    const adminFeature = jest.fn().mockResolvedValue({
      id: '9',
      isFeatured: true,
    });
    const controller = new AdminShopController({
      adminFeature,
    } as unknown as AdminShopService);

    await expect(
      controller.feature({ shopId: '9', featured: true }),
    ).resolves.toMatchObject({ isFeatured: true });
    expect(adminFeature).toHaveBeenCalledWith('9', true);
  });
});
