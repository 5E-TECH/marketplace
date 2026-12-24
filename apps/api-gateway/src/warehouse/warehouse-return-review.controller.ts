import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  Inject,
  Ip,
  Param,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ClientProxy, RmqRecordBuilder } from '@nestjs/microservices';
import { FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  defectActNumber,
  ErrorCode,
  GradedInspectionRow,
  GradedReturnsDto,
  GradedReturnsQueryDto,
  JwtUser,
  RETURN_DEFECT_PHOTO_MAX,
  RETURN_DEFECT_PHOTO_MAX_BYTES,
  RETURN_INSPECTION_RPC,
  RETURN_RECEIPT_RPC,
  ReturnDefectPhotosResultDto,
  ReturnedOrderInfo,
  ReturnParcelAlertDto,
  ReturnParcelAlertResultDto,
  RmqClient,
  Role,
  Roles,
  RPC_TIMEOUT_MS,
  sendRpc,
  shortPersonName,
  StoredReturnDefectPhoto,
  UserNamesClient,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { DefectPhotoTooLargeInterceptor } from '../admin/photo-too-large.interceptor';

/**
 * BE-25 (FE-18 §3.2, §3.3, §4.3; dizayn `ombor-qaytganlar`): saralash sahifasining qo‘shimchalari — shu kuni
 * saralanganlar, brak aktiga rasmlar va ro‘yxatda yo‘q posilka haqida adminga xabar. Saralash — `WarehouseReturnsController`.
 */
@ApiTags('warehouse')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
@Controller('warehouse/returns')
export class WarehouseReturnReviewController {
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  @Get('graded')
  @ApiOperation({
    summary: 'Shu kuni saralangan qaytishlar (FE-18 §3.2)',
    description:
      'Har qator — buyurtmadagi bitta tovar saralashi (yaroqli + brak), yangisi tepada. Saralangan posilka `GET /warehouse/returns` dan chiqadi — «Sotuvga yaroqli» / «Brak» qatorlari va qayta skanda «allaqachon saralangan» shu ro‘yxatdan.',
  })
  @ApiOkResponse({ type: GradedReturnsDto })
  @ApiBadRequestResponse({ description: 'date YYYY-MM-DD emas' })
  async graded(
    @Query() query: GradedReturnsQueryDto,
  ): Promise<GradedReturnsDto> {
    const { rows, truncated } = await sendRpc<{
      rows: GradedInspectionRow[];
      truncated: boolean;
    }>(
      this.inventory,
      { cmd: RETURN_INSPECTION_RPC.GRADED },
      { date: query.date },
    );
    if (!rows.length) return { items: [], truncated };
    const [orders, names] = await Promise.all([
      sendRpc<ReturnedOrderInfo[]>(
        this.checkout,
        { cmd: RETURN_RECEIPT_RPC.ORDERS_INFO },
        { orderIds: [...new Set(rows.map((row) => row.orderId))] },
      ),
      this.names.lookup(rows.map((row) => row.inspectedBy)),
    ]);
    const byOrder = new Map(orders.map((order) => [order.orderId, order]));
    return {
      items: rows.map((row) => {
        const order = byOrder.get(row.orderId);
        const name = names.get(row.inspectedBy)?.name;
        return {
          orderId: row.orderId,
          qrCodeToken: order?.qrCodeToken ?? null,
          shipmentId: order?.shipmentId ?? null,
          variantId: row.variantId,
          productName:
            order?.products[row.variantId] ?? `variant ${row.variantId}`,
          quantity: row.sellable + row.defective,
          reason: order?.reason ?? 'REFUSED',
          reasonAt: order?.reasonAt ?? null,
          arrivedAt: order?.arrivedAt ?? null,
          receiptId: order?.receiptId ?? null,
          sellable: row.sellable,
          defective: row.defective,
          cell: null,
          defectAct: row.defective > 0 ? defectActNumber(row.orderId) : null,
          inspectedBy: name ? shortPersonName(name) : null,
          inspectedAt: row.inspectedAt,
        };
      }),
      truncated,
    };
  }

  @Post(':orderId/photos')
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Brak aktiga rasmlar (FE-18 §3.3)',
    description: `Saralangan va brakli posilkaga, jami ${RETURN_DEFECT_PHOTO_MAX} tagacha, har biri 5 MB gacha (JPG, PNG, WEBP). Yopiq saqlanadi.`,
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['files'],
      properties: {
        files: {
          type: 'array',
          maxItems: RETURN_DEFECT_PHOTO_MAX,
          items: { type: 'string', format: 'binary' },
        },
      },
    },
  })
  @ApiCreatedResponse({ type: ReturnDefectPhotosResultDto })
  @ApiBadRequestResponse({
    description: `FILE_REQUIRED — rasm yo‘q; FILE_TYPE_INVALID — rasm emas; bitta so‘rovda ${RETURN_DEFECT_PHOTO_MAX} tadan ko‘p fayl`,
  })
  @ApiPayloadTooLargeResponse({
    description: 'FILE_TOO_LARGE — 5 MB dan katta',
  })
  @ApiNotFoundResponse({ description: 'Saralash topilmadi' })
  @ApiConflictResponse({
    description: `INVALID_STATE — posilkada brak yo‘q yoki avvalgilari bilan ${RETURN_DEFECT_PHOTO_MAX} tadan oshadi`,
  })
  @UseInterceptors(
    DefectPhotoTooLargeInterceptor,
    FilesInterceptor('files', RETURN_DEFECT_PHOTO_MAX, {
      limits: {
        fileSize: RETURN_DEFECT_PHOTO_MAX_BYTES + 1,
        files: RETURN_DEFECT_PHOTO_MAX,
      },
    }),
  )
  async photos(
    @Param('orderId', ParseLeadIdPipe) orderId: string,
    @UploadedFiles() uploads: Express.Multer.File[] | undefined,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<ReturnDefectPhotosResultDto> {
    const chosen = (uploads ?? []).filter((file) => file.size > 0);
    if (!chosen.length)
      throw new BadRequestException({
        message: 'Rasm tanlanmagan',
        errorCode: ErrorCode.FILE_REQUIRED,
      });
    await sendRpc(
      this.inventory,
      { cmd: RETURN_INSPECTION_RPC.PHOTO_CHECK },
      { orderRef: orderId, count: chosen.length },
    );
    const stored: StoredReturnDefectPhoto[] = [];
    let adding = false;
    try {
      for (const file of chosen)
        stored.push(
          await sendRpc<StoredReturnDefectPhoto>(
            this.files,
            { cmd: RETURN_INSPECTION_RPC.PHOTO_STORE },
            new RmqRecordBuilder({
              orderId,
              base64: file.buffer.toString('base64'),
              deadline: Date.now() + RPC_TIMEOUT_MS,
            })
              .setOptions({ persistent: false })
              .build(),
          ),
        );
      adding = true;
      const result = await sendRpc<ReturnDefectPhotosResultDto>(
        this.inventory,
        { cmd: RETURN_INSPECTION_RPC.PHOTO_ADD },
        { orderRef: orderId, files: stored, actorId: user.sub },
      );
      this.audit(user.sub, 'warehouse.return.defect-photos', orderId, 'Order', {
        count: stored.length,
        ip: ip || null,
      });
      return result;
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      // aktga yozish javobi kelmagan (5xx) — yozilgan bo‘lishi mumkin: faylga tegilmaydi
      if (!(adding && status >= 500))
        for (const file of stored)
          await sendRpc(
            this.files,
            { cmd: RETURN_INSPECTION_RPC.PHOTO_REMOVE },
            { objectKey: file.objectKey },
          ).catch(() => undefined);
      throw error;
    }
  }

  @Post('alerts')
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Ro‘yxatda yo‘q posilka — adminga xabar (FE-18 §4.3)',
    description:
      'Omborchi posilkani chetga qo‘yadi; har faol admin va superadminga panel xabari boradi. Kod biror lid buyurtmasiga mos kelsa — `orderId`.',
  })
  @ApiCreatedResponse({ type: ReturnParcelAlertResultDto })
  @ApiBadRequestResponse({ description: 'Kod bo‘sh yoki 128 belgidan uzun' })
  @ApiNotFoundResponse({
    description: '`receiptId` berilgan, lekin akt topilmadi',
  })
  async alert(
    @Body() dto: ReturnParcelAlertDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<ReturnParcelAlertResultDto> {
    const result = await sendRpc<ReturnParcelAlertResultDto>(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.ALERT },
      { code: dto.code, receiptId: dto.receiptId, actorId: user.sub },
    );
    this.audit(
      user.sub,
      'warehouse.return.alert',
      result.id,
      'ReturnParcelAlert',
      {
        code: result.code,
        orderId: result.orderId,
        ip: ip || null,
      },
    );
    return result;
  }

  private audit(
    actorId: string,
    action: string,
    entityId: string,
    entityType: string,
    meta: Record<string, unknown>,
  ): void {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      { actorId, action, entityType, entityId, meta },
    ).catch(() => undefined);
  }
}
