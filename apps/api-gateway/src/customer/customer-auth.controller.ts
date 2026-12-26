import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBadRequestResponse,
  ApiGoneResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  CUSTOMER_CABINET_RPC,
  CustomerOtpSendDto,
  CustomerOtpVerifyDto,
  CustomerSessionDto,
  OtpSendResultDto,
  ProviderCallback,
  RmqClient,
  sendRpc,
} from '@app/common';

/**
 * BE-107 (TZ 6.11 SAYT-3): mijoz kabinetiga telefon va SMS kod bilan kirish. IP chegaralari — sotuvchi kirishi
 * (`/auth/otp/*`) bilan bir xil. `ProviderCallback` — brauzerdagi eski (platforma yoki mijoz) token kirishni 401 bilan to‘smasin.
 */
@ApiTags('customer')
@ProviderCallback()
@Controller('customer/auth')
export class CustomerAuthController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Post('otp')
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Mijoz kabineti: SMS kod yuborish (kod 5 daqiqa)',
    description:
      'Har raqamga kod yuboriladi va javob bir xil — raqamning buyurtmasi bor-yo‘qligi bilinmaydi. Bitta raqamga ' +
      'daqiqasiga 1 ta, sutkasiga 10 ta kod.',
  })
  @ApiOkResponse({ type: OtpSendResultDto })
  @ApiBadRequestResponse({
    description:
      'Raqam formati noto‘g‘ri yoki O‘zbekiston mobil operatoriniki emas (PHONE_OPERATOR_INVALID)',
  })
  @ApiResponse({
    status: 423,
    description:
      'OTP_BLOCKED — 3 xatodan keyin 15 daqiqa; `retryAfterSeconds`, `Retry-After`',
  })
  @ApiTooManyRequestsResponse({
    description:
      'RATE_LIMITED — raqam yoki IP chegarasi; raqam chegarasida `retryAfterSeconds`, `Retry-After`',
  })
  sendOtp(@Body() dto: CustomerOtpSendDto): Promise<OtpSendResultDto> {
    return sendRpc(this.identity, { cmd: CUSTOMER_CABINET_RPC.OTP_SEND }, dto);
  }

  @Post('verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Mijoz kabineti: SMS kodni tekshirish → mijoz tokeni (1 soat)',
  })
  @ApiOkResponse({ type: CustomerSessionDto })
  @ApiBadRequestResponse({
    description: 'OTP_INVALID — kod noto‘g‘ri; `attemptsLeft`',
  })
  @ApiGoneResponse({
    description: 'OTP_EXPIRED — kod muddati o‘tgan yoki so‘ralmagan',
  })
  @ApiResponse({
    status: 423,
    description:
      'OTP_BLOCKED — 3 xato, 15 daqiqa; `retryAfterSeconds`, `Retry-After`',
  })
  @ApiTooManyRequestsResponse({ description: 'RATE_LIMITED — IP chegarasi' })
  verify(@Body() dto: CustomerOtpVerifyDto): Promise<CustomerSessionDto> {
    return sendRpc(
      this.identity,
      { cmd: CUSTOMER_CABINET_RPC.OTP_VERIFY },
      dto,
    );
  }
}
