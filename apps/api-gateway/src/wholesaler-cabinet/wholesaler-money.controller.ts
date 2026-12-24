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
  CATALOG_DISPLAY_LOOKUP,
  CatalogDisplayLookupResult,
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WHOLESALER_MONEY_RPC,
  WholesalerMoneyMovementPageDto,
  WholesalerMoneyMovementsQueryDto,
  WholesalerMoneyMovementsResult,
} from '@app/common';
import { ownWholesaler } from './own-wholesaler';

/**
 * BE-133 (FE-24 «Pul harakatlari», OPT-3): optovik hisobidagi pul harakatlari — faqat o‘z yozuvlari. Optovik
 * so‘rovdan olinmaydi: foydalanuvchining optovigi (`catalog.shop.owner_user_id`, `ownWholesaler`); yozuvi yo‘q — 403.
 * Pul — moliya hisobidan (panel `money` bilan bir hisob), mahsulot nomi — katalogdan (topilmasa `#ID`).
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/money')
export class WholesalerMoneyController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  @Get('movements')
  @ApiOperation({
    summary: 'Pul harakatlari: sotuv, qaytarish, akt bo‘yicha to‘lov (OPT-3)',
    description:
      'Kun × mahsulot × holat bo‘yicha jamlangan qatorlar, yangisi tepada; har qator buyurtmalarga bog‘langan (yozuv = bitta buyurtma). ' +
      'Holat: `HELD` — Elchi puli kelmagan, `PAYABLE` — to‘lanadigan, `PAID` — akt bo‘yicha to‘langan (yoki o‘tkazmasiz yopilgan akt: qarz, saqlash haqi yoki erta to‘lov hammasini yopgan), ' +
      '`REVERSED` — teskari yozuv (mijoz qaytargan; manfiy, asl sotuv o‘z holatida qoladi; `reversal.inSettlement` — asl summa aktga kirgan, keyingi aktda ushlanadi). ' +
      'Kun — Toshkent: sotuv yetkazilgan kuni, teskari yozuv qaytarilgan kuni. `entries`, `amount` — filtrdagi hamma qatorlar bo‘yicha; `counts` — tablar soni (holatdan boshqa filtrlar bilan). ' +
      'Faqat tovar puli: saqlash haqi — `GET /wholesaler/services`, erta to‘lov — `GET /wholesaler/early-payments`; aktda haqiqatda ' +
      'o‘tkaziladigan summa — `GET /wholesaler/settlements` dagi `payoutAmount`.',
  })
  @ApiOkResponse({ type: WholesalerMoneyMovementPageDto })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` sana emas yoki `from > to`, `state`, `productId`, `page`, `limit` noto‘g‘ri — `details[field]`',
  })
  @ApiForbiddenResponse({
    description: 'Optovik emas yoki optovik yozuvi yo‘q',
  })
  async movements(
    @CurrentUser() user: JwtUser,
    @Query() query: WholesalerMoneyMovementsQueryDto,
  ): Promise<WholesalerMoneyMovementPageDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const page = await sendRpc<WholesalerMoneyMovementsResult>(
      this.finance,
      { cmd: WHOLESALER_MONEY_RPC.MOVEMENTS },
      {
        wholesalerId: String(wholesaler.id),
        state: query.state,
        search: query.search,
        from: query.from,
        to: query.to,
        productId: query.productId,
        page: query.page,
        limit: query.limit,
      },
    );
    const names = await this.productNames(
      page.items.map((row) => row.productId),
    );
    return {
      ...page,
      items: page.items.map((row) => ({
        ...row,
        productName: names.get(row.productId) ?? `#${row.productId}`,
      })),
    };
  }

  /** Mahsulot nomlari — yordamchi ma’lumot: katalog javob bermasa ro‘yxat baribir ochiladi (`#ID`). */
  private async productNames(ids: string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return names;
    try {
      const found = await sendRpc<CatalogDisplayLookupResult>(
        this.catalog,
        { cmd: CATALOG_DISPLAY_LOOKUP },
        { productIds: unique },
      );
      for (const p of found?.products ?? [])
        if (p.name) names.set(String(p.id), p.name);
    } catch {
      // nom bo‘lmasa — `#ID`
    }
    return names;
  }
}
