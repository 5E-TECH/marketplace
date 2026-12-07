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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  JwtUser,
  LinkWholesalerOwnerDto,
  ReviewWholesalerDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SignedLinkDto,
  WHOLESALER_CABINET_RPC as RPC,
  WholesalerDocumentDto,
  WholesalerDocumentRecord,
  WholesalerProfileDto,
  WholesalerRecord,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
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

  @Post(':id/owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Admin kiritgan optovikka kabinet: shu raqamga optovik foydalanuvchisi (SMS kod bilan kiradi)',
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
    // egasi boshqa bo‘lsa foydalanuvchi yaratilmasin
    const current = await sendRpc<WholesalerProfileDto>(
      this.catalog,
      { cmd: 'catalog.wholesaler.admin-get' },
      { id },
    );
    if (current.ownerUserId)
      throw new ConflictException('Optovikning kabinet egasi allaqachon bor');
    const { userId } = await sendRpc<{ userId: string }>(
      this.identity,
      { cmd: RPC.ENSURE_USER },
      dto,
    );
    const result = await sendRpc<WholesalerRecord>(
      this.catalog,
      { cmd: RPC.LINK_OWNER },
      { wholesalerId: id, ownerUserId: userId },
    );
    this.audit(admin.sub, 'wholesaler.owner.link', id, ip, {
      ownerUserId: userId,
    });
    return adminWholesaler(this.identity, result);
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
