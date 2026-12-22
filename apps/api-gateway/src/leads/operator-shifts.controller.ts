import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Ip,
  Logger,
  Param,
  Patch,
  Post,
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
  ApiConflictResponse,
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
  CreateOperatorShiftDto,
  CurrentUser,
  JwtUser,
  OPERATOR_SHIFT_AUDIT,
  OPERATOR_SHIFT_RPC,
  OPERATOR_TEAM_RPC,
  OperatorShiftDto,
  OperatorShiftListRpc,
  OperatorShiftQueryDto,
  OperatorShiftReportDto,
  OperatorTeamOfSupervisorRpc,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SupervisorTeamDto,
  UpdateOperatorShiftDto,
} from '@app/common';
import { writeAudit } from '../admin/audit-write';
import {
  API_CLIENT_ONLY_MESSAGE,
  fromApiClient,
} from '../exports/from-api-client';
import { ParseLeadIdPipe } from './lead-id.pipe';

/** lead javobidagi audit qismi (o‘zgarishdan oldin / o‘chirilgan smena). */
interface ShiftAuditView {
  operatorId: string;
  date: string;
  start: string;
  end: string;
}

const TEAM_UNAVAILABLE =
  'Jamoa ma’lumoti olinmadi — smenalar hozir ochilmaydi, qayta urinib ko‘ring';
const OTHER_OPERATOR =
  'Operator faqat o‘z smenasi va hisobotini ko‘radi (operator ID tokendan)';

const csvHeaders = (res: Response, fileName: string) =>
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'private, no-store',
  });

/**
 * BE-88 (TZ OPR-9): smena jadvali (CRUD) va ish vaqti hisoboti — nazoratchi, admin, superadmin. Nazoratchi faqat o‘z
 * jamoasi operatorlarini ko‘radi va rejalashtiradi (BE-55 qoidasi; jamoa olinmasa 503 — yopiq); ADMIN va SUPERADMIN —
 * hammasini. Kechikish chegarasi — superadmin sozlamasi `late_threshold_minutes` (`PUT /admin/settings/leads/{key}`).
 */
