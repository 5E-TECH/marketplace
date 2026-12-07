import {
  Controller,
  Get,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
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
  parseStockActFile,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  stockReturningByProduct,
  WAREHOUSE_RPC,
  WarehouseReturnView,
  WHOLESALER_ATTENTION_RPC,
  WHOLESALER_STOCK_RPC,
  WholesalerReturningVariant,
  WholesalerStockDefectDto,
  WholesalerStockDefectsDto,
  WholesalerStockInProgressDto,
  WholesalerStockLotsDto,
  WholesalerStockLotsQueryDto,
  WholesalerStockReservedOrdersDto,
} from '@app/common';
import { NAMES_TIMEOUT_MS } from '../admin/inbound-names';
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import { ownWholesaler } from './own-wholesaler';
import {
  WHOLESALER_STOCK_DEFECTS_EXAMPLE,
  WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE,
  WHOLESALER_STOCK_LOTS_EXAMPLE,
} from './wholesaler.examples';

/**
 * BE-25 (FE-23 §8, §9): optovik kabineti — qoldiq sahifasi: partiyalar, hali qaytarilmagan brak, jarayondagi tovar va
 * brak akti PDF.
 * Optovik JWT dan; har qanday holatdagi optovik o‘qiy oladi (panel kabi). Javobda faqat o‘z postavkalari va variantlari.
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
  ) {}

  @Get('lots')
  @ApiOperation({
    summary: 'Partiyalar — qabul qilingan postavka qatorlari (FE-23 §8)',
    description:
      'Yangisi tepada, 500 tagacha. `id` — postavka qatori ID si, `number` — postavka raqami (PS-…). `onHand`: muddatli — ombor partiyasi (`stockLotId` = admin `GET /admin/inventory/lots` dagi `id`); muddatsiz — SKU qoldig‘i eng yangi qatorlarga taqsimlanadi (eski partiya avval chiqadi). `status`: `ON_SALE`, `WITHDRAWN` (muddatiga < 60 kun — sotuvdan chiqarilgan), `EMPTY`; `COUNTING` chiqmaydi. `expiryWarning` — sotuvdan chiqishiga ≤ 14 kun [taklif]. Boshqa optovik mahsuloti — bo‘sh ro‘yxat.',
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

  @Get('defects')
  @ApiOperation({
    summary:
      'Hali qaytarilmagan brak — qabulda va qaytgan posilkada (FE-23 §9)',
    description:
      'Yangisi tepada, 200 tagacha; jami panel `stockTotals.defective` bilan bir xil. `RETURN` qatorida brak akti (`act`, BA-…). `returnAct` — doim null (brakni topshirish akti OT- — OMB-6, M2).',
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
    const { items } = await sendRpc<{ items: WholesalerStockDefectDto[] }>(
      this.inventory,
      { cmd: WHOLESALER_STOCK_RPC.DEFECTS },
      { wholesalerId: wholesaler.id, variants },
    );
    return { items, returnAct: null };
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

  @Get('acts/:file')
  @ApiOperation({
    summary: 'Brak akti PDF — `BA-001284.pdf` (FE-23 §9)',
    description:
      'Bu turda faqat brak akti (BA-, buyurtma bo‘yicha): faqat shu optovik qatorlari. `T-` (kuryerga topshirish) va `OT-` (brakni topshirish) — hozircha 404.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'PDF fayl: `brak-akti_BA-001284.pdf`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiNotFoundResponse({
    description: 'Akt yo‘q, boshqa optovikniki yoki bu turda mavjud emas',
  })
  async act(
    @Param('file') file: string,
    @CurrentUser() user: JwtUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const act = parseStockActFile(file);
    if (!act) throw new NotFoundException('Akt topilmadi');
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
