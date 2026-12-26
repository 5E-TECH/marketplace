import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { MARKETING_CONSENT_RPC, RpcHttpExceptionFilter } from '@app/common';
import { MarketingConsentService } from './marketing-consent.service';

/** BE-108: reklama roziligi RPC lari (gateway: obunadan chiqish, SMS javobi, admin; reklama yuborish filtri). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class MarketingConsentController {
  constructor(private readonly consents: MarketingConsentService) {}

  @MessagePattern({ cmd: MARKETING_CONSENT_RPC.RECIPIENTS })
  recipients(@Payload() input: { phones?: unknown }) {
    return this.consents.recipients(input);
  }

  @MessagePattern({ cmd: MARKETING_CONSENT_RPC.UNSUBSCRIBE_INFO })
  unsubscribeInfo(@Payload() input: { token?: unknown }) {
    return this.consents.unsubscribeInfo(String(input?.token ?? ''));
  }

  @MessagePattern({ cmd: MARKETING_CONSENT_RPC.UNSUBSCRIBE })
  unsubscribe(@Payload() input: { token?: unknown }) {
    return this.consents.unsubscribe(String(input?.token ?? ''));
  }

  @MessagePattern({ cmd: MARKETING_CONSENT_RPC.SMS_INBOUND })
  smsInbound(@Payload() input: { from?: unknown; text?: unknown }) {
    return this.consents.smsInbound(input);
  }

  @MessagePattern({ cmd: MARKETING_CONSENT_RPC.SET })
  set(
    @Payload()
    input: {
      phone?: unknown;
      granted?: unknown;
      textVersion?: unknown;
    },
  ) {
    return this.consents.set(input);
  }

  @MessagePattern({ cmd: MARKETING_CONSENT_RPC.ADMIN_GET })
  adminGet(@Payload() input: { phone?: unknown }) {
    return this.consents.adminGet(input);
  }

  @MessagePattern({ cmd: MARKETING_CONSENT_RPC.ADMIN_REVOKE })
  adminRevoke(
    @Payload() input: { phone?: unknown; note?: unknown; actorId?: unknown },
  ) {
    return this.consents.adminRevoke(input);
  }
}
