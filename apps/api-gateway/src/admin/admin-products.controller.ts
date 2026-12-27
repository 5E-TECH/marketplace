import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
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
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AdminCreateProductDto,
  AdminProductsPageDto,
  AdminProductsQueryDto,
  AdminUpdateProductDto,
  ApproveProductDto,
  CATALOG_UPSELL_RPC,
  CurrentUser,
  HideProductDto,
  JwtUser,
  PRODUCT_ARCHIVE_RPC,
  RejectProductDto,
  ProductDto,
  ProductMediaDto,
  Role,
  Roles,
  RmqClient,
  sendRpc,
  SetUpsellPairDto,
  UserNamesClient,
  PRODUCT_CERTIFICATE_RPC,
  ProductCertificateRecord,
  ProductWithCertificateDto,
} from '@app/common';
import { SignedLinkService } from '../wholesaler-cabinet/signed-link';
import { certificateView } from './admin-product-certificate.controller';

import { FileTooLargeInterceptor } from '../affiliate-account/affiliate-self-employed.controller';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import {
  PRODUCT_MEDIA_BODY,
  PRODUCT_MEDIA_OPTIONS,
  storeProductMedia,
} from './product-media';
import { withProductPeople } from './product-people';
import { ProductResultsCache } from './product-results';
import {
  pickFields,
  seesFullView,
  WAREHOUSE_PRODUCT_FIELDS,
} from './warehouse-view';

