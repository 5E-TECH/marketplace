import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Ip,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AddPhoneNumberDto,
  CallReportDto,
  CallReportQueryDto,
  CurrentUser,
  JwtUser,
  PHONE_NUMBER_AUDIT,
  PHONE_NUMBER_RPC,
  PhoneNumberDto,
  PhoneNumberListDto,
  PhoneNumberListQueryDto,
  PhoneNumberSettingDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdatePhoneNumberDto,
  UpdatePhoneNumberSettingDto,
} from '@app/common';
import { writeAudit } from '../admin/audit-write';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/** Auditdagi holat: ko‘rsatkichlarsiz (ular vaqt bilan o‘zgaradi). */
const auditView = ({ number, provider, status, spam }: PhoneNumberDto) => ({
  number,
  provider,
  status,
  spam: spam && { source: spam.source, reason: spam.reason },
});
const settingView = ({
  minAnswerPercent,
  windowDays,
  minCalls,
}: PhoneNumberSettingDto) => ({ minAnswerPercent, windowDays, minCalls });

/** BE-93 (TEL-15): telefoniya hisoboti — BE-15 `GET /calls` bilan bir xil manba va rollar. */
@ApiTags('calls')
@ApiBearerAuth()
@Controller('calls')
export class CallReportController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get('report')
  @Roles(Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Telefoniya hisoboti: qo‘ng‘iroqlar soni, javob foizi, o‘rtacha davomiylik (TEL-15)',
    description:
      'Davr — Toshkent kunlari (sukut — oxirgi 7 kun, ko‘pi bilan 366). `groupBy`: NUMBER (har raqam bo‘yicha javob ' +
      'foizi, sukut), DAY, OPERATOR, CHANNEL. `totals.calls` — shu davr va operator bo‘yicha `GET /calls` dagi `total`.',
  })
  @ApiOkResponse({ type: CallReportDto })
  @ApiBadRequestResponse({ description: 'Davr yoki kesim noto‘g‘ri' })
  report(@Query() query: CallReportQueryDto): Promise<CallReportDto> {
    return sendRpc(this.lead, { cmd: PHONE_NUMBER_RPC.REPORT }, { query });
  }
}

