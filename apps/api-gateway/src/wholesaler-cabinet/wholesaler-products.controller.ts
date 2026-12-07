import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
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
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CreateProductDto,
  CurrentUser,
  JwtUser,
  ProductMediaDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  ShopStatus,
  WHOLESALER_CABINET_RPC as RPC,
  WholesalerPricingPreviewQueryDto,
  WholesalerPricingQueryDto,
  WholesalerProductCreditResult,
  WholesalerProductOrdersResult,
  WholesalerProductReturnOrdersResult,
  WholesalerProductReturnsDto,
  WholesalerProductReversal,
  WholesalerProductSalesDto,
  WholesalerProductSalesQueryDto,
  WholesalerProductsQueryDto,
  WholesalerReturnInspectionsInput,
  WholesalerReturnInspectionsResult,
  WHOLESALER_RETURNS_RPC,
  WHOLESALER_SALES_RPC,
  productReturnsView,
  productSalesView,
  wholesalerReturnsSince,
  wholesalerSalesPeriod,
} from '@app/common';
import { WHOLESALER_PRICING_EXAMPLE } from '../admin/admin-pricing.examples';
import { FileTooLargeInterceptor } from '../affiliate-account/affiliate-self-employed.controller';
import {
  PRODUCT_MEDIA_BODY,
  PRODUCT_MEDIA_OPTIONS,
  storeProductMedia,
} from '../admin/product-media';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { ownWholesaler } from './own-wholesaler';
import {
  WHOLESALER_PRODUCT_EXAMPLE,
  WHOLESALER_PRODUCT_RETURNS_EXAMPLE,
  WHOLESALER_PRODUCT_SALES_EXAMPLE,
  WHOLESALER_PRODUCTS_PAGE_EXAMPLE,
} from './wholesaler.examples';

