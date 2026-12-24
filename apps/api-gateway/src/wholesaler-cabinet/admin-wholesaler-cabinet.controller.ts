import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Param,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  JwtUser,
  LinkWholesalerOwnerDto,
  ReviewWholesalerChangeDto,
  ReviewWholesalerDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SignedLinkDto,
  WHOLESALER_CABINET_RPC as RPC,
  WHOLESALER_CHANGE_RPC,
  WholesalerChangeKind,
  WholesalerChangeReviewResult,
  WholesalerDocumentDto,
  WholesalerDocumentRecord,
  WholesalerDto,
  WholesalerProfileDto,
  WholesalerRecord,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { isRejected } from './dispute-uploads';
import { linkWholesalerOwner } from './link-owner';
import { SignedLinkService } from './signed-link';
import { publicDocument } from './wholesaler-cabinet.controller';
import { adminWholesaler } from './wholesaler-views';

/** Hujjatni «ko‘rgan» deb belgilaydigan rollar (FE-23 §2) [taklif]. */
const DOCUMENT_REVIEWER_ROLES: ReadonlySet<Role> = new Set([
  Role.ADMIN,
  Role.SUPERADMIN,
]);

/**
 * BE-30 (OPT-1): admin o‘zi ro‘yxatdan o‘tgan optovikni tasdiqlaydi yoki rad etadi, admin kiritgan optovikka kabinet
 * egasini bog‘laydi (SMS kod bilan kiradi), hujjatlar va elektron shartnomani imzolangan havola bilan ko‘radi.
 * BE-25 13-tur (FE-23 §10, FE-25 §8): optovik kabinetdan so‘ragan bank hisobi va rekvizit o‘zgarishiga qaror.
 * Har amal audit jurnaliga yoziladi (ADM-6).
 */
