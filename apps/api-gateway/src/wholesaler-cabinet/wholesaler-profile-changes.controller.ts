import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  NotFoundException,
  NotImplementedException,
  Param,
  Post,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { firstValueFrom, timeout } from 'rxjs';
import {
  ACCOUNT_CHANGE_RPC,
  ACCOUNT_OTP_PURPOSE,
  AccountOtpIssueResult,
  AccountOtpVerifyResult,
  CurrentUser,
  isLeadBigintId,
  JwtUser,
  PhoneChangeConfirmResult,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WHOLESALER_CHANGE_MESSAGES,
  WHOLESALER_CHANGE_RPC,
  WholesalerBankAbortResult,
  WholesalerBankChangeDto,
  WholesalerBankChangeViewDto,
  WholesalerBankPreConfirmResult,
  WholesalerBankPrepareResult,
  WholesalerChangeCancelResultDto,
  WholesalerChangeChallengeDto,
  WholesalerChangeCodeDto,
  WholesalerChangeKind,
  WholesalerChangeStatus,
  WholesalerLoginPhoneChangedResult,
  WholesalerPhoneChangeDto,
  WholesalerPhoneChangeResultDto,
  WholesalerProfileDto,
  WholesalerRequisitesChangeDto,
  WholesalerRequisitesChangeViewDto,
} from '@app/common';
import { NOT_IMPLEMENTED } from '../leads/lead-stub';
import { isRejected } from './dispute-uploads';
import { ownWholesaler } from './own-wholesaler';
import {
  WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE,
  WHOLESALER_BANK_CHANGE_EXAMPLE,
  WHOLESALER_CHANGE_CANCEL_EXAMPLE,
  WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE,
  WHOLESALER_PHONE_CHANGE_RESULT_EXAMPLE,
  WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
} from './wholesaler.examples';

/** Kabinetdan rekvizit so‘rovi yoqilganmi (`on|off|true|false`); berilmasa — o‘chiq. */
export const REQUISITES_CHANGE_ENABLED_ENV =
  'WHOLESALER_REQUISITES_CHANGE_ENABLED';

/**
 * BE-25 13-tur (FE-23 §10): `POST /wholesaler/profile/requisites-change` bayroq bilan. Admin panelida rekvizit
 * so‘rovini ko‘rib chiqish oynasi hali yo‘q (FE-25): yoqilsa so‘rov `PENDING` da qolib ketadi, optovikning
 * «O‘zgartirish» tugmasi esa so‘rov ochiq turganda o‘chiq. Oyna chiqqach `on` qilinadi; o‘chiqda — 501 (frontend
 * «Bu amal hali ishlamaydi» deb ko‘rsatadi). Qaytarib olish va admin qarori — doim yoqiq.
 */
export function requisitesChangeEnabled(
  config: Pick<ConfigService, 'get'>,
): boolean {
  const flag = String(config.get<string>(REQUISITES_CHANGE_ENABLED_ENV) ?? '')
    .trim()
    .toLowerCase();
  return flag === 'on' || flag === 'true';
}

export const REQUISITES_CHANGE_DISABLED_MESSAGE =
  'Rekvizitlarni o‘zgartirish hozircha admin orqali — admin bilan bog‘laning';
export const PROFILE_IMPERSONATION_MESSAGE =
  'Impersonation rejimida profil o‘zgartirilmaydi';

/**
 * Profil o‘zgarishi — optovikning o‘z irodasi: superadmin «nomidan kirish» rejimida hech qaysi yozuv yo‘li ishlamaydi
 * (shartnoma imzosi kabi), har qanday RPC dan oldin.
 */
export function rejectProfileImpersonation(user: JwtUser): void {
  if (user.impersonatedBy)
    throw new ForbiddenException(PROFILE_IMPERSONATION_MESSAGE);
}

/**
 * Kirish raqami almashgach optovik yozuvidagi aloqa raqami (catalog `shop.phone`) best-effort yangilanadi — faqat eski
 * kirish raqamiga teng bo‘lsa [taklif]. catalog shu vaqtda javob bermasa — log, tasdiq javobi baribir 200.
 */
