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
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  COLLECTION_RPC,
  CollectionDto,
  CreateCollectionDto,
  CurrentUser,
  DeleteCollectionResultDto,
  JwtUser,
  ReorderCollectionsDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdateCollectionDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { writeAudit } from './audit-write';

/**
 * BE-136 (SAYT-1, FE-55): bosh sahifa to‘plamlari — nomi, mahsulotlari va tartibi. Bannerlar kabi har o‘zgarish auditda
 * (`entityType: 'Collection'`).
 */
@ApiTags('admin-content')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
@ApiForbiddenResponse({ type: AuthErrorResponseDto })
@Controller('admin/content/collections')
@Roles(Role.ADMIN, Role.SUPERADMIN)
export class AdminCollectionsController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Hamma to‘plamlar (nofaollari ham), tartibda',
    description:
      '`products[].onSite: false` — mahsulot hozir sotuvda emas va saytda chiqmaydi. Mahsulot tanlash — `GET /admin/products`.',
  })
  @ApiOkResponse({ type: [CollectionDto] })
  list(): Promise<CollectionDto[]> {
    return sendRpc(this.catalog, { cmd: COLLECTION_RPC.ADMIN_LIST }, {});
  }

  @Post()
  @ApiOperation({ summary: 'To‘plam qo‘shish' })
  @ApiCreatedResponse({ type: CollectionDto })
  @ApiBadRequestResponse({
    description: 'Maydon noto‘g‘ri, mahsulot topilmadi yoki to‘plamlar 50 ta',
  })
  async create(
    @Body() dto: CreateCollectionDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<CollectionDto> {
    const collection = await sendRpc<CollectionDto>(
      this.catalog,
      { cmd: COLLECTION_RPC.CREATE },
      dto,
    );
    await this.audit(admin, 'collection.create', collection.id, dto, ip);
    return collection;
  }

  // `:id` dan OLDIN — aks holda `order` ID deb o‘qiladi
  @Patch('order')
  @ApiOperation({
    summary: 'To‘plamlar tartibi',
    description: 'Biri topilmasa hech biri saqlanmaydi.',
  })
  @ApiOkResponse({ type: [CollectionDto] })
  @ApiBadRequestResponse({ description: 'Takroriy id yoki bo‘sh ro‘yxat' })
  @ApiNotFoundResponse({ description: 'To‘plamlardan biri topilmadi' })
  async reorder(
    @Body() dto: ReorderCollectionsDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<CollectionDto[]> {
    const collections = await sendRpc<CollectionDto[]>(
      this.catalog,
      { cmd: COLLECTION_RPC.REORDER },
      dto,
    );
    await this.audit(admin, 'collection.reorder', null, dto, ip);
    return collections;
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'To‘plamni tahrirlash',
    description:
      'Faqat yuborilgan maydonlar; `productIds` — yangi to‘liq ro‘yxat.',
  })
  @ApiOkResponse({ type: CollectionDto })
  @ApiBadRequestResponse({
    description: 'Maydon noto‘g‘ri yoki mahsulot topilmadi',
  })
  @ApiNotFoundResponse({ description: 'To‘plam topilmadi' })
  async update(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateCollectionDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<CollectionDto> {
    const collection = await sendRpc<CollectionDto>(
      this.catalog,
      { cmd: COLLECTION_RPC.UPDATE },
      { id, dto },
    );
    await this.audit(admin, 'collection.update', id, dto, ip);
    return collection;
  }

  @Delete(':id')
  @ApiOperation({ summary: 'To‘plamni o‘chirish (mahsulotlar qoladi)' })
  @ApiOkResponse({ type: DeleteCollectionResultDto })
  @ApiNotFoundResponse({ description: 'To‘plam topilmadi' })
  async remove(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<DeleteCollectionResultDto> {
    const result = await sendRpc<DeleteCollectionResultDto>(
      this.catalog,
      { cmd: COLLECTION_RPC.REMOVE },
      { id },
    );
    await this.audit(admin, 'collection.delete', id, {}, ip);
    return result;
  }

  private audit(
    admin: JwtUser,
    action: string,
    entityId: string | null,
    meta: object,
    ip: string,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId: admin.sub,
      action,
      entityType: 'Collection',
      entityId,
      meta: { ...meta },
      ip,
    });
  }
}
