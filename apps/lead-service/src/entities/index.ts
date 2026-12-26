import { OutboxEvent } from '@app/common';
import { AffiliateApiKey } from './affiliate-api-key.entity';
import { BlacklistRelease } from './blacklist-release.entity';
import { Call, OperatorPhone } from './call.entity';
import { CallRecording } from './call-recording.entity';
import { Click } from './click.entity';
import { CapiDelivery, PostbackDelivery } from './delivery.entity';
import {
  DeliveryTest,
  DeliveryTestArm,
  DeliveryTestPage,
} from './delivery-test.entity';
import { FraudAction, FraudIncident } from './fraud.entity';
import { LeadAttempt } from './lead-attempt.entity';
import { LeadDistributionSetting } from './lead-distribution-setting.entity'; // BE-82
import { LeadHistory } from './lead-history.entity';
import { LeadItem } from './lead-item.entity';
import { Lead } from './lead.entity';
import {
  MarketingConsent,
  MarketingConsentEvent,
} from './marketing-consent.entity';
import { OfferContent } from './offer-content.entity';
import { OperatorState } from './operator-state.entity';
import { OperatorShift } from './operator-shift.entity'; // BE-88
import { OperatorStateLog } from './operator-state-log.entity'; // BE-88
import {
  RepeatCampaign,
  RepeatCampaignOrder,
  RepeatCampaignRecipient,
} from './repeat-campaign.entity'; // BE-109
import { SellerOperator } from './seller-operator.entity'; // BE-82
import { Stream } from './stream.entity';
import { StreamOperator } from './stream-operator.entity'; // BE-82
import { TiktokDelivery } from './tiktok-delivery.entity'; // BE-111

export {
  AffiliateApiKey,
  BlacklistRelease,
  Call,
  CallRecording,
  CapiDelivery,
  Click,
  DeliveryTest,
  DeliveryTestArm,
  DeliveryTestPage,
  FraudAction,
  FraudIncident,
  Lead,
  LeadAttempt,
  LeadDistributionSetting, // BE-82
  LeadHistory,
  LeadItem,
  MarketingConsent,
  MarketingConsentEvent,
  OfferContent,
  OperatorPhone,
  OperatorState,
  OperatorShift, // BE-88
  OperatorStateLog, // BE-88
  PostbackDelivery,
  RepeatCampaign, // BE-109
  RepeatCampaignOrder, // BE-109
  RepeatCampaignRecipient, // BE-109
  SellerOperator, // BE-82
  Stream,
  StreamOperator, // BE-82
  TiktokDelivery, // BE-111
};

/** lead sxemasidagi hamma jadval (outbox — BE-13 lead.confirmed uchun). */
export const LEAD_ENTITIES = [
  Stream,
  StreamOperator, // BE-82
  SellerOperator, // BE-82
  LeadDistributionSetting, // BE-82
  Click,
  Lead,
  LeadAttempt,
  LeadHistory,
  LeadItem,
  OperatorState,
  PostbackDelivery,
  CapiDelivery,
  AffiliateApiKey,
  OfferContent,
  FraudIncident,
  FraudAction,
  Call,
  CallRecording, // BE-52
  OperatorPhone,
  OutboxEvent,
  BlacklistRelease, // BE-64
  DeliveryTest, // BE-102
  DeliveryTestPage, // BE-102
  MarketingConsent, // BE-108
  MarketingConsentEvent, // BE-108
  OperatorShift, // BE-88
  OperatorStateLog, // BE-88
  TiktokDelivery, // BE-111
  RepeatCampaign, // BE-109
  RepeatCampaignRecipient, // BE-109
  RepeatCampaignOrder, // BE-109
];