export const SHOP_PHONE_SYNC_TIMEOUT_MS = 3_000;

/** Audit uchun telefonning oxirgi 4 raqami (to‘liq raqam auditga yozilmaydi). */
export const phoneTail = (phone: string | null | undefined): string | null =>
  phone ? String(phone).slice(-4) : null;

/** Audit uchun hisob raqamining oxirgi 4 raqami (to‘liq hisob raqami auditga yozilmaydi). */
export const accountTail = (
  account: string | null | undefined,
): string | null => (account ? String(account).slice(-4) : null);

/**
 * Bank kodi yuborilmagach so‘rovni bekor qilish (best-effort) shuncha kutadi: asl xato tezroq qaytsin (frontend so‘rov
 * vaqti 15 s; uch RPC dan keyin).
 */
export const BANK_ABORT_TIMEOUT_MS = 3_000;

/** Audit uchun: so‘rovda hozirgidan boshqacha maydonlar (manzil null — o‘zgarmaydi). */
export function changedRequisites(
  view: Pick<
    WholesalerRequisitesChangeViewDto,
    'name' | 'directorName' | 'address'
  >,
  current: Pick<WholesalerProfileDto, 'name' | 'directorName' | 'address'>,
): string[] {
  const fields: string[] = [];
  if (view.name !== current.name) fields.push('name');
  if (view.directorName !== (current.directorName ?? ''))
    fields.push('directorName');
  if (view.address !== null && view.address !== (current.address ?? null))
    fields.push('address');
  return fields;
}

