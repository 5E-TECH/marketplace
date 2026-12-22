import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  MARKETING_CONSENT_RPC,
  MarketingRecipientsResult,
  RmqClient,
  sendRpc,
} from '@app/common';

/** BE-108: reklama SMS i yuborilishidan oldin rozilikni tekshiruvchi (testda almashtiriladi). */
export const MARKETING_CONSENT_GATE = Symbol('MARKETING_CONSENT_GATE');

export interface MarketingConsentGate {
  /** true — raqamning reklama roziligi hozir bor. Xato (lead-service javob bermadi) — istisno. */
  allows(phone: string): Promise<boolean>;
}

/**
 * BE-108 (qabul mezoni, TC2): rozilik yuborish PAYTIDA lead-service filtridan qayta so‘raladi — kampaniya qabul
 * qiluvchilarni filtrdan olmagan bo‘lsa ham, yoki SMS 09:00 ni kutayotganda mijoz obunadan chiqsa ham reklama ketmaydi.
 */
@Injectable()
export class LeadMarketingConsentGate implements MarketingConsentGate {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  async allows(phone: string): Promise<boolean> {
    const result = await sendRpc<MarketingRecipientsResult>(
      this.lead,
      { cmd: MARKETING_CONSENT_RPC.RECIPIENTS },
      { phones: [phone] },
    );
    return (result?.recipients ?? []).some((r) => r.phone === phone);
  }
}
