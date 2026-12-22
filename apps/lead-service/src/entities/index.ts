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
import { LeadHistory } from './lead-history.entity';
import { LeadItem } from './lead-item.entity';
import { Lead } from './lead.entity';
import { OfferContent } from './offer-content.entity';
import { OperatorState } from './operator-state.entity';
import { OperatorShift } from './operator-shift.entity'; // BE-88
import { OperatorStateLog } from './operator-state-log.entity'; // BE-88
import { Stream } from './stream.entity';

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
  LeadHistory,
  LeadItem,
  OfferContent,
  OperatorPhone,
  OperatorState,
  OperatorShift, // BE-88
  OperatorStateLog, // BE-88
  PostbackDelivery,
  Stream,
};

/** lead sxemasidagi hamma jadval (outbox — BE-13 lead.confirmed uchun). */
export const LEAD_ENTITIES = [
  Stream,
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
  OperatorShift, // BE-88
  OperatorStateLog, // BE-88
];
