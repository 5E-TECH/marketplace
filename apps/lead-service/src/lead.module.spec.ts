import { CronExpression } from '@nestjs/schedule';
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
import { LeadQueueService } from './lead-queue.service';
import { CallReportService } from './telephony/call-report.service';
import { CallService } from './telephony/call.service';
import { PhoneNumberCheckService } from './telephony/phone-number-check.service';
import {
  PHONE_NUMBER_PROVISIONER,
  StubPhoneNumberProvisioner,
} from './telephony/phone-number-provisioner';
import { PhoneNumberController } from './telephony/phone-number.controller';
import { PhoneNumberScheduler } from './telephony/phone-number.scheduler';
import { PhoneNumberService } from './telephony/phone-number.service';
import { PhoneRevealService } from './telephony/phone-reveal.service';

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

describe('BE-93 LeadModule ro‘yxati', () => {
  it('raqamlar to‘plami ulangan: `CallService` uni ixtiyoriy oladi — ro‘yxatdan tushib qolsa navbat jim o‘chadi', () => {
    expect(Reflect.getMetadata('controllers', LeadModule)).toContain(
      PhoneNumberController,
    );
    expect(Reflect.getMetadata('providers', LeadModule)).toEqual(
      expect.arrayContaining([
        PhoneNumberService,
        PhoneNumberCheckService,
        PhoneNumberScheduler,
        CallReportService,
      ]),
    );
    const cron = (method: 'daily' | 'relayAlerts') =>
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        PhoneNumberScheduler.prototype[method],
      );
    expect(cron('daily')).toMatchObject({
      cronTime: '40 4-23 * * *',
      timeZone: 'Asia/Tashkent',
    });
    expect(cron('relayAlerts')).toMatchObject({
      cronTime: CronExpression.EVERY_10_SECONDS,
    });
    expect(Reflect.getMetadata('design:paramtypes', CallService)).toContain(
      PhoneNumberService,
    );
    expect(Reflect.getMetadata('providers', LeadModule)).toContainEqual({
      provide: PHONE_NUMBER_PROVISIONER,
      useClass: StubPhoneNumberProvisioner,
    });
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

describe('BE-139 LeadModule ro‘yxati', () => {
  // navbat servisida `@Optional()`: konstruktordan tushib qolsa holatdagi `phoneReveal` jim `false` bo‘lib qolardi
  it('to‘liq raqam rejimi operator holatiga ulangan', () => {
    expect(Reflect.getMetadata('providers', LeadModule)).toContain(
      PhoneRevealService,
    );
    expect(
      Reflect.getMetadata('design:paramtypes', LeadQueueService),
    ).toContain(PhoneRevealService);
  });
});
