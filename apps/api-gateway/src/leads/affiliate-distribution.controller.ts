import { Body, Controller, Get, Inject, Param, Put } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CurrentUser,
  DistributionOperatorDto,
  LEAD_DISTRIBUTION_RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  StreamDistributionDto,
  UpdateStreamDistributionDto,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';

/**
 * BE-82 (TZ 5-bo‘lim 16-qoida, OPR-1): sotuvchi har sahifa uchun lidni kim qo‘ng‘iroq qilishini tanlaydi — hamma
 * operator (ALL, sukut), tanlangan operatorlar (SELECTED) yoki o‘z operatori (OWN, EQ-23 gacha o‘chiq). Faqat sotuvchi;
 * sotuvchi ID si tokendan (`sub`) — boshqa sotuvchining sahifasi 404.
 */
@ApiTags('affiliate')
@Roles(Role.AFFILIATE)
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
@ApiForbiddenResponse({ type: AuthErrorResponseDto })
@Controller('affiliate')
export class AffiliateDistributionController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get('streams/:id/distribution')
  @ApiOperation({
    summary: 'Sahifa lidlarini kim qo‘ng‘iroq qiladi: rejim va operatorlar',
  })
  @ApiOkResponse({ type: StreamDistributionDto })
  @ApiNotFoundResponse({ description: 'Sahifa topilmadi' })
  get(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
  ): Promise<StreamDistributionDto> {
    return sendRpc(
      this.lead,
      { cmd: LEAD_DISTRIBUTION_RPC.STREAM_GET },
      { affiliateId, streamId },
    );
  }

  @Put('streams/:id/distribution')
  @ApiOperation({
    summary: 'Taqsimlash rejimini o‘zgartirish',
    description:
      'ALL — hamma operator; SELECTED — `operatorIds` (1–20 ta faol operator; tanlanganlar `fallbackMinutes` ichida ' +
      'olmasa lid umumiy navbatga o‘tadi); OWN — sotuvchining o‘z operatorlari (superadmin yoqqanda, EQ-23). Yangi rejim ' +
      'navbatdagi lidlarga darhol qo‘llanadi, bron qilingan lid o‘z operatorida qoladi. Qizil ro‘yxat va nazoratchi ' +
      'o‘tkazishi rejimdan qat’i nazar ishlaydi.',
  })
  @ApiOkResponse({ type: StreamDistributionDto })
  @ApiBadRequestResponse({
    description:
      'Faol bo‘lmagan yoki boshqa sotuvchining operatori, operator soni noto‘g‘ri, OWN yoqilmagan yoki o‘z operatori yo‘q',
  })
  @ApiNotFoundResponse({ description: 'Sahifa topilmadi' })
  set(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
    @Body() dto: UpdateStreamDistributionDto,
  ): Promise<StreamDistributionDto> {
    return sendRpc(
      this.lead,
      { cmd: LEAD_DISTRIBUTION_RPC.STREAM_SET },
      { affiliateId, streamId, mode: dto.mode, operatorIds: dto.operatorIds },
    );
  }

  @Get('distribution-operators')
  @ApiOperation({
    summary: 'SELECTED uchun tanlanadigan faol operatorlar (ID va ism)',
    description:
      'Faol platforma operatorlari va sotuvchining o‘z operatorlari (`own: true`). Boshqa sotuvchining o‘z operatori ' +
      'ko‘rinmaydi. Telefon qaytmaydi.',
  })
  @ApiOkResponse({ type: [DistributionOperatorDto] })
  operators(
    @CurrentUser('sub') affiliateId: string,
  ): Promise<DistributionOperatorDto[]> {
    return sendRpc(
      this.lead,
      { cmd: LEAD_DISTRIBUTION_RPC.OPERATORS },
      { affiliateId },
    );
  }
}