@ApiTags('supervisor-shifts')
@ApiBearerAuth()
@Roles(Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN)
@Controller('supervisor/shifts')
export class SupervisorShiftsController {
  private readonly logger = new Logger(SupervisorShiftsController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  /** Doira: nazoratchi — jamoasi operatorlari; ADMIN/SUPERADMIN — null (hammasi). */
  private async scope(user: JwtUser): Promise<string[] | null> {
    if (user.role !== Role.SUPERVISOR) return null;
    try {
      const payload: OperatorTeamOfSupervisorRpc = { supervisorId: user.sub };
      const mine = await sendRpc<SupervisorTeamDto>(
        this.identity,
        { cmd: OPERATOR_TEAM_RPC.OF_SUPERVISOR },
        payload,
      );
      return (mine?.operators ?? []).map((operator) => String(operator.id));
    } catch (error) {
      this.logger.warn(
        `Nazoratchi ${user.sub} jamoasi olinmadi: ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(TEAM_UNAVAILABLE);
    }
  }

  private audit(
    user: JwtUser,
    action: string,
    entityId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId: user.sub,
      action,
      entityType: OPERATOR_SHIFT_AUDIT.ENTITY,
      entityId,
      meta,
      ip,
    });
  }

  @Get()
  @ApiOperation({
    summary: 'Smenalar jadvali (davr, ixtiyoriy operator)',
    description:
      'Sana, keyin boshlanish bo‘yicha. Nazoratchida — faqat o‘z jamoasi.',
  })
  @ApiOkResponse({ type: [OperatorShiftDto] })
  @ApiBadRequestResponse({ description: 'Davr noto‘g‘ri yoki 62 kundan uzun' })
  @ApiForbiddenResponse({ description: 'Operator nazoratchi jamoasida emas' })
  @ApiServiceUnavailableResponse({ description: 'Jamoa ma’lumoti olinmadi' })
  async list(
    @CurrentUser() user: JwtUser,
    @Query() query: OperatorShiftQueryDto,
  ): Promise<OperatorShiftDto[]> {
    const payload: OperatorShiftListRpc = {
      query,
      scope: await this.scope(user),
    };
    return sendRpc(this.lead, { cmd: OPERATOR_SHIFT_RPC.LIST }, payload);
  }

  @Post()
  @ApiOperation({
    summary: 'Smena qo‘shish',
    description:
      'Operator, kun, boshlanish/tugash (HH:mm, Toshkent). Tugash ≤ boshlanish — ertasi kuni (tungi smena); 1–16 soat. ' +
      'Bir operatorga bir kunda bitta smena; smenalar vaqti kesishmaydi (409). Auditda: `operator.shift.create`.',
  })
  @ApiOkResponse({ type: OperatorShiftDto })
  @ApiBadRequestResponse({
    description: 'Sana/vaqt noto‘g‘ri yoki davomiylik 1–16 soatdan tashqari',
  })
  @ApiForbiddenResponse({ description: 'Operator nazoratchi jamoasida emas' })
  @ApiConflictResponse({
    description:
      'Bu operatorga shu kunga smena bor yoki boshqa smenasi bilan vaqt kesishadi',
  })
  async create(
    @CurrentUser() user: JwtUser,
    @Body() shift: CreateOperatorShiftDto,
    @Ip() ip: string,
  ): Promise<OperatorShiftDto> {
    const created = await sendRpc<OperatorShiftDto>(
      this.lead,
      { cmd: OPERATOR_SHIFT_RPC.CREATE },
      { actorId: user.sub, shift, scope: await this.scope(user) },
    );
    await this.audit(user, OPERATOR_SHIFT_AUDIT.CREATE, created.id, ip, {
      operatorId: created.operatorId,
      date: created.date,
      start: created.start,
      end: created.end,
    });
    return created;
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Smenani o‘zgartirish (kun, vaqt, izoh)',
    description:
      'Yuborilmagan maydon o‘zgarmaydi. Boshqa smenasi bilan vaqt kesishsa — 409. Auditda: `operator.shift.update` (oldin/keyin).',
  })
  @ApiOkResponse({ type: OperatorShiftDto })
  @ApiBadRequestResponse({ description: 'Sana/vaqt noto‘g‘ri' })
  @ApiForbiddenResponse({ description: 'Operator nazoratchi jamoasida emas' })
  @ApiNotFoundResponse({ description: 'Smena topilmadi' })
  @ApiConflictResponse({
    description:
      'Bu operatorga shu kunga smena bor yoki boshqa smenasi bilan vaqt kesishadi',
  })
  async update(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() shift: UpdateOperatorShiftDto,
    @Ip() ip: string,
  ): Promise<OperatorShiftDto> {
    const { before, ...updated } = await sendRpc<
      OperatorShiftDto & { before?: ShiftAuditView }
    >(
      this.lead,
      { cmd: OPERATOR_SHIFT_RPC.UPDATE },
      { actorId: user.sub, id, shift, scope: await this.scope(user) },
    );
    await this.audit(user, OPERATOR_SHIFT_AUDIT.UPDATE, id, ip, {
      operatorId: updated.operatorId,
      before: before ?? null,
      after: { date: updated.date, start: updated.start, end: updated.end },
    });
    return updated;
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Smenani o‘chirish',
    description:
      'Auditda: `operator.shift.delete` (o‘chirilgan smena — operator, kun, vaqt).',
  })
  @ApiOkResponse({ description: '`{ id, deleted: true }`' })
  @ApiForbiddenResponse({ description: 'Operator nazoratchi jamoasida emas' })
  @ApiNotFoundResponse({ description: 'Smena topilmadi' })
  async remove(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Ip() ip: string,
  ): Promise<{ id: string; deleted: true }> {
    const { before, ...result } = await sendRpc<{
      id: string;
      deleted: true;
      before?: ShiftAuditView;
    }>(
      this.lead,
      { cmd: OPERATOR_SHIFT_RPC.DELETE },
      { id, scope: await this.scope(user) },
    );
    // o‘chirilgan smena (operator, kun, vaqt) auditda qoladi
    await this.audit(user, OPERATOR_SHIFT_AUDIT.DELETE, id, ip, {
      before: before ?? null,
    });
    return result;
  }

  @Get('report')
  @ApiOperation({
    summary: 'Ish vaqti hisoboti: kechikishlar va tanaffuslar (operator, davr)',
    description:
      'Kelish — smena kunidagi birinchi «Ishda» holati; kechikish = kelish − smena boshi, faqat chegaradan oshsa ' +
      '(chegara — smena boshida amaldagi `late_threshold_minutes`, sukut 10). Tanaffus — smena ichidagi «Tanaffus» ' +
      'holatlari jami. Operator holati jurnalidan (`operator_state` o‘zgarishlari) hisoblanadi.',
  })
  @ApiOkResponse({ type: OperatorShiftReportDto })
  @ApiBadRequestResponse({ description: 'Davr noto‘g‘ri yoki 62 kundan uzun' })
  @ApiForbiddenResponse({ description: 'Operator nazoratchi jamoasida emas' })
  @ApiServiceUnavailableResponse({ description: 'Jamoa ma’lumoti olinmadi' })
  async report(
    @CurrentUser() user: JwtUser,
    @Query() query: OperatorShiftQueryDto,
  ): Promise<OperatorShiftReportDto> {
    const payload: OperatorShiftListRpc = {
      query,
      scope: await this.scope(user),
    };
    return sendRpc(this.lead, { cmd: OPERATOR_SHIFT_RPC.REPORT }, payload);
  }

  @Get('report/csv')
  @ApiOperation({
    summary: 'Xuddi shu hisobot CSV da (UTF-8 BOM, «;»)',
    description:
      'Har smena bir qator, har operator oxirida «Jami». Yuklab olish auditga yoziladi (`operator.shift.export`); ' +
      'audit yozilmasa fayl berilmaydi.',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'CSV fayl: `operator-shifts_<from>_<to>.csv`',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiBadRequestResponse({ description: 'Davr noto‘g‘ri' })
  @ApiForbiddenResponse({
    description:
      'Rol yoki jamoa mos emas; cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q',
  })
  @ApiServiceUnavailableResponse({
    description: 'Jamoa olinmadi yoki audit yozilmadi',
  })
  async csv(
    @CurrentUser() user: JwtUser,
    @Query() query: OperatorShiftQueryDto,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
    const payload: OperatorShiftListRpc = {
      query,
      scope: await this.scope(user),
    };
    const file = await sendRpc<{ fileName: string; content: string }>(
      this.lead,
      { cmd: OPERATOR_SHIFT_RPC.REPORT_CSV },
      payload,
    );
    const audited = await writeAudit(this.identity, {
      actorId: user.sub,
      action: OPERATOR_SHIFT_AUDIT.EXPORT,
      entityType: OPERATOR_SHIFT_AUDIT.REPORT_ENTITY,
      entityId: `${query.from}_${query.to}`,
      meta: { ...query, format: 'csv' },
      ip,
    });
    if (!audited)
      throw new ServiceUnavailableException(
        'Audit yozilmadi — eksport hozir ochilmaydi, qayta urinib ko‘ring',
      );
    csvHeaders(res, file.fileName);
    return new StreamableFile(Buffer.from(file.content, 'utf8'));
  }
}

/**
 * BE-88 (OPR-9): operator o‘z smenalari va hisobotini ko‘radi — operator ID faqat tokendan. `operatorId` boshqa
 * operator bo‘lsa — 403 (TC3).
 */
@ApiTags('operator')
@ApiBearerAuth()
@Roles(Role.OPERATOR_LEAD)
@Controller('operator/shifts')
export class OperatorShiftsController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  private own(
    user: JwtUser,
    query: OperatorShiftQueryDto,
  ): OperatorShiftListRpc {
    if (query.operatorId && query.operatorId !== user.sub)
      throw new ForbiddenException(OTHER_OPERATOR);
    return {
      query: { from: query.from, to: query.to, operatorId: user.sub },
      scope: [user.sub],
    };
  }

  @Get()
  @ApiOperation({ summary: 'Mening smenalarim (davr)' })
  @ApiOkResponse({ type: [OperatorShiftDto] })
  @ApiBadRequestResponse({ description: 'Davr noto‘g‘ri' })
  @ApiForbiddenResponse({ description: 'Boshqa operator so‘raldi' })
  async list(
    @CurrentUser() user: JwtUser,
    @Query() query: OperatorShiftQueryDto,
  ): Promise<OperatorShiftDto[]> {
    return sendRpc(
      this.lead,
      { cmd: OPERATOR_SHIFT_RPC.LIST },
      this.own(user, query),
    );
  }

  @Get('report')
  @ApiOperation({
    summary: 'Mening ish vaqti hisobotim: kechikishlar va tanaffuslar',
    description:
      'Faqat o‘zi (ID tokendan); `operatorId` boshqa operator — 403.',
  })
  @ApiOkResponse({ type: OperatorShiftReportDto })
  @ApiBadRequestResponse({ description: 'Davr noto‘g‘ri' })
  @ApiForbiddenResponse({ description: 'Boshqa operator hisoboti so‘raldi' })
  async report(
    @CurrentUser() user: JwtUser,
    @Query() query: OperatorShiftQueryDto,
  ): Promise<OperatorShiftReportDto> {
    return sendRpc(
      this.lead,
      { cmd: OPERATOR_SHIFT_RPC.REPORT },
      this.own(user, query),
    );
  }
}
