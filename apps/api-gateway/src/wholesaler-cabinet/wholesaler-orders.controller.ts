import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WHOLESALER_ORDERS_RPC as RPC,
  WholesalerCabinetReturnActDto,
  WholesalerOrderInspection,
  WholesalerOrdersPageDto,
  wholesalerOrdersPeriod,
  WholesalerOrdersQueryDto,
  WholesalerReturnOrdersPage,
  WholesalerReturnsPageDto,
  WholesalerReturnsQueryDto,
  WholesalerReturnStage,
  wholesalerReturnsView,
} from '@app/common';
import { ownWholesaler } from './own-wholesaler';
import {
  WHOLESALER_ORDERS_PAGE_EXAMPLE,
  WHOLESALER_RETURNS_PAGE_EXAMPLE,
} from './wholesaler.examples';

/**
 * BE-61 (TZ 6.9 OPT-3): optovik kabineti — «Buyurtmalar» (o‘z tovari tushgan har buyurtmaning taqdiri) va «Qaytganlar»
 * (mijoz olmagan, mijoz qaytargan, saralash natijasi, OT-aktlar). Faqat WHOLESALER; optovik — JWT foydalanuvchisining
 * optovigi (so‘rovdan olinmaydi): boshqa optovik buyurtmasi ko‘rinmaydi (TC3). Mijoz ismi, telefoni, manzili va tumani
 * javobda yo‘q (TC2) — faqat viloyat [taklif].
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler')
export class WholesalerOrdersController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
  ) {}

  @Get('orders')
  @ApiOperation({
    summary:
      'Buyurtmalar — o‘z tovari tushgan lid buyurtmalarining taqdiri (OPT-3)',
    description:
      'Qator — buyurtmadagi optovikning bitta mahsuloti (o‘z qatorlari yig‘indisi): upsell bilan aralash buyurtmada ' +
      'boshqa optovik tovari va puli kirmaydi. Yorliq (`status`) — hozirgi holat: `WAREHOUSE` (tasdiqlangan, ' +
      'yig‘ilmoqda, qadoqlangan), `TRANSIT` (Elchi’ga topshirilgan, yo‘lda), `DELIVERED` (yetkazilgan, pul o‘tkazilgan, ' +
      'hisob-kitob qilingan, qaytarish so‘ralgan), `REFUSED` (mijoz olmadi — Elchi’da, qaytmoqda yoki saralangan), ' +
      '`RETURNED` (yetkazilgandan keyin mijoz qaytardi), `CANCELLED`. Davr — buyurtma sanasi (Toshkent kunlari, ikkalasi ' +
      'ham kiradi, ixtiyoriy). `counts`, `units` — yorliqsiz (davr va mahsulot bo‘yicha), har kalit doim. Filtrsiz ' +
      '`units.DELIVERED` = panel `stockTotals.sold`, mahsulot bo‘yicha — `stock[].sold` (TC4). `amount` — optovikka ' +
      'summa: bazaviy narx × dona, butun so‘m. Mijoz ismi, telefoni, manzili, tumani yo‘q — faqat viloyat [taklif]. ' +
      'Yangisi tepada.',
  })
  @ApiOkResponse({
    type: WholesalerOrdersPageDto,
    example: WHOLESALER_ORDERS_PAGE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` YYYY-MM-DD haqiqiy sana emas yoki `from > to`; `status`, `productId`, `page`, `limit` noto‘g‘ri — `details[field]`',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q (ro‘yxat yakunlanmagan) yoki boshqa rol',
  })
  async orders(
    @Query() query: WholesalerOrdersQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerOrdersPageDto> {
    const period = wholesalerOrdersPeriod(query.from, query.to);
    const wholesaler = await ownWholesaler(this.catalog, user);
    return sendRpc<WholesalerOrdersPageDto>(
      this.checkout,
      { cmd: RPC.ORDERS },
      {
        wholesalerId: String(wholesaler.id),
        status: query.status ?? null,
        productId: query.productId ?? null,
        ...period,
        page: query.page ?? null,
        limit: query.limit ?? null,
      },
    );
  }

  @Get('returns')
  @ApiOperation({
    summary:
      'Qaytganlar — mijoz olmagan posilkalar, mijoz qaytargani, saralash natijasi, OT-aktlar (OPT-3)',
    description:
      'Qator — qaytish yo‘lidagi buyurtmadagi optovikning bitta mahsuloti. `kind`: `REFUSED` — mijoz olmadi, ' +
      '`CUSTOMER_RETURN` — yetkazilgandan keyin mijoz qaytardi (qaytarish tasdiqlangan). `stage`: `AT_COURIER` — ' +
      'posilka Elchi’da, `SORTING` — omborda saralanmoqda, `SORTED` — saralandi (`sorting`: yaroqli — omborga qaytdi, ' +
      'brak, brak akti BA-…, optovikka topshirilgani va OT-akt). Davr — qaytish yo‘liga kirgan kun (ixtiyoriy). ' +
      '`amount` — mijoz qaytarganda teskari yoziladigan bazaviy summa, mijoz olmaganda null. `acts` — optovikning ' +
      'OT-aktlari (BE-57: brak va qaytarib olish; imzo kutayotgan va topshirilgan, yangisi tepada, 50 tagacha; ' +
      'filtrlarga bog‘liq emas), PDF — `GET /wholesaler/stock/acts/{id}.pdf`. Upsell bilan aralash buyurtmada boshqa ' +
      'optovik tovari kirmaydi; omborchi izohi chiqmaydi. Mijoz ma’lumoti yo‘q — faqat viloyat. Qisman javob yo‘q: ' +
      'checkout yoki ombor javob bermasa — xato (5xx).',
  })
  @ApiOkResponse({
    type: WholesalerReturnsPageDto,
    example: WHOLESALER_RETURNS_PAGE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` noto‘g‘ri yoki `from > to`; `kind`, `productId`, `page`, `limit` noto‘g‘ri — `details[field]`',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q (ro‘yxat yakunlanmagan) yoki boshqa rol',
  })
  async returns(
    @Query() query: WholesalerReturnsQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerReturnsPageDto> {
    const period = wholesalerOrdersPeriod(query.from, query.to);
    const wholesaler = await ownWholesaler(this.catalog, user);
    const wholesalerId = String(wholesaler.id);
    // qisman javob yo‘q: «saralanmoqda» ni saralash natijasisiz yoki aktlarsiz ko‘rsatmaymiz
    const [page, acts] = await Promise.all([
      sendRpc<WholesalerReturnOrdersPage>(
        this.checkout,
        { cmd: RPC.RETURNS },
        {
          wholesalerId,
          kind: query.kind ?? null,
          productId: query.productId ?? null,
          ...period,
          page: query.page ?? null,
          limit: query.limit ?? null,
        },
      ),
      sendRpc<WholesalerCabinetReturnActDto[]>(
        this.inventory,
        { cmd: RPC.RETURN_ACTS },
        { wholesalerId },
      ),
    ]);
    // saralash natijasi faqat checkout bergan juftlar bilan: buyurtmadagi shu optovik mahsulot qatorlari
    const lines = (page?.items ?? [])
      .filter((row) => row.stage === WholesalerReturnStage.SORTED)
      .flatMap((row) =>
        (row.variantIds ?? []).map((variantId) => ({
          orderRef: String(row.orderId),
          variantId: String(variantId),
        })),
      );
    const inspections = lines.length
      ? await sendRpc<WholesalerOrderInspection[]>(
          this.inventory,
          { cmd: RPC.INSPECTIONS },
          { wholesalerId, lines },
        )
      : [];
    return wholesalerReturnsView(page, inspections, acts);
  }
}
