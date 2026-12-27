import type { DatabaseDefinition } from '@app/common';
import { CreateAuthSession1721908800000 } from './migrations/1721908800000-create-auth-session';
import { CreateUsers1722776400000 } from './migrations/1722776400000-create-users';
import { AddUserShopOperator1722950000000 } from './migrations/1722950000000-add-user-shop-operator';
import { AddUserIsBlocked1722950000001 } from './migrations/1722950000001-add-user-is-blocked';
import { CreateActivityLog1722950000002 } from './migrations/1722950000002-create-activity-log';
import { CreateRecoverySupport1723100000000 } from './migrations/1723100000000-create-recovery-support';
import { CreatePlatformSettings1725897600000 } from './migrations/1725897600000-create-platform-settings';
import { AddUserAuthVersion1725984000000 } from './migrations/1725984000000-add-user-auth-version';
import { MoneyToBigint1795219200000 } from './migrations/1795219200000-money-to-bigint';
import { NewRoles1795996800000 } from './migrations/1795996800000-new-roles';
import { AffiliateSmsRegistration1797465600000 } from './migrations/1797465600000-affiliate-sms-registration';
import { WholesalerContract1798329600000 } from './migrations/1798329600000-wholesaler-contract';
import { AuthSessionUserCreated1800000000110 } from './migrations/1800000000110-auth-session-user-created';
import { PhoneChangeRequest1800000001000 } from './migrations/1800000001000-phone-change-request';
import { OperatorTeam1800000002000 } from './migrations/1800000002000-operator-team';
import { ActivityLogImmutable1797292800000 } from './migrations/1797292800000-activity-log-immutable';
import { StaffTwoFactor1797724800000 } from './migrations/1797724800000-staff-two-factor';
import { IdentityOutbox1800000006800 } from './migrations/1800000006800-identity-outbox';
import { UserLanguage1800000010090 } from './migrations/1800000010090-user-language';
import { SessionDeviceLoginAttempt1800000010250 } from './migrations/1800000010250-session-device-login-attempt';
import { UserRemoteAllowed1800000010780 } from './migrations/1800000010780-user-remote-allowed';
import { Academy1800000010850 } from './migrations/1800000010850-academy';
import { PasswordLogin1800000140000 } from './migrations/1800000140000-be140-password-login';
import { YattOperator1800000140080 } from './migrations/1800000140080-be80-yatt-operator';
import { Be70DropSupportTicket1800000140700 } from './migrations/1800000140700-be70-drop-support-ticket'; // BE-70
import { User } from './entities/user.entity';
import { AuthSession } from './entities/auth-session.entity';
import { ActivityLog, OutboxEvent } from '@app/common';
import { PlatformSettings } from './entities/platform-settings.entity';
import { OperatorApplication } from './entities/operator-application.entity';

/**
 * identity-service bazasi (BE-04): sxema, entity va migratsiyalar bitta joyda — modul (`identity.module.ts`) va migratsiya CLI
 * (`migrate.ts`) shu ro‘yxatdan foydalanadi. Yangi migratsiya shu yerga qo‘shiladi.
 */
export const IDENTITY_DB: DatabaseDefinition = {
  schema: 'identity',
  // BE-68: OutboxEvent — SMS kod va raqam almashtirish hodisalari outbox orqali
  entities: [
    User,
    AuthSession,
    ActivityLog,
    PlatformSettings,
    OutboxEvent,
    OperatorApplication, // BE-80
  ],
  migrations: [
    CreateAuthSession1721908800000,
    CreateUsers1722776400000,
    AddUserShopOperator1722950000000,
    AddUserIsBlocked1722950000001,
    CreateActivityLog1722950000002,
    CreateRecoverySupport1723100000000,
    CreatePlatformSettings1725897600000,
    AddUserAuthVersion1725984000000,
    MoneyToBigint1795219200000,
    NewRoles1795996800000,
    AffiliateSmsRegistration1797465600000,
    WholesalerContract1798329600000,
    ActivityLogImmutable1797292800000,
    StaffTwoFactor1797724800000,
    AuthSessionUserCreated1800000000110,
    PhoneChangeRequest1800000001000,
    OperatorTeam1800000002000,
    IdentityOutbox1800000006800,
    UserLanguage1800000010090, // BE-90
    SessionDeviceLoginAttempt1800000010250, // BE-25 (FE-15 §7)
    UserRemoteAllowed1800000010780, // BE-78 (DZ-11)
    Academy1800000010850, // BE-85 (SOT-11)
    PasswordLogin1800000140000, // BE-140
    YattOperator1800000140080, // BE-80
    Be70DropSupportTicket1800000140700, // BE-70
  ],
};
