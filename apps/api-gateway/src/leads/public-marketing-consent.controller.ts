import { Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Throttle } from '@nestjs/throttler';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  MARKETING_CONSENT_CURRENT_VERSION,
  MARKETING_CONSENT_RPC,
  MARKETING_CONSENT_TEXTS,
  MarketingConsentTextDto,
  MarketingUnsubscribeInfoDto,
  MarketingUnsubscribeResultDto,
  Public,
  RmqClient,
  sendRpc,
} from '@app/common';

/**
 * BE-108 (SAYT-4, TZ 6.11): reklama roziligi — formadagi matn va SMS dagi obunadan chiqish havolasi. Login yo‘q.
 * Havola sahifasi (sayt) avval `GET` bilan niqoblangan raqamni ko‘rsatadi, mijoz tugmani bossa — `POST` (havolani
 * oldindan ochadigan messenjer/antivirus obunadan chiqarib yubormasin).
 */
@ApiTags('storefront')
@Public()
@Controller('marketing-consent')
export class MarketingConsentController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get()
  @ApiOperation({
    summary: 'Reklama roziligi matni (joriy versiya)',
    description:
      'Sotuvchi sahifasi va sayt formasidagi ixtiyoriy katakcha matni. Forma `marketingConsent: true` bilan shu ' +
      '`version` ni `marketingConsentVersion` da yuboradi. `provisional: true` — vaqtinchalik matn (yurist matni EQ-29 ' +
      'kelguncha) [taklif].',
  })
  @ApiOkResponse({ type: MarketingConsentTextDto })
  text(): MarketingConsentTextDto {
    const version = MARKETING_CONSENT_CURRENT_VERSION;
    return { version, ...MARKETING_CONSENT_TEXTS[version] };
  }

  @Get('unsubscribe/:token')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Obunadan chiqish havolasi — holat',
    description: 'Niqoblangan raqam va hozirgi holat (SMS dagi havola).',
  })
  @ApiOkResponse({ type: MarketingUnsubscribeInfoDto })
  @ApiNotFoundResponse({ description: 'Havola noto‘g‘ri yoki eskirgan' })
  unsubscribeInfo(
    @Param('token') token: string,
  ): Promise<MarketingUnsubscribeInfoDto> {
    return sendRpc(
      this.lead,
      { cmd: MARKETING_CONSENT_RPC.UNSUBSCRIBE_INFO },
      { token },
    );
  }

  @Post('unsubscribe/:token')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Obunadan chiqish (reklama SMS dan)',
    description:
      'Raqam keyingi reklama kampaniyalariga kirmaydi (TC2). Takror bosish xavfsiz — `alreadyUnsubscribed: true`. ' +
      'Tranzaksion SMS (buyurtma holati, kod) bunga bog‘liq emas.',
  })
  @ApiOkResponse({ type: MarketingUnsubscribeResultDto })
  @ApiNotFoundResponse({ description: 'Havola noto‘g‘ri yoki eskirgan' })
  unsubscribe(
    @Param('token') token: string,
  ): Promise<MarketingUnsubscribeResultDto> {
    return sendRpc(
      this.lead,
      { cmd: MARKETING_CONSENT_RPC.UNSUBSCRIBE },
      { token },
    );
  }
}
