import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  missingOfferScripts,
  OFFER_SCRIPTS_REQUIRED_ENV,
  OfferContentDto,
  offerScriptsMissingMessage,
  offerScriptsRequired,
  RmqClient,
  sendRpc,
} from '@app/common';

/**
 * BE-90 (OPR-10): `OFFER_SCRIPTS_REQUIRED=on` bo‘lsa offer (CPA mahsulot) faqat o‘zbek va rus suhbat skripti
 * kiritilgandan keyin faollashadi — admin tasdig‘i yoki sotuvdagi mahsulotda CPA ni yoqish. Skriptlar lead-service da
 * (`lead.offer-content.get`). Bayroq o‘chiq (sukut) — so‘rov ham yuborilmaydi.
 */
@Injectable()
export class OfferScriptsGate {
  private readonly logger = new Logger(OfferScriptsGate.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
  ) {}

  /**
   * Skript yetishmasa — 400. Bayroq yoqilganda lead-service javob bermasa — 503 [taklif]: majburiy qoida
   * tekshiruvsiz o‘tib ketmasin, admin keyinroq qayta bosadi.
   */
  async assertReady(productId: string): Promise<void> {
    if (!offerScriptsRequired(this.config.get(OFFER_SCRIPTS_REQUIRED_ENV)))
      return;
    let content: OfferContentDto | null;
    try {
      content = await sendRpc<OfferContentDto | null>(
        this.lead,
        { cmd: 'lead.offer-content.get' },
        { productId: String(productId) },
      );
    } catch (error) {
      this.logger.warn(
        `OPR-10: offer ${productId} skriptlari olinmadi: ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(
        'Offer skriptlarini tekshirib bo‘lmadi (OPR-10) — birozdan keyin qayta urinib ko‘ring',
      );
    }
    const missing = missingOfferScripts(content);
    if (missing.length)
      throw new BadRequestException(offerScriptsMissingMessage(missing));
  }
}
