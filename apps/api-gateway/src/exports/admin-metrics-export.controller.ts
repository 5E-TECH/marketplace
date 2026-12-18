import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Ip,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  CATALOG_DISPLAY_LOOKUP,
  CatalogDisplayLookupResult,
  CurrentUser,
  JwtUser,
  MetricsExportQueryDto,
  OperatorKpiExportQueryDto,
  OperatorStatsDto,
  PlatformMetricsGroupBy,
  REPORT_EXPORT_ACTION,
  ReportExportFormat,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UserNamesClient,
} from '@app/common';
import { loadPlatformMetrics } from '../metrics/platform-metrics.load';
import { auditExport } from './export-audit';
import { API_CLIENT_ONLY_MESSAGE, fromApiClient } from './from-api-client';
import {
  KeyNames,
  metricsTable,
  operatorKpiTable,
  OperatorUpsell,
} from './metrics-report';
import { reportFile, REPORT_PDF_MAX_ROWS } from './report-file';

/** Operator statistikasi so‘rovlari bir vaqtda ko‘pi bilan shuncha (lead-service ni bosmaslik uchun). */
const OPERATOR_STATS_PARALLEL = 4;

const FILE_RESPONSE = {
  description: 'Fayl: CSV (UTF-8 BOM, «;», CRLF) yoki PDF (A4 albom)',
  content: {
    'text/csv': { schema: { type: 'string', format: 'binary' } },
    'application/pdf': { schema: { type: 'string', format: 'binary' } },
  },
} as const;
const FORBIDDEN_RESPONSE = {
  description:
    'ADMIN va SUPERADMIN dan boshqa rol; cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q',
};
const UNAVAILABLE_RESPONSE = {
  description:
    'Audit yozilmadi (fayl berilmaydi) yoki errorCode RECONCILIATION_TIMEOUT — moliya qismi muddatdan oshdi',
};

/**
 * BE-79 (ADM-5, OPR-7; T8 «eksport faqat admin»): rahbariyat paneli va operatorlar KPI fayli — faqat ADMIN va
 * SUPERADMIN. Qiymatlar `GET /admin/metrics` bilan bir funksiyadan (`loadPlatformMetrics`) — ekrandagi bilan bir xil.
 * Har eksport audit jurnaliga yoziladi (TC3); audit yozilmasa — 503, fayl berilmaydi. Fayl GET da tuziladi va
 * auditga yoziladi — sverka eksporti kabi faqat API mijozidan (`X-Requested-With` yoki `Authorization`).
 * Fayllarda mijoz ma’lumoti (ism, telefon) yo‘q — faqat yig‘ma ko‘rsatkichlar.
 */
