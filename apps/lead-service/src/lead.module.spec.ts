import { GateStatsController } from './gate-stats.controller';
import { GateStatsService } from './gate-stats.service';
import { AdminSellerController } from './admin-seller.controller';
import { AdminSellerService } from './admin-seller.service';
import { AdminStreamListService } from './admin-stream-list.service';
import { AdminStreamController } from './admin-stream.controller';
import { AdminStreamService } from './admin-stream.service';
import { CaptchaGateService } from './captcha/captcha-gate.service';
import { captchaVerifierProvider } from './captcha/captcha.provider';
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

describe('BE-123 LeadModule ro‘yxati', () => {
  it('darvozalar RPC controlleri va servisi ulangan', () => {
    expect(Reflect.getMetadata('controllers', LeadModule)).toContain(
      GateStatsController,
    );
    expect(Reflect.getMetadata('providers', LeadModule)).toContain(
      GateStatsService,
    );
  });
});

describe('BE-86 LeadModule ro‘yxati', () => {
  // lid qabulida `@Optional()`: ro‘yxatdan tushib qolsa captcha jim o‘chib qolardi
  it('captcha qoidasi va adapteri ulangan', () => {
    expect(Reflect.getMetadata('providers', LeadModule)).toEqual(
      expect.arrayContaining([CaptchaGateService, captchaVerifierProvider]),
    );
  });
});
