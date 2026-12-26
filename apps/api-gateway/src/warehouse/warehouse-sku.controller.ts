import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import type { Response } from 'express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SkuLabelSettingsDto,
  WAREHOUSE_SKU_RPC,
  WarehouseCellCreateDto,
  WarehouseCellPage,
  WarehouseCellsQueryDto,
  WarehouseCellUpdateDto,
  WarehouseCellView,
  WarehouseCodeLookup,
  WarehouseSkuLabelQueryDto,
  WarehouseSkuLookupQueryDto,
  WarehouseSkuMoveDto,
  WarehouseSkuView,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import {
  CELL_EXAMPLE,
  CELL_LOOKUP_EXAMPLE,
  CELLS_PAGE_EXAMPLE,
  SKU_LOOKUP_EXAMPLE,
  SKU_VIEW_EXAMPLE,
} from './warehouse-sku.examples';

/**
 * BE-59 (TZ 6.6 OMB-2): SKU va yacheykalar — kod skani (SKU, shtrix-kod yoki yacheyka), yacheykadan yacheykaga
 * ko‘chirish, SKU yorlig‘i (Code128, termo 100×60 mm) va yacheyka ma’lumotnomasi. Omborchi, admin va superadmin;
 * yorliq o‘lchami sozlamasini o‘zgartirish — admin va superadmin.
 */
@ApiTags('warehouse')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
@ApiForbiddenResponse({ description: 'Rol ruxsat etilmagan' })
@Controller('warehouse')
export class WarehouseSkuController {
  constructor(
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
  ) {}

