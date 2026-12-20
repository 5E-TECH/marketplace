import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AffiliateLandingDto,
  CurrentUser,
  LANDING_BLOCKS_MAX,
  LANDING_BUILDER_RPC,
  LANDING_IMAGE_RPC,
  LANDING_MEDIA_FOLDER,
  LandingBlockType,
  LandingImageDto,
  RmqClient,
  Role,
  Roles,
  SaveLandingDraftDto,
  sendRpc,
  UploadedFileDto,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';

const LANDING_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const LANDING_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * BE-116 (TZ LID-7): sotuvchining landing konstruktori — o‘z sahifasi uchun matn va rasm bloklari, moderatsiyaga yuborish.
 * Admin tasdiqlamagan versiya ochiq sahifada ko‘rinmaydi; narx, yetkazish va forma o‘zgarmaydi [taklif].
 */
@ApiTags('affiliate')
@ApiBearerAuth()
@Roles(Role.AFFILIATE)
@Controller('affiliate/streams/:id/landing')
export class AffiliateLandingController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Sahifa landingi: ochiq (tasdiqlangan) va ishlanayotgan versiya',
    description:
      '`live` — ochiq sahifadagi oxirgi tasdiqlangan versiya; `working` — qoralama, moderatsiyada yoki rad etilgan ' +
      '(`rejectReason` bilan) versiya.',
  })
  @ApiOkResponse({ type: AffiliateLandingDto })
  @ApiNotFoundResponse({ description: 'Sahifa bu sotuvchiniki emas' })
  get(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
  ): Promise<AffiliateLandingDto> {
    return sendRpc(
      this.lead,
      { cmd: LANDING_BUILDER_RPC.AFFILIATE_GET },
      { affiliateId, streamId },
    );
  }

  @Put()
  @ApiOperation({
    summary: 'Qoralamani saqlash',
    description:
      `Bloklar tartibda, ${LANDING_BLOCKS_MAX} tagacha: TEXT (oddiy matn) va IMAGE (` +
      '`…/landing/images` javobidagi `url`, izoh bilan). Qoralama bo‘lsa — yangilanadi, yo‘q yoki rad etilgan bo‘lsa — ' +
      'yangi versiya. Moderatsiyadagi versiya o‘zgartirilmaydi (409).',
  })
  @ApiOkResponse({ type: AffiliateLandingDto })
  @ApiBadRequestResponse({
    description: 'Blok noto‘g‘ri yoki rasm platformaga yuklanmagan',
  })
  @ApiConflictResponse({ description: 'Versiya moderatsiyada' })
  @ApiNotFoundResponse({ description: 'Sahifa bu sotuvchiniki emas' })
  async saveDraft(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
    @Body() dto: SaveLandingDraftDto,
  ): Promise<AffiliateLandingDto> {
    // Rasm — faqat platforma omboridagi `landings/` fayli (boshqa hostdagi yoki kuzatuvchi rasm emas)
    const urls = new Map<string, string>();
    for (const block of dto.blocks)
      if (block.type === LandingBlockType.IMAGE && block.imageUrl) {
        if (!urls.has(block.imageUrl))
          urls.set(
            block.imageUrl,
            (
              await sendRpc<{ url: string }>(
                this.files,
                { cmd: LANDING_IMAGE_RPC.VERIFY },
                { url: block.imageUrl },
              )
            ).url,
          );
      }
    const blocks = dto.blocks.map((block) =>
      block.type === LandingBlockType.IMAGE && block.imageUrl
        ? { ...block, imageUrl: urls.get(block.imageUrl) }
        : block,
    );
    return sendRpc(
      this.lead,
      { cmd: LANDING_BUILDER_RPC.SAVE_DRAFT },
      { affiliateId, streamId, blocks },
    );
  }

  @Post('submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Qoralamani moderatsiyaga yuborish',
    description:
      'Admin tasdiqlaguncha ochiq sahifada oldingi tasdiqlangan versiya (yoki standart sahifa) ko‘rinadi.',
  })
  @ApiOkResponse({ type: AffiliateLandingDto })
  @ApiConflictResponse({ description: 'Yuboriladigan qoralama yo‘q' })
  @ApiNotFoundResponse({ description: 'Sahifa bu sotuvchiniki emas' })
  submit(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
  ): Promise<AffiliateLandingDto> {
    return sendRpc(
      this.lead,
      { cmd: LANDING_BUILDER_RPC.SUBMIT },
      { affiliateId, streamId },
    );
  }

  @Post('images')
  @ApiOperation({
    summary: 'Landing rasmini yuklash',
    description:
      'JPEG, PNG yoki WEBP, 5 MB gacha; tur bosh baytlardan tekshiriladi. Javobdagi `url` IMAGE blokiga yoziladi.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiCreatedResponse({ type: LandingImageDto })
  @ApiBadRequestResponse({ description: 'Fayl yo‘q yoki formati noto‘g‘ri' })
  @ApiPayloadTooLargeResponse({ description: 'Fayl 5 MB dan katta' })
  @ApiNotFoundResponse({ description: 'Sahifa bu sotuvchiniki emas' })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: LANDING_IMAGE_MAX_BYTES, files: 1 },
      fileFilter: (_request, file, callback) => {
        if (!LANDING_IMAGE_TYPES.has(file.mimetype)) {
          callback(
            new BadRequestException(
              'Faqat JPEG, PNG va WEBP formatlari ruxsat etilgan',
            ),
            false,
          );
          return;
        }
        callback(null, true);
      },
    }),
  )
  async uploadImage(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<LandingImageDto> {
    if (!file?.size) throw new BadRequestException('Fayl yuborilmadi');
    // faqat o‘z sahifasi uchun (boshqa sotuvchining sahifasi — 404)
    await sendRpc(
      this.lead,
      { cmd: LANDING_BUILDER_RPC.AFFILIATE_GET },
      { affiliateId, streamId },
    );
    const stored = await sendRpc<UploadedFileDto>(
      this.files,
      { cmd: 'file.upload' },
      {
        originalName: Buffer.from(file.originalname, 'latin1').toString('utf8'),
        mimeType: file.mimetype,
        size: file.size,
        base64: file.buffer.toString('base64'),
        folder: LANDING_MEDIA_FOLDER,
      },
    );
    return {
      url: stored.url,
      contentType: stored.mimeType,
      size: stored.size,
    };
  }
}