/**
 * BE-30 (OPT-2, NRX-2): optovik mahsulot taklif qiladi — admin tasdiqlamaguncha sotuvga chiqmaydi (PENDING_REVIEW);
 * shartnomasiz — 403 (TC1). Narx hisobi faqat o‘z mahsulotiga (TC6); boshqa optovikniki — 403.
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/products')
export class WholesalerProductsController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
  ) {}

  @Post('media')
  // bir IP (mobil operator NAT i) ortida bir necha optovik bo‘lishi mumkin [taklif]
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Mahsulot rasmini taklifdan oldin yuklash (FE-23, OPT-2)',
    description:
      'JPEG, PNG, WEBP, 10 MB gacha. Qaytgan `url` taklifning `images` maydoniga yuboriladi.',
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
  @ApiForbiddenResponse({
    description:
      'Optovik yozuvi yoki komissiya shartnomasi yo‘q, rad etilgan yoki to‘xtatilgan',
  })
  @UseInterceptors(
    FileTooLargeInterceptor,
    FileInterceptor('file', PRODUCT_MEDIA_OPTIONS),
  )
  async media(
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: JwtUser,
  ): Promise<ProductMediaDto> {
    // rasm ochiq papkaga tushadi — faqat mahsulot taklif qila oladigan optovikka
    const wholesaler = await ownWholesaler(this.catalog, user);
    if (
      !wholesaler.contractNumber ||
      !wholesaler.contractDate ||
      ![ShopStatus.ACTIVE, ShopStatus.PENDING].includes(wholesaler.status)
    )
      throw new ForbiddenException(
        'Mahsulot taklifi yopiq: shartnoma yo‘q yoki optovik to‘xtatilgan',
      );
    return storeProductMedia(this.files, file);
  }

  @Post()
  @ApiOperation({
    summary:
      'Mahsulot taklifi: nom, tavsif, rasm, og‘irlik va o‘lcham, bazaviy narx (sertifikat — /wholesaler/documents)',
  })
  @ApiCreatedResponse({
    description:
      'Taklif qilingan mahsulot — admin tasdig‘igacha PENDING_REVIEW (sotuvga chiqmaydi)',
    schema: { example: WHOLESALER_PRODUCT_EXAMPLE },
  })
  @ApiForbiddenResponse({
    description:
      'Komissiya shartnomasi yo‘q yoki optovik rad etilgan/to‘xtatilgan',
  })
  create(@Body() dto: CreateProductDto, @CurrentUser() user: JwtUser) {
    return sendRpc(
      this.catalog,
      { cmd: RPC.PRODUCT_CREATE },
      { ownerUserId: user.sub, dto },
    );
  }

  @Get()
  @ApiOperation({
    summary: 'O‘z mahsulotlarim (holat va admin izohi bilan)',
    description:
      'BE-25 (FE-23 §4): `status` — kabinet yorlig‘i (`ACTIVE` — sotuvda va qoldig‘i tugagan; `BLOCKED` — admin ' +
      'to‘xtatgan, arxivdan tashqari; boshqalari to‘xtatilmagan), berilmasa — hammasi, arxiv ham (avvalgidek); `q` — nomi, ' +
      'shtrix-kod (aniq) yoki SKU; `categoryId` — aynan shu kategoriya.',
  })
  @ApiOkResponse({
    description:
      'Yangisi tepada; rad etilganda sababi `moderationNote` da, to‘xtatilganda — `blockReason`. BE-25: `counts` — ' +
      'yorliqlar soni `q` va `categoryId` bo‘yicha (yorliqsiz), har kalit doim bor, `ALL` — arxivsiz. Qatorda ' +
      '`submittedAt`, `statusChangedAt`, `createdByRole` (kim kiritgani — faqat rol), `listPrice` (admin ro‘yxatidagi ' +
      'bilan bir xil) va `maxSalePrice` (sotuvchi qo‘ya oladigan eng yuqori narx; joriy tasdiq bo‘lmasa — null); narxni ' +
      'hisoblab bo‘lmasa — null, ro‘yxat baribir qaytadi',
    schema: { example: WHOLESALER_PRODUCTS_PAGE_EXAMPLE },
  })
  @ApiBadRequestResponse({
    description:
      '`status` yorliqlardan biri emas, `q` 255 belgidan uzun, `categoryId` musbat son emas — `details` bilan',
  })
  list(
    @Query() query: WholesalerProductsQueryDto,
    @CurrentUser() user: JwtUser,
  ) {
    return sendRpc(
      this.catalog,
      { cmd: RPC.PRODUCT_LIST },
      { ownerUserId: user.sub, query },
    );
  }

  // `:id` dan oldin — aks holda «pricing-preview» mahsulot ID si deb o‘qiladi
  @Get('pricing-preview')
  @ApiOperation({
    summary: 'Taklif formasida narx hisobi — mahsulot yaratilmasdan (FE-23 §5)',
    description:
      'Bazaviy narx, og‘irlik va kategoriya (narx siyosati qatlami) bo‘yicha o‘sha kalkulyator: tavsiya narx, chegaralar, taqsimot va yetkazish rejimi (`calculation.deliveryMode`). Javob `/{id}/pricing` shaklida, `productId: null`.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        ...WHOLESALER_PRICING_EXAMPLE,
        productId: null,
        affiliateFee: null,
        approvedPrice: null,
        priceStatus: null,
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'basePrice yoki weightGrams musbat butun emas, kategoriya topilmadi',
  })
  pricingPreview(
    @Query() query: WholesalerPricingPreviewQueryDto,
    @CurrentUser() user: JwtUser,
  ) {
    return sendRpc(
      this.catalog,
      { cmd: RPC.PRICING_PREVIEW },
      { ownerUserId: user.sub, query },
    );
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Mahsulot kartasi',
    description:
      'BE-25 (FE-23 §4, §7): ro‘yxat qatori bilan bir xil — `listPrice`, `maxSalePrice` («Sotuvchi … so‘mgacha ' +
      'oshirishi mumkin»), holat vaqtlari va `createdByRole`',
  })
  @ApiOkResponse({ schema: { example: WHOLESALER_PRODUCT_EXAMPLE } })
  @ApiForbiddenResponse({ description: 'Boshqa optovikning mahsuloti' })
  @ApiNotFoundResponse({ description: 'Mahsulot topilmadi' })
  get(@Param('id', ParseLeadIdPipe) id: string, @CurrentUser() user: JwtUser) {
    return sendRpc(
      this.catalog,
      { cmd: RPC.PRODUCT_GET },
      { ownerUserId: user.sub, productId: id },
    );
  }

  @Get(':id/pricing')
  @ApiOperation({
    summary:
      'Narx hisobi (NRX-2): tavsiya narx, zararsizlik, qat’iy pastki chegara, taqsimot, platforma natijasi',
  })
  @ApiOkResponse({
    description:
      '`calculation` — narx hisobi, `evaluation` — narx bahosi: so‘ralgan `price`, bo‘lmasa tasdiqlangan narx, u ham bo‘lmasa tavsiya narx bo‘yicha; ichki siyosat va Elchi tarifi berilmaydi',
    schema: { example: WHOLESALER_PRICING_EXAMPLE },
  })
  @ApiForbiddenResponse({ description: 'Boshqa optovikning mahsuloti' })
  @ApiNotFoundResponse({ description: 'Mahsulot topilmadi' })
  pricing(
    @Param('id', ParseLeadIdPipe) id: string,
    @Query() query: WholesalerPricingQueryDto,
    @CurrentUser() user: JwtUser,
  ) {
    return sendRpc(
      this.catalog,
      { cmd: RPC.PRICING },
      { ownerUserId: user.sub, productId: id, query },
    );
  }

  @Get(':id/sales')
  @ApiOperation({
    summary: 'Mahsulot kartasi «Sotuv» — davr statistikasi (FE-23 §7)',
    description:
      'Davr — Toshkent kunlari, ikkalasi ham kiradi; `from ≤ to`, ko‘pi bilan 366 kun. Buyurtmalar — davrda ' +
      'tasdiqlangan lid buyurtmalari (shu mahsulotning shu optovikka tegishli qatori bor; bir buyurtma bir marta), ' +
      'hozirgi holati bo‘yicha: `delivered` (yetkazilgan, pul o‘tkazilgan, hisob-kitob qilingan, qaytarish so‘ralgan; ' +
      'yetkazilgandan keyin mijoz qaytargani ham), `refused` (mijoz olmadi — posilka qaytayotgan yoki saralangan ham), ' +
      '`inProgress.warehouse` (tasdiqlangan, yig‘ilmoqda, qadoqlangan), `inProgress.transit` (Elchi’ga topshirilgan, ' +
      'yo‘lda), `cancelled` — yig‘indisi `orders`. `saleRate` = delivered ÷ (delivered + refused), maxraj 0 — null. ' +
      '`credited` — moliya hisobidan: davrda yetkazilib optovikka yozilgan bazaviy summa va dona (keyin qaytarilgani ' +
      'ayirilgan), `reversedOrders` — shulardan keyin qaytarilganlar (`L-…`, yangisi tepada); `unitPrice` — dona yo‘q ' +
      'bo‘lsa mahsulotning joriy bazaviy narxi. `lifetime` — pilot boshidan, panel `sold` bilan bir hisob. Upsell bilan ' +
      'aralash buyurtmada boshqa optovik tovari va puli kirmaydi. Arxivdagi va to‘xtatilgan o‘z mahsuloti ham o‘qiladi.',
  })
  @ApiOkResponse({
    type: WholesalerProductSalesDto,
    example: WHOLESALER_PRODUCT_SALES_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'ID noto‘g‘ri; `from`/`to` YYYY-MM-DD haqiqiy sana emas, `from > to` yoki 366 kundan uzun — `details[field]`',
  })
  @ApiForbiddenResponse({ description: 'Boshqa optovikning mahsuloti' })
  @ApiNotFoundResponse({
    description:
      'Mahsulot topilmadi (o‘chirilgan ham) yoki optovik yozuvi yo‘q',
  })
  async sales(
    @Param('id', ParseLeadIdPipe) id: string,
    @Query() query: WholesalerProductSalesQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerProductSalesDto> {
    const period = wholesalerSalesPeriod(query.from, query.to);
    // egalik — mahsulot kartasi bilan bir xil (yo‘q yoki o‘chirilgan — 404, boshqa optovikniki — 403); optovik —
    // mahsulot egasi, so‘rovdan olinmaydi
    const product = await sendRpc<{
      id: string;
      shopId: string;
      basePrice: number | null;
    }>(
      this.catalog,
      { cmd: RPC.PRODUCT_GET },
      { ownerUserId: user.sub, productId: id },
    );
    const input = {
      wholesalerId: String(product.shopId),
      productId: String(product.id),
      ...period,
    };
    // qisman javob yo‘q: checkout yoki moliya javob bermasa — xato (frontend «qayta urinish» ko‘rsatadi; 0 ni haqiqiy
    // son deb ko‘rsatmaydi)
    const [orders, credit] = await Promise.all([
      sendRpc<WholesalerProductOrdersResult>(
        this.checkout,
        { cmd: WHOLESALER_SALES_RPC.ORDERS },
        input,
      ),
      sendRpc<WholesalerProductCreditResult>(
        this.finance,
        { cmd: WHOLESALER_SALES_RPC.CREDITED },
        input,
      ),
    ]);
    return productSalesView(period, orders, credit, product.basePrice);
  }

  @Get(':id/returns')
  @ApiOperation({
    summary: 'Mahsulot kartasi «Qaytganlar» — hozirgi holat (FE-23 §7)',
    description:
      'Eng yangisi tepada, 50 tagacha. Ochiq holatlar — doim, holat bo‘yicha bitta qator (buyurtmalar yangisi tepada, ' +
      '50 tagacha; `quantity` — hamma shu buyurtmalardagi shu mahsulot donasi, `at` — holatga eng oldin kirgani): ' +
      '`AT_COURIER` — mijoz olmadi, posilka Elchi’da (buyurtma `REFUSED`), `SORTING` — omborning «qaytganlar» navbatida, ' +
      'saralanmoqda (`RETURNING`); qoldiq sahifasi `GET /wholesaler/stock/in-progress` `returning` bilan bitta qoida va ' +
      'bir son. Yopilgan voqealar — oxirgi 30 Toshkent kuni (bugun bilan), buyurtma bo‘yicha: `RESTOCKED` — saralandi, ' +
      'yaroqli qismi omborga qaytdi (`quantity` — yaroqli dona, faqat yaroqli qismi bor bo‘lsa), `REFUNDED` — mijoz ' +
      'qaytardi, moliyada teskari yozildi (`amount` — teskari yozilgan bazaviy summa; qisman qaytarish moliyada hozircha ' +
      'yozilmaydi — bunday buyurtma chiqmaydi). `amount` faqat `REFUNDED` da, boshqasida null. `defective` — panel ' +
      '`stock[].defective` bilan bir hisob. Upsell bilan aralash buyurtmada boshqa optovik tovari, puli va izohi ' +
      'kirmaydi. Qisman javob yo‘q: checkout, ombor yoki moliya javob bermasa — xato (5xx). Arxivdagi va to‘xtatilgan ' +
      'o‘z mahsuloti ham o‘qiladi.',
  })
  @ApiOkResponse({
    type: WholesalerProductReturnsDto,
    example: WHOLESALER_PRODUCT_RETURNS_EXAMPLE,
  })
  @ApiBadRequestResponse({ description: 'ID noto‘g‘ri' })
  @ApiForbiddenResponse({ description: 'Boshqa optovikning mahsuloti' })
  @ApiNotFoundResponse({
    description:
      'Mahsulot topilmadi (o‘chirilgan ham) yoki optovik yozuvi yo‘q',
  })
  async returns(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerProductReturnsDto> {
    // egalik — mahsulot kartasi bilan bir xil (yo‘q yoki o‘chirilgan — 404, boshqa optovikniki — 403); optovik —
    // mahsulot egasi, so‘rovdan olinmaydi
    const product = await sendRpc<{ id: string; shopId: string }>(
      this.catalog,
      { cmd: RPC.PRODUCT_GET },
      { ownerUserId: user.sub, productId: id },
    );
    const input = {
      wholesalerId: String(product.shopId),
      productId: String(product.id),
      since: wholesalerReturnsSince(),
    };
    // qisman javob yo‘q: manbalardan biri javob bermasa — xato (frontend blokni ko‘rsatmaydi; «0 qaytmoqda» yolg‘on son
    // bo‘lib chiqmaydi)
    const [orders, reversals, variants] = await Promise.all([
      sendRpc<WholesalerProductReturnOrdersResult>(
        this.checkout,
        { cmd: WHOLESALER_RETURNS_RPC.ORDERS },
        input,
      ),
      sendRpc<WholesalerProductReversal[]>(
        this.finance,
        { cmd: WHOLESALER_RETURNS_RPC.REVERSALS },
        input,
      ),
      // panel variantlari (brak panel bilan bir hisob)
      sendRpc<WholesalerReturnInspectionsInput['variants']>(
        this.catalog,
        { cmd: RPC.VARIANTS },
        { wholesalerId: input.wholesalerId },
      ),
    ]);
    const own = (variants ?? []).filter(
      (v) => String(v.productId) === input.productId,
    );
    // saralash natijasi faqat checkout bergan juftlar bilan: buyurtmadagi shu optovik mahsulot qatorlari
    const lines = (orders?.graded ?? []).flatMap((order) =>
      (order.variantIds ?? []).map((variantId) => ({
        orderRef: String(order.orderId),
        variantId: String(variantId),
      })),
    );
    const inspections =
      own.length || lines.length
        ? await sendRpc<WholesalerReturnInspectionsResult>(
            this.inventory,
            { cmd: WHOLESALER_RETURNS_RPC.INSPECTIONS },
            { ...input, variants: own, lines },
          )
        : { restocked: [], defective: 0 };
    return productReturnsView(orders, inspections, reversals);
  }
}
