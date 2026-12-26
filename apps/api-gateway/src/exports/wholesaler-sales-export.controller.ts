import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  NotFoundException,
  Param,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CATALOG_DISPLAY_LOOKUP,
  CatalogDisplayLookupResult,
  csvCell,
  CurrentUser,
  ExportAcceptedDto,
  JwtUser,
  REPORT_EXPORT_ACTION,
  REPORT_EXPORT_RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WholesalerSaleRow,
  WholesalerSalesChunk,
  WholesalerSalesExportInput,
  WholesalerSalesExportRequestDto,
  wholesalerSalesPeriod,
} from '@app/common';
import { ownWholesaler } from '../wholesaler-cabinet/own-wholesaler';
import { csvStream } from './csv-stream';
import { auditExport } from './export-audit';
import { ExportLinkService } from './export-link.service';

export const WHOLESALER_SALES_CSV_HEADER = [
  'Buyurtma',
  'Yetkazilgan (Toshkent)',
  'Mahsulot ID si',
  'Mahsulot',
  'Dona',
  'Bir dona, so‘m',
  'Summa, so‘m',
  'Holat',
  'Qaytarilgan (Toshkent)',
  'To‘langan (Toshkent)',
];

const STATE_LABELS: Record<WholesalerSaleRow['state'], string> = {
  HOLD: 'Ushlab turilgan (Elchi puli kutilmoqda)',
  AVAILABLE: 'To‘lanadigan',
  REVERSED: 'Qaytarilgan',
};

const tashkent = (iso: string | null): string =>
  iso
    ? new Date(iso)
        .toLocaleString('sv-SE', { timeZone: 'Asia/Tashkent' })
        .slice(0, 16)
    : '';

/** Bitta sotuv qatori — CSV (son ustunlari xom son, matn — `csvCell`). */
export function wholesalerSaleLine(
  row: WholesalerSaleRow,
  productName: string,
): string {
  const unit =
    row.quantity > 0 && row.amount % row.quantity === 0
      ? String(row.amount / row.quantity)
      : row.quantity > 0
        ? String(Math.round(row.amount / row.quantity))
        : '';
  const state =
    row.state === 'AVAILABLE' && row.paidAt
      ? 'To‘langan'
      : row.state === 'AVAILABLE' && row.netted
        ? 'Aktda hisoblangan (o‘tkazmasiz)' // BE-120: erta to‘lov, qarz yoki saqlash haqi
        : STATE_LABELS[row.state];
  return [
    csvCell(row.orderNumber),
    tashkent(row.deliveredAt),
    csvCell(row.productId),
    csvCell(productName),
    String(row.quantity),
    unit,
    String(row.amount),
    csvCell(state),
    tashkent(row.reversedAt),
    tashkent(row.paidAt),
  ].join(';');
}

