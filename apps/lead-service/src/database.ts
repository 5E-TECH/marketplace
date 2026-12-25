import type { DatabaseDefinition } from '@app/common';
import { CreateLeadTables1794787200000 } from './migrations/1794787200000-create-lead-tables';
import { CreateOfferContent1794873600000 } from './migrations/1794873600000-create-offer-content';
import { AddLeadReview1794960000000 } from './migrations/1794960000000-add-lead-review';
import { AddLeadQueue1795046400000 } from './migrations/1795046400000-add-lead-queue';
import { AddApiLeads1795132800000 } from './migrations/1795132800000-add-api-leads';
import { AddLeadStats1795564800000 } from './migrations/1795564800000-add-lead-stats';
import { AddCapiFields1795651200000 } from './migrations/1795651200000-add-capi-fields';
import { AddFraudCenter1795824000000 } from './migrations/1795824000000-add-fraud-center';
import { SiteOrder1798070400000 } from './migrations/1798070400000-site-order';
import { OperatorStateSince1798416000000 } from './migrations/1798416000000-operator-state-since';
import { Telephony1798675200000 } from './migrations/1798675200000-telephony';
import { PhoneNumberPool1800000010930 } from './migrations/1800000010930-phone-number-pool';
import { LeadUpsell1799366400000 } from './migrations/1799366400000-lead-upsell';
import { OperatorBonus1799452800000 } from './migrations/1799452800000-operator-bonus';
import { AdminStreamStop1799539200000 } from './migrations/1799539200000-admin-stream-stop';
import { BlacklistRelease1800000006400 } from './migrations/1800000006400-blacklist-release';
import { LeadRuleSetting1800000004800 } from './migrations/1800000004800-lead-rule-setting';
import { CustomerComplaint1800000006700 } from './migrations/1800000006700-customer-complaint';
import { RejectedProductIndex1800000009900 } from './migrations/1800000009900-rejected-product-index';
import { OfferScriptRu1800000010090 } from './migrations/1800000010090-offer-script-ru';
import { PostbackTestDetail1800000010310 } from './migrations/1800000010310-postback-test-detail';
import { FraudSetting1800000010650 } from './migrations/1800000010650-fraud-setting';
import { OperatorSaleBonus1800000010651 } from './migrations/1800000010651-operator-sale-bonus';
import { LeadDeviceId1800000010653 } from './migrations/1800000010653-lead-device-id';
import { CallRecordingRetention1800000005210 } from './migrations/1800000005210-call-recording-retention';
import { AffiliateQualityDaily1800000010833 } from './migrations/1800000010833-affiliate-quality-daily';
import { DeliveryTest1800000010760 } from './migrations/1800000010760-delivery-test';
import { Be108MarketingConsent1800000010808 } from './migrations/1800000010808-be108-marketing-consent';
import { OperatorShift1800000010880 } from './migrations/1800000010880-operator-shift';
import { CallReview1800000010890 } from './migrations/1800000010890-call-review'; // BE-89
import { StreamDistribution1800000010915 } from './migrations/1800000010915-stream-distribution';
import { Be111TiktokEvents1800000011100 } from './migrations/1800000011100-be111-tiktok-events';
import { Be127PiiMask1800000127000 } from './migrations/1800000127000-be127-pii-mask';
import { Be137SiteComplaint1800000137000 } from './migrations/1800000137000-be137-site-complaint';
import { Be109RepeatCampaign1800000109000 } from './migrations/1800000109000-be109-repeat-campaign';
import { Be81BonusEmployment1800000140081 } from './migrations/1800000140081-be81-bonus-employment';
import { Be141LeadLinks1800000141000 } from './migrations/1800000141000-be141-lead-links';
import { LEAD_ENTITIES } from './entities';
import { LandingVersion1800000010700 } from './migrations/1800000010700-landing-version';

/**
 * lead-service bazasi (BE-04): sxema, entity va migratsiyalar bitta joyda — modul (`lead.module.ts`) va migratsiya CLI
 * (`migrate.ts`) shu ro‘yxatdan foydalanadi. Yangi migratsiya shu yerga qo‘shiladi.
 */
export const LEAD_DB: DatabaseDefinition = {
  schema: 'lead',
  entities: LEAD_ENTITIES,
  migrations: [
    CreateLeadTables1794787200000,
    CreateOfferContent1794873600000,
    AddLeadReview1794960000000,
    AddLeadQueue1795046400000,
    AddApiLeads1795132800000,
    AddLeadStats1795564800000,
    AddCapiFields1795651200000,
    AddFraudCenter1795824000000,
    SiteOrder1798070400000,
    OperatorStateSince1798416000000,
    Telephony1798675200000,
    PhoneNumberPool1800000010930, // BE-93
    LeadUpsell1799366400000,
    OperatorBonus1799452800000,
    AdminStreamStop1799539200000,
    BlacklistRelease1800000006400,
    LeadRuleSetting1800000004800, // BE-48
    CustomerComplaint1800000006700, // BE-67
    RejectedProductIndex1800000009900, // BE-99
    OfferScriptRu1800000010090, // BE-90
    PostbackTestDetail1800000010310, // BE-25 / FE-28
    FraudSetting1800000010650, // BE-65
    OperatorSaleBonus1800000010651, // BE-51
    LeadDeviceId1800000010653, // BE-53
    LandingVersion1800000010700, // BE-116
    DeliveryTest1800000010760, // BE-102
    CallRecordingRetention1800000005210, // BE-52
    Be108MarketingConsent1800000010808, // BE-108
    AffiliateQualityDaily1800000010833, // BE-83
    OperatorShift1800000010880, // BE-88
    CallReview1800000010890, // BE-89
    StreamDistribution1800000010915, // BE-82
    Be111TiktokEvents1800000011100, // BE-111
    Be127PiiMask1800000127000, // BE-127
    Be137SiteComplaint1800000137000, // BE-137
    Be109RepeatCampaign1800000109000, // BE-109
    Be81BonusEmployment1800000140081, // BE-81
    Be141LeadLinks1800000141000, // BE-141
  ],
};
