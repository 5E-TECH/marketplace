import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Ip,
  Logger,
  NotFoundException,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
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
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  CommissionReportDto,
  CommissionReportQueryDto,
  CurrentUser,
  ElchiActDto,
  ElchiActQueryDto,
  EsfChunk,
  EsfExportFormat,
  EsfExportQueryDto,
  EsfPeriodInput,
  EsfRow,
  EsfSummary,
  EsfTotals,
  JwtUser,
  LEGAL_DOCUMENTS_RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  wholesalerSalesPeriod,
} from '@app/common';
import { csvStream } from '../exports/csv-stream';
import { auditExport } from '../exports/export-audit';
import {
  API_CLIENT_ONLY_MESSAGE,
  fromApiClient,
} from '../exports/from-api-client';
import { REPORT_PDF_MAX_ROWS } from '../exports/report-file';
import {
  METRICS_TIMEOUT_MESSAGE,
  onReconciliationTimeout,
} from '../withdrawals/reconciliation-timeout';
import { tashkentNow } from '../withdrawals/tax-withholding-report';
import { commissionReportPdf } from './commission-report-pdf';
import { elchiActPdf } from './elchi-act-pdf';
import {
  ESF_CSV_HEADER,
  esfCsvLine,
  esfFileName,
  esfJson,
  requisitesMissing,
} from './esf-export';
import { legalParties, loadProductNames } from './legal-parties';

export const LEGAL_EXPORT_ACTION = {
  ELCHI_ACT: 'finance.elchi-act.export',
  COMMISSION_REPORT: 'finance.commission-report.export',
  ESF: 'finance.esf-data.export',
} as const;

/** JSON xotirada yig‘iladi — ko‘pi bilan shuncha qator [taklif]; CSV oqim bilan, chegarasiz. */
export const ESF_JSON_MAX_ROWS = 10_000;
/** Ekran va PDF da nomlar yordamchi: katalogni qisqa kutamiz (akt-sverka PDF kabi). */
const NAMES_TIMEOUT_MS = 3_000;
const ELCHI_ACT_TIMEOUT_MESSAGE =
  'Akt so‘rovi juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring';
export const ESF_CHANGED_MESSAGE =
  'ESF ma’lumoti tayyorlanayotganda ledger o‘zgardi — faylni qayta yuklang';
const FORBIDDEN =
  'FINANCE yoki SUPERADMIN emas; faylda — cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q';
const TIMEOUT_503 = 'Ledger so‘rovi muddatdan oshdi (`RECONCILIATION_TIMEOUT`)';
const PDF_CONTENT = {
  'application/pdf': { schema: { type: 'string', format: 'binary' } },
};