  @Get('sku/:code')
  @ApiOperation({
    summary: 'Kod skani: SKU, shtrix-kod yoki yacheyka',
    description:
      '`type` berilmasa — avval yacheyka, keyin SKU / shtrix-kod (aniq moslik). SKU: qoldiq, band, sotuvga tayyor, yacheykalar bo‘yicha dona, partiyalar (muddat, yacheyka), oxirgi 10 harakat. Yacheyka: undagi tovarlar va partiyalar.',
  })
  @ApiOkResponse({
    description: '`type: SKU` yoki `type: CELL`',
    schema: {
      oneOf: [
        { example: SKU_LOOKUP_EXAMPLE },
        { example: CELL_LOOKUP_EXAMPLE },
      ],
    },
  })
  @ApiNotFoundResponse({
    description: 'CODE_NOT_FOUND — bunday SKU, shtrix-kod yoki yacheyka yo‘q',
  })
  @ApiConflictResponse({
    description: 'AMBIGUOUS_CODE — shtrix-kod bir nechta tovarda',
  })
  lookup(
    @Param('code') code: string,
    @Query() query: WarehouseSkuLookupQueryDto,
  ): Promise<WarehouseCodeLookup> {
    return sendRpc(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.LOOKUP },
      { code, type: query.type },
    );
  }

  @Post('sku/:variantId/move')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Yacheykadan yacheykaga ko‘chirish',
    description:
      'Qoldiq o‘zgarmaydi, faqat joyi; harakat jurnalida `TRANSFER` (`referenceType: CELL_MOVE`). `lotId` berilsa — partiya ham ko‘chadi, berilmasa partiyalar o‘z yacheykasida qoladi.',
  })
  @ApiOkResponse({
    description: 'SKU ning yangi holati',
    schema: { example: SKU_VIEW_EXAMPLE },
  })
  @ApiNotFoundResponse({
    description: 'SKU_NOT_IN_STOCK, CELL_NOT_FOUND, LOT_NOT_FOUND',
  })
  @ApiConflictResponse({
    description:
      'INSUFFICIENT_IN_CELL — yacheykada yetarli emas; CELL_INACTIVE; LOT_NOT_IN_CELL; INSUFFICIENT_IN_LOT',
  })
  move(
    @Param('variantId', ParseLeadIdPipe) variantId: string,
    @Body() dto: WarehouseSkuMoveDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WarehouseSkuView> {
    return sendRpc(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.MOVE },
      {
        variantId,
        fromCell: dto.fromCell,
        toCell: dto.toCell,
        quantity: dto.quantity,
        lotId: dto.lotId,
        actorId: user.sub,
      },
    );
  }

  @Get('sku/:variantId/label')
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary: 'SKU yorlig‘i PDF (Code128)',
    description:
      'Termo yorliq (sukut 100×60 mm, sozlamadan): nom, Code128 — yig‘ish skaneri taniydigan kod (shtrix-kod bo‘lsa — u, bo‘lmasa SKU), SKU va yacheyka. `copies` — nusxa (har biri alohida bet).',
  })
  @ApiOkResponse({
    description: 'Chop etishga tayyor PDF',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiNotFoundResponse({ description: 'SKU_NOT_FOUND, CELL_NOT_FOUND' })
  @ApiBadRequestResponse({
    description: 'CODE_NOT_ENCODABLE — kod Code128 ga sig‘maydi',
  })
  async label(
    @Param('variantId', ParseLeadIdPipe) variantId: string,
    @Query() query: WarehouseSkuLabelQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const document = await sendRpc<LabelDocument>(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.LABEL },
      { variantId, copies: query.copies, cell: query.cell },
    );
    return labelPdf(res, document);
  }

  @Get('cells')
  @ApiOperation({
    summary: 'Yacheykalar ma’lumotnomasi',
    description: 'Kod tartibida; har yacheykada jami dona va SKU soni.',
  })
  @ApiOkResponse({ schema: { example: CELLS_PAGE_EXAMPLE } })
  cells(@Query() query: WarehouseCellsQueryDto): Promise<WarehouseCellPage> {
    return sendRpc(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.CELLS_LIST },
      query,
    );
  }

  @Post('cells')
  @ApiOperation({ summary: 'Yangi yacheyka' })
  @ApiCreatedResponse({ schema: { example: CELL_EXAMPLE } })
  @ApiConflictResponse({ description: 'CELL_EXISTS — kod takrori' })
  createCell(
    @Body() dto: WarehouseCellCreateDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WarehouseCellView> {
    return sendRpc(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.CELL_CREATE },
      { code: dto.code, zone: dto.zone, actorId: user.sub },
    );
  }

  @Patch('cells/:id')
  @ApiOperation({
    summary: 'Yacheyka tahriri: kod, zona, faollik',
    description:
      'Kod o‘zgarsa — SKU larning asosiy yacheykasi ham. Nofaol yacheykaga ko‘chirish va qabul bo‘lmaydi; undagi tovar joyida qoladi.',
  })
  @ApiOkResponse({ schema: { example: CELL_EXAMPLE } })
  @ApiNotFoundResponse({ description: 'CELL_NOT_FOUND' })
  @ApiConflictResponse({ description: 'CELL_EXISTS — kod takrori' })
  updateCell(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: WarehouseCellUpdateDto,
  ): Promise<WarehouseCellView> {
    return sendRpc(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.CELL_UPDATE },
      { id, code: dto.code, zone: dto.zone, isActive: dto.isActive },
    );
  }

  @Get('settings/sku-label')
  @ApiOperation({ summary: 'SKU yorlig‘i o‘lchami (mm)' })
  @ApiOkResponse({ type: SkuLabelSettingsDto })
  labelSettings(): Promise<SkuLabelSettingsDto> {
    return sendRpc(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.LABEL_SETTINGS_GET },
      {},
    );
  }

  @Put('settings/sku-label')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'SKU yorlig‘i o‘lchamini o‘zgartirish (printer tanlanganda)',
  })
  @ApiOkResponse({ type: SkuLabelSettingsDto })
  setLabelSettings(
    @Body() dto: SkuLabelSettingsDto,
    @CurrentUser() user: JwtUser,
  ): Promise<SkuLabelSettingsDto> {
    return sendRpc(
      this.inventory,
      { cmd: WAREHOUSE_SKU_RPC.LABEL_SETTINGS_SET },
      { widthMm: dto.widthMm, heightMm: dto.heightMm, actorId: user.sub },
    );
  }
}
