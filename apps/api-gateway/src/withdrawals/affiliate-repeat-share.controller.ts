import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  FINANCE_REPEAT_SHARE_RPC,
  RepeatShareQueryDto,
  RepeatShareStatsDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

/**
 * BE-110 (TZ 6.11 SAYT-5): sotuvchi statistikasidagi «Takroriy xarid ulushi» — u olib kelgan mijoz asosiy saytdan
 * qayta xarid qilganda yozilgan ulush (ledgerdan). Sotuvchi ID si tokendan — faqat o‘z ulushi.
 */
@ApiTags('affiliate')
@Roles(Role.AFFILIATE)
@ApiBearerAuth()
@Controller('affiliate')
export class AffiliateRepeatShareController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  @Get('stats/repeat-share')
  @ApiOperation({
    summary: 'Takroriy xarid ulushi (sotuvchi statistikasi)',
    description:
      'Sotuvchi olib kelgan mijoz (birinchi yetkazilgan buyurtmasi shu sotuvchidan) asosiy saytdan qayta xarid ' +
      'qilganda yetkazilgan buyurtmadan ulush (EQ-29 foizi). HOLD — Elchi pulni o‘tkazmagan, AVAILABLE — yechishga ' +
      'tayyor, REVERSED — qaytarilgan (teskari yozuv). Ulush sozlamasi 0 (sukut) bo‘lsa yangi yozuv bo‘lmaydi.',
  })
  @ApiOkResponse({ type: RepeatShareStatsDto })
  @ApiBadRequestResponse({ description: 'VALIDATION_ERROR: sana noto‘g‘ri' })
  stats(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: RepeatShareQueryDto,
  ): Promise<RepeatShareStatsDto> {
    return sendRpc<RepeatShareStatsDto>(
      this.finance,
      { cmd: FINANCE_REPEAT_SHARE_RPC.STATS },
      { affiliateId: String(affiliateId), from: query.from, to: query.to },
    );
  }
}