/**
 * BE-125 (TZ 8 «Komissiya shartnomasi», «Fiskal chek», MOL-1, ELC-4, ELC-5; ega qarori 2026-12-22, 13-savol —
 * QISMAN): Elchi bilan oylik akt-sverka, komissioner hisoboti va ESF uchun ma’lumot. Summalar faqat moliya ledgeridan;
 * shakllar vaqtinchalik [taklif] — yurist va soliq maslahatchisidan (EQ-10, EQ-31) keyin shu papkadagi shablonlar
 * almashadi. Faqat FINANCE va SUPERADMIN; fayl berilishidan AVVAL audit, yozilmasa — 503 (BE-124 qoidasi).
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.SUPERADMIN)
@Controller('admin/finance/legal')
export class AdminLegalDocumentsController {
  private readonly logger = new Logger(AdminLegalDocumentsController.name);

  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  // ---------------------------------------------------------------- Elchi

  @Get('elchi-act')
  @ApiOperation({
    summary: 'Elchi bilan oylik akt-sverka (ma’lumot)',
    description:
      'ELCHI ledger hisobining oylik harakati: qoldiqlar, hisoblangan, Elchi ushlagan va qaytarish bilan bekor qilingan ' +
      'summalar, turlar va kunlar bo‘yicha. Oy — yozuv ledgerga tushgan vaqt (Toshkent): yopilgan oy raqami o‘zgarmaydi. ' +
      'Butun so‘m. `ledger.ok` — hisob keshi va yozuvlar tengligi (MOL-1).',
  })
  @ApiOkResponse({ type: ElchiActDto })
  @ApiBadRequestResponse({
    description: '`month` — YYYY-MM emas yoki kelajak oy',
  })
  @ApiForbiddenResponse({ description: FORBIDDEN })
  @ApiServiceUnavailableResponse({ description: TIMEOUT_503 })
  elchiAct(@Query() query: ElchiActQueryDto): Promise<ElchiActDto> {
    return this.loadElchiAct(query.month);
  }

  @Get('elchi-act/pdf')
  @ApiOperation({
    summary: 'Elchi bilan oylik akt-sverka (PDF, vaqtinchalik shakl)',
    description:
      'Raqamlar — `GET /admin/finance/legal/elchi-act` javobining o‘zi. Yuklash auditda: `finance.elchi-act.export`; ' +
      'audit yozilmasa fayl berilmaydi.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'PDF: `Content-Disposition: attachment; filename="elchi-akt_<YYYY-MM>.pdf"`',
    content: PDF_CONTENT,
  })
  @ApiBadRequestResponse({
    description: '`month` — YYYY-MM emas yoki kelajak oy',
  })
  @ApiForbiddenResponse({ description: FORBIDDEN })
  @ApiServiceUnavailableResponse({
    description: `Audit yozilmadi (fayl berilmaydi). ${TIMEOUT_503}`,
  })
  async elchiActPdf(
    @Query() query: ElchiActQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    this.assertApiClient(req);
    const act = await this.loadElchiAct(query.month);
    const pdf = await elchiActPdf(act, tashkentNow());
    await auditExport(
      this.identity,
      user,
      {
        action: LEGAL_EXPORT_ACTION.ELCHI_ACT,
        entityType: 'ElchiAct',
        entityId: act.month,
        meta: {
          month: act.month,
          format: 'pdf',
          closed: act.closed,
          creditTurnover: act.creditTurnover,
          debitTurnover: act.debitTurnover,
          closing: act.closing,
          ledgerOk: act.ledger.ok,
          role: user.role,
        },
      },
      ip,
    );
    return this.pdfFile(pdf, `elchi-akt_${act.month}.pdf`, res);
  }

  // ---------------------------------------------------------------- komissioner hisoboti

  @Get('commission-report')
  @ApiOperation({
    summary: 'Komissioner hisoboti (ma’lumot): optovik va davr bo‘yicha',
    description:
      'Davrdagi haftalik akt-sverkalar (akt oxirgi kuni bo‘yicha), tovarlar, akt muzlatilgandan keyingi qaytarishlar. ' +
      '`totals.base` = optovik akt-sverkalari jami yig‘indisi. `provisional` bo‘sh bo‘lmasa raqamlar o‘zgarishi mumkin. ' +
      'Katalog javob bermasa nom va rekvizitlar `null` — summalarga ta’siri yo‘q. Butun so‘m.',
  })
  @ApiOkResponse({ type: CommissionReportDto })
  @ApiBadRequestResponse({
    description: 'Davr yoki `wholesalerId` noto‘g‘ri; davr 366 kundan uzun',
  })
  @ApiNotFoundResponse({ description: 'Optovik topilmadi' })
  @ApiForbiddenResponse({ description: FORBIDDEN })
  @ApiServiceUnavailableResponse({ description: TIMEOUT_503 })
  commissionReport(
    @Query() query: CommissionReportQueryDto,
  ): Promise<CommissionReportDto> {
    return this.loadCommissionReport(query);
  }

  @Get('commission-report/pdf')
  @ApiOperation({
    summary: 'Komissioner hisoboti (PDF, vaqtinchalik shakl)',
    description:
      'Raqamlar — `GET /admin/finance/legal/commission-report` javobidan, komitentning bazaviy narxida; sotuv narxi va ' +
      `farq PDF da yo‘q. Akt, tovar va qaytarish qatorlari jami ${REPORT_PDF_MAX_ROWS} dan oshsa — 400. ` +
      'Yuklash auditda: `finance.commission-report.export`.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'PDF: `Content-Disposition: attachment; filename="komissioner-hisoboti_<optovik>_<from>_<to>.pdf"`',
    content: PDF_CONTENT,
  })
  @ApiBadRequestResponse({
    description:
      'Davr yoki `wholesalerId` noto‘g‘ri; davr 366 kundan uzun; qatorlar ko‘p',
  })
  @ApiNotFoundResponse({ description: 'Optovik topilmadi' })
  @ApiForbiddenResponse({ description: FORBIDDEN })
  @ApiServiceUnavailableResponse({
    description: `Audit yozilmadi yoki optovik rekvizitlari olinmadi — katalog jim (fayl berilmaydi). ${TIMEOUT_503}`,
  })
  async commissionReportPdf(
    @Query() query: CommissionReportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    this.assertApiClient(req);
    // imzolanadigan hujjat: komitentsiz chiqmaydi (JSON dan farqli) — katalog jim bo‘lsa 503
    const report = await this.loadCommissionReport(query, true);
    const rows =
      report.acts.length + report.products.length + report.returns.length;
    if (rows > REPORT_PDF_MAX_ROWS)
      throw new BadRequestException(
        `PDF uchun qatorlar ko‘p (${rows} > ${REPORT_PDF_MAX_ROWS}) — davrni qisqartiring`,
      );
    const pdf = await commissionReportPdf(report, tashkentNow());
    await auditExport(
      this.identity,
      user,
      {
        action: LEGAL_EXPORT_ACTION.COMMISSION_REPORT,
        entityType: 'CommissionReport',
        entityId: report.wholesaler.id,
        meta: {
          wholesalerId: report.wholesaler.id,
          from: report.from,
          to: report.to,
          format: 'pdf',
          acts: report.acts.length,
          base: report.totals.base,
          returnedBase: report.totals.returnedBase,
          provisional: report.provisional,
          ledgerOk: report.ledger.ok,
          role: user.role,
        },
      },
      ip,
    );
    return this.pdfFile(
      pdf,
      `komissioner-hisoboti_${report.wholesaler.id}_${report.from}_${report.to}.pdf`,
      res,
    );
  }

  // ---------------------------------------------------------------- ESF ma’lumoti

  @Get('esf-export')
  @ApiOperation({
    summary: 'ESF uchun ma’lumot (CSV yoki JSON, vaqtinchalik format)',
    description:
      'Har qator — aktga kirgan bitta tovar qatori (`Sotuv`) yoki akt muzlatilgandan keyingi qaytarish (`Qaytarish`, ' +
      'manfiy, qaytarish yozilgan kun davrida). Faqat bank fayli olingan (muzlatilgan) aktlar: qolganlari hali o‘zgarishi ' +
      'mumkin. Davr yakuniy bo‘lmasa fayl nomida `_yakuniy-emas`, optovik filtri bilan — `_optovik-<id>`. CSV — UTF-8 BOM, «;», oqim bilan; JSON — ko‘pi bilan ' +
      `${ESF_JSON_MAX_ROWS} qator (oshsa 400). Yuklash auditda: \`finance.esf-data.export\`.`,
  })
  @ApiProduces('text/csv', 'application/json')
  @ApiOkResponse({
    description:
      'Fayl: `Content-Disposition: attachment; filename="esf-malumot_<from>_<to>[_optovik-<id>][_yakuniy-emas].<csv|json>"`',
    content: {
      'text/csv': { schema: { type: 'string', format: 'binary' } },
      'application/json': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Davr, `wholesalerId` yoki `format` noto‘g‘ri; JSON uchun qatorlar ko‘p',
  })
  @ApiNotFoundResponse({ description: 'Berilgan optovik topilmadi' })
  @ApiForbiddenResponse({ description: FORBIDDEN })
  @ApiServiceUnavailableResponse({
    description:
      `Katalog javob bermadi yoki audit yozilmadi. ${TIMEOUT_503}. Tayyorlash paytida ledger o‘zgarsa: JSON — 503, CSV — ` +
      'yuklash uziladi (sarlavha allaqachon ketgan)',
  })
  async esfExport(
    @Query() query: EsfExportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    this.assertApiClient(req);
    const format = query.format ?? EsfExportFormat.CSV;
    const period: EsfPeriodInput = {
      ...wholesalerSalesPeriod(query.from, query.to),
      wholesalerId: query.wholesalerId ?? null,
    };
    const summary = await this.fromFinance<EsfSummary>(
      LEGAL_DOCUMENTS_RPC.ESF_SUMMARY,
      period,
    );
    if (
      format === EsfExportFormat.JSON &&
      summary.totals.rows > ESF_JSON_MAX_ROWS
    )
      throw new BadRequestException(
        `JSON uchun qatorlar ko‘p (${summary.totals.rows} > ${ESF_JSON_MAX_ROWS}) — CSV ni tanlang, davrni qisqartiring yoki optovikni bering`,
      );
    const parties = await legalParties(
      this.catalog,
      // bo‘sh natijada ham filtrdagi optovik tekshiriladi: xato ID «sotuv bo‘lmagan» fayl bo‘lib ko‘rinmasin
      summary.wholesalerIds.length || !period.wholesalerId
        ? summary.wholesalerIds
        : [period.wholesalerId],
    );
    if (
      period.wholesalerId &&
      !summary.wholesalerIds.length &&
      !parties.has(period.wholesalerId)
    )
      throw new NotFoundException('Optovik topilmadi');
    const names = new Map<string, string | null>();
    const seen: EsfTotals = { rows: 0, base: 0, sale: 0 };
    const next = async (after: string | null): Promise<EsfChunk> => {
      const chunk = await this.fromFinance<EsfChunk>(
        LEGAL_DOCUMENTS_RPC.ESF_CHUNK,
        { ...period, after },
      );
      for (const row of chunk.rows) {
        seen.rows += 1;
        seen.base += row.base;
        seen.sale += row.sale;
      }
      // Fayl jami = ledgerdagi jami (MOL-1): bo‘laklar orasida akt muzlatilgan yoki tovar qaytgan bo‘lsa — uziladi
      if (
        !chunk.nextAfter &&
        (seen.rows !== summary.totals.rows ||
          seen.base !== summary.totals.base ||
          seen.sale !== summary.totals.sale)
      )
        throw new ServiceUnavailableException(ESF_CHANGED_MESSAGE);
      await loadProductNames(
        this.catalog,
        chunk.rows.map((r) => r.productId),
        names,
      );
      return chunk;
    };
    const audit = () =>
      auditExport(
        this.identity,
        user,
        {
          action: LEGAL_EXPORT_ACTION.ESF,
          entityType: 'EsfData',
          entityId: `${period.from}_${period.to}`,
          meta: {
            ...period,
            format,
            rows: summary.totals.rows,
            base: summary.totals.base,
            sale: summary.totals.sale,
            returns: summary.returns.rows,
            notFrozenActs: summary.ready.acts,
            requisitesMissing: requisitesMissing(summary.wholesalerIds, parties)
              .length,
            provisional: summary.provisional,
            role: user.role,
          },
        },
        ip,
      );

    if (format === EsfExportFormat.JSON) {
      const rows: EsfRow[] = [];
      for (let after: string | null = null; ;) {
        const chunk: EsfChunk = await next(after);
        rows.push(...chunk.rows);
        if (!chunk.nextAfter) break;
        after = chunk.nextAfter;
      }
      const body = esfJson(summary, rows, parties, names, new Date());
      await audit();
      res.setHeader('Cache-Control', 'private, no-store');
      return new StreamableFile(body, {
        type: 'application/json; charset=utf-8',
        disposition: `attachment; filename="${esfFileName(summary, 'json')}"`,
        length: body.length,
      });
    }
    await audit();
    res.setHeader('Cache-Control', 'private, no-store');
    return csvStream(esfFileName(summary, 'csv'), async (after) => {
      const chunk = await next(after);
      return {
        lines: [
          ...(after ? [] : [ESF_CSV_HEADER]),
          ...chunk.rows.map((row) => esfCsvLine(row, parties, names)),
        ],
        nextAfterId: chunk.nextAfter,
      };
    });
  }

  // ---------------------------------------------------------------- umumiy

  private assertApiClient(req: Request): void {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
  }

  private fromFinance<T>(
    cmd: string,
    data: unknown,
    timeoutMessage = METRICS_TIMEOUT_MESSAGE,
  ): Promise<T> {
    return sendRpc<T>(this.finance, { cmd }, data).catch(
      onReconciliationTimeout(timeoutMessage),
    );
  }

  private loadElchiAct(month: string): Promise<ElchiActDto> {
    return this.fromFinance(
      LEGAL_DOCUMENTS_RPC.ELCHI_ACT,
      { month },
      ELCHI_ACT_TIMEOUT_MESSAGE,
    );
  }

  /**
   * Ledger summalari, ustiga katalogdan nom va rekvizit. Katalog jim — `null` (summalar baribir chiqadi);
   * `partyRequired` — komitent majburiy (503). Tovar nomi doim ixtiyoriy (PDF da «Tovar #ID»).
   */
  private async loadCommissionReport(
    query: CommissionReportQueryDto,
    partyRequired = false,
  ): Promise<CommissionReportDto> {
    const id = query.wholesalerId;
    const report = await this.fromFinance<CommissionReportDto>(
      LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT,
      { ...wholesalerSalesPeriod(query.from, query.to), wholesalerId: id },
    );
    const names = new Map<string, string | null>();
    const partyLookup = legalParties(this.catalog, [id], NAMES_TIMEOUT_MS);
    const [parties] = await Promise.all([
      partyRequired ? partyLookup : this.optional(partyLookup),
      this.optional(
        loadProductNames(
          this.catalog,
          [...report.products, ...report.returns].map((p) => p.productId),
          names,
          NAMES_TIMEOUT_MS,
        ),
      ),
    ]);
    const party = parties?.get(id);
    // Katalog javob berdi, lekin bunday optovik yo‘q va ledgerda ham izi yo‘q — xato ID ga «0 so‘m» hujjat berilmaydi
    if (
      parties &&
      !party &&
      !report.acts.length &&
      !report.returns.length &&
      !report.notInAct.holdItems &&
      !report.notInAct.availableItems
    )
      throw new NotFoundException('Optovik topilmadi');
    const named = <T extends { productId: string | null }>(row: T): T => ({
      ...row,
      productName: row.productId ? (names.get(row.productId) ?? null) : null,
    });
    return {
      ...report,
      wholesaler: party ?? report.wholesaler,
      products: report.products.map(named),
      returns: report.returns.map(named),
    };
  }

  private async optional<T>(work: Promise<T>): Promise<T | null> {
    try {
      return await work;
    } catch (error) {
      this.logger.warn(
        `Komissioner hisoboti: katalog javob bermadi — ${(error as Error).message}`,
      );
      return null;
    }
  }

  private pdfFile(
    body: Buffer,
    fileName: string,
    res: Response,
  ): StreamableFile {
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(body, {
      type: 'application/pdf',
      disposition: `attachment; filename="${fileName}"`,
      length: body.length,
    });
  }
}
