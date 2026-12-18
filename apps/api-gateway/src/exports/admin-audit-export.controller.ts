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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuditExportFilter,
  AuditExportInput,
  AuditExportRequestDto,
  CurrentUser,
  ExportAcceptedDto,
  JwtUser,
  REPORT_EXPORT_ACTION,
  REPORT_EXPORT_RPC,
  ReportCsvChunk,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { csvStream } from './csv-stream';
import { auditExport } from './export-audit';
import { ExportLinkService } from './export-link.service';

/** Bo‘sh matn filtri — yo‘q (ekran ham bo‘sh qiymatni hisobga olmaydi). */
function auditFilters(dto: AuditExportRequestDto): AuditExportFilter {
  const filters: AuditExportFilter = {};
  for (const key of [
    'actorId',
    'action',
    'entityType',
    'entityId',
    'dateFrom',
    'dateTo',
  ] as const) {
    const value = dto.filters?.[key];
    if (typeof value === 'string' && value.trim() !== '') filters[key] = value;
  }
  return filters;
}

/**
 * BE-79 (ADM-6; T8 «eksport faqat admin»): audit jurnali CSV — faqat ADMIN va SUPERADMIN (audit ekrani bilan bir rol).
 * Lidlar va buyurtmalar eksporti naqshi: so‘rov (soni + audit + imzolangan chipta) → fayl havolasi (shu admin, vaqtli).
 * Qatorlar — audit ekrani (`GET /admin/audit`) filtri bilan bir funksiyadan (identity `ActivityLogService`), so‘ralgan
 * vaqtgacha (TC1); eksportning o‘zi ham auditga yoziladi (`audit.export`, TC3) — u faylga kirmaydi.
 */
@ApiTags('admin-audit')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/audit')
export class AdminAuditExportController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly exports: ExportLinkService,
  ) {}

  @Post('export')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Audit jurnali CSV eksporti so‘rovi (faqat admin)',
    description:
      '`filters` — audit ekranidagi filtrlar (`GET /admin/audit`: actorId, action, entityType, entityId, dateFrom, dateTo), sahifalashsiz. `rows` — shu filtrda ekrandagi `total` bilan bir xil (so‘ralgan vaqtgacha yozilganlar). ' +
      `Auditga yoziladi: \`${REPORT_EXPORT_ACTION.AUDIT}\` (filtr, qatorlar soni, IP); audit yozilmasa — 503. Fayl \`file\` havolasidan (shu admin, vaqtli). ` +
      'Ustunlar: ID, sana va vaqt (Toshkent), kim (ism — ekrandagi `actorName`), kim ID si, amal, ob’ekt turi va ID si, tafsilot (`meta` JSON; telefon raqamlari niqoblangan — oxirgi 4 raqam).',
  })
  @ApiAcceptedResponse({ type: ExportAcceptedDto })
  @ApiBadRequestResponse({ description: 'Filtr qiymati noto‘g‘ri' })
  @ApiServiceUnavailableResponse({ description: 'Audit yozilmadi' })
  async export(
    @Body() dto: AuditExportRequestDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<ExportAcceptedDto> {
    const filters = auditFilters(dto);
    const until = new Date().toISOString();
    const { rows } = await sendRpc<{ rows: number }>(
      this.identity,
      { cmd: REPORT_EXPORT_RPC.AUDIT_COUNT },
      { query: filters, until },
    );
    await auditExport(
      this.identity,
      user,
      {
        action: REPORT_EXPORT_ACTION.AUDIT,
        entityType: 'ActivityLog',
        meta: { filters, rows },
      },
      ip,
    );
    const { id, expiresAt } = this.exports.sign({
      kind: 'audit',
      userId: String(user.sub),
      filters: { ...filters },
      columns: [],
      until,
    });
    return {
      id,
      rows,
      file: `/api/v1/admin/audit/exports/${id}`,
      expiresAt,
    };
  }

  @Get('exports/:id')
  @ApiOperation({ summary: 'Audit eksporti fayli (CSV, UTF-8 BOM, «;»)' })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiNotFoundResponse({
    description: 'Havola buzilgan, muddati o‘tgan yoki boshqa adminniki',
  })
  async exportFile(
    @Param('id') id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<StreamableFile> {
    const ticket = this.exports.verify(id, 'audit', String(user.sub));
    if (!ticket)
      throw new NotFoundException('Eksport topilmadi yoki muddati o‘tgan');
    return csvStream(`audit_${ticket.until.slice(0, 10)}.csv`, (afterId) => {
      const input: AuditExportInput = {
        query: ticket.filters as AuditExportFilter,
        until: ticket.until,
        afterId,
      };
      return sendRpc<ReportCsvChunk>(
        this.identity,
        { cmd: REPORT_EXPORT_RPC.AUDIT_CHUNK },
        input,
      );
    });
  }
}