@ApiTags('admin-wholesalers')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/wholesalers')
export class AdminWholesalerCabinetController {
  private readonly logger = new Logger(AdminWholesalerCabinetController.name);

  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly links: SignedLinkService,
  ) {}

  @Post(':id/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'O‘zi ro‘yxatdan o‘tgan optovik: tasdiq (ACTIVE), rad (REJECTED, sabab majburiy) yoki qo‘shimcha hujjat so‘rash',
    description:
      '`REQUEST_DOCUMENTS` (FE-23 §2): holat `PENDING` qoladi, `documentRequest {note, at}` yoziladi (takror — yangilanadi), ' +
      'optovik yangi KYC hujjat yuklaganda, tasdiq yoki radda yopiladi. Audit: `wholesaler.review` yoki ' +
      '`wholesaler.document-request`. Tasdiq va radda `statusChangedAt`, `statusChangedBy` (shu admin).',
  })
  @ApiOkResponse({ type: WholesalerProfileDto })
  @ApiBadRequestResponse({
    description: 'Rad etish yoki hujjat so‘rashda izoh yo‘q — `details[note]`',
  })
  @ApiConflictResponse({
    description:
      'Optovik o‘zi ro‘yxatdan o‘tgan PENDING ariza emas (hujjat so‘rash ham)',
  })
  async review(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ReviewWholesalerDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerProfileDto> {
    const result = await sendRpc<WholesalerRecord>(
      this.catalog,
      { cmd: RPC.REVIEW },
      { ...dto, wholesalerId: id, actorId: admin.sub },
    );
    if (dto.decision === 'REQUEST_DOCUMENTS')
      this.audit(admin.sub, 'wholesaler.document-request', id, ip, {
        note: dto.note ?? null,
      });
    else
      this.audit(admin.sub, 'wholesaler.review', id, ip, {
        decision: dto.decision,
        note: dto.note ?? null,
      });
    return adminWholesaler(this.identity, result);
  }

  @Post(':id/bank-change/:requestId/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kabinetdan so‘ralgan bank hisobi: tasdiq (yangi hisob yoziladi) yoki rad (FE-25 §8)',
    description:
      '`requestId` — admin javobidagi `bankChangeRequest.id` (faqat `PENDING`). `APPROVE` — bank nomi, MFO va hisob ' +
      'optovik yozuviga bitta tranzaksiyada yoziladi; to‘lovlar shundan keyin yangi hisobga (tasdiqlanguncha — eskisiga). ' +
      '`REJECT` — eskisi qoladi; `note` (ixtiyoriy) optovik kabinetida rad etish sababi sifatida ko‘rinadi. Kim tasdiqlaydi ' +
      '— ADMIN va SUPERADMIN [taklif, 37-savol]. Javob — to‘liq optovik yozuvi (`bankChangeRequest` endi null). Audit ' +
      '`wholesaler.bank.review` (`meta.decision`, eski va yangi hisobning oxirgi 4 raqami, MFO — to‘liq hisob yo‘q).',
  })
  @ApiOkResponse({ type: WholesalerDto })
  @ApiBadRequestResponse({
    description: '`id` yoki `requestId` musbat son emas; `decision` noto‘g‘ri',
  })
  @ApiNotFoundResponse({
    description:
      'Optovik topilmadi; so‘rov topilmadi (boshqa optovikniki yoki boshqa tur)',
  })
  @ApiConflictResponse({
    description:
      'So‘rov allaqachon ko‘rib chiqilgan yoki bekor qilingan (`CHANGE_REQUEST_CLOSED`); so‘rovdan keyin optovik ' +
      'rekviziti o‘zgargan — tasdiqlab bo‘lmaydi, rad eting (`CHANGE_REQUEST_STALE`)',
  })
  reviewBankChange(
    @Param('id', ParseLeadIdPipe) id: string,
    @Param('requestId', ParseLeadIdPipe) requestId: string,
    @Body() dto: ReviewWholesalerChangeDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerDto> {
    return this.reviewChange(
      WholesalerChangeKind.BANK,
      id,
      requestId,
      dto,
      admin,
      ip,
    );
  }

  @Post(':id/requisites-change/:requestId/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kabinetdan so‘ralgan rekvizit (nom, rahbar, manzil): tasdiq yoki rad (FE-23 §10)',
    description:
      '`requestId` — admin javobidagi `requisitesChangeRequest.id` (faqat `PENDING`). `APPROVE` — nom, rahbar va manzil ' +
      '(so‘ralgan bo‘lsa) optovik yozuviga yoziladi; STIR va slug o‘zgarmaydi. `REJECT` — eskisi qoladi, `note` optovikka ' +
      'ko‘rinadi. Bank tasdig‘i bilan bir xil qoidalar. Audit `wholesaler.requisites.review` (`meta.decision`, o‘zgargan ' +
      'maydon nomlari).',
  })
  @ApiOkResponse({ type: WholesalerDto })
  @ApiBadRequestResponse({
    description: '`id` yoki `requestId` musbat son emas; `decision` noto‘g‘ri',
  })
  @ApiNotFoundResponse({
    description:
      'Optovik topilmadi; so‘rov topilmadi (boshqa optovikniki yoki boshqa tur)',
  })
  @ApiConflictResponse({
    description:
      'So‘rov allaqachon ko‘rib chiqilgan yoki bekor qilingan (`CHANGE_REQUEST_CLOSED`); so‘rovdan keyin rekvizit ' +
      'o‘zgargan (`CHANGE_REQUEST_STALE`)',
  })
  reviewRequisitesChange(
    @Param('id', ParseLeadIdPipe) id: string,
    @Param('requestId', ParseLeadIdPipe) requestId: string,
    @Body() dto: ReviewWholesalerChangeDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerDto> {
    return this.reviewChange(
      WholesalerChangeKind.REQUISITES,
      id,
      requestId,
      dto,
      admin,
      ip,
    );
  }

  @Post(':id/owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Admin kiritgan optovikka kabinet: shu raqamga optovik foydalanuvchisi (SMS kod bilan kiradi)',
    description:
      'Foydalanuvchi parolsiz yaratiladi. SMS kod o‘chiq rejimda (BE-140) hisobni superadmin `POST /admin/users` bilan ' +
      'ochadi — parol o‘sha javobda; shu yo‘l bilan bog‘langan bo‘lsa, parol `POST /admin/users/{id}/password/reset` bilan.',
  })
  @ApiOkResponse({ type: WholesalerProfileDto })
  @ApiConflictResponse({
    description:
      'Raqam boshqa foydalanuvchiniki yoki optovikning boshqa egasi bor',
  })
  async linkOwner(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: LinkWholesalerOwnerDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerProfileDto> {
    const { userId, wholesaler } = await linkWholesalerOwner(
      this.catalog,
      id,
      async (ownerUserId) => {
        // egasi boshqa bo‘lsa foydalanuvchi yaratilmasin
        if (ownerUserId)
          throw new ConflictException(
            'Optovikning kabinet egasi allaqachon bor',
          );
        return sendRpc<{ userId: string }>(
          this.identity,
          { cmd: RPC.ENSURE_USER },
          dto,
        );
      },
    );
    this.audit(admin.sub, 'wholesaler.owner.link', id, ip, {
      ownerUserId: userId,
    });
    return adminWholesaler(this.identity, wholesaler);
  }

  @Get(':id/documents')
  @ApiOperation({ summary: 'Optovik hujjatlari (KYC, sertifikatlar)' })
  @ApiOkResponse({ type: [WholesalerDocumentDto] })
  async documents(
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<WholesalerDocumentDto[]> {
    const rows = await sendRpc<WholesalerDocumentRecord[]>(
      this.catalog,
      { cmd: RPC.DOCUMENT_LIST },
      { wholesalerId: id },
    );
    return rows.map(publicDocument);
  }

  @Post(':id/documents/:documentId/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Hujjatga 10 daqiqalik imzolangan havola',
    description:
      'Birinchi ochish hujjatga `reviewedAt` yozadi (optovik kabinetida «Admin ko‘rgan»); keyingisi o‘zgartirmaydi.',
  })
  @ApiOkResponse({ type: SignedLinkDto })
  async documentLink(
    @Param('id', ParseLeadIdPipe) id: string,
    @Param('documentId', ParseLeadIdPipe) documentId: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<SignedLinkDto> {
    const doc = await sendRpc<WholesalerDocumentRecord>(
      this.catalog,
      { cmd: RPC.DOCUMENT_GET },
      { id: documentId },
    );
    if (doc.wholesalerId !== id)
      throw new ForbiddenException('Hujjat bu optovikka tegishli emas');
    // BE-25 (FE-23 §2): «Admin ko‘rgan» — belgilanmasa ham havola beriladi (asosiy ish — hujjatni ko‘rish)
    if (DOCUMENT_REVIEWER_ROLES.has(admin.role))
      await sendRpc(
        this.catalog,
        { cmd: RPC.DOCUMENT_REVIEWED },
        { wholesalerId: id, documentId: doc.id, reviewerId: admin.sub },
      ).catch((error: unknown) =>
        this.logger.warn(
          `Hujjat ${doc.id}: «ko‘rildi» yozilmadi — ${(error as Error)?.message}`,
        ),
      );
    this.audit(admin.sub, 'wholesaler.document.link', id, ip, { documentId });
    return this.links.sign({ t: 'doc', id: doc.id });
  }

  @Post(':id/contract/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Elektron komissiya shartnomasi PDF — imzolangan havola',
  })
  @ApiOkResponse({ type: SignedLinkDto })
  async contractLink(
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<SignedLinkDto> {
    const wholesaler = await sendRpc<WholesalerProfileDto>(
      this.catalog,
      { cmd: 'catalog.wholesaler.admin-get' },
      { id },
    );
    if (!wholesaler.contractVersion)
      throw new ConflictException(
        'Elektron shartnoma yo‘q — shartnoma qog‘ozda',
      );
    return this.links.sign({ t: 'contract', w: wholesaler.id });
  }

  /**
   * BE-25 13-tur: rekvizit yoki bank so‘roviga qaror — catalog bitta tranzaksiyada qulflaydi, tekshiradi va yozadi;
   * javob admin ko‘rinishida (holatni o‘zgartirgan xodim — ism). Audit muvaffaqiyatda, to‘liq hisob raqamisiz; javob
   * kelmasa (500, 504) — «noma’lum» audit (qaror yozilgan bo‘lishi mumkin), xato o‘zgarmay qaytadi.
   */
  private async reviewChange(
    kind: WholesalerChangeKind,
    id: string,
    requestId: string,
    dto: ReviewWholesalerChangeDto,
    admin: JwtUser,
    ip: string | undefined,
  ): Promise<WholesalerDto> {
    const action =
      kind === WholesalerChangeKind.BANK
        ? 'wholesaler.bank.review'
        : 'wholesaler.requisites.review';
    let reviewed: WholesalerChangeReviewResult<WholesalerRecord>;
    try {
      reviewed = await sendRpc<WholesalerChangeReviewResult<WholesalerRecord>>(
        this.catalog,
        { cmd: WHOLESALER_CHANGE_RPC.REVIEW },
        {
          wholesalerId: id,
          kind,
          requestId,
          decision: dto.decision,
          note: dto.note ?? null,
          actorId: admin.sub,
        },
      );
    } catch (error) {
      // javob kelmadi (500, 504) — qaror yozilgan bo‘lishi mumkin: «noma’lum» audit va log
      if (!isRejected(error)) {
        this.logger.warn(
          `${action} ${requestId} natijasi noma’lum (admin ${admin.sub}, optovik ${id}, ${dto.decision}) — ` +
            `${(error as Error)?.message}`,
        );
        this.audit(admin.sub, action, id, ip, {
          requestId,
          decision: dto.decision,
          unknown: true,
        });
      }
      throw error;
    }
    const { wholesaler, audit } = reviewed;
    const common = {
      decision: dto.decision,
      requestId,
      note: audit?.note ?? null,
    };
    if (kind === WholesalerChangeKind.BANK)
      this.audit(admin.sub, action, id, ip, {
        ...common,
        fromLast4: audit?.fromLast4 ?? null,
        toLast4: audit?.toLast4 ?? null,
        mfo: audit?.mfo ?? null,
      });
    else
      this.audit(admin.sub, action, id, ip, {
        ...common,
        fields: audit?.fields ?? [],
      });
    return adminWholesaler(this.identity, wholesaler);
  }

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
