import {
  Controller,
  Get,
  Inject,
  Logger,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  BalanceFile,
  BalanceMovementDto,
  BalanceMovementPageDto,
  BalanceMovementQueryDto,
  balanceMovementPaging,
  CATALOG_DISPLAY_LOOKUP,
  CatalogDisplayLookupResult,
  CurrentUser,
  FINANCE_BALANCE_MOVEMENT_RPC,
  FinanceBalanceMovementRow,
  FinanceBalanceMovementsResult,
  LEAD_STREAM_ID_BY_CODE_RPC,
  productLabel,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { labelPdf } from '../orders/label-pdf';

/** Yordamchi ma’lumot (sahifa kodi, mahsulot nomi) kutish chegarasi — ro‘yxat sekin servis sababli kechikmasin. */
const ENRICH_TIMEOUT_MS = 3_000;

/**
 * BE-25 / FE-07: sotuvchi «Balans harakatlari» (§2) va to‘langan so‘rov kvitansiyasi (§5). Sotuvchi ID si tokendan
 * (`sub`) — faqat o‘z yozuvlari. Faqat sotuvchi (boshqa `/affiliate` yo‘llari kabi).
 */
@ApiTags('affiliate')
@Roles(Role.AFFILIATE)
@ApiBearerAuth()
@Controller('affiliate')
export class AffiliateBalanceController {
  private readonly logger = new Logger(AffiliateBalanceController.name);

  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @Get('balance/movements')
  @ApiOperation({
    summary:
      'Balans harakatlari: haq, teskari yozuv, pul yechish (yangisi birinchi)',
    description:
      'Har harakat — ledgerdagi bitta jurnal (sotuvchi hisobi): yetkazilgan buyurtma haqi (asosiy + ustama ulushi), ' +
      'qaytarishdagi teskari yozuv, to‘langan pul yechish. `from`/`to` — Toshkent kuni (ikkalasi ham kiradi), `at` ' +
      'bo‘yicha. `state` — HOLD, AVAILABLE, REVERSED, REVIEW, CANCELLED (pul yechish — PAID, filtrda yo‘q). ' +
      '`streamCode` — o‘z sahifasi; boshqa kod — bo‘sh ro‘yxat. Teskari yozilgan haq ham REVERSED (ledger holati) [taklif].',
  })
  @ApiOkResponse({ type: BalanceMovementPageDto })
  @ApiBadRequestResponse({
    description:
      'VALIDATION_ERROR: noto‘g‘ri state, sana yoki sahifa kodi; from > to',
  })
  async movements(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: BalanceMovementQueryDto,
  ): Promise<BalanceMovementPageDto> {
    const { page, limit } = balanceMovementPaging(query);
    let streamId: string | null = null;
    if (query.streamCode) {
      const found = await sendRpc<{ id: string | null }>(
        this.lead,
        { cmd: LEAD_STREAM_ID_BY_CODE_RPC },
        { affiliateId, code: query.streamCode },
      );
      if (!found?.id)
        return { items: [], total: 0, page, limit, totalPages: 0 };
      streamId = String(found.id);
    }
    const result = await sendRpc<FinanceBalanceMovementsResult>(
      this.finance,
      { cmd: FINANCE_BALANCE_MOVEMENT_RPC.LIST },
      {
        affiliateId,
        page,
        limit,
        state: query.state,
        streamId,
        from: query.from,
        to: query.to,
      },
    );
    const items = result?.items ?? [];
    const [codes, names] = await Promise.all([
      streamId && query.streamCode
        ? new Map([[streamId, query.streamCode]])
        : this.streamCodes(items),
      this.productNames(items),
    ]);
    return {
      ...result,
      items: items.map((row) => toMovement(row, codes, names)),
    };
  }

  @Get('withdrawals/:id/receipt')
  @ApiOperation({
    summary: 'To‘langan so‘rov kvitansiyasi (PDF)',
    description:
      'Faqat o‘z `PAID` so‘rovi. Boshqa holatdagi, boshqa sotuvchining yoki yo‘q so‘rov — 404 (frontend «Kvitansiya hali tayyor emas»).',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'PDF, `Content-Disposition: attachment; filename="kvitansiya_<id>.pdf"`',
  })
  @ApiNotFoundResponse({ description: 'Kvitansiya topilmadi' })
  async receipt(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await sendRpc<BalanceFile>(
      this.finance,
      { cmd: FINANCE_BALANCE_MOVEMENT_RPC.RECEIPT },
      { affiliateId, id },
    );
    return labelPdf(res, file);
  }

  /** Sahifa kodlari bitta so‘rovda (lead `lead.stream.codes`); lead javob bermasa — kodsiz (`null`), ro‘yxat chiqadi. */
  private async streamCodes(
    items: FinanceBalanceMovementRow[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(items.map((i) => i.streamId).filter(Boolean))];
    if (!ids.length) return new Map();
    try {
      const codes = await sendRpc<Record<string, string>>(
        this.lead,
        { cmd: 'lead.stream.codes' },
        { ids },
        ENRICH_TIMEOUT_MS,
      );
      return new Map(Object.entries(codes ?? {}));
    } catch (error) {
      this.logger.warn(
        `Balans harakatlari: sahifa kodlari olinmadi — ${(error as Error)?.message ?? error}`,
      );
      return new Map();
    }
  }

  /**
   * Buyurtma faktida (FE-19 dan oldingi buyurtmalar) nom yo‘q bo‘lsa — katalogdan birinchi tovar nomi (o‘chirilgani
   * ham); katalog javob bermasa — `null`.
   */
  private async productNames(
    items: FinanceBalanceMovementRow[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        items
          .filter((i) => !i.productName && i.productId)
          .map((i) => String(i.productId)),
      ),
    ];
    if (!ids.length) return new Map();
    try {
      const found = await sendRpc<CatalogDisplayLookupResult>(
        this.catalog,
        { cmd: CATALOG_DISPLAY_LOOKUP },
        { productIds: ids },
        ENRICH_TIMEOUT_MS,
      );
      return new Map(
        (found?.products ?? [])
          .filter((p) => p.name)
          .map((p) => [String(p.id), p.name!]),
      );
    } catch (error) {
      this.logger.warn(
        `Balans harakatlari: mahsulot nomlari olinmadi — ${(error as Error)?.message ?? error}`,
      );
      return new Map();
    }
  }
}

/** finance qatori → FE-07 §2 `BalanceMovementDto` (ichki `streamId`, `productId`, `itemCount` chiqmaydi). */
export function toMovement(
  row: FinanceBalanceMovementRow,
  codes: Map<string, string>,
  names: Map<string, string>,
): BalanceMovementDto {
  const { streamId, productId, itemCount, ...rest } = row;
  const catalogName = productId ? names.get(String(productId)) : undefined;
  return {
    ...rest,
    streamCode: streamId ? (codes.get(String(streamId)) ?? null) : null,
    productName:
      rest.productName ??
      (catalogName ? productLabel(catalogName, Math.max(1, itemCount)) : null),
  };
}
