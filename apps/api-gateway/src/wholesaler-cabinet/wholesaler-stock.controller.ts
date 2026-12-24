import {
  Body,
  Controller,
  Get,
  Inject,
  Ip,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { firstValueFrom, timeout } from 'rxjs';
import {
  CatalogAttentionVariantsResult,
  CurrentUser,
  INBOUND_RPC,
  JwtUser,
  LOT_RETURN_REQUEST_RPC,
  movementsView,
  parseStockActFile,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  shippedOrderIds,
  STALE_LOT_DAYS,
  STALE_LOTS_RPC,
  stockReturningByProduct,
  WAREHOUSE_RPC,
  WarehouseReturnView,
  WHOLESALER_ATTENTION_RPC,
  WHOLESALER_MOVEMENTS_MAX_DAYS,
  WHOLESALER_STOCK_RPC,
  WholesalerHandoversResult,
  WholesalerLotReturnRequestDto,
  WholesalerLotReturnRequestResultDto,
  WholesalerMovementsResult,
  wholesalerSalesPeriod,
  WholesalerReturningVariant,
  WholesalerStaleLotsDto,
  WholesalerStaleLotsQueryDto,
  WholesalerStockDefectDto,
  WholesalerStockDefectsDto,
  WholesalerStockInProgressDto,
  WholesalerStockLotsDto,
  WholesalerStockLotsQueryDto,
  WholesalerStockMovementsDto,
  WholesalerStockMovementsQueryDto,
  WholesalerStockReservedOrdersDto,
  WholesalerStockReturnActDto,
  WHOLESALER_RETURN_RPC,
} from '@app/common';
import { NAMES_TIMEOUT_MS } from '../admin/inbound-names';

/**
 * Jurnaldagi topshirish aktlari — ko‘rinish ma’lumoti, shuning uchun umumiy 10 s RPC kutishidan ancha qisqa: checkout
 * javob bermasa (navbat turib qolsa) jurnal frontendning 10 s chegarasigacha yetib boradi. So‘rovning o‘zi 0,1–0,2 s.
 */
export const HANDOVERS_TIMEOUT_MS = 3_000;
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import { ownWholesaler } from './own-wholesaler';
import {
  WHOLESALER_LOT_RETURN_REQUEST_EXAMPLE,
  WHOLESALER_STALE_LOTS_EXAMPLE,
  WHOLESALER_STOCK_DEFECTS_EXAMPLE,
  WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE,
  WHOLESALER_STOCK_LOTS_EXAMPLE,
  WHOLESALER_STOCK_MOVEMENTS_EXAMPLE,
} from './wholesaler.examples';

/**
 * BE-25 (FE-23 §8, §9): optovik kabineti — qoldiq sahifasi: partiyalar, hali qaytarilmagan brak, jarayondagi tovar,
 * harakatlar jurnali, akt PDF (brak akti BA-, topshirish aktidan ko‘chirma T-) va partiyani qaytarib olish so‘rovi.
 * Optovik JWT dan; har qanday holatdagi optovik o‘qiy oladi (panel kabi), so‘rovni faqat faol optovik yuboradi. Javobda
 * faqat o‘z postavkalari va variantlari.
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/stock')
export class WholesalerStockController {
  private readonly logger = new Logger(WholesalerStockController.name);

  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('lots')
  @ApiOperation({
    summary: 'Partiyalar — qabul qilingan postavka qatorlari (FE-23 §8)',
    description:
      'Yangisi tepada, 500 tagacha. `id` — postavka qatori ID si, `number` — postavka raqami (PS-…). `onHand`: muddatli — ombor partiyasi (`stockLotId` = admin `GET /admin/inventory/lots` dagi `id`), yacheykalarga bo‘lingan bo‘lsa ham bitta qator va jami dona; muddatsiz — SKU qoldig‘i eng yangi qatorlarga taqsimlanadi (eski partiya avval chiqadi). `status`: `ON_SALE`, `WITHDRAWN` (muddatiga < 60 kun — sotuvdan chiqarilgan), `EMPTY`; `COUNTING` chiqmaydi. `expiryWarning` — sotuvdan chiqishiga ≤ 14 kun [taklif]. `returnRequest` — ochiq qaytarib olish so‘rovi (`RR-…`, `REQUESTED`/`SCHEDULED`) yoki null. Boshqa optovik mahsuloti — bo‘sh ro‘yxat.',
  })
  @ApiOkResponse({
    type: WholesalerStockLotsDto,
    example: WHOLESALER_STOCK_LOTS_EXAMPLE,
  })
  @ApiBadRequestResponse({ description: '`productId` musbat son emas' })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  async lots(
    @Query() query: WholesalerStockLotsQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerStockLotsDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    return sendRpc<WholesalerStockLotsDto>(
      this.inventory,
      { cmd: WHOLESALER_STOCK_RPC.LOTS },
      { wholesalerId: wholesaler.id, productId: query.productId ?? null },
    );
  }

  @Get('stale-lots')
  @ApiOperation({
    summary: `${STALE_LOT_DAYS} kundan beri sotilmagan tovar (OMB-8)`,
    description:
      `Faqat o‘z partiyalari (\`GET /wholesaler/stock/lots\` dagi qatorlar), sotuvda (\`ON_SALE\`) va qoldig‘i bor, sotuvsiz kunlar ≥ ${STALE_LOT_DAYS}: bugun − max(qabul kuni, SKU ning oxirgi sotuvi — Elchi’ga topshirish), Toshkent kuni [taklif]. Eng uzoq sotilmagani tepada, 500 tagacha. ` +
      '«Qaytarib olish» — `POST /wholesaler/stock/lots/{id}/return-request` (`id` — shu ro‘yxatdagi `id`, `quantity` 1…`onHand`). `returnRequest` — ochiq so‘rov (bunday partiya haftalik xabarga kirmaydi). `notifiedAt` — partiya kirgan oxirgi haftalik xabar (dushanba 09:00, kabinet xabari `lot_stale_weekly`). Boshqa optovik mahsuloti — bo‘sh ro‘yxat.',
  })
  @ApiOkResponse({
    type: WholesalerStaleLotsDto,
    example: WHOLESALER_STALE_LOTS_EXAMPLE,
  })
  @ApiBadRequestResponse({ description: '`productId` musbat son emas' })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  async staleLots(
    @Query() query: WholesalerStaleLotsQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerStaleLotsDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    return sendRpc<WholesalerStaleLotsDto>(
      this.inventory,
      { cmd: STALE_LOTS_RPC.WHOLESALER },
      { wholesalerId: wholesaler.id, productId: query.productId ?? null },
    );
  }

  @Post('lots/:id/return-request')
  @ApiOperation({
    summary: 'Partiyani qaytarib olish so‘rovi (FE-23 §9)',
    description:
      'Faqat faol optovik (aks holda 403). `id` — `GET /wholesaler/stock/lots` dagi partiya (postavka qatori). Tekshiruv tartibi: o‘z `RECEIVED`/`DISCREPANCY` postavka qatori emas (boshqa optovikniki ham) — 404 «Partiya topilmadi»; qoldig‘i 0 — 409 «Partiyada qoldiq yo‘q»; ochiq so‘rov (`REQUESTED`/`SCHEDULED`) bor — 409; `quantity` 1…`onHand` emas — 400 `details[quantity]`; izoh > 500 — 400 `details[comment]`. Shakl xatosi (butun son emas, < 1, ortiqcha maydon) — global validatsiya, partiyadan oldin 400. ' +
      'Har qanday qoldiqli partiya (sotuvda ham) so‘raladi [taklif]; qoldiq o‘zgarmaydi — olib ketish kuni va aktni ombor kelishadi (OMB-6, M2) [taklif]. Admin va omborchi `GET /admin/inventory/lot-return-requests` da ko‘radi, admin va superadminga xabar boradi. Partiyalar ro‘yxatida `returnRequest`.',
  })
  @ApiCreatedResponse({
    type: WholesalerLotReturnRequestResultDto,
    example: WHOLESALER_LOT_RETURN_REQUEST_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      '`quantity` butun son emas yoki 1…`onHand` dan tashqarida, izoh > 500 (`details[quantity|comment]`)',
  })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q yoki faol emas' })
  @ApiNotFoundResponse({
    description:
      'Partiya topilmadi (yo‘q, qabul qilinmagan yoki boshqa optovikniki)',
  })
  @ApiConflictResponse({
    description: 'Partiyada qoldiq yo‘q yoki ochiq so‘rov allaqachon bor',
  })
  async returnRequest(
    @Param('id') id: string,
    @Body() dto: WholesalerLotReturnRequestDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerLotReturnRequestResultDto> {
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    const result = await sendRpc<WholesalerLotReturnRequestResultDto>(
      this.inventory,
      { cmd: LOT_RETURN_REQUEST_RPC.CREATE },
      {
        wholesalerId: wholesaler.id,
        lotId: id,
        quantity: dto.quantity,
        comment: dto.comment ?? null,
        actorId: user.sub,
      },
    );
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: user.sub,
        action: 'inventory.lot.return-request',
        entityType: 'LotReturnRequest',
        entityId: result.id,
        meta: {
          wholesalerId: wholesaler.id,
          lotId: result.lotId,
          quantity: result.quantity,
          ip: ip ?? null,
        },
      },
    ).catch(() => undefined);
    return result;
  }

  @Get('defects')
  @ApiOperation({
    summary:
      'Hali qaytarilmagan brak — qabulda va qaytgan posilkada (FE-23 §9)',
    description:
      'Yangisi tepada, 200 tagacha; jami panel `stockTotals.defective` bilan bir xil. Son — optovikka OT-akt bilan topshirilgani ayirilgan, 0 lisi chiqmaydi (BE-57). `RETURN` qatorida brak akti (`act`, BA-…). `returnAct` — imzo kutayotgan, brak qatori bor eng eski OT-akt (`quantity` — undagi brak donasi; PDF `/wholesaler/stock/acts/OT-….pdf`), yo‘q — null.',
  })
  @ApiOkResponse({
    type: WholesalerStockDefectsDto,
    example: WHOLESALER_STOCK_DEFECTS_EXAMPLE,
  })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  async defects(
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerStockDefectsDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const { variants } = await this.variants(wholesaler.id);
    const { items, returnAct } = await sendRpc<{
      items: WholesalerStockDefectDto[];
      returnAct?: WholesalerStockReturnActDto | null;
    }>(
      this.inventory,
      { cmd: WHOLESALER_STOCK_RPC.DEFECTS },
      { wholesalerId: wholesaler.id, variants },
    );
    return { items, returnAct: returnAct ?? null };
  }

  @Get('in-progress')
  @ApiOperation({
    summary:
      'Jarayonda — qaytayotgan posilkalar, sanalayotgan postavkalar, bandni ushlagan buyurtmalar (FE-23 §9)',
    description:
      '`returning` — mijoz olmagan lid posilkalaridagi o‘z tovari, mahsulot bo‘yicha (o‘chirilgan mahsulot ham; ikkalasi 0 — chiqmaydi): `sorting` — buyurtma `RETURNING` (omborning «qaytganlar» navbatida, saralanmagan), `atCourier` — `REFUSED` (mijoz rad etgan, posilka Elchi’da). Dona — buyurtma qatoridan, faqat shu optovik qatorlari (upsell bilan aralash buyurtmada ham). ' +
      '`receiving` — doim `[]`: ombor sanash jarayonini saqlamaydi (qabul bitta tranzaksiya) [taklif]. ' +
      '`reservedOrders` — bandni ushlab turgan (HELD) buyurtmalar `L-…`, mahsulot bo‘yicha, yangisi tepada, 20 tagacha [taklif]. ' +
      'Qisman javob yo‘q: checkout yoki ombor javob bermasa — panel kabi xato (504 / 500).',
  })
  @ApiOkResponse({
    type: WholesalerStockInProgressDto,
    example: WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE,
  })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  async inProgress(
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerStockInProgressDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const { variants } = await this.variants(wholesaler.id);
    if (!variants.length)
      return { returning: [], receiving: [], reservedOrders: [] };
    // panel kabi: manbalardan biri javob bermasa — butun javob xato (yarim raqam «0 qaytmoqda» bo‘lib ko‘rinmasin;
    // frontend oxirgi muvaffaqiyatli javobni ko‘rsatib turadi)
    const [returning, reserved] = await Promise.all([
      sendRpc<WholesalerReturningVariant[]>(
        this.checkout,
        { cmd: WHOLESALER_STOCK_RPC.RETURNING },
        {
          wholesalerId: wholesaler.id,
          variantIds: variants.map((v) => String(v.variantId)),
        },
      ),
      sendRpc<{ items: WholesalerStockReservedOrdersDto[] }>(
        this.inventory,
        { cmd: WHOLESALER_STOCK_RPC.RESERVED_ORDERS },
        { wholesalerId: wholesaler.id, variants },
      ),
    ]);
    return {
      returning: stockReturningByProduct(variants, returning),
      receiving: [],
      reservedOrders: reserved.items,
    };
  }

  @Get('movements')
  @ApiOperation({
    summary:
      'Harakatlar jurnali — kirim, band, chiqim, qaytish, brak (FE-23 §9)',
    description:
      `Davr — Toshkent kunlari, ikkalasi ham kiradi: \`from\`, \`to\` majburiy haqiqiy sana, \`from ≤ to\`, ko‘pi bilan ${WHOLESALER_MOVEMENTS_MAX_DAYS} kun [taklif]; aks holda 400 \`details\`. ` +
      'Manba — ombor harakatlari (HQ, o‘chirilgan mahsulot ham) va qabuldagi brak (postavka qatoridan, harakat yozilmaydi). Yangisi tepada, 1000 tagacha (`truncated`). ' +
      '`RECEIVED` — postavka qabuli (manba va qabul akti PS-…, `act.id` — postavka ID si) yoki ombor tuzatishi; `RESERVED`, `RELEASED` — buyurtma L-…; `SHIPPED` — Elchi’ga topshirildi: buyurtma topshirish aktida bo‘lsa manba va hujjat `T-…`, aks holda buyurtma; `RETURNED` — qaytgan posilka L-…; `DEFECT` — qaytganni saralashda (brak akti BA-…) yoki qabulda (manba postavka); `WRITTEN_OFF` — ombor tuzatishi. ' +
      '`quantity` ishorali, `onHand`/`reserved` — harakatdan keyin. `lotNumber` — faqat kirim va qabuldagi brakda (boshqa harakatda partiya yozilmaydi). ' +
      '`handover.last` — optovik tovari bor oxirgi topshirish akti (davrdan qat’i nazar; son va posilka — faqat shu optovik qatorlari), `openNumber` — doim null. ' +
      '`type`, `productId` — ixtiyoriy filtr; boshqa optovik mahsuloti — bo‘sh ro‘yxat. Checkout javob bermasa — chiqim buyurtma bilan, `last` null [taklif].',
  })
  @ApiOkResponse({
    type: WholesalerStockMovementsDto,
    example: WHOLESALER_STOCK_MOVEMENTS_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'Davr noto‘g‘ri (`details[from|to]`), `type` yoki `productId` noto‘g‘ri',
  })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  async movements(
    @Query() query: WholesalerStockMovementsQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerStockMovementsDto> {
    const period = wholesalerSalesPeriod(
      query.from,
      query.to,
      WHOLESALER_MOVEMENTS_MAX_DAYS,
    );
    const wholesaler = await ownWholesaler(this.catalog, user);
    const { variants } = await this.variants(wholesaler.id);
    if (!variants.length)
      return movementsView({ items: [], truncated: false }, null);
    const result = await sendRpc<WholesalerMovementsResult>(
      this.inventory,
      { cmd: WHOLESALER_STOCK_RPC.MOVEMENTS },
      {
        wholesalerId: wholesaler.id,
        variants,
        ...period,
        type: query.type ?? null,
        productId: query.productId ?? null,
      },
    );
    return movementsView(
      result,
      await this.handovers(
        wholesaler.id,
        variants,
        shippedOrderIds(result.items),
      ),
    );
  }

  @Get('acts/:file')
  @ApiOperation({
    summary:
      'Akt PDF — brak akti `BA-001284.pdf`, topshirish aktidan ko‘chirma `T-0042.pdf`, optovikka topshirish akti `OT-000001.pdf` (FE-23 §9, BE-57)',
    description:
      'BA- (brak akti, buyurtma bo‘yicha) — faqat shu optovik qatorlari. T- (Elchi’ga topshirish akti) — optovik ko‘chirmasi: faqat shu optovik tovari bor posilkalar va qatorlar (buyurtma L-…, Elchi posilkasi, mahsulot, soni), QR va boshqa optovik tovari yo‘q. ' +
      'OT- (brak va qaytarib olingan partiyani optovikka topshirish akti, OMB-6) — faqat o‘z akti: imzo kutayotgan (vakil chizig‘i bo‘sh) va topshirilgan (TC8); boshqa optovikniki, bekor qilingan yoki yo‘q — 404 (TC5).',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'PDF fayl: `brak-akti_BA-001284.pdf`, `topshirish-akti_T-0042.pdf` yoki `optovikka-topshirish-akti_OT-000001.pdf`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiNotFoundResponse({
    description:
      'Akt yo‘q, unda optovik qatori yo‘q (boshqa optovikniki) yoki bu turda mavjud emas',
  })
  async act(
    @Param('file') file: string,
    @CurrentUser() user: JwtUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const act = parseStockActFile(file);
    if (!act) throw new NotFoundException('Akt topilmadi');
    if (act.kind === 'RETURN_TO_SUPPLIER')
      return labelPdf(
        res,
        await sendRpc<LabelDocument>(
          this.inventory,
          { cmd: WHOLESALER_RETURN_RPC.ACT_PDF },
          { id: act.actId, wholesalerId: wholesaler.id },
        ),
      );
    if (act.kind === 'HANDOVER')
      return labelPdf(
        res,
        await sendRpc<LabelDocument>(
          this.checkout,
          { cmd: WHOLESALER_STOCK_RPC.HANDOVER_ACT_PDF },
          { wholesalerId: wholesaler.id, actId: act.actId },
        ),
      );
    const { variants } = await this.variants(wholesaler.id);
    if (!variants.length) throw new NotFoundException('Akt topilmadi');
    const order = await this.returnInfo(act.orderRef);
    const document = await sendRpc<LabelDocument>(
      this.inventory,
      { cmd: INBOUND_RPC.DEFECT_ACT_PDF },
      {
        orderRef: act.orderRef,
        shipmentId: order?.shipmentId ?? null,
        variantIds: variants.map((v) => String(v.variantId)),
      },
    );
    return labelPdf(res, document);
  }

  /** O‘z variantlari — o‘chirilgan mahsulotlarniki ham (brak tarixi). */
  private variants(
    wholesalerId: string,
  ): Promise<CatalogAttentionVariantsResult> {
    return sendRpc<CatalogAttentionVariantsResult>(
      this.catalog,
      { cmd: WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS },
      { wholesalerId },
    );
  }

  /**
   * Jurnal sahifasining topshirish aktlari — bitta so‘rov: oxirgi akt (o‘z mahsulotlari, o‘chirilganlari ham) va
   * chiqimlar buyurtmasi → akt. Ko‘rinish ma’lumoti: checkout xato bersa yoki `HANDOVERS_TIMEOUT_MS` ichida javob
   * bermasa — null (chiqim buyurtma bilan qoladi, yolg‘on son chiqmaydi) [taklif].
   */
  private async handovers(
    wholesalerId: string,
    variants: CatalogAttentionVariantsResult['variants'],
    orderIds: string[],
  ): Promise<WholesalerHandoversResult | null> {
    try {
      return await firstValueFrom(
        this.checkout
          .send<WholesalerHandoversResult>(
            { cmd: WHOLESALER_STOCK_RPC.HANDOVERS },
            {
              wholesalerId,
              productIds: [
                ...new Set(variants.map((v) => String(v.productId))),
              ],
              orderIds,
            },
          )
          .pipe(timeout(HANDOVERS_TIMEOUT_MS)),
      );
    } catch (error) {
      this.logger.warn(
        `Harakatlar: topshirish aktlari olinmadi — ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /** Aktdagi Elchi posilkasi — ko‘rinish ma’lumoti: checkout javob bermasa akt «—» bilan chiqadi. */
  private async returnInfo(
    orderId: string,
  ): Promise<WarehouseReturnView | null> {
    try {
      return await firstValueFrom(
        this.checkout
          .send<WarehouseReturnView>(
            { cmd: WAREHOUSE_RPC.RETURN_INFO },
            { orderId },
          )
          .pipe(timeout(NAMES_TIMEOUT_MS)),
      );
    } catch (error) {
      this.logger.warn(
        `Brak akti: posilka olinmadi — ${(error as Error)?.message}`,
      );
      return null;
    }
  }
}
