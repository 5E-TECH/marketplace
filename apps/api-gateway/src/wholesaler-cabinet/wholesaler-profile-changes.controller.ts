import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  HttpStatus,
  Inject,
  Ip,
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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  CurrentUser,
  isLeadBigintId,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WHOLESALER_CHANGE_MESSAGES,
  WHOLESALER_CHANGE_RPC,
  WholesalerChangeCancelResultDto,
  WholesalerChangeKind,
  WholesalerProfileDto,
  WholesalerRequisitesChangeDto,
  WholesalerRequisitesChangeViewDto,
} from '@app/common';
import { NOT_IMPLEMENTED } from '../leads/lead-stub';
import { ownWholesaler } from './own-wholesaler';
import {
  WHOLESALER_CHANGE_CANCEL_EXAMPLE,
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
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/profile')
export class WholesalerProfileChangesController {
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
