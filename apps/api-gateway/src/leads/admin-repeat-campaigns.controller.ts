import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CreateRepeatCampaignDto,
  CurrentUser,
  JwtUser,
  REPEAT_CAMPAIGN_RPC,
  RepeatCampaignDto,
  RepeatCampaignPreviewDto,
  RepeatCampaignPreviewResultDto,
  RepeatCampaignsPageDto,
  RepeatCampaignsQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

const NOT_FOUND = { description: 'Kampaniya topilmadi' };

/**
 * BE-109 (SAYT-4; №298, №299): takroriy xarid kampaniyalari — roziligi bor avvalgi mijozga shaxsiy havolali SMS. Javob va
 * auditda telefon yo‘q, faqat sonlar.
 */
@ApiTags('admin-repeat-campaigns')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/repeat-campaigns')
export class AdminRepeatCampaignsController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Segment soni (hech narsa yuborilmaydi)',
    description:
      'Segment — oxirgi yetkazilgan xarid kategoriyasi va kuni bo‘yicha. Yuborish o‘chiq bo‘lsa ham ishlaydi.',
  })
  @ApiOkResponse({ type: RepeatCampaignPreviewResultDto })
  @ApiBadRequestResponse({ description: 'Segment noto‘g‘ri' })
  @ApiNotFoundResponse({ description: 'Kategoriya topilmadi' })
  preview(
    @Body() dto: RepeatCampaignPreviewDto,
  ): Promise<RepeatCampaignPreviewResultDto> {
    return sendRpc(this.lead, { cmd: REPEAT_CAMPAIGN_RPC.PREVIEW }, dto);
  }

  @Post()
  @ApiOperation({
    summary: 'Kampaniya yaratish (DRAFT)',
    description:
      'SMS ketmaydi — `POST {id}/start` kerak. SMS = `text` + shaxsiy havola + obunadan chiqish havolasi.',
  })
  @ApiCreatedResponse({ type: RepeatCampaignDto })
  @ApiBadRequestResponse({ description: 'Maydon noto‘g‘ri' })
  @ApiNotFoundResponse({ description: 'Kategoriya topilmadi' })
  async create(
    @Body() dto: CreateRepeatCampaignDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<RepeatCampaignDto> {
    const campaign = await sendRpc<RepeatCampaignDto>(
      this.lead,
      { cmd: REPEAT_CAMPAIGN_RPC.CREATE },
      { dto, actorId: admin.sub },
    );
    this.audit(admin.sub, 'create', campaign, ip);
    return campaign;
  }

  @Get()
  @ApiOperation({ summary: 'Kampaniyalar va natijalari (yangisi birinchi)' })
  @ApiOkResponse({ type: RepeatCampaignsPageDto })
  list(
    @Query() query: RepeatCampaignsQueryDto,
  ): Promise<RepeatCampaignsPageDto> {
    return sendRpc(this.lead, { cmd: REPEAT_CAMPAIGN_RPC.LIST }, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Bitta kampaniya va natijasi' })
  @ApiOkResponse({ type: RepeatCampaignDto })
  @ApiNotFoundResponse(NOT_FOUND)
  get(@Param('id') id: string): Promise<RepeatCampaignDto> {
    return sendRpc(this.lead, { cmd: REPEAT_CAMPAIGN_RPC.GET }, { id });
  }

  @Post(':id/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Kampaniyani boshlash (SMS lar fonda ketadi)',
    description:
      'Segment shu paytda qotiriladi. Faqat roziligi bor mijozga, 31 kunda ko‘pi bilan 2 ta reklama SMS, 09:00–18:00 ' +
      '(Toshkent); kechqurun boshlansa SMS lar ertasi 09:00 dan ketadi.',
  })
  @ApiOkResponse({ type: RepeatCampaignDto })
  @ApiBadRequestResponse({ description: 'Segment 50 000 mijozdan katta' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({
    description:
      'REPEAT_CAMPAIGN_SENDING_DISABLED — yuborish serverda o‘chiq; REPEAT_CAMPAIGN_INVALID_STATUS — allaqachon ' +
      'boshlangan yoki yakunlangan',
  })
  async start(
    @Param('id') id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<RepeatCampaignDto> {
    const campaign = await sendRpc<RepeatCampaignDto>(
      this.lead,
      { cmd: REPEAT_CAMPAIGN_RPC.START },
      { id, actorId: admin.sub },
    );
    this.audit(admin.sub, 'start', campaign, ip);
    return campaign;
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Kampaniyani to‘xtatish',
    description:
      'Navbatdagi mijozlarga SMS ketmaydi; yuborilganlari qaytarilmaydi. Qayta boshlab bo‘lmaydi.',
  })
  @ApiOkResponse({ type: RepeatCampaignDto })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({
    description: 'REPEAT_CAMPAIGN_INVALID_STATUS — allaqachon yakunlangan',
  })
  async cancel(
    @Param('id') id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<RepeatCampaignDto> {
    const campaign = await sendRpc<RepeatCampaignDto>(
      this.lead,
      { cmd: REPEAT_CAMPAIGN_RPC.CANCEL },
      { id },
    );
    this.audit(admin.sub, 'cancel', campaign, ip);
    return campaign;
  }

  /** Audit «best-effort» (ADM-6): kampaniya va sonlar — telefon yo‘q. */
  private audit(
    actorId: string,
    action: 'create' | 'start' | 'cancel',
    campaign: RepeatCampaignDto,
    ip: string,
  ): void {
    const { id, name, segment, text, linkTtlDays, results } = campaign;
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId,
        action: `lead.repeat-campaign.${action}`,
        entityType: 'RepeatCampaign',
        entityId: id,
        meta: { name, segment, text, linkTtlDays, results, ip: ip || null },
      },
    ).catch(() => undefined);
  }
}
