import { AffiliateAdminListController } from './affiliate-admin/affiliate-admin-list.controller';
import { AffiliateAdminListService } from './affiliate-admin/affiliate-admin-list.service';
import { IdentityModule } from './identity.module';
import { OperatorTeamController } from './operator-team/operator-team.controller';
import { OperatorTeamQueryService } from './operator-team/operator-team-query.service';
import { OperatorTeamService } from './operator-team/operator-team.service';

// BE-55: yangi RPC handlerlar modulda ro‘yxatda — aks holda gateway so‘rovi javobsiz qoladi (RMQ timeout).
describe('IdentityModule ro‘yxati (BE-55)', () => {
  it('operatorlar jamoasi va sotuvchilar ro‘yxati controller va servislari ulangan', () => {
    const controllers = Reflect.getMetadata('controllers', IdentityModule);
    const providers = Reflect.getMetadata('providers', IdentityModule);
    expect(controllers).toEqual(
      expect.arrayContaining([
        OperatorTeamController,
        AffiliateAdminListController,
      ]),
    );
    expect(providers).toEqual(
      expect.arrayContaining([
        OperatorTeamService,
        OperatorTeamQueryService,
        AffiliateAdminListService,
      ]),
    );
  });
});