@ApiTags('admin-products')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/products')
export class AdminProductsController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
    // BE-25 (FE-12): ro‘yxatdagi «Natijalar» (lid statistikasi)
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    // BE-144: kartada joriy sertifikat (imzolangan havola)
    @Optional() private readonly links?: SignedLinkService,
  ) {
    this.results = new ProductResultsCache(this.lead);
    this.names = new UserNamesClient(this.identity);
  }

  private readonly results: ProductResultsCache;
  /** BE-25 (FE-12 §1): kim o‘zgartirgani va kiritgani — ism (identity). */
  private readonly names: UserNamesClient;

  @Post('media')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Yangi mahsulot rasmini saqlashdan oldin yuklash (FE-25)',
    description:
      'JPEG, PNG, WEBP, 10 MB gacha. Qaytgan `url` mahsulotning `images` maydoniga yuboriladi. Video — mahsulot saqlangach kreativlar orqali (BE-08).',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody(PRODUCT_MEDIA_BODY)
  @ApiCreatedResponse({ type: ProductMediaDto })
  @ApiBadRequestResponse({
    description: 'FILE_REQUIRED — fayl yo‘q; FILE_TYPE_INVALID — tur mos emas',
  })
  @ApiPayloadTooLargeResponse({
    description: 'FILE_TOO_LARGE — 10 MB dan katta',
  })
  @UseInterceptors(
    FileTooLargeInterceptor,
    FileInterceptor('file', PRODUCT_MEDIA_OPTIONS),
  )
  media(
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<ProductMediaDto> {
    return storeProductMedia(this.files, file);
  }

  @Post()
  @ApiOperation({
    summary: 'Admin optovik nomidan mahsulot qo‘shadi (FE-25)',
    description:
      'BE-07: og‘irlik, o‘lchamlar va bazaviy narx majburiy; optovik shartnomasisiz — 409. Holat PENDING_REVIEW: tasdiqlanmaguncha sotuvga chiqmaydi. ' +
      'BE-25: kim kiritgani (`createdById`, `createdByRole` — JWT dagi rol) yoziladi; `submittedAt` — yaratilgan vaqt.',
  })
  @ApiCreatedResponse({ type: ProductDto })
  async create(
    @Body() dto: AdminCreateProductDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc<ProductDto>(
      this.catalog,
      { cmd: 'catalog.product.admin-create' },
      { dto, actorId: admin.sub, actorRole: admin.role },
    );
    this.audit(admin.sub, 'product.create', product.id, ip, {
      wholesalerId: dto.wholesalerId,
    });
    return product;
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Mahsulotni tahrirlash: CPA maydonlari, BAD va CPA belgilari (BE-07)',
  })
  @ApiOkResponse({ type: ProductDto })
  async update(
    @Param('id') id: string,
    @Body() dto: AdminUpdateProductDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc<ProductDto>(
      this.catalog,
      { cmd: 'catalog.product.admin-update' },
      { productId: id, dto },
    );
    this.audit(admin.sub, 'product.update', id, ip, { changes: dto });
    return product;
  }

  @Post(':id/approve')
  @ApiOperation({
    summary: 'Mahsulotni tasdiqlash — sotuvga chiqadi (OPT-2, ADM-1)',
    description:
      'BE-64: tekshiruv ro‘yxati majburiy (`checklist` — `GET /admin/moderation/checklist` bandlari ID lari). Doirasi ' +
      '`ALL` hamma band, BAD mahsulotda (o‘z belgisi yoki toifasi) `BAD` bandlari ham — jumladan «Dori vositasi emas». ' +
      'Belgilangan bandlar tasdiq bilan saqlanadi va auditda. Taqiqlangan toifadagi mahsulot kartada `banned` belgisi bilan.',
  })
  @ApiOkResponse({ type: ProductDto })
  @ApiBadRequestResponse({
    description:
      'Tekshiruv ro‘yxati yuborilmagan yoki to‘liq emas (`details[].itemId` — belgilanmagan bandlar); BAD da «Dori ' +
      'vositasi emas» bandi majburiy; noma’lum yoki o‘chirilgan band',
  })
  async approve(
    @Param('id') id: string,
    @Body() dto: ApproveProductDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc<ProductDto>(
      this.catalog,
      { cmd: 'catalog.product.admin-approve' },
      { productId: id, actorId: admin.sub, checklist: dto.checklist },
    );
    this.audit(admin.sub, 'product.approve', id, ip, {
      checklist: dto.checklist,
    });
    return product;
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Mahsulotni sabab bilan rad etish (BE-07)' })
  @ApiOkResponse({ type: ProductDto })
  async reject(
    @Param('id') id: string,
    @Body() dto: RejectProductDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc<ProductDto>(
      this.catalog,
      { cmd: 'catalog.product.admin-reject' },
      { productId: id, reason: dto.reason, actorId: admin.sub },
    );
    this.audit(admin.sub, 'product.reject', id, ip, { reason: dto.reason });
    return product;
  }

  @Get()
  // BE-25 (FE-16, OMB-1): omborchi arizasiz postavkada optovik mahsulotini tanlaydi
  @Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Admin uchun barcha mahsulotlar va moderatsiya filtrlari',
    description:
      'Omborchiga faqat `id`, `shopId`, `name`, `status`, `cpaEnabled`, `isBad`, `isBlocked`, `expiryTracked`, `weightGrams` — narx va sotuvchi haqisiz.',
  })
  @ApiOkResponse({
    description:
      'Optovik rekvizitlari (STIR, bank, shartnoma) berilmaydi. BE-25 (FE-12): qatorda `stock` (HQ), `listPrice`, `hasVideo`, ' +
      '`results` (hamma sotuvchilar, oxirgi 365 kun [taklif]; 5 daqiqa kesh); javob bermagan qism `unavailable` da [taklif]. Omborchiga ' +
      'qo‘shimchalarsiz. BE-25 (FE-12 §1): `submittedAt`, `statusChangedAt`, `createdByRole`, kim o‘zgartirgani va kiritgani — ' +
      '`statusChangedBy`, `createdByName` (ism; identity javob bermasa — null) va ID lari.',
    type: AdminProductsPageDto,
  })
  @ApiServiceUnavailableResponse({
    description: '`attention` filtri: ombor javob bermadi',
  })
  async list(
    @Query() query: AdminProductsQueryDto,
    @CurrentUser() user: JwtUser,
  ) {
    const full = seesFullView(user);
    const [page, results] = await Promise.all([
      sendRpc<{
        items: Array<ProductDto & Record<string, unknown>>;
        unavailable?: string[];
      }>(
        this.catalog,
        { cmd: 'catalog.product.admin-list' },
        { query, extras: full },
      ),
      full ? this.results.get() : Promise.resolve(null),
    ]);
    if (!full || !results) return pickFields(page, WAREHOUSE_PRODUCT_FIELDS);
    const items = await withProductPeople(this.names, page.items);
    return {
      ...page,
      items: items.map((item) => ({
        ...item,
        results: results.value?.get(String(item.id)) ?? null,
      })),
      // eski (lid javob bermagan) natija ham «olinmadi» deb belgilanadi
      unavailable: [
        ...(page.unavailable ?? []),
        ...(results.value && !results.stale ? [] : ['results']),
      ],
    };
  }

  @Get(':id')
  @ApiOkResponse({
    type: ProductWithCertificateDto,
    description:
      'BE-25 (FE-12 §1, FE-25 §9): `statusChangedBy`, `createdByName` — xodim ismi (identity javob bermasa — null). ' +
      'BE-144: `certificate` — joriy sertifikat (10 daqiqalik havola) yoki null',
  })
  async get(@Param('id') id: string) {
    const product = await sendRpc<ProductDto>(
      this.catalog,
      { cmd: 'catalog.product.admin-get' },
      { productId: id },
    );
    const [view] = await withProductPeople(this.names, [product]);
    if (!this.links) return view;
    // BE-144: joriy sertifikat — o‘qilmasa karta baribir ochiladi (null)
    const record = await sendRpc<ProductCertificateRecord | null>(
      this.catalog,
      { cmd: PRODUCT_CERTIFICATE_RPC.GET },
      { productId: id },
    ).catch(() => null);
    return { ...view, certificate: certificateView(this.links, record) };
  }

  @Post(':id/suspend')
  @ApiOperation({ summary: 'Mahsulotni to‘xtatish (sotuvdan olinadi)' })
  @ApiCreatedResponse({ type: ProductDto })
  async suspend(
    @Param('id') id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc(
      this.catalog,
      { cmd: 'catalog.product.admin-suspend' },
      { productId: id, actorId: admin.sub },
    );
    this.audit(admin.sub, 'product.suspend', id, ip);
    return product;
  }

  @Post(':id/hide')
  @ApiOperation({
    summary: 'Mahsulotni sabab bilan storefront va searchdan yashirish',
  })
  @ApiCreatedResponse({ type: ProductDto })
  async hide(
    @Param('id') id: string,
    @Body() dto: HideProductDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc(
      this.catalog,
      { cmd: 'catalog.product.admin-hide' },
      { productId: id, reason: dto.reason, actorId: admin.sub },
    );
    this.audit(admin.sub, 'product.hide', id, ip, { reason: dto.reason });
    return product;
  }

  @Post(':id/reactivate')
  @ApiOperation({
    summary: 'To‘xtatilgan yoki yashirilgan mahsulotni qaytarish',
  })
  @ApiCreatedResponse({ type: ProductDto })
  async reactivate(
    @Param('id') id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc(
      this.catalog,
      { cmd: 'catalog.product.admin-reactivate' },
      { productId: id, actorId: admin.sub },
    );
    this.audit(admin.sub, 'product.reactivate', id, ip);
    return product;
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mahsulotni arxivlash (FE-25)',
    description:
      'Karta, narx qarorlari va audit saqlanadi; ro‘yxatda «Arxiv» (`status=ARCHIVED`), offer sotuvdan tushadi. ' +
      'Arxivdan chiqarish yo‘q [taklif]. 409: allaqachon arxivda; sotuvdagi (to‘xtatilmagan) mahsulot; omborda yoki ' +
      'bandda dona bor; ochiq buyurtma bor (omborda yoki Elchi’da yakunlanmagan) [taklif]. 503: ombor yoki buyurtma ' +
      'ma’lumoti olinmadi — arxivlanmaydi.',
  })
  @ApiOkResponse({ type: ProductDto })
  @ApiNotFoundResponse({ description: 'Mahsulot topilmadi' })
  @ApiConflictResponse({
    description:
      'Arxivlab bo‘lmaydi: «Mahsulot allaqachon arxivda», «Sotuvdagi mahsulot arxivlanmaydi — avval to‘xtating», ' +
      '«Omborda yoki buyurtmalarda N dona bor …», «Ochiq buyurtmasi bor (N ta) …»',
  })
  async archive(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc(
      this.catalog,
      { cmd: PRODUCT_ARCHIVE_RPC.ARCHIVE },
      { productId: id, actorId: admin.sub },
    );
    this.audit(admin.sub, 'product.archive', id, ip);
    return product;
  }

  @Put(':id/upsell-pair')
  @ApiOperation({
    summary:
      'Upsell juftligi: operator qo‘ng‘iroqda taklif qiladigan mahsulot (BE-45)',
    description:
      'Bitta juftlik offer bo‘yicha (admin-offer) [taklif]; `productId: null` — olib tashlash. Narx — juftlik mahsulotining ' +
      'tasdiqlangan narxi, sotuvchi haqi platformada [taklif, EQ-14]. Arxivdagi, rad etilgan yoki CPA o‘chirilgan ' +
      'mahsulot juftlik bo‘lmaydi (409); o‘zi bilan — 400.',
  })
  @ApiOkResponse({ type: ProductDto })
  @ApiBadRequestResponse({
    description: 'Mahsulotni o‘ziga juftlik qilib bo‘lmaydi',
  })
  @ApiNotFoundResponse({ description: 'Mahsulot yoki juftlik topilmadi' })
  @ApiConflictResponse({
    description: 'Juftlik mahsuloti sotuvchilarga ochiq emas',
  })
  async setUpsellPair(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: SetUpsellPairDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const product = await sendRpc(
      this.catalog,
      { cmd: CATALOG_UPSELL_RPC.SET_PAIR },
      { productId: id, pairProductId: dto.productId ?? null },
    );
    this.audit(admin.sub, 'product.upsell-pair', id, ip, {
      pairProductId: dto.productId ?? null,
    });
    return product;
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
