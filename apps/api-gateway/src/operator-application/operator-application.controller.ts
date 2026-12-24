import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AcceptOperatorAgreementDto,
  AccountGate,
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  MyOperatorApplicationDto,
  OPERATOR_APPLICATION_RPC as RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SignedLinkDto,
  SubmitOperatorApplicationDto,
} from '@app/common';
import { AllowAccountGate } from '../auth/current-role.guard';
import { checkSignedActUpload } from '../warehouse/signed-act-upload';
import { isRejected } from '../wholesaler-cabinet/dispute-uploads';
import { SignedLinkService } from '../wholesaler-cabinet/signed-link';
import {
  OperatorDocumentInterceptor,
  storeOperatorDocument,
} from './operator-document-upload';

/**
 * BE-80 (TZ 1-bo‘lim 7-qaror): YaTT operator arizasi. Tasdiqlanmagan operatorga faqat shu yo‘llar (va `auth/me`, chiqish)
 * ochiq — qolgan hammasi 403 `OPERATOR_NOT_APPROVED` (`CurrentRoleGuard`). Shtatdagi operatorga — 403.
 */
@ApiTags('operator-application')
@ApiBearerAuth()
@Roles(Role.OPERATOR_LEAD)
@AllowAccountGate(AccountGate.OPERATOR_NOT_APPROVED)
@ApiForbiddenResponse({
  description: 'O‘zi ro‘yxatdan o‘tgan (YaTT) operator emas',
  type: AuthErrorResponseDto,
})
@Controller('operator/application')
export class OperatorApplicationController {
  private readonly logger = new Logger(OperatorApplicationController.name);

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
    private readonly links: SignedLinkService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Arizam holati: yuborilmagan, tekshiruvda, tasdiqlangan yoki rad',
  })
  @ApiOkResponse({ type: MyOperatorApplicationDto })
  mine(@CurrentUser() user: JwtUser): Promise<MyOperatorApplicationDto> {
    return sendRpc(this.identity, { cmd: RPC.MINE }, { operatorId: user.sub });
  }

  @Post()
  // bir IP (mobil operator NAT i) ortida bir necha operator bo‘lishi mumkin [taklif]
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(OperatorDocumentInterceptor)
  @ApiOperation({
    summary: 'YaTT ma’lumotini tekshiruvga yuborish (yoki qayta yuborish)',
    description:
      'multipart/form-data: `firstName`, `lastName`, `tin` va `file` (guvohnoma: PDF, JPG, PNG, 10 MB gacha). Birinchi ' +
      'arizada fayl majburiy; keyingisida berilmasa — oldingi fayl qoladi. Tekshiruvdagi ariza yangisi bilan almashadi. ' +
      'Holat — `PENDING` («Tekshiruvda»).',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['firstName', 'lastName', 'tin'],
      properties: {
        firstName: { type: 'string', example: 'Jasur', maxLength: 100 },
        lastName: { type: 'string', example: 'Tursunov', maxLength: 100 },
        tin: {
          type: 'string',
          example: '305123456',
          description: 'YaTT STIR i, 9 raqam',
        },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiCreatedResponse({ type: MyOperatorApplicationDto })
  @ApiBadRequestResponse({
    description:
      'Maydon noto‘g‘ri; FILE_REQUIRED — guvohnoma yo‘q; FILE_TYPE_INVALID, FILE_TOO_LARGE — `details[file]`',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'ALREADY_VERIFIED — ariza tasdiqlangan; OFFER_NOT_ACCEPTED — ofertaning yangi versiyasi qabul qilinmagan',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: 429,
    description: 'RATE_LIMITED — 24 soatda 10 tadan ko‘p ariza',
  })
  async submit(
    @Body() dto: SubmitOperatorApplicationDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<MyOperatorApplicationDto> {
    const document = file
      ? await storeOperatorDocument(
          this.files,
          user.sub,
          checkSignedActUpload(file),
        )
      : null;
    return sendRpc<MyOperatorApplicationDto>(
      this.identity,
      { cmd: RPC.SUBMIT },
      { operatorId: user.sub, dto, document, ip: ip ?? null },
    ).catch((error: unknown) => {
      // aniq rad — saqlangan fayl egasiz qolmasin; natija noma’lum bo‘lsa (500, 504) tegilmaydi
      if (document && isRejected(error))
        void sendRpc(
          this.files,
          { cmd: RPC.REMOVE_FILE },
          { objectKey: document.objectKey },
        ).catch((e: Error) =>
          this.logger.warn(`Guvohnoma fayli o‘chirilmadi: ${e.message}`),
        );
      throw error;
    });
  }

  @Post('agreements')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Operator ofertasi yoki rozilikning yangi versiyasini qabul qilish',
  })
  @ApiOkResponse({ type: MyOperatorApplicationDto })
  @ApiBadRequestResponse({
    description: 'OFFER_NOT_ACCEPTED — versiya joriy emas',
    type: AuthErrorResponseDto,
  })
  acceptAgreement(
    @Body() dto: AcceptOperatorAgreementDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<MyOperatorApplicationDto> {
    return sendRpc(
      this.identity,
      { cmd: RPC.AGREEMENT_ACCEPT },
      { operatorId: user.sub, dto, ip: ip ?? null },
    );
  }

  @Post('document/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'O‘z guvohnomamga 10 daqiqalik imzolangan havola',
  })
  @ApiOkResponse({ type: SignedLinkDto })
  @ApiNotFoundResponse({ description: 'Hujjat yuklanmagan' })
  async documentLink(@CurrentUser() user: JwtUser): Promise<SignedLinkDto> {
    const { id } = await sendRpc<{ id: string }>(
      this.identity,
      { cmd: RPC.DOCUMENT_MINE },
      { operatorId: user.sub },
    );
    return this.links.sign({ t: 'operator-doc', id });
  }
}
