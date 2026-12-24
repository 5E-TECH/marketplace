import { IDENTITY_DB } from './database';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClientsModule } from '@nestjs/microservices';
import { ScheduleModule } from '@nestjs/schedule';
import {
  ActivityLogService,
  CommonAuthModule,
  CommonConfigModule,
  ensureSchema,
  OutboxService,
  shouldRunMigrations,
  RmqClient,
  RmqQueue,
  ServiceHealthModule,
  rmqOptions,
  typeOrmOptions,
} from '@app/common';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AuditController } from './audit/audit.controller';
import { AffiliateAuthController } from './affiliate-auth/affiliate-auth.controller';
import { AffiliateAuthService } from './affiliate-auth/affiliate-auth.service';
import { OtpGuardService } from './affiliate-auth/otp-guard.service';
import { TwoFactorController } from './two-factor/two-factor.controller';
import { TwoFactorGate } from './two-factor/two-factor.gate';
import { TwoFactorService } from './two-factor/two-factor.service';
import { AdminSeeder } from './seed/admin.seeder';
import { AdminTeamController } from './team/admin-team.controller';
import { AdminTeamService } from './team/admin-team.service';
import { PlatformSettingsController } from './settings/platform-settings.controller';
import { PlatformSettingsService } from './settings/platform-settings.service';
import { AdminUserAccessController } from './admin-user-access/admin-user-access.controller';
import { AdminUserAccessService } from './admin-user-access/admin-user-access.service';
import { RemoteAccessController } from './remote-access/remote-access.controller';
import { RemoteAccessService } from './remote-access/remote-access.service';
import { BroadcastRecipientsController } from './broadcast/broadcast-recipients.controller';
import { BroadcastRecipientsService } from './broadcast/broadcast-recipients.service';
import { AccountChangeController } from './account-change/account-change.controller';
import { AccountChangeService } from './account-change/account-change.service';
import { OperatorTeamController } from './operator-team/operator-team.controller';
import { OperatorTeamService } from './operator-team/operator-team.service';
import { OperatorTeamQueryService } from './operator-team/operator-team-query.service';
import { AffiliateAdminListController } from './affiliate-admin/affiliate-admin-list.controller';
import { AffiliateAdminListService } from './affiliate-admin/affiliate-admin-list.service';
// BE-68: SMS kod hodisasi outbox orqali
import { IdentityOutboxRelayService } from './identity-outbox-relay.service';
// BE-25 (FE-15 §6, §7): xodim sessiyalari, kirishlar tarixi, admin parolni tiklaydi
import { UserSecurityController } from './user-security/user-security.controller';
import { UserSecurityService } from './user-security/user-security.service';
import { LoginAttemptRetentionService } from './user-security/login-attempts';
// BE-85 (SOT-11): sotuvchilar akademiyasi
import { AcademyController } from './academy/academy.controller';
import { AcademyService } from './academy/academy.service';
// BE-107 (SAYT-3): mijoz kabinetiga SMS kod bilan kirish
import { CustomerAuthController } from './customer-auth/customer-auth.controller';
import { CustomerAuthService } from './customer-auth/customer-auth.service';
// BE-136 (SAYT-2): «Qaytganda xabar bering» — telefonni SMS kod bilan tasdiqlash
import { BackInStockOtpController } from './back-in-stock/back-in-stock-otp.controller';
import { BackInStockOtpService } from './back-in-stock/back-in-stock-otp.service';
// BE-140: SMS o‘chiq rejim — hisobni superadmin ochadi, parol bilan kirish
import { AccountController } from './password-login/account.controller';
import { AccountService } from './password-login/account.service';
// BE-80: YaTT operator arizasi va admin tasdig‘i
import { OperatorApplicationController } from './operator-application/operator-application.controller';
import { OperatorApplicationService } from './operator-application/operator-application.service';
import { OperatorReviewService } from './operator-application/operator-review.service';
// BE-81: operator ish turi (moliya, lead) va pul oluvchi
import { OperatorPayeeController } from './operator-application/operator-payee.controller';
import { OperatorPayeeService } from './operator-application/operator-payee.service';

const entities = IDENTITY_DB.entities;

@Module({
  imports: [
    CommonConfigModule, // .env + Joi
    // BE-68: outbox relayi (@Cron)
    ScheduleModule.forRoot(),
    ServiceHealthModule.register('identity-service'),
    CommonAuthModule, // JwtService (JWT_SECRET)
    ClientsModule.registerAsync([
      {
        name: RmqClient.NOTIFICATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.get<string>('RABBITMQ_URL')!],
            RmqQueue.NOTIFICATION,
          ),
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        await ensureSchema(config, 'identity'); // schema mavjud bo'lsin
        return {
          ...typeOrmOptions(config, IDENTITY_DB.schema, IDENTITY_DB.entities),
          migrations: IDENTITY_DB.migrations,
          migrationsRun: shouldRunMigrations(config),
        };
      },
    }),
    TypeOrmModule.forFeature(entities),
  ],
  controllers: [
    AuthController,
    AuditController,
    AffiliateAuthController,
    TwoFactorController,
    AdminTeamController,
    PlatformSettingsController,
    AdminUserAccessController,
    RemoteAccessController, // BE-78
    BroadcastRecipientsController,
    AccountChangeController,
    OperatorTeamController,
    AffiliateAdminListController,
    UserSecurityController, // BE-25 (FE-15 §6, §7)
    AcademyController, // BE-85
    CustomerAuthController, // BE-107
    BackInStockOtpController, // BE-136
    AccountController, // BE-140
    OperatorApplicationController, // BE-80
    OperatorPayeeController, // BE-81
  ],
  providers: [
    AuthService,
    AffiliateAuthService,
    OtpGuardService,
    TwoFactorGate,
    TwoFactorService,
    AdminSeeder,
    ActivityLogService,
    AdminTeamService,
    PlatformSettingsService,
    AdminUserAccessService,
    RemoteAccessService, // BE-78
    BroadcastRecipientsService,
    AccountChangeService,
    OperatorTeamService,
    OperatorTeamQueryService,
    AffiliateAdminListService,
    // BE-68
    OutboxService,
    IdentityOutboxRelayService,
    // BE-25 (FE-15 §6, §7)
    UserSecurityService,
    LoginAttemptRetentionService,
    AcademyService, // BE-85
    CustomerAuthService, // BE-107
    BackInStockOtpService, // BE-136
    AccountService, // BE-140
    OperatorApplicationService, // BE-80
    OperatorReviewService, // BE-80
    OperatorPayeeService, // BE-81
  ],
})
export class IdentityModule {}
