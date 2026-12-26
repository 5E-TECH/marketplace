import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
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
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import {
  CreateReturnReceiptDto,
  CurrentUser,
  FinishReturnReceiptDto,
  JwtUser,
  RETURN_RECEIPT_RPC,
  ReturnReceiptDto,
  ReturnReceiptScanDto,
  ReturnReceiptScanResultDto,
  ReturnReceiptsPageDto,
  ReturnReceiptsQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { LabelDocument, labelPdf } from '../orders/label-pdf';

const NOT_OPEN = 'INVALID_STATE — akt ochiq emas';

/**
 * BE-25 (FE-18 §4, `hujjat-qaytgan-qabul`): Elchi kuryeridan qaytgan posilkalarni qabul qilish akti (`QQ-0020`).
 * Ko‘rish va PDF — admin ham; ochish, skan, yakunlash va bekor qilish — omborchi va superadmin (jismoniy ish, saralash
 * kabi). `{id}` — `QQ-0020`, `QQ-20` yoki `20`; noto‘g‘risi — 404.
 */
@ApiTags('warehouse')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
@Controller('warehouse/return-receipts')
export class WarehouseReturnReceiptsController {
  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Qabul aktlari (kun bo‘yicha) va Elchi’da qaytayotganlar soni',
    description:
      'Shu kuni (Toshkent) ochilgan aktlar va oldingi kunlardan ochiq qolganlari, yangisi tepada, 100 tagacha. `atCourier` — rad etilgan yoki qaytmoqda, hali birorta aktda qabul qilinmagan lid buyurtmalari.',
  })
  @ApiOkResponse({ type: ReturnReceiptsPageDto })
  @ApiBadRequestResponse({ description: 'date YYYY-MM-DD emas' })
  list(@Query() query: ReturnReceiptsQueryDto): Promise<ReturnReceiptsPageDto> {
    return sendRpc(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.LIST },
      { date: query.date },
    );
  }

  @Post()
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Kuryer keldi — yangi qabul akti (`OPEN`)',
    description:
      '`expectedCount` [taklif] — kuryer ro‘yxatidagi son: yakunda qabul qilingani kam bo‘lsa akt `SHORT`, kuryer izohi bilan.',
  })
  @ApiCreatedResponse({ type: ReturnReceiptDto })
  @ApiBadRequestResponse({ description: 'expectedCount 1…1000 emas' })
  create(
    @Body() dto: CreateReturnReceiptDto,
    @CurrentUser() user: JwtUser,
  ): Promise<ReturnReceiptDto> {
    return sendRpc(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.CREATE },
      { ...dto, actorId: user.sub },
    );
  }

  @Post(':id/scans')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Qabul rejimida skan',
    description:
      'Kod — yorliq QR i, Elchi posilka raqami yoki `L-1284`. `ACCEPTED` — qabul qilindi; `DUPLICATE` — shu yoki boshqa aktda allaqachon; `NOT_LISTED` — kutilayotgan qaytish emas, hech narsa yozilmadi (posilka chetga qo‘yiladi, `POST /warehouse/returns/alerts`). Buyurtma holati o‘zgarmaydi.',
  })
  @ApiOkResponse({ type: ReturnReceiptScanResultDto })
  @ApiBadRequestResponse({ description: 'Kod bo‘sh yoki 128 belgidan uzun' })
  @ApiNotFoundResponse({ description: 'Qabul akti topilmadi' })
  @ApiConflictResponse({ description: NOT_OPEN })
  scan(
    @Param('id') id: string,
    @Body() dto: ReturnReceiptScanDto,
    @CurrentUser() user: JwtUser,
  ): Promise<ReturnReceiptScanResultDto> {
    return sendRpc(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.SCAN },
      { receiptId: id, code: dto.code, actorId: user.sub },
    );
  }

  @Post(':id/finish')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Qabulni yakunlash',
    description:
      '`DONE`, yoki kuryer ro‘yxatidagidan kam qabul qilingan bo‘lsa `SHORT` (izoh majburiy). Yakunlangan aktga takror — o‘sha akt.',
  })
  @ApiOkResponse({ type: ReturnReceiptDto })
  @ApiBadRequestResponse({ description: 'Yetishmaganda izoh yo‘q' })
  @ApiNotFoundResponse({ description: 'Qabul akti topilmadi' })
  @ApiConflictResponse({
    description: `${NOT_OPEN} yoki birorta posilka qabul qilinmagan`,
  })
  finish(
    @Param('id') id: string,
    @Body() dto: FinishReturnReceiptDto,
    @CurrentUser() user: JwtUser,
  ): Promise<ReturnReceiptDto> {
    return sendRpc(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.FINISH },
      { receiptId: id, note: dto.note, actorId: user.sub },
    );
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Ochiq qabul aktini bekor qilish',
    description:
      'Faqat birorta posilka qabul qilinmagan akt (qabul qaydi o‘chmaydi). Bekor qilinganiga takror — o‘sha akt.',
  })
  @ApiOkResponse({ type: ReturnReceiptDto })
  @ApiNotFoundResponse({ description: 'Qabul akti topilmadi' })
  @ApiConflictResponse({
    description: `${NOT_OPEN} yoki aktda qabul qilingan posilka bor`,
  })
  cancel(
    @Param('id') id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<ReturnReceiptDto> {
    return sendRpc(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.CANCEL },
      { receiptId: id, actorId: user.sub },
    );
  }

  @Get(':id/pdf')
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary: 'Qabul akti PDF (2 nusxa, ikki imzo)',
  })
  @ApiOkResponse({
    description: 'PDF fayl: `qaytgan-qabul-akti_QQ-0020.pdf`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiNotFoundResponse({ description: 'Qabul akti topilmadi' })
  async pdf(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const document = await sendRpc<LabelDocument>(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.PDF },
      { receiptId: id },
    );
    return labelPdf(res, document);
  }
}
