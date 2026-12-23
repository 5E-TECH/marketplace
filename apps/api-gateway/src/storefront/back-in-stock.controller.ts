import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  assertBackInStockEnabled,
  BACK_IN_STOCK_RPC,
  BackInStockCodeDto,
  backInStockEnabled,
  BackInStockStatusDto,
  BackInStockSubscribeDto,
  BackInStockSubscribedDto,
  BackInStockUnsubscribeDto,
  BackInStockUnsubscribedDto,
  BusinessException,
  ErrorCode,
  OtpSendResultDto,
  Public,
  RmqClient,
  sendRpc,
  StorefrontAvailability,
} from '@app/common';

const DISABLED = {
  description: 'BACK_IN_STOCK_DISABLED — SMS o‘chiq (`enabled: false`)',
};
const NOT_FOUND = { description: 'Mahsulot topilmadi yoki sotuvda emas' };
const IN_STOCK = {
  description:
    'PRODUCT_IN_STOCK — mahsulot hozir omborda bor, obuna kerak emas',
};
const BLOCKED = {
  status: 423,
  description:
    'OTP_BLOCKED — 3 xatodan keyin 15 daqiqa; `retryAfterSeconds`, `Retry-After`',
};

/**
 * BE-136 (SAYT-2, DZ-09, SF-05): tugagan mahsulotda «Qaytganda xabar bering». Obuna faqat SMS kod bilan. SMS o‘chiq
 * ekan (`BACK_IN_STOCK_SMS_ENABLED`, sukut) — `enabled: false` va obuna yo‘llari 503. Raqamning obunasi bor-yo‘qligi
 * hech bir javobda aytilmaydi.
 */
@ApiTags('storefront')
@Public()
@Controller('storefront/back-in-stock')
export class BackInStockController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @ApiOperation({
    summary: '«Qaytganda xabar bering» yoqilganmi',
    description: '`enabled: false` — sayt tugmani ko‘rsatmaydi.',
  })
  @ApiOkResponse({ type: BackInStockStatusDto })
  status(): BackInStockStatusDto {
    return { enabled: backInStockEnabled(this.config) };
  }

  @Post('code')
  @HttpCode(200)
  // ochiq yo‘l SMS yuboradi — mijoz kabineti kodi (`customer/auth/otp`) bilan bir xil chegara
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Obuna uchun SMS kod (5 daqiqa)',
    description:
      'Bitta raqamga daqiqasiga 1 ta, sutkasiga 10 ta. Raqam avval obuna bo‘lgan bo‘lsa ham javob bir xil.',
  })
  @ApiOkResponse({ type: OtpSendResultDto })
  @ApiBadRequestResponse({
    description:
      'Maydon noto‘g‘ri yoki raqam O‘zbekiston mobil operatoriniki emas (PHONE_OPERATOR_INVALID)',
  })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse(IN_STOCK)
  @ApiResponse(BLOCKED)
  @ApiTooManyRequestsResponse({
    description:
      'RATE_LIMITED — raqam yoki IP chegarasi; raqam chegarasida `retryAfterSeconds`, `Retry-After`',
  })
  @ApiServiceUnavailableResponse(DISABLED)
  async sendCode(@Body() dto: BackInStockCodeDto): Promise<OtpSendResultDto> {
    await this.assertOutOfStock(dto.productId);
    return sendRpc(this.identity, { cmd: BACK_IN_STOCK_RPC.OTP_SEND }, dto);
  }

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'SMS kod bilan obuna',
    description:
      'Qoldiq qaytganda bitta SMS (09:00–18:00) ketadi va obuna tugaydi; 90 kunda qaytmasa — o‘zi bekor bo‘ladi. Takror ' +
      'obuna ikkinchi SMS bermaydi.',
  })
  @ApiOkResponse({ type: BackInStockSubscribedDto })
  @ApiBadRequestResponse({
    description: 'OTP_INVALID — kod noto‘g‘ri; `attemptsLeft`',
  })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse(IN_STOCK)
  @ApiGoneResponse({
    description: 'OTP_EXPIRED — kod muddati o‘tgan yoki so‘ralmagan',
  })
  @ApiResponse(BLOCKED)
  @ApiTooManyRequestsResponse({ description: 'RATE_LIMITED — IP chegarasi' })
  @ApiServiceUnavailableResponse(DISABLED)
  async subscribe(
    @Body() dto: BackInStockSubscribeDto,
  ): Promise<BackInStockSubscribedDto> {
    await this.assertOutOfStock(dto.productId);
    return sendRpc(this.identity, { cmd: BACK_IN_STOCK_RPC.CONFIRM }, dto);
  }

  // Token yo‘lda emas, tanada: URL jurnallarga tushadi
  @Post('unsubscribe')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Obunani bekor qilish',
    description:
      'Takror yoki noma’lum token — o‘sha javob. SMS o‘chiq bo‘lsa ham ishlaydi.',
  })
  @ApiOkResponse({ type: BackInStockUnsubscribedDto })
  @ApiBadRequestResponse({ description: 'Token shakli noto‘g‘ri' })
  @ApiTooManyRequestsResponse({ description: 'RATE_LIMITED — IP chegarasi' })
  unsubscribe(
    @Body() dto: BackInStockUnsubscribeDto,
  ): Promise<BackInStockUnsubscribedDto> {
    return sendRpc(
      this.notifications,
      { cmd: BACK_IN_STOCK_RPC.UNSUBSCRIBE },
      dto,
    );
  }

  /** Koddan oldin: o‘chiq — 503, sotuvda yo‘q — 404, omborda bor — 409. Ombor javob bermasa (null) obuna ochiq. */
  private async assertOutOfStock(productId: string): Promise<void> {
    assertBackInStockEnabled(this.config);
    const [product] = await sendRpc<StorefrontAvailability[]>(
      this.catalog,
      { cmd: BACK_IN_STOCK_RPC.AVAILABILITY },
      { productIds: [productId] },
    );
    if (!product) throw new NotFoundException('Mahsulot topilmadi');
    if (product.inStock)
      throw new BusinessException(
        'Mahsulot hozir sotuvda bor — buyurtma berishingiz mumkin',
        ErrorCode.PRODUCT_IN_STOCK,
        HttpStatus.CONFLICT,
      );
  }
}
