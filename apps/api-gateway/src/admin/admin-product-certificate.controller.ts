import {
  Body,
  CallHandler,
  Controller,
  Delete,
  ExecutionContext,
  Inject,
  Injectable,
  Ip,
  Logger,
  NestInterceptor,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ClientProxy, RmqRecordBuilder } from '@nestjs/microservices';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Observable, of } from 'rxjs';
import {
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  PRIVATE_DOCUMENT_MAX_BYTES,
  PRODUCT_CERTIFICATE_RPC as RPC,
  ProductCertificateDto,
  ProductCertificateRecord,
  ProductDto,
  ProductWithCertificateDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UploadProductCertificateDto,
  UserNamesClient,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import {
  checkSignedActUpload,
  translateSignedActUploadError,
} from '../warehouse/signed-act-upload';
import {
  disputeRpcDeadline,
  isRejected,
} from '../wholesaler-cabinet/dispute-uploads';
import { SignedLinkService } from '../wholesaler-cabinet/signed-link';
import { withProductPeople } from './product-people';

const MulterFile = FileInterceptor('file', {
  limits: {
    // busboy chegaraga teng faylni ham kesadi — aynan 10 MB o‘tsin (ortig‘ini `checkSignedActUpload` rad etadi)
    fileSize: PRIVATE_DOCUMENT_MAX_BYTES + 1,
    files: 1,
    // `note` va bitta ortiqchasi — u ValidationPipe da «should not exist» bo‘lsin
    fields: 2,
    fieldSize: 1024,
  },
});

/** BE-144: sertifikat fayli (`file`) va `note`; multipart xatolari imzolangan akt yuklashidagidek o‘zbekcha 400. */
@Injectable()
export class ProductCertificateInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new MulterFile();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      await this.multer.intercept(context, { handle: () => of(undefined) });
    } catch (error) {
      throw translateSignedActUploadError(error);
    }
    return next.handle();
  }
}

/**
 * BE-144 (OPT-2, ADM-1; ega 2026-12-27): admin optovik kabinetga kirmasa ham uning tovariga sertifikat yuklaydi va olib
 * tashlaydi. Fayl optovikning yopiq papkasiga (`private/wholesaler/<optovik>/`) va BE-30 hujjatlar jadvaliga yoziladi —
 * optovik o‘z kabinetida ko‘radi. Shakl — FrontEnd `docs/api-taklif/fe-25-admin-optovik.md` §10.
 */
@ApiTags('admin-products')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@ApiForbiddenResponse({ type: AuthErrorResponseDto })
@ApiNotFoundResponse({
  description: 'Mahsulot topilmadi',
  type: AuthErrorResponseDto,
})
@Controller('admin/products/:id/certificate')
export class AdminProductCertificateController {
  private readonly logger = new Logger(AdminProductCertificateController.name);
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
    private readonly links: SignedLinkService,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  @Post()
  @UseInterceptors(ProductCertificateInterceptor)
  @ApiOperation({
    summary: 'Mahsulotga sertifikat yuklash (yangi fayl eskisining o‘rniga)',
    description:
      'multipart/form-data: `file` (PDF, JPG yoki PNG, 10 MB gacha; tur bosh baytlardan) va ixtiyoriy `note` (≤ 200, ' +
      'faqat auditga). Javob — mahsulot, ichida `certificate {name, url, uploadedAt}`; `url` — 10 daqiqalik imzolangan ' +
      'havola. Audit `product.certificate {fileName, note}`.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        note: { type: 'string', maxLength: 200 },
      },
    },
  })
  @ApiCreatedResponse({ type: ProductWithCertificateDto })
  @ApiBadRequestResponse({
    description:
      'FILE_REQUIRED — fayl yo‘q; FILE_TYPE_INVALID, FILE_TOO_LARGE — `details[file]`; `note` 200 dan uzun',
    type: AuthErrorResponseDto,
  })
  async upload(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UploadProductCertificateDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<ProductWithCertificateDto> {
    const upload = checkSignedActUpload(file);
    const owner = await sendRpc<{ productId: string; wholesalerId: string }>(
      this.catalog,
      { cmd: RPC.OWNER },
      { productId: id },
    );
    const stored = await sendRpc<{
      objectKey: string;
      fileName: string;
      contentType: string;
      size: number;
    }>(
      this.files,
      { cmd: RPC.STORE_FILE },
      new RmqRecordBuilder({
        wholesalerId: owner.wholesalerId,
        fileName: upload.fileName,
        base64: upload.buffer.toString('base64'),
        deadline: disputeRpcDeadline(),
      })
        .setOptions({ persistent: false })
        .build(),
    );
    await sendRpc<{ certificate: ProductCertificateRecord; replaced: number }>(
      this.catalog,
      { cmd: RPC.SET },
      { productId: owner.productId, actorId: admin.sub, ...stored },
    ).catch((error: unknown) => {
      // aniq rad — saqlangan fayl egasiz qolmasin; natija noma’lum bo‘lsa (500, 504) tegilmaydi
      if (isRejected(error))
        void sendRpc(
          this.files,
          { cmd: RPC.REMOVE_FILE },
          { objectKey: stored.objectKey },
        ).catch((e: Error) =>
          this.logger.warn(`Sertifikat fayli o‘chirilmadi: ${e.message}`),
        );
      throw error;
    });
    this.audit(admin.sub, 'product.certificate', owner.productId, ip, {
      fileName: stored.fileName,
      note: dto.note || null,
    });
    return this.product(owner.productId);
  }

  @Delete()
  @ApiOperation({
    summary: 'Mahsulot sertifikatini olib tashlash',
    description:
      'Javob — mahsulot (`certificate: null`). Sertifikat yo‘q bo‘lsa ham 200 (audit yozilmaydi). Fayl va yozuv tarix uchun ' +
      'qoladi, optovik kabinetidan yo‘qoladi. Audit `product.certificate.delete`.',
  })
  @ApiOkResponse({ type: ProductWithCertificateDto })
  async remove(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<ProductWithCertificateDto> {
    const result = await sendRpc<{ removed: number; fileName: string | null }>(
      this.catalog,
      { cmd: RPC.REMOVE },
      { productId: id, actorId: admin.sub },
    );
    if (result.removed)
      this.audit(admin.sub, 'product.certificate.delete', id, ip, {
        fileName: result.fileName,
      });
    return this.product(id);
  }

  /** Mahsulot (`GET /admin/products/:id` shakli) va joriy sertifikat. */
  private async product(productId: string): Promise<ProductWithCertificateDto> {
    const [product, record] = await Promise.all([
      sendRpc<ProductDto>(
        this.catalog,
        { cmd: 'catalog.product.admin-get' },
        { productId },
      ),
      sendRpc<ProductCertificateRecord | null>(
        this.catalog,
        { cmd: RPC.GET },
        { productId },
      ),
    ]);
    const [view] = await withProductPeople(this.names, [product]);
    return { ...view, certificate: certificateView(this.links, record) };
  }

  private audit(
    actorId: string,
    action: string,
    entityId: string,
    ip?: string,
    meta: Record<string, unknown> = {},
  ): void {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId,
        action,
        entityType: 'Product',
        entityId,
        meta: { ...meta, ip: ip ?? null },
      },
    ).catch(() => undefined);
  }
}

export function certificateView(
  links: SignedLinkService,
  record: ProductCertificateRecord | null,
): ProductCertificateDto | null {
  if (!record) return null;
  return {
    name: record.fileName,
    url: links.sign({ t: 'doc', id: record.documentId }).url,
    uploadedAt: record.uploadedAt,
  };
}