/**
 * BE-79 (OPT-5): optovik sotuv CSV — faqat o‘z ma’lumoti (TC2). Optovik ID si so‘rovdan olinmaydi: kabinetdagi
 * boshqa yo‘llar kabi foydalanuvchining optovigi (`ownWholesaler`); chipta shu foydalanuvchiga imzolanadi va yuklashda
 * optovik yana tekshiriladi — boshqa optovik (yoki boshqa foydalanuvchi) chiptasi 404. Qatorlar — moliya hisobi
 * (mahsulot kartasi «Sotuv» bilan bir filtr): teskari yozilmaganlari summasi = shu davrdagi `credited`. Mijoz ismi va
 * telefoni faylda yo‘q. Lidlar eksporti naqshi: so‘rov (soni + audit + chipta) → fayl havolasi.
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/sales')
export class WholesalerSalesExportController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly exports: ExportLinkService,
  ) {}

  @Post('export')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Sotuvlar CSV eksporti so‘rovi (OPT-5) — faqat o‘z sotuvlari',
    description:
      'Davrda (Toshkent kunlari, yetkazilgan vaqti bo‘yicha) optovikka yozilgan har buyurtma-mahsulot qatori: dona, bir dona narxi, bazaviy summa, holat (ushlab turilgan, to‘lanadigan, to‘langan, qaytarilgan). ' +
      'Qaytarilmaganlari summasi — mahsulot kartasi «Sotuv» `credited` bilan bir xil. Mijoz ma’lumoti yo‘q. ' +
      `Auditga yoziladi: \`${REPORT_EXPORT_ACTION.WHOLESALER_SALES}\`. Fayl \`file\` havolasidan (shu foydalanuvchi, vaqtli).`,
  })
  @ApiAcceptedResponse({ type: ExportAcceptedDto })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` YYYY-MM-DD emas, `from > to` yoki 366 kundan uzun — `details[field]`',
  })
  @ApiForbiddenResponse({
    description: 'Optovik emas yoki optovik yozuvi yo‘q',
  })
  @ApiServiceUnavailableResponse({ description: 'Audit yozilmadi' })
  async export(
    @Body() dto: WholesalerSalesExportRequestDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<ExportAcceptedDto> {
    const period = wholesalerSalesPeriod(dto.from, dto.to);
    const wholesaler = await ownWholesaler(this.catalog, user);
    const until = new Date().toISOString();
    const filters = { wholesalerId: String(wholesaler.id), ...period };
    const { rows } = await sendRpc<{ rows: number }>(
      this.finance,
      { cmd: REPORT_EXPORT_RPC.WHOLESALER_SALES_COUNT },
      { ...filters, until },
    );
    await auditExport(
      this.identity,
      user,
      {
        action: REPORT_EXPORT_ACTION.WHOLESALER_SALES,
        entityType: 'Wholesaler',
        entityId: filters.wholesalerId,
        meta: { ...period, rows },
      },
      ip,
    );
    const { id, expiresAt } = this.exports.sign({
      kind: 'wholesaler-sales',
      userId: String(user.sub),
      filters,
      columns: [],
      until,
    });
    return {
      id,
      rows,
      file: `/api/v1/wholesaler/sales/exports/${id}`,
      expiresAt,
    };
  }

  @Get('exports/:id')
  @ApiOperation({ summary: 'Sotuvlar CSV fayli (UTF-8 BOM, «;»)' })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiNotFoundResponse({
    description:
      'Havola buzilgan, muddati o‘tgan yoki boshqa foydalanuvchi (optovik) niki',
  })
  async exportFile(
    @Param('id') id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<StreamableFile> {
    const ticket = this.exports.verify(
      id,
      'wholesaler-sales',
      String(user.sub),
    );
    if (!ticket)
      throw new NotFoundException('Eksport topilmadi yoki muddati o‘tgan');
    const wholesaler = await ownWholesaler(this.catalog, user);
    const filters = ticket.filters as Pick<
      WholesalerSalesExportInput,
      'wholesalerId' | 'from' | 'to'
    >;
    if (String(filters.wholesalerId) !== String(wholesaler.id))
      throw new NotFoundException('Eksport topilmadi yoki muddati o‘tgan');
    const names = new Map<string, string>();
    return csvStream(
      `sotuvlar_${filters.from}_${filters.to}.csv`,
      async (afterId) => {
        const input: WholesalerSalesExportInput = {
          wholesalerId: String(wholesaler.id),
          from: filters.from,
          to: filters.to,
          until: ticket.until,
          afterId,
        };
        const chunk = await sendRpc<WholesalerSalesChunk>(
          this.finance,
          { cmd: REPORT_EXPORT_RPC.WHOLESALER_SALES_CHUNK },
          input,
        );
        await this.productNames(chunk.rows, names);
        return {
          lines: [
            ...(afterId ? [] : [WHOLESALER_SALES_CSV_HEADER.join(';')]),
            ...chunk.rows.map((row) =>
              wholesalerSaleLine(
                row,
                names.get(row.productId) ?? `#${row.productId}`,
              ),
            ),
          ],
          nextAfterId: chunk.nextAfterId,
        };
      },
    );
  }

  /** Mahsulot nomlari (o‘chirilgani ham — tarix); catalog javob bermasa — `#ID`, fayl yiqilmaydi. */
  private async productNames(
    rows: WholesalerSaleRow[],
    names: Map<string, string>,
  ): Promise<void> {
    const missing = [
      ...new Set(rows.map((r) => r.productId).filter((id) => !names.has(id))),
    ];
    if (!missing.length) return;
    try {
      const found = await sendRpc<CatalogDisplayLookupResult>(
        this.catalog,
        { cmd: CATALOG_DISPLAY_LOOKUP },
        { productIds: missing },
      );
      for (const p of found?.products ?? [])
        if (p.name) names.set(String(p.id), p.name);
    } catch {
      // nom — yordamchi ma’lumot: `#ID` bilan davom etadi
    }
  }
}