/** BE-93 (TEL-15; T4 `phone_number`): chiquvchi raqamlar to‘plami. Har o‘zgarish auditda (`entityType=PhoneNumber`). */
@ApiTags('calls')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/phone-numbers')
export class AdminPhoneNumbersController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Raqamlar to‘plami: holat, spam belgisi, javob foizi',
    description:
      'Ishlatiladigan raqamlar (`usable`) qo‘ng‘iroqlarda navbat bilan tanlanadi. `replacementEnabled: false` — ' +
      'provayderda almashtirish hali ulanmagan (EQ-02): past raqam faqat spam deb belgilanadi.',
  })
  @ApiOkResponse({ type: PhoneNumberListDto })
  list(@Query() query: PhoneNumberListQueryDto): Promise<PhoneNumberListDto> {
    return sendRpc(
      this.lead,
      { cmd: PHONE_NUMBER_RPC.LIST },
      { replaced: query?.replaced === 'true' },
    );
  }

  @Post()
  @ApiOperation({ summary: 'Raqam qo‘shish (darhol navbatga kiradi)' })
  @ApiCreatedResponse({ type: PhoneNumberDto })
  @ApiBadRequestResponse({ description: 'Raqam +998XXXXXXXXX emas' })
  @ApiConflictResponse({
    description: 'PHONE_NUMBER_EXISTS — raqam to‘plamda bor',
  })
  async add(
    @Body() dto: AddPhoneNumberDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<PhoneNumberDto> {
    const added = await sendRpc<PhoneNumberDto>(
      this.lead,
      { cmd: PHONE_NUMBER_RPC.ADD },
      { dto, actorId: String(admin.sub) },
    );
    await this.audit(admin, PHONE_NUMBER_AUDIT.ADD, added.id, ip, {
      after: auditView(added),
    });
    return added;
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Holat (ACTIVE, INACTIVE) va spam belgisi',
    description:
      'Kamida bitta maydon. `spam: false` — belgi olinadi va javob foizi shu paytdan qaytadan hisoblanadi.',
  })
  @ApiOkResponse({ type: PhoneNumberDto })
  @ApiBadRequestResponse({ description: 'O‘zgarish berilmagan yoki noto‘g‘ri' })
  @ApiNotFoundResponse({ description: 'Raqam yo‘q' })
  @ApiConflictResponse({
    description:
      'PHONE_NUMBER_REPLACED — almashtirilgan raqam o‘zgartirilmaydi; PHONE_NUMBER_REPLACING — hozir almashtirilmoqda',
  })
  async update(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdatePhoneNumberDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<PhoneNumberDto> {
    const { before, after } = await sendRpc<{
      before: PhoneNumberDto;
      after: PhoneNumberDto;
    }>(this.lead, { cmd: PHONE_NUMBER_RPC.UPDATE }, { id, dto });
    await this.audit(admin, PHONE_NUMBER_AUDIT.UPDATE, id, ip, {
      before: auditView(before),
      after: auditView(after),
      reason: dto.reason ?? null,
    });
    return after;
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Raqamni to‘plamdan olib tashlash',
    description:
      'Eski qo‘ng‘iroqlar hisobotda qoladi; raqamni keyin qayta qo‘shish mumkin. O‘chirilgan raqam `TELEPHONY_CALLER_ID` da ' +
      'yozilgan bo‘lsa ham qo‘ng‘iroqlarda ishlatilmaydi.',
  })
  @ApiOkResponse({ schema: { example: { deleted: true } } })
  @ApiNotFoundResponse({ description: 'Raqam yo‘q' })
  @ApiConflictResponse({
    description: 'PHONE_NUMBER_REPLACED yoki PHONE_NUMBER_REPLACING',
  })
  async remove(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<{ deleted: boolean }> {
    const { deleted } = await sendRpc<{ deleted: PhoneNumberDto }>(
      this.lead,
      { cmd: PHONE_NUMBER_RPC.DELETE },
      { id },
    );
    await this.audit(admin, PHONE_NUMBER_AUDIT.DELETE, id, ip, {
      before: auditView(deleted),
    });
    return { deleted: true };
  }

  private audit(
    admin: JwtUser,
    action: string,
    entityId: string,
    ip: string,
    meta: Record<string, unknown>,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId: String(admin.sub),
      action,
      entityType: PHONE_NUMBER_AUDIT.ENTITY,
      entityId,
      meta,
      ip,
    });
  }
}

/** BE-93: tekshiruv chegarasi va davri [taklif, EQ-26] — admin ko‘radi, superadmin o‘zgartiradi (audit bilan). */
@ApiTags('admin-settings')
@ApiBearerAuth()
@Controller('admin/settings/phone-numbers')
export class AdminPhoneNumberSettingsController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Raqamlar tekshiruvi: javob foizi chegarasi va davri',
  })
  @ApiOkResponse({ type: PhoneNumberSettingDto })
  get(): Promise<PhoneNumberSettingDto> {
    return sendRpc(this.lead, { cmd: PHONE_NUMBER_RPC.SETTING_GET }, {});
  }

  @Put()
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Chegara va davrni o‘zgartirish (superadmin)',
    description:
      'Keyingi kunlik tekshiruvdan qo‘llanadi; mavjud spam belgilari o‘zgarmaydi. Auditda avvalgi va yangi qiymat.',
  })
  @ApiOkResponse({ type: PhoneNumberSettingDto })
  @ApiBadRequestResponse({ description: 'Qiymat chegaradan tashqari' })
  async set(
    @Body() dto: UpdatePhoneNumberSettingDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<PhoneNumberSettingDto> {
    const { before, after } = await sendRpc<{
      before: PhoneNumberSettingDto;
      after: PhoneNumberSettingDto;
    }>(
      this.lead,
      { cmd: PHONE_NUMBER_RPC.SETTING_SET },
      { dto, actorId: String(user.sub) },
    );
    await writeAudit(this.identity, {
      actorId: String(user.sub),
      action: PHONE_NUMBER_AUDIT.SETTINGS,
      entityType: PHONE_NUMBER_AUDIT.ENTITY,
      entityId: 'settings',
      meta: { before: settingView(before), after: settingView(after) },
      ip,
    });
    return after;
  }
}