/**
 * BE-25 13-tur (FE-23 §10): optovik profilidan rekvizit va bank hisobini o‘zgartirish so‘rovi. Qiymat optovik yozuviga
 * faqat admin tasdig‘ida yoziladi (`POST /admin/wholesalers/{id}/bank-change|requisites-change/{requestId}/review`),
 * tasdiqlanguncha eskisi amal qiladi (to‘lovlar ham eski hisobga). Optovik JWT dan; so‘rov ID si boshqa optovikniki,
 * noma’lum yoki noto‘g‘ri — 404 «So‘rov topilmadi» (borligi oshkor qilinmaydi). Har yozuv — audit
 * (`entityType: Wholesaler`), to‘liq hisob raqamisiz.
 *
 * Holat: profil javobidagi `requisitesChangeRequest` / `bankChangeRequest` (kalitlar doim, yo‘q — null).
 *
 * Bank hisobi — ikki qadam: so‘rov (catalog, `AWAITING_CODE`) va kirish raqamiga SMS kod (identity), keyin kod bilan
 * tasdiq — so‘rov admin tekshiruviga (`PENDING`). Gatewayda tartib: catalog → identity (xato bo‘lsa catalog so‘rovi
 * bekor) va catalog tekshiruvi → identity kodi → catalog tasdig‘i.
 *
 * Kirish raqami (`phone-change`) — identity: kod yangi raqamga, tasdiqda hamma sessiyalar yopiladi; admin tasdig‘i yo‘q.
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/profile')
export class WholesalerProfileChangesController {
  private readonly logger = new Logger(WholesalerProfileChangesController.name);

  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  @Post('requisites-change')
  @ApiOperation({
    summary:
      'Rekvizit o‘zgarishi so‘rovi: nom, rahbar, manzil, asos hujjat (FE-23 §10)',
    description:
      'Faqat faol optovik. `WHOLESALER_REQUISITES_CHANGE_ENABLED` o‘chiq (sukut) — 501 (admin panelida ko‘rib chiqish ' +
      'oynasi chiqquncha) [taklif]. STIR o‘zgarmaydi: tanada `tin` — 400. `address` berilmasa yoki bo‘sh — manzil ' +
      'o‘zgarmaydi (javobda null). `documentId` — oldin `POST /wholesaler/documents` (KYC) bilan yuklangan o‘z yopiq ' +
      'hujjati; boshqasi — 400 `details[documentId]`. Qiymatlar hozirgisi bilan bir xil va hujjatsiz — 400; bir xil + ' +
      'hujjat — so‘rov bo‘ladi. Ochiq (`PENDING`) so‘rov bor — 409 `CHANGE_REQUEST_PENDING`; bir soatda 5 tadan ortiq — ' +
      '429. Yangi so‘rov rad etilgan eski so‘rovni kabinetdan yopadi. Superadmin «nomidan kirish» — 403. Audit ' +
      '`wholesaler.requisites-change.request` (o‘zgargan maydon nomlari).',
  })
  @ApiCreatedResponse({
    type: WholesalerRequisitesChangeViewDto,
    example: WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'Nom yoki rahbar yo‘q, `tin` yuborilgan, asos hujjat topilmadi (`details[documentId]`), o‘zgarish yo‘q',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q yoki faol emas; «nomidan kirish» rejimi',
  })
  @ApiConflictResponse({
    description: 'Oldingi so‘rov hali tekshiruvda (`CHANGE_REQUEST_PENDING`)',
  })
  @ApiTooManyRequestsResponse({
    description: 'Bir soatda 5 tadan ortiq so‘rov (`RATE_LIMITED`)',
  })
  @ApiResponse({
    status: HttpStatus.NOT_IMPLEMENTED,
    description:
      'Kabinetdan rekvizit so‘rovi hali yoqilmagan (`NOT_IMPLEMENTED`) — admin orqali',
  })
  async requestRequisitesChange(
    @Body() dto: WholesalerRequisitesChangeDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerRequisitesChangeViewDto> {
    if (!requisitesChangeEnabled(this.config))
      throw new NotImplementedException({
        message: REQUISITES_CHANGE_DISABLED_MESSAGE,
        errorCode: NOT_IMPLEMENTED,
      });
    rejectProfileImpersonation(user);
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    const view = await sendRpc<WholesalerRequisitesChangeViewDto>(
      this.catalog,
      { cmd: WHOLESALER_CHANGE_RPC.REQUISITES_CREATE },
      { ownerUserId: user.sub, dto },
    );
    this.audit(
      user.sub,
      'wholesaler.requisites-change.request',
      wholesaler.id,
      ip,
      {
        requestId: view.id,
        fields: changedRequisites(view, wholesaler),
        hasDocument: !!view.file,
      },
    );
    return view;
  }

  @Delete('requisites-change/:id')
  @ApiOperation({
    summary: 'Rekvizit so‘rovini qaytarib olish yoki rad etilganini yopish',
    description:
      'Tekshiruvdagi (`PENDING`) so‘rov — `CANCELLED`; rad etilgani (`REJECTED`) — kabinetdan yopiladi (holati ' +
      'o‘zgarmaydi). Takror — o‘sha javob. Tasdiqlangani — 409 `CHANGE_REQUEST_CLOSED`. Boshqa optovikniki, noma’lum ' +
      'yoki noto‘g‘ri ID — 404. Har qanday holatdagi optovik (to‘xtatilgan ham). Audit `wholesaler.requisites-change.cancel`.',
  })
  @ApiOkResponse({
    type: WholesalerChangeCancelResultDto,
    example: WHOLESALER_CHANGE_CANCEL_EXAMPLE,
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q; «nomidan kirish» rejimi',
  })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'So‘rov tasdiqlangan — bekor qilib bo‘lmaydi (`CHANGE_REQUEST_CLOSED`)',
  })
  cancelRequisitesChange(
    @Param('id') id: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerChangeCancelResultDto> {
    return this.cancel(WholesalerChangeKind.REQUISITES, id, user, ip);
  }

  @Post('bank-change')
  // SMS pul turadi: `POST /auth/otp/send` bilan bir xil IP chegarasi; catalog da yana soatiga 5 so‘rov
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Bank hisobini o‘zgartirish, 1-qadam: yangi hisob va bank xati — kirish raqamiga SMS kod (FE-23 §10)',
    description:
      'Faqat faol optovik. Avval so‘rov tekshiriladi (SMS sarflanmasin): MFO 5 raqam, hisob 20 raqam, hozirgi hisob ' +
      'bilan bir xil — 400 `details[bankAccount]`; `documentId` — oldin `POST /wholesaler/documents` (KYC) bilan ' +
      'yuklangan o‘z yopiq hujjati, yo‘q yoki boshqasi — 400 `details[documentId]`; tekshiruvdagi (`PENDING`) bank ' +
      'so‘rovi bor — 409 `CHANGE_REQUEST_PENDING`; bir soatda 5 tadan ortiq — 429. Keyin 6 raqamli kod optovikning ' +
      'o‘z kirish raqamiga (5 daqiqa, `sentTo` — o‘sha raqam to‘liq). Kod kutayotgan eski so‘rov (va uning kodi) ' +
      'almashtiriladi — «Qayta yuborish» va «Orqaga → Davom» shu yo‘lni qayta chaqiradi (409 emas). Kod yuborilmasa ' +
      '(identity xatosi) so‘rov bekor bo‘ladi va xato o‘zgarmay qaytadi. [taklif] Kirish raqami oxirgi 72 soatda ' +
      'almashtirilgan — 409 `RECENT_PHONE_CHANGE`. Shu raqamga 3 marta xato kod — 15 daqiqa 423. Superadmin ' +
      '«nomidan kirish» — 403. Hisob hali o‘zgarmaydi: tasdiqlangan kod bilan so‘rov admin tekshiruviga tushadi, ' +
      'to‘lovlar admin tasdiqlaguncha eski hisobga.',
  })
  @ApiCreatedResponse({
    type: WholesalerChangeChallengeDto,
    example: WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'Bank nomi, MFO yoki hisob formati; hozirgi hisob (`details[bankAccount]`); bank xati yo‘q yoki topilmadi ' +
      '(`details[documentId]`)',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q yoki faol emas; «nomidan kirish» rejimi',
  })
  @ApiConflictResponse({
    description:
      'Oldingi bank so‘rovi hali tekshiruvda (`CHANGE_REQUEST_PENDING`); kirish raqami yaqinda almashtirilgan ' +
      '(`RECENT_PHONE_CHANGE`)',
  })
  @ApiResponse({
    status: HttpStatus.LOCKED,
    description:
      '`OTP_BLOCKED` — 3 xato koddan keyin 15 daqiqa; `retryAfterSeconds`, `Retry-After`',
  })
  @ApiTooManyRequestsResponse({
    description:
      'Daqiqada 3 tadan yoki soatda 5 tadan ortiq so‘rov (`RATE_LIMITED`)',
  })
  async requestBankChange(
    @Body() dto: WholesalerBankChangeDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerChangeChallengeDto> {
    rejectProfileImpersonation(user);
    await ownWholesaler(this.catalog, user, { active: true });
    // avval catalog: 400/409/429 SMS sarflamaydi
    const { requestId } = await sendRpc<WholesalerBankPrepareResult>(
      this.catalog,
      { cmd: WHOLESALER_CHANGE_RPC.BANK_PREPARE },
      { ownerUserId: user.sub, dto },
    );
    let sent: AccountOtpIssueResult;
    try {
      sent = await sendRpc<AccountOtpIssueResult>(
        this.identity,
        { cmd: ACCOUNT_CHANGE_RPC.OTP_ISSUE },
        { userId: user.sub, purpose: ACCOUNT_OTP_PURPOSE.BANK_CHANGE },
      );
    } catch (error) {
      // kod yuborilmadi (409, 423, identity javob bermadi) — so‘rov kod kutib qolmasin
      await this.abortBankChange(user.sub, requestId);
      throw error;
    }
    return { requestId, sentTo: sent.sentTo, expiresAt: sent.expiresAt };
  }

  @Post('bank-change/:id/confirm')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Bank hisobini o‘zgartirish, 2-qadam: SMS kod — so‘rov admin tekshiruviga (PENDING)',
    description:
      'Kod to‘g‘ri — so‘rov admin tekshiruviga tushadi (`PENDING`), adminlarga kabinet xabari; javob — profil ' +
      '`bankChangeRequest` shakli. Hisob admin tasdiqlaguncha o‘zgarmaydi (to‘lovlar eski hisobga). Kod ' +
      'tekshirilishidan oldin so‘rov tekshiriladi (kod behuda sarflanmasin): boshqa optovikniki, noma’lum yoki ' +
      'noto‘g‘ri ID — 404; bekor qilingan yoki yangi kod so‘ralgan — 410; ko‘rib chiqilgan — 409. Allaqachon `PENDING` ' +
      '(javob yo‘qolib, tasdiq qayta yuborilgan) — o‘sha so‘rov, kod qayta tekshirilmaydi. Kod noto‘g‘ri — 400 ' +
      '`OTP_INVALID` (`attemptsLeft`); muddati o‘tgan — 410 `OTP_EXPIRED`; 3-xato — 423. Faqat faol optovik; ' +
      '«nomidan kirish» — 403. Audit `wholesaler.bank-change.request` (hisobning faqat oxirgi 4 raqami).',
  })
  @ApiCreatedResponse({
    type: WholesalerBankChangeViewDto,
    example: WHOLESALER_BANK_CHANGE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description: 'Kod noto‘g‘ri (`OTP_INVALID`, `attemptsLeft`)',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q yoki faol emas; «nomidan kirish» rejimi',
  })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description: 'So‘rov allaqachon ko‘rib chiqilgan (`CHANGE_REQUEST_CLOSED`)',
  })
  @ApiGoneResponse({
    description:
      'Kod muddati o‘tgan, yangi kod so‘ralgan yoki so‘rov bekor qilingan (`OTP_EXPIRED`) — qayta so‘rang',
  })
  @ApiResponse({
    status: HttpStatus.LOCKED,
    description: '`OTP_BLOCKED` — 3 xato koddan keyin 15 daqiqa',
  })
  @ApiTooManyRequestsResponse({ description: 'Daqiqada 5 tadan ortiq urinish' })
  async confirmBankChange(
    @Param('id') id: string,
    @Body() dto: WholesalerChangeCodeDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerBankChangeViewDto> {
    rejectProfileImpersonation(user);
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    // juda katta yoki raqam emas — catalog ga yetmaydi (500 emas)
    if (!isLeadBigintId(id))
      throw new NotFoundException(WHOLESALER_CHANGE_MESSAGES.NOT_FOUND);
    const ref = { ownerUserId: user.sub, requestId: id };
    const pre = await sendRpc<WholesalerBankPreConfirmResult>(
      this.catalog,
      { cmd: WHOLESALER_CHANGE_RPC.BANK_PRE_CONFIRM },
      ref,
    );
    // javob yo‘qolib qayta yuborilgan tasdiq: kod allaqachon ishlatilgan — o‘sha so‘rov, auditsiz
    if (pre?.state === WholesalerChangeStatus.PENDING) return pre.view;
    await sendRpc<AccountOtpVerifyResult>(
      this.identity,
      { cmd: ACCOUNT_CHANGE_RPC.OTP_VERIFY },
      {
        userId: user.sub,
        purpose: ACCOUNT_OTP_PURPOSE.BANK_CHANGE,
        code: dto.code,
      },
    );
    // kod ishlatildi; shu orada yangi kod so‘ralgan yoki bekor qilingan bo‘lsa — catalog 410
    let view: WholesalerBankChangeViewDto;
    try {
      view = await sendRpc<WholesalerBankChangeViewDto>(
        this.catalog,
        { cmd: WHOLESALER_CHANGE_RPC.BANK_CONFIRM },
        ref,
      );
    } catch (error) {
      // javob kelmadi (500, 504) — so‘rov tekshiruvga tushgan bo‘lishi mumkin: holat «noma’lum» auditda va logda
      if (!isRejected(error)) {
        this.logger.warn(
          `bank so‘rovi ${id} tasdig‘i natijasi noma’lum (foydalanuvchi ${user.sub}, optovik ${wholesaler.id}) — ` +
            `${(error as Error)?.message}`,
        );
        this.audit(
          user.sub,
          'wholesaler.bank-change.request',
          wholesaler.id,
          ip,
          { requestId: id, unknown: true },
        );
      }
      throw error;
    }
    this.audit(user.sub, 'wholesaler.bank-change.request', wholesaler.id, ip, {
      requestId: view.id,
      fromLast4: accountTail(wholesaler.bankAccount),
      toLast4: accountTail(view.bankAccount),
      mfo: view.bankMfo,
    });
    return view;
  }

  @Delete('bank-change/:id')
  @ApiOperation({
    summary: 'Bank hisobi so‘rovini qaytarib olish yoki rad etilganini yopish',
    description:
      'Kod kutayotgan yoki tekshiruvdagi so‘rov — `CANCELLED`; rad etilgani — kabinetdan yopiladi. Takror — o‘sha ' +
      'javob. Tasdiqlangani — 409. Boshqa optovikniki, noma’lum yoki noto‘g‘ri ID — 404. Har qanday holatdagi optovik. ' +
      'Audit `wholesaler.bank-change.cancel`.',
  })
  @ApiOkResponse({
    type: WholesalerChangeCancelResultDto,
    example: WHOLESALER_CHANGE_CANCEL_EXAMPLE,
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q; «nomidan kirish» rejimi',
  })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'So‘rov tasdiqlangan — bekor qilib bo‘lmaydi (`CHANGE_REQUEST_CLOSED`)',
  })
  cancelBankChange(
    @Param('id') id: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerChangeCancelResultDto> {
    return this.cancel(WholesalerChangeKind.BANK, id, user, ip);
  }

  @Post('phone-change')
  // SMS pul turadi: `POST /auth/otp/send` bilan bir xil IP chegarasi; identity da yana soatiga 5 so‘rov
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Kirish raqamini almashtirish, 1-qadam: yangi raqamga SMS kod (FE-23 §10)',
    description:
      'Kod YANGI raqamga (5 daqiqa), `sentTo` — o‘sha raqam. Optovikning har qanday holatida (hisob xavfsizligi), ' +
      'lekin superadmin «nomidan kirish» rejimida — 403. Raqam `+998` va 9 raqam; operator ro‘yxatda bo‘lmasa — 400 ' +
      '`PHONE_OPERATOR_INVALID`; hozirgi raqam — 400; boshqa hisobniki — 409 `PHONE_ALREADY_REGISTERED`. Kutayotgan ' +
      'eski so‘rov (va uning kodi) bekor bo‘ladi — «Qayta yuborish» shu yo‘lni qayta chaqiradi. Shu raqamga 3 marta ' +
      'xato kod — 15 daqiqa 423. Bir soatda 5 tadan ortiq so‘rov — 429. Kod faqat shu foydalanuvchiniki: boshqa ' +
      'hisob shu raqamni so‘rasa ham kodi va xato hisobi alohida. [taklif, 99-savol] Eski raqamga kod so‘ralmaydi ' +
      '(frontendda bitta kod oynasi).',
  })
  @ApiCreatedResponse({
    type: WholesalerChangeChallengeDto,
    example: WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'Raqam formati, operator (`PHONE_OPERATOR_INVALID`) yoki hozirgi raqam — `details[phone]`',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q; «nomidan kirish» rejimi',
  })
  @ApiConflictResponse({
    description:
      'Raqam boshqa hisobga biriktirilgan (`PHONE_ALREADY_REGISTERED`)',
  })
  @ApiResponse({
    status: HttpStatus.LOCKED,
    description:
      '`OTP_BLOCKED` — shu raqamga 3 xato koddan keyin 15 daqiqa; `retryAfterSeconds`, `Retry-After`',
  })
  @ApiTooManyRequestsResponse({
    description:
      'Daqiqada 3 tadan yoki soatda 5 tadan ortiq so‘rov (`RATE_LIMITED`)',
  })
  async requestPhoneChange(
    @Body() dto: WholesalerPhoneChangeDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerChangeChallengeDto> {
    rejectProfileImpersonation(user);
    await ownWholesaler(this.catalog, user);
    const challenge = await sendRpc<WholesalerChangeChallengeDto>(
      this.identity,
      { cmd: ACCOUNT_CHANGE_RPC.PHONE_CHANGE_REQUEST },
      { userId: user.sub, phone: dto.phone },
    );
    return {
      requestId: challenge.requestId,
      sentTo: challenge.sentTo,
      expiresAt: challenge.expiresAt,
    };
  }

  @Post('phone-change/:id/confirm')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Kirish raqamini almashtirish, 2-qadam: SMS kod — raqam almashadi, hamma sessiyalar yopiladi',
    description:
      'Kod to‘g‘ri — kirish raqami almashadi, eski raqam bilan kirib bo‘lmaydi; `auth_version` +1 (hamma access ' +
      'token, shu so‘rovniki ham, darhol yaroqsiz) va hamma refresh sessiyalar (shu qurilma ham) yopiladi. Javobdan ' +
      'keyin frontend `POST /auth/logout` (eskirgan token bilan ham ishlaydi) va `/login`. Javob yo‘qolib, tasdiq ' +
      'qayta yuborilsa — 401 (token o‘lgan): bu kutilgan holat, raqam almashgan — yangi raqam bilan kiring. ' +
      'Optovik yozuvidagi aloqa raqami (`phone`) eski kirish raqamiga teng bo‘lsa, u ham yangilanadi [taklif]. ' +
      'Xatolar: boshqaning, noma’lum yoki noto‘g‘ri ID — 404; kod noto‘g‘ri — 400 `OTP_INVALID` (`attemptsLeft`); ' +
      'muddati o‘tgan yoki yangi kod so‘ralgan — 410 `OTP_EXPIRED`; 3-xato — 423; raqam shu orada boshqa hisobga ' +
      'biriktirilgan — 409 `PHONE_ALREADY_REGISTERED` (kod ishlatilmaydi). «Nomidan kirish» — 403. Audit ' +
      '`wholesaler.phone.change` (raqamlarning faqat oxirgi 4 raqami).',
  })
  @ApiOkResponse({
    type: WholesalerPhoneChangeResultDto,
    example: WHOLESALER_PHONE_CHANGE_RESULT_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description: 'Kod noto‘g‘ri (`OTP_INVALID`, `attemptsLeft`)',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q; «nomidan kirish» rejimi',
  })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'Raqam shu orada boshqa hisobga biriktirilgan (`PHONE_ALREADY_REGISTERED`)',
  })
  @ApiGoneResponse({
    description:
      'Kod muddati o‘tgan yoki yangi kod so‘ralgan (`OTP_EXPIRED`) — qayta so‘rang',
  })
  @ApiResponse({
    status: HttpStatus.LOCKED,
    description: '`OTP_BLOCKED` — 3 xato koddan keyin 15 daqiqa',
  })
  @ApiTooManyRequestsResponse({ description: 'Daqiqada 5 tadan ortiq urinish' })
  async confirmPhoneChange(
    @Param('id') id: string,
    @Body() dto: WholesalerChangeCodeDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerPhoneChangeResultDto> {
    rejectProfileImpersonation(user);
    const wholesaler = await ownWholesaler(this.catalog, user);
    // juda katta yoki raqam emas — identity ga yetmaydi (500 emas)
    if (!isLeadBigintId(id))
      throw new NotFoundException(WHOLESALER_CHANGE_MESSAGES.NOT_FOUND);
    let changed: PhoneChangeConfirmResult;
    try {
      changed = await sendRpc<PhoneChangeConfirmResult>(
        this.identity,
        { cmd: ACCOUNT_CHANGE_RPC.PHONE_CHANGE_CONFIRM },
        { userId: user.sub, requestId: id, code: dto.code },
      );
    } catch (error) {
      // javob kelmadi (500, 504) — raqam almashgan bo‘lishi mumkin: aloqa raqami (`shop.phone`) yangilanmadi
      if (!isRejected(error)) {
        this.logger.warn(
          `kirish raqami almashuvi ${id} natijasi noma’lum (foydalanuvchi ${user.sub}, optovik ${wholesaler.id}): ` +
            `raqam almashgan bo‘lsa, optovik aloqa raqamini (shop.phone) qo‘lda tekshiring — ${(error as Error)?.message}`,
        );
        this.audit(user.sub, 'wholesaler.phone.change', wholesaler.id, ip, {
          requestId: id,
          unknown: true,
        });
      }
      throw error;
    }
    const shopPhoneUpdated = await this.syncShopPhone(user.sub, changed);
    this.audit(user.sub, 'wholesaler.phone.change', wholesaler.id, ip, {
      requestId: id,
      fromTail: phoneTail(changed.previousPhone),
      toTail: phoneTail(changed.phone),
      shopPhoneUpdated,
    });
    return { phone: changed.phone };
  }

  /**
   * [taklif] Optovik yozuvidagi aloqa raqami — faqat eski kirish raqamiga teng bo‘lsa (o‘zi ro‘yxatdan o‘tganda shu
   * raqam ko‘chirilgan; eski SIM boshqaga o‘tgan bo‘lsa to‘lov SMS lari begonaga ketmasin). Admin alohida yozgan
   * raqamga tegilmaydi. Natija: yangilandimi; null — catalog javob bermadi (log).
   */
  private async syncShopPhone(
    ownerUserId: string,
    changed: PhoneChangeConfirmResult,
  ): Promise<boolean | null> {
    try {
      const result = await firstValueFrom(
        this.catalog
          .send<WholesalerLoginPhoneChangedResult>(
            { cmd: WHOLESALER_CHANGE_RPC.LOGIN_PHONE_CHANGED },
            {
              ownerUserId,
              oldPhone: changed.previousPhone,
              newPhone: changed.phone,
            },
          )
          .pipe(timeout(SHOP_PHONE_SYNC_TIMEOUT_MS)),
      );
      return result?.updated === true;
    } catch (error) {
      this.logger.warn(
        `optovik aloqa raqami yangilanmadi (foydalanuvchi ${ownerUserId}): ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /**
   * Bank kodi yuborilmadi — kod kutayotgan so‘rov bekor (`OTP_NOT_SENT`). Best-effort, qisqa kutish: asl xato
   * foydalanuvchiga qaytadi; bekor bo‘lmasa ham keyingi so‘rov uni almashtiradi, kechikib kelgan kod esa catalog
   * tekshiruvida 410 oladi (bu so‘rov ochiq qolsa ham kodsiz tasdiqlanmaydi).
   */
  private async abortBankChange(
    ownerUserId: string,
    requestId: string,
  ): Promise<void> {
    try {
      await firstValueFrom(
        this.catalog
          .send<WholesalerBankAbortResult>(
            { cmd: WHOLESALER_CHANGE_RPC.BANK_ABORT },
            { ownerUserId, requestId },
          )
          .pipe(timeout(BANK_ABORT_TIMEOUT_MS)),
      );
    } catch (error) {
      this.logger.warn(
        `bank so‘rovi ${requestId} bekor qilinmadi (kod yuborilmagan): ${(error as Error)?.message}`,
      );
    }
  }

  /** Qaytarib olish: ochiq so‘rov — bekor, rad etilgani — yopiladi (catalog). To‘xtatilgan optovik ham qila oladi. */
  private async cancel(
    kind: WholesalerChangeKind,
    id: string,
    user: JwtUser,
    ip: string | undefined,
  ): Promise<WholesalerChangeCancelResultDto> {
    rejectProfileImpersonation(user);
    const wholesaler = await ownWholesaler(this.catalog, user);
    // juda katta yoki raqam emas — bazaga yetmaydi (500 emas)
    if (!isLeadBigintId(id))
      throw new NotFoundException(WHOLESALER_CHANGE_MESSAGES.NOT_FOUND);
    const result = await sendRpc<WholesalerChangeCancelResultDto>(
      this.catalog,
      { cmd: WHOLESALER_CHANGE_RPC.CANCEL },
      { ownerUserId: user.sub, kind, requestId: id },
    );
    this.audit(
      user.sub,
      kind === WholesalerChangeKind.BANK
        ? 'wholesaler.bank-change.cancel'
        : 'wholesaler.requisites-change.cancel',
      wholesaler.id,
      ip,
      { requestId: result.id, status: result.status },
    );
    return result;
  }

  /** Audit (fire-and-forget): optovik yozuvi bo‘yicha, admin «Tarix» ida ko‘rinadi. */
  private audit(
    actorId: string,
    action: string,
    entityId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): void {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId,
        action,
        entityType: 'Wholesaler',
        entityId,
        meta: { ...meta, ip: ip ?? null },
      },
    ).catch(() => undefined);
  }
}
