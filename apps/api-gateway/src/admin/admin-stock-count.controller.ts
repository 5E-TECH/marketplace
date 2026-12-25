import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
  Query,
} from '@nestjs/common';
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
  ApiTags,
} from '@nestjs/swagger';
import {
  CloseStockCountDto,
  CreateStockCountDto,
  CurrentUser,
  JwtUser,
  RecordStockCountDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  STOCK_COUNT_RPC,
  STOCK_COUNT_SAMPLE_SIZE,
  StockCountDto,
  StockCountListQueryDto,
  StockCountPageDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/**
 * BE-97 (TZ 6.6 OMB-7): HQ ombor inventarizatsiyasi. Vazifani ochish va sanaganni kiritish — omborchi, admin,
 * superadmin; farqni tasdiqlash (`ADJUST`) va bekor qilish — admin va superadmin [taklif]. Har o‘zgarish auditda.
 */
@ApiTags('admin-inventory')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
@Controller('admin/inventory/counts')
export class AdminStockCountController {
  constructor(
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Inventarizatsiya vazifasini ochish',
    description:
      '`FULL` — ombordagi hamma SKU (oyiga bir), `SAMPLE` — eng uzoq sanalmagan `size` ta SKU (sukut ' +
      `${STOCK_COUNT_SAMPLE_SIZE}) [taklif]. Har qatorda yacheyka va qoldiq snapshoti; qoldiq qulflanmaydi — band qilish va ` +
      'topshirish sanash paytida ham ishlaydi. Har kuni 07:00 (Toshkent) avtomatik vazifa ochiladi: 1-kuni `FULL`, ' +
      'boshqa kunlari `SAMPLE` (ochiq vazifa bo‘lsa — ochilmaydi). Omborda bir vaqtda bitta ochiq vazifa (409). ' +
      'Audit `inventory.count.create`.',
  })
  @ApiCreatedResponse({ type: StockCountDto })
  @ApiConflictResponse({ description: 'Omborda ochiq inventarizatsiya bor' })
  async create(
    @Body() dto: CreateStockCountDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<StockCountDto> {
    const count = await sendRpc<StockCountDto>(
      this.inventory,
      { cmd: STOCK_COUNT_RPC.CREATE },
      { kind: dto.kind, size: dto.size, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.count.create', count.id, ip, {
      number: count.number,
      kind: count.kind,
      lines: count.totals.lines,
    });
    return count;
  }

  @Get()
  @ApiOperation({
    summary: 'Inventarizatsiyalar ro‘yxati',
    description:
      'Yangisi tepada; `status` filtri, sahifa (`limit` ≤ 100). Har vazifada jami: qatorlar, sanalgan, farq va ' +
      '`overLimit` (SKU yoki jami farq 0,5% dan oshdi).',
  })
  @ApiOkResponse({ type: StockCountPageDto })
  list(@Query() query: StockCountListQueryDto): Promise<StockCountPageDto> {
    return sendRpc<StockCountPageDto>(
      this.inventory,
      { cmd: STOCK_COUNT_RPC.LIST },
      { query },
    );
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Inventarizatsiya qatorlari',
    description:
      'Qatorlar yacheyka bo‘yicha. `expected` — kiritish paytidagi tizim qoldig‘i (snapshot + keyingi harakatlar, ' +
      '`movedSinceSnapshot`), `diff` = sanalgan − kutilgan, `overLimit` — |farq| / kutilgan > 0,5%.',
  })
  @ApiOkResponse({ type: StockCountDto })
  @ApiNotFoundResponse({ description: 'Inventarizatsiya topilmadi' })
  get(@Param('id', ParseLeadIdPipe) id: string): Promise<StockCountDto> {
    return sendRpc<StockCountDto>(
      this.inventory,
      { cmd: STOCK_COUNT_RPC.GET },
      { id },
    );
  }

  @Post(':id/lines')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sanalgan miqdorni kiritish',
    description:
      'Vazifa ochiq ekan qayta kiritish mumkin (ustiga yoziladi). Hamma qator sanalgach farq 0,5% dan oshsa — admin ' +
      'va superadminga kabinet xabari `stock_count_discrepancy` (vazifaga bir marta). Audit `inventory.count.record`.',
  })
  @ApiOkResponse({ type: StockCountDto })
  @ApiBadRequestResponse({
    description: 'SKU bu vazifada yo‘q yoki takror qator',
  })
  @ApiConflictResponse({ description: 'Vazifa yopilgan yoki bekor qilingan' })
  async record(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: RecordStockCountDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<StockCountDto> {
    const count = await sendRpc<StockCountDto>(
      this.inventory,
      { cmd: STOCK_COUNT_RPC.RECORD },
      { id, lines: dto.lines, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.count.record', id, ip, {
      number: count.number,
      lines: dto.lines,
    });
    return count;
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Farqni tasdiqlab yopish',
    description:
      'Hamma qator sanalgan bo‘lishi shart. Farqli har SKU ga `ADJUST` harakati (miqdor = farq, sabab: ' +
      '«Inventarizatsiya INV-…: <reason>»); kamomad yaxshi tovardan yoziladi [taklif]. Band qilingandan kam ' +
      'qoldiq bo‘lib qolsa yoki sanalmagan SKU bo‘lsa — 409, hech bir qator ikki marta tuzatilmaydi (qayta yopish ' +
      'mumkin). Admin va superadmin ' +
      '(omborchi — 403). Audit `inventory.count.close`.',
  })
  @ApiOkResponse({ type: StockCountDto })
  @ApiConflictResponse({
    description:
      'Sanalmagan SKU, band qilingandan kam qoldiq yoki vazifa yopilgan',
  })
  @ApiForbiddenResponse({ description: 'Omborchi va boshqa rollar' })
  async close(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: CloseStockCountDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<StockCountDto> {
    const count = await sendRpc<StockCountDto>(
      this.inventory,
      { cmd: STOCK_COUNT_RPC.CLOSE },
      { id, reason: dto.reason, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.count.close', id, ip, {
      number: count.number,
      reason: dto.reason,
      adjusted: count.lines
        .filter((line) => line.adjusted !== null)
        .map((line) => ({ variantId: line.variantId, delta: line.adjusted })),
    });
    return count;
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Inventarizatsiyani bekor qilish',
    description:
      'Qoldiq o‘zgarmaydi. Admin va superadmin. Audit `inventory.count.cancel`.',
  })
  @ApiOkResponse({ type: StockCountDto })
  @ApiForbiddenResponse({ description: 'Omborchi va boshqa rollar' })
  async cancel(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: CloseStockCountDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<StockCountDto> {
    const count = await sendRpc<StockCountDto>(
      this.inventory,
      { cmd: STOCK_COUNT_RPC.CANCEL },
      { id, reason: dto.reason, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.count.cancel', id, ip, {
      number: count.number,
      reason: dto.reason,
    });
    return count;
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
        entityType: 'StockCount',
        entityId,
        meta: { ...meta, ip: ip ?? null },
      },
    ).catch(() => undefined);
  }
}
