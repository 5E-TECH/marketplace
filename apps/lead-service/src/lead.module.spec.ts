import { AdminSellerController } from './admin-seller.controller';
import { AdminSellerService } from './admin-seller.service';
import { AdminStreamListService } from './admin-stream-list.service';
import { AdminStreamController } from './admin-stream.controller';
import { AdminStreamService } from './admin-stream.service';
import { LeadModule } from './lead.module';

describe('BE-55 LeadModule ro‘yxati', () => {
  it('admin sahifalar va sotuvchilar RPC controllerlari va servislari ulangan', () => {
    const controllers = Reflect.getMetadata('controllers', LeadModule);
    const providers = Reflect.getMetadata('providers', LeadModule);
    expect(controllers).toEqual(
      expect.arrayContaining([AdminStreamController, AdminSellerController]),
    );
    expect(providers).toEqual(
      expect.arrayContaining([
        AdminStreamService,
        AdminStreamListService,
        AdminSellerService,
      ]),
    );
  });
});
