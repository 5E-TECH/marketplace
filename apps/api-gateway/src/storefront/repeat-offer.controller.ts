import { Controller, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  Public,
  REPEAT_CAMPAIGN_RPC,
  RepeatOfferDto,
  RmqClient,
  sendRpc,
} from '@app/common';

/** BE-109 (SAYT-4): reklama SMS idagi shaxsiy havola. Login yo‘q; javobda shaxsiy ma’lumot yo‘q. */
@ApiTags('storefront')
@Public()
@Controller('storefront/repeat-offers')
export class RepeatOfferController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Post(':token/open')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'SMS dagi shaxsiy havola ochildi',
    description:
      'Sayt sahifasi (`REPEAT_OFFER_URL/<token>`) ochilganda chaqiradi — kampaniya natijasida «ochildi» (bir mijoz bir ' +
      'marta). Keyin buyurtmada shu token `repeatOfferToken` da yuboriladi (`POST /storefront/orders`).',
  })
  @ApiOkResponse({ type: RepeatOfferDto })
  @ApiNotFoundResponse({ description: 'Havola noto‘g‘ri' })
  @ApiGoneResponse({
    description: 'REPEAT_OFFER_EXPIRED — «Havola muddati o‘tgan»',
  })
  open(@Param('token') token: string): Promise<RepeatOfferDto> {
    return sendRpc(
      this.lead,
      { cmd: REPEAT_CAMPAIGN_RPC.OPEN_OFFER },
      { token },
    );
  }
}
