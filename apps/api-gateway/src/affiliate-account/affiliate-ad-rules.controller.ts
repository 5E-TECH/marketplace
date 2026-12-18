import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdRulesDto,
  MODERATION_RULES_RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

/**
 * BE-64 (TZ 8 «Reklama va BAD», TC3) [taklif yo‘l]: sotuvchi reklama qoidalarini o‘qiydi — o‘zgartirish yo‘li yo‘q
 * (qoidalarni faqat admin yuritadi: `/admin/moderation/*`, sotuvchiga 403).
 */
@ApiTags('affiliate')
@ApiBearerAuth()
@Roles(Role.AFFILIATE)
@Controller('affiliate/ad-rules')
export class AffiliateAdRulesController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Reklama qoidalari: talablar va taqiqlangan tovar turlari',
    description:
      'Faqat o‘qish. Talablar — admin mahsulot tasdig‘ida tekshiradigan bandlar (`BAD` — faqat BAD mahsulot reklamasida); ' +
      'taqiqlangan ro‘yxat yuristdan (EQ-10) kelguncha bo‘sh bo‘lishi mumkin.',
  })
  @ApiOkResponse({ type: AdRulesDto })
  rules(): Promise<AdRulesDto> {
    return sendRpc(this.catalog, { cmd: MODERATION_RULES_RPC.AD_RULES }, {});
  }
}
