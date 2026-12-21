import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CreateDeliveryTestDto,
  CurrentUser,
  DELIVERY_TEST_RPC,
  DeliveryTestDto,
  DeliveryTestListDto,
  DeliveryTestReportDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';

/**
 * BE-102 (NRX-11; TZ 11-bo‘lim «Bepul rejim»): yetkazish rejimi A/B sinovi. Faqat ADMIN va SUPERADMIN. Mahsulotning
 * faol sahifalari ikki rejimga teng bo‘linadi (guruh o‘zgarmaydi); davr tugasa yoki to‘xtatilsa sahifalar sukut
 * rejimiga qaytadi. Yaratish va to‘xtatish auditga yoziladi (yozilmasa — faqat log).
 */
@ApiTags('admin-delivery-tests')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/delivery-tests')
export class AdminDeliveryTestsController {
  private readonly logger = new Logger(AdminDeliveryTestsController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Sinovlar ro‘yxati (yangilari oldin)' })
  @ApiQuery({ name: 'productId', required: false, example: '501' })
  @ApiOkResponse({ type: DeliveryTestListDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(@Query('productId') productId?: string): Promise<DeliveryTestListDto> {
    return sendRpc(
      this.lead,
      { cmd: DELIVERY_TEST_RPC.LIST },
      { query: productId === undefined ? {} : { productId } },
    );
  }

  @Post()
  @ApiOperation({
    summary: 'Sinovni boshlash: mahsulot, ikki rejim, boshlanish va tugash',
    description:
      'Mahsulotning faol sahifalari ID tartibida navbat bilan A va B ga bo‘linadi; sinov davomida ochilgan sahifa kam sahifali guruhga tushadi. Har sahifa narxi va yetkazishi o‘z rejimida, lid shu rejim bilan muhrlanadi (buyurtma narx nusxasi ham, NRX-10). O‘tgan boshlanish vaqti — hozirdan.',
  })
  @ApiOkResponse({ type: DeliveryTestDto })
  @ApiBadRequestResponse({
    description: 'Rejimlar bir xil, davr noto‘g‘ri yoki maydon xato',
  })
  @ApiConflictResponse({
    description:
      'DELIVERY_TEST_OVERLAP — shu mahsulotda davri kesishgan sinov bor',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async create(
    @CurrentUser('sub') actorId: string,
    @Body() dto: CreateDeliveryTestDto,
    @Ip() ip: string,
  ): Promise<DeliveryTestDto> {
    const test = await sendRpc<DeliveryTestDto>(
      this.lead,
      { cmd: DELIVERY_TEST_RPC.CREATE },
      { actorId, dto },
    );
    await this.audit('delivery-test.create', actorId, test, ip);
    return test;
  }

  @Get(':id')
  @ApiOperation({ summary: 'Bitta sinov' })
  @ApiOkResponse({ type: DeliveryTestDto })
  @ApiNotFoundResponse({ description: 'Sinov topilmadi' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  get(@Param('id', ParseLeadIdPipe) id: string): Promise<DeliveryTestDto> {
    return sendRpc(this.lead, { cmd: DELIVERY_TEST_RPC.GET }, { id });
  }

  @Get(':id/report')
  @ApiOperation({
    summary:
      'Hisobot: lid, tasdiq %, sotilish %, platforma natijasi va farqning ishonchliligi',
    description:
      'Ulushlar — ikki proporsiya z-testi (p-qiymat va farqning 95% oralig‘i); platforma natijasi — bir lidga o‘rtachalar farqi. p < 0.05 — SIGNIFICANT, aks holda INSUFFICIENT («yetarli emas») [taklif].',
  })
  @ApiOkResponse({ type: DeliveryTestReportDto })
  @ApiNotFoundResponse({ description: 'Sinov topilmadi' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  report(
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<DeliveryTestReportDto> {
    return sendRpc(this.lead, { cmd: DELIVERY_TEST_RPC.REPORT }, { id });
  }

  @Post(':id/stop')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sinovni muddatidan oldin to‘xtatish',
    description:
      'Sahifalar darhol sukut rejimiga qaytadi; yozilgan lidlar hisobotda qoladi.',
  })
  @ApiOkResponse({ type: DeliveryTestDto })
  @ApiNotFoundResponse({ description: 'Sinov topilmadi' })
  @ApiConflictResponse({
    description:
      'DELIVERY_TEST_CLOSED — sinov allaqachon tugagan yoki to‘xtatilgan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async stop(
    @CurrentUser('sub') actorId: string,
    @Param('id', ParseLeadIdPipe) id: string,
    @Ip() ip: string,
  ): Promise<DeliveryTestDto> {
    const test = await sendRpc<DeliveryTestDto>(
      this.lead,
      { cmd: DELIVERY_TEST_RPC.STOP },
      { id, actorId },
    );
    await this.audit('delivery-test.stop', actorId, test, ip);
    return test;
  }

  /** Audit — kutiladi, xato faqat logga (sinov allaqachon o‘zgargan, javob 200). */
  private async audit(
    action: 'delivery-test.create' | 'delivery-test.stop',
    actorId: string,
    test: DeliveryTestDto,
    ip: string,
  ): Promise<void> {
    try {
      await sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId,
          action,
          entityType: 'DeliveryTest',
          entityId: test.id,
          meta: {
            productId: test.productId,
            modeA: test.modeA,
            modeB: test.modeB,
            startsAt: test.startsAt,
            endsAt: test.endsAt,
            pagesA: test.pagesA,
            pagesB: test.pagesB,
            ip: ip || null,
          },
        },
      );
    } catch (error) {
      this.logger.warn(
        `Audit yozilmadi (${action} ${test.id}): ${(error as Error).message}`,
      );
    }
  }
}