@ApiTags('admin-metrics')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/metrics')
export class AdminMetricsExportController {
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  @Get('export')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Rahbariyat paneli eksporti (TZ 9, ADM-5): CSV yoki PDF',
    description:
      'Qatorlar va jami — `GET /admin/metrics` shu `from`/`to`/`groupBy` bilan qaytaradigan qiymatlar (bitta funksiya). Kesimda null bo‘lgan ustunlar faylga kirmaydi; kun kesimida moliya ustunlari (hissa, platforma ulushi, sverka farqi, pul yechish muddati) kun qatorida. ' +
      'Sotuvchi va operator kesimida — ism (identity), offer kesimida — mahsulot nomi (catalog); topilmasa `#ID`. ' +
      `PDF — ko‘pi bilan ${REPORT_PDF_MAX_ROWS} qator (oshsa 400). Auditga yoziladi: \`${REPORT_EXPORT_ACTION.METRICS}\` (davr, kesim, format, qatorlar soni, IP).`,
  })
  @ApiProduces('text/csv', 'application/pdf')
  @ApiOkResponse(FILE_RESPONSE)
  @ApiBadRequestResponse({
    description:
      'Davr yoki kesim noto‘g‘ri; PDF uchun qatorlar chegaradan ko‘p',
  })
  @ApiForbiddenResponse(FORBIDDEN_RESPONSE)
  @ApiServiceUnavailableResponse(UNAVAILABLE_RESPONSE)
  async export(
    @Query() query: MetricsExportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
    const format = query.format ?? ReportExportFormat.CSV;
    const metrics = await loadPlatformMetrics(this.lead, this.finance, {
      from: query.from,
      to: query.to,
      groupBy: query.groupBy,
    });
    const names = await this.keyNames(
      metrics.groupBy,
      metrics.leads.rows.map((r) => String(r.key)),
    );
    const table = metricsTable(metrics, names);
    const file = await reportFile(table, format);
    await auditExport(
      this.identity,
      user,
      {
        action: REPORT_EXPORT_ACTION.METRICS,
        entityType: 'PlatformMetrics',
        meta: {
          from: metrics.from,
          to: metrics.to,
          groupBy: metrics.groupBy,
          format,
          rows: table.rows.length,
        },
      },
      ip,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    return file;
  }

  @Get('operators/export')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Operatorlar KPI eksporti (OPR-7): CSV yoki PDF',
    description:
      'Har operator — `GET /admin/metrics?groupBy=OPERATOR` qatori (urinishlar, ishlagan yaroqli lidlar, tasdiq, sotuv, rad, tasdiq va sotilish foizi, birinchi qo‘ng‘iroq medianasi) va jami; ' +
      'upsell foizi va bonusi — operatorning «Mening statistikam» (`GET /operator/stats`) hisobi bilan bir xil. Jami upsell foizi bo‘sh. Davomat — 2-bosqich (ustuni yo‘q). ' +
      `PDF — ko‘pi bilan ${REPORT_PDF_MAX_ROWS} qator. Auditga yoziladi: \`${REPORT_EXPORT_ACTION.OPERATOR_KPI}\`. Biror operator statistikasi olinmasa — fayl berilmaydi (chala fayl yo‘q).`,
  })
  @ApiProduces('text/csv', 'application/pdf')
  @ApiOkResponse(FILE_RESPONSE)
  @ApiBadRequestResponse({
    description: 'Davr noto‘g‘ri; PDF uchun qatorlar chegaradan ko‘p',
  })
  @ApiForbiddenResponse(FORBIDDEN_RESPONSE)
  @ApiServiceUnavailableResponse({ description: 'Audit yozilmadi' })
  async operators(
    @Query() query: OperatorKpiExportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
    const format = query.format ?? ReportExportFormat.CSV;
    const metrics = await loadPlatformMetrics(this.lead, this.finance, {
      from: query.from,
      to: query.to,
      groupBy: PlatformMetricsGroupBy.OPERATOR,
    });
    const ids = metrics.leads.rows.map((r) => String(r.key));
    const [names, upsell] = await Promise.all([
      this.keyNames(PlatformMetricsGroupBy.OPERATOR, ids),
      this.operatorUpsell(ids, query.from, query.to),
    ]);
    const table = operatorKpiTable(metrics, names, upsell);
    const file = await reportFile(table, format);
    await auditExport(
      this.identity,
      user,
      {
        action: REPORT_EXPORT_ACTION.OPERATOR_KPI,
        entityType: 'OperatorKpi',
        meta: {
          from: metrics.from,
          to: metrics.to,
          format,
          rows: table.rows.length,
        },
      },
      ip,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    return file;
  }

  /** Kalit nomlari: odamlar — identity, offer — catalog (o‘chirilgan mahsulot ham); javob bo‘lmasa — `#ID`. */
  private async keyNames(
    groupBy: PlatformMetricsGroupBy,
    keys: string[],
  ): Promise<KeyNames> {
    if (!keys.length || groupBy === PlatformMetricsGroupBy.DAY)
      return new Map();
    if (groupBy === PlatformMetricsGroupBy.OFFER) {
      try {
        const found = await sendRpc<CatalogDisplayLookupResult>(
          this.catalog,
          { cmd: CATALOG_DISPLAY_LOOKUP },
          { productIds: keys },
        );
        return new Map(
          (found?.products ?? [])
            .filter((p) => !!p.name)
            .map((p) => [String(p.id), String(p.name)]),
        );
      } catch {
        return new Map();
      }
    }
    const rows = await this.names.lookup(keys);
    return new Map(
      [...rows.values()]
        .filter((row) => !!row.name)
        .map((row) => [String(row.id), String(row.name)]),
    );
  }

  /** OPR-7: har operatorning upsell foizi va bonusi — operator ekrani RPC si (`lead.stats.operator`). */
  private async operatorUpsell(
    operatorIds: string[],
    from: string,
    to: string,
  ): Promise<Map<string, OperatorUpsell>> {
    const result = new Map<string, OperatorUpsell>();
    for (let i = 0; i < operatorIds.length; i += OPERATOR_STATS_PARALLEL) {
      const part = operatorIds.slice(i, i + OPERATOR_STATS_PARALLEL);
      const stats = await Promise.all(
        part.map((operatorId) =>
          sendRpc<OperatorStatsDto>(
            this.lead,
            { cmd: 'lead.stats.operator' },
            { operatorId, query: { from, to } },
          ),
        ),
      );
      part.forEach((id, k) =>
        result.set(id, {
          upsellRate: stats[k]?.upsellRate ?? null,
          upsellBonus: stats[k]?.upsellBonus ?? 0,
          upsellBonusCount: stats[k]?.upsellBonusCount ?? 0,
        }),
      );
    }
    return result;
  }
}
