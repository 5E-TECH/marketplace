import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Request } from 'express';
import {
  MARKETING_CONSENT_RPC,
  Public,
  rawResponse,
  RmqClient,
  sendRpc,
  SmsInboundResultDto,
  SmsInboundWebhookDto,
  verifyHmacSha256,
} from '@app/common';

/**
 * BE-108 [taklif]: SMS provayderi mijoz javobini yuboradi — STOP (СТОП) bo‘lsa raqam reklama obunasidan chiqadi.
 * Imzo — `X-Sms-Signature` (HMAC-SHA256, hex, xom tana; `SMS_INBOUND_WEBHOOK_SECRET`). Kalit sozlanmagan bo‘lsa
 * webhook yopiq (401). Provayderning haqiqiy shakli kelishilgach shu yerda normal shaklga keltiriladi.
 */
@ApiTags('webhooks')
@Public()
@Controller('webhooks/sms/inbound')
export class SmsInboundWebhookController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Kiruvchi SMS (mijoz javobi) — STOP obunadan chiqaradi (BE-108)',
    description:
      'Matnning birinchi so‘zi STOP yoki СТОП bo‘lsa — reklama roziligi bekor qilinadi. Boshqa matn e’tiborsiz ' +
      '(`unsubscribed: false`). Takror yuborish xavfsiz.',
  })
  @ApiHeader({ name: 'X-Sms-Signature', required: true })
  @ApiBody({ type: SmsInboundWebhookDto })
  @ApiOkResponse({ type: SmsInboundResultDto })
  @ApiUnauthorizedResponse({ description: 'Imzo yo‘q yoki noto‘g‘ri' })
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-sms-signature') signature: string | undefined,
  ) {
    const secret = this.config
      .get<string>('SMS_INBOUND_WEBHOOK_SECRET')
      ?.trim();
    const rawBody = request.rawBody?.toString('utf8');
    if (!secret || secret.length < 16 || !signature || !rawBody)
      throw new UnauthorizedException('Webhook imzosi topilmadi');
    if (!verifyHmacSha256(rawBody, signature, secret))
      throw new UnauthorizedException('Webhook imzosi noto‘g‘ri');
    const dto = plainToInstance(SmsInboundWebhookDto, request.body);
    const errors =
      dto && typeof dto === 'object' && !Array.isArray(dto)
        ? validateSync(dto).flatMap((error) =>
            Object.values(error.constraints ?? {}),
          )
        : ['tana obyekt bo‘lishi kerak'];
    if (errors.length) throw new BadRequestException(errors);
    const result = await sendRpc<SmsInboundResultDto>(
      this.lead,
      { cmd: MARKETING_CONSENT_RPC.SMS_INBOUND },
      { from: dto.from, text: dto.text },
    );
    return rawResponse(result);
  }
}
