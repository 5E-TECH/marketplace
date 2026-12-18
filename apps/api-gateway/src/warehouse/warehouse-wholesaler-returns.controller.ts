import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  NotFoundException,
  Param,
  Post,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { firstValueFrom, timeout } from 'rxjs';
import {
  CatalogAttentionVariantsResult,
  CurrentUser,
  JwtUser,
  parseWholesalerReturnActRef,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WAREHOUSE_RPC,
  WHOLESALER_ATTENTION_RPC,
  WHOLESALER_RETURN_LINES_MAX,
  WHOLESALER_RETURN_RPC,
  WholesalerReturnActCancelDto,
  WholesalerReturnActCreateDto,
  WholesalerReturnActDto,
  WholesalerReturnActHandoverDto,
  wholesalerReturnActNumber,
  WholesalerReturnBoardDto,
  WholesalerReturnHandoverResult,
  wholesalerReturnScanProblemOf,
  WholesalerReturnSignedCheckResult,
  WholesalerReturnSignedResultDto,
} from '@app/common';
import { NAMES_TIMEOUT_MS } from '../admin/inbound-names';
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import {
  disputeRpcDeadline,
  isRejected,
} from '../wholesaler-cabinet/dispute-uploads';
import {
  checkSignedActUpload,
  discardSignedAct,
  SignedActUploadInterceptor,
  storeSignedAct,
} from './signed-act-upload';
import {
  WHOLESALER_RETURN_ACT_EXAMPLE,
  WHOLESALER_RETURN_BOARD_EXAMPLE,
  WHOLESALER_RETURN_HANDED_EXAMPLE,
  WHOLESALER_RETURN_SIGNED_EXAMPLE,
} from './warehouse.examples';
import {
  enrichWholesalerReturnActs,
  enrichWholesalerReturnBoard,
} from './wholesaler-return-names';

const ACT_PARAM = {
  name: 'id',
  example: 'OT-000001',
  description:
    '`OT-000001`, `OT-0001` yoki `1`; boshqasi — 404 «Akt topilmadi»',
} as const;

/** Yo‘ldagi akt: noto‘g‘ri yoki juda katta raqam — 404 (frontend `OT-…` ni yo‘lga qo‘yadi). */
function actRef(raw: string): string {
  const id = parseWholesalerReturnActRef(raw);
  if (!id) throw new NotFoundException('Akt topilmadi');
  return id;
}

/**
 * BE-57 (OMB-6, TZ «Brak → optovikka qaytarish»): brak va qaytarib olinadigan partiyani optovik vakiliga OT-akt bilan
 * topshirish. Sahifa, akt tuzish, bekor qilish va PDF — admin, omborchi, superadmin (karta: «admin yoki omborchi akt
 * tuzadi»); vakilga topshirish va imzolangan skan — jismoniy ish: omborchi va superadmin (saralash kabi).
 */
@ApiTags('warehouse')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
@Controller('warehouse/wholesaler-returns')
export class WarehouseWholesalerReturnsController {
  private readonly logger = new Logger(
    WarehouseWholesalerReturnsController.name,
  );

  constructor(
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Optovikka topshirish sahifasi (OMB-6)',
    description:
      '`ready` — optovik bo‘yicha tayyor qatorlar: qabuldagi brak `RCV-…`, qaytgan tovarni saralashdagi brak `RET-…` va ' +
      'partiyani qaytarib olish so‘rovi `RR-…` (`source: LOT_RETURN` — sotuvdagi partiya, brak emas; `note` da yozilgan) ' +
      `[taklif]. Son — hali aktga kirmagan qolgani; optovik guruhida ${WHOLESALER_RETURN_LINES_MAX} tagacha, jami 2000 tagacha ` +
      '(`truncated`). `acts` — imzo kutayotgan aktlar (eskisi birinchi, 100 tagacha), `handed` — oxirgi 30 kunda ' +
      'topshirilganlar (50 tagacha). `upcoming` — doim `[]`. `sortingReturns` — saralanmagan qaytgan posilkalar ' +
      '(checkout 1,5 s ichida javob bermasa 0). Xodim ismi — qisqa («Jasur T.»), identity javob bermasa null.',
  })
  @ApiOkResponse({
    type: WholesalerReturnBoardDto,
    example: WHOLESALER_RETURN_BOARD_EXAMPLE,
  })
  @ApiForbiddenResponse({ description: 'Boshqa rollar' })
  async board(): Promise<WholesalerReturnBoardDto> {
    const [board, sortingReturns] = await Promise.all([
      this.catalogVariants({}).then(({ variants, wholesalers }) =>
        sendRpc<WholesalerReturnBoardDto>(
          this.inventory,
          { cmd: WHOLESALER_RETURN_RPC.BOARD },
          { variants, wholesalers },
        ),
      ),
      this.sortingReturns(),
    ]);
    return enrichWholesalerReturnBoard(this.names(), {
      ...board,
      sortingReturns,
    });
  }

  @Post('acts')
  @ApiOperation({
    summary: 'OT-akt tuzish (optovik bo‘yicha)',
    description:
      'Tekshiruv tartibi: `lineIds` (1…200, `RCV-`/`RET-`/`RR-`, takrorsiz) va `quantities` (faqat brak qatori, ' +
      'qatorning bir qismi) — 400 `details`; qator yo‘q — 404 «Qator topilmadi: …»; boshqa optovikniki yoki egasi ' +
      'aniqlanmadi, boshqa aktda, qolganidan ko‘p (TC9), partiyada qoldiq yetmaydi yoki buyurtmalarga band (TC6) — 409. ' +
      '`RR-` qatori doim so‘rovdagi butun son bilan; `REQUESTED` so‘rov `SCHEDULED` bo‘ladi (olib ketish — bugun) ' +
      '[taklif]. Qoldiq hali kamaymaydi — vakilga topshirishda. Optovik kabinetiga xabar boradi. Audit ' +
      '`warehouse.wholesaler-return.act.create`.',
  })
  @ApiCreatedResponse({
    type: WholesalerReturnActDto,
    example: WHOLESALER_RETURN_ACT_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description: '`lineIds`, `quantities` yoki `wholesalerId` noto‘g‘ri',
  })
  @ApiForbiddenResponse({ description: 'Boshqa rollar' })
  @ApiNotFoundResponse({ description: 'Qator topilmadi' })
  @ApiConflictResponse({
    description:
      'Qator boshqa optovikniki, boshqa aktda, qolganidan ko‘p yoki partiya qoldig‘i yetmaydi / band',
  })
  async create(
    @Body() dto: WholesalerReturnActCreateDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerReturnActDto> {
    const { variants } = await this.catalogVariants({
      wholesalerId: dto.wholesalerId,
    });
    const act = await sendRpc<WholesalerReturnActDto>(
      this.inventory,
      { cmd: WHOLESALER_RETURN_RPC.ACT_CREATE },
      {
        wholesalerId: dto.wholesalerId,
        lineIds: dto.lineIds,
        quantities: dto.quantities ?? null,
        actorId: user.sub,
        variants,
      },
    );
    this.audit(user.sub, 'warehouse.wholesaler-return.act.create', act.id, ip, {
      wholesalerId: act.wholesalerId,
      lineIds: act.lines.map((line) => line.id),
      totalQuantity: act.totalQuantity,
    });
    return this.named(act);
  }

  @Post('acts/:id/handover')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiParam(ACT_PARAM)
  @ApiOperation({
    summary: 'Vakilga topshirish — skanlar bilan (OMB-6)',
    description:
      'Faqat omborchi va superadmin (admin — 403). Tartib: akt (404) → bekor qilingan (409) → allaqachon topshirilgan — ' +
      'o‘sha akt, harakatsiz (TC3) → skanlar: aktda yo‘q kod — 409 «Aktda yo‘q tovar skanerlandi: …» (`errorCode` ' +
      '`WRONG_ITEM`), son mos emas — 409 (hech narsa o‘zgarmaydi, TC2) → qoldiq: brak qatori — faqat harakat ' +
      '(`RETURN_TO_SUPPLIER`), qaytarib olish qatori — qoldiq va partiya kamayadi, buyurtmalarga band bo‘lsa 409 (TC6), ' +
      'so‘rov `DONE`. Hammasi bitta tranzaksiyada. Skan kodi — shtrix-kod, yo‘q bo‘lsa SKU (bo‘shliqsiz, katta harf). ' +
      '`representative` bo‘sh — 400. Audit `…act.handover` (takrorda `repeated`), rad etilgan skan — ' +
      '`…act.handover-rejected`.',
  })
  @ApiOkResponse({
    type: WholesalerReturnActDto,
    example: WHOLESALER_RETURN_HANDED_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description: '`representative` bo‘sh, `scans` noto‘g‘ri',
  })
  @ApiForbiddenResponse({ description: 'Admin va boshqa rollar' })
  @ApiNotFoundResponse({ description: 'Akt topilmadi' })
  @ApiConflictResponse({
    description:
      'Akt bekor qilingan; skan aktga mos emas; partiya qoldig‘i yetmaydi yoki buyurtmalarga band',
  })
  async handover(
    @Param('id') raw: string,
    @Body() dto: WholesalerReturnActHandoverDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerReturnActDto> {
    const id = actRef(raw);
    let result: WholesalerReturnHandoverResult;
    try {
      result = await sendRpc<WholesalerReturnHandoverResult>(
        this.inventory,
        { cmd: WHOLESALER_RETURN_RPC.ACT_HANDOVER },
        {
          id,
          representative: dto.representative,
          proxyNo: dto.proxyNo ?? null,
          objection: dto.objection ?? null,
          scans: dto.scans,
          actorId: user.sub,
        },
      );
    } catch (error) {
      const problem =
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.CONFLICT
          ? wholesalerReturnScanProblemOf(
              (error.getResponse() as { extra?: unknown })?.extra,
            )
          : null;
      if (problem)
        this.audit(
          user.sub,
          'warehouse.wholesaler-return.act.handover-rejected',
          wholesalerReturnActNumber(id),
          ip,
          { ...problem },
        );
      throw error;
    }
    const { act, transitioned } = result;
    this.audit(
      user.sub,
      'warehouse.wholesaler-return.act.handover',
      act.id,
      ip,
      {
        ...(transitioned ? {} : { repeated: true }),
        totalQuantity: act.totalQuantity,
        defectQuantity: act.defectQuantity,
        lotReturnQuantity: act.lotReturnQuantity,
      },
    );
    return this.named(act);
  }

  @Post('acts/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiParam(ACT_PARAM)
  @ApiOperation({
    summary: 'Imzo kutayotgan aktni bekor qilish [taklif]',
    description:
      'Qatorlar yana tayyor bo‘ladi (akt tarixda qoladi). Bekor qilingan — o‘sha akt (hodisasiz); topshirilgan — 409. ' +
      '`reason` — ixtiyoriy, 500 belgigacha. Optovik kabinetiga xabar boradi. Audit `…act.cancel`.',
  })
  @ApiOkResponse({ type: WholesalerReturnActDto })
  @ApiBadRequestResponse({ description: '`reason` uzun' })
  @ApiForbiddenResponse({ description: 'Boshqa rollar' })
  @ApiNotFoundResponse({ description: 'Akt topilmadi' })
  @ApiConflictResponse({
    description: 'Topshirilgan aktni bekor qilib bo‘lmaydi',
  })
  async cancel(
    @Param('id') raw: string,
    @Body() dto: WholesalerReturnActCancelDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerReturnActDto> {
    const act = await sendRpc<WholesalerReturnActDto>(
      this.inventory,
      { cmd: WHOLESALER_RETURN_RPC.ACT_CANCEL },
      { id: actRef(raw), reason: dto?.reason ?? null, actorId: user.sub },
    );
    this.audit(user.sub, 'warehouse.wholesaler-return.act.cancel', act.id, ip, {
      reason: dto?.reason ?? null,
    });
    return this.named(act);
  }

  @Get('acts/:id/pdf')
  @ApiParam(ACT_PARAM)
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary: 'OT-akt PDF — «Tovarni optovikka topshirish akti»',
    description:
      'Imzo kutayotgan akt — vakil F.I.Sh. va ishonchnoma bo‘sh chiziq (qo‘lda to‘ldiriladi), topshirilgan — to‘ldirilgan. ' +
      'Bekor qilingan — 404.',
  })
  @ApiOkResponse({
    description: 'PDF fayl: `optovikka-topshirish-akti_OT-000001.pdf`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiNotFoundResponse({ description: 'Akt topilmadi yoki bekor qilingan' })
  async pdf(
    @Param('id') raw: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const document = await sendRpc<LabelDocument>(
      this.inventory,
      { cmd: WHOLESALER_RETURN_RPC.ACT_PDF },
      { id: actRef(raw) },
    );
    return labelPdf(res, document);
  }

  @Post('acts/:id/signed')
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(SignedActUploadInterceptor)
  @ApiParam(ACT_PARAM)
  @ApiOperation({
    summary: 'Imzolangan akt skanini yuklash',
    description:
      'Faqat omborchi va superadmin. Tartib: akt (404) → topshirilgan bo‘lsin (409 «Akt hali topshirilmagan») → skan ' +
      'hali yo‘q (409 «Imzolangan akt allaqachon yuklangan» — almashtirilmaydi [taklif]) → fayl: bitta, `file` ' +
      'maydonida, JPG/PNG/PDF (tarkibidan), 10 MB gacha — 400 `details[file]`. Yopiq saqlanadi. Audit `…act.signed`. ' +
      'Bir daqiqada 30 tadan ortiq — 429.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'JPG, PNG yoki PDF, 10 MB gacha',
        },
      },
    },
  })
  @ApiCreatedResponse({
    type: WholesalerReturnSignedResultDto,
    example: WHOLESALER_RETURN_SIGNED_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'Fayl yo‘q yoki bo‘sh (`FILE_REQUIRED`), 10 MB dan katta (`FILE_TOO_LARGE`), JPG/PNG/PDF emas (`FILE_TYPE_INVALID`), ortiqcha maydon',
  })
  @ApiForbiddenResponse({ description: 'Admin va boshqa rollar' })
  @ApiNotFoundResponse({ description: 'Akt topilmadi' })
  @ApiConflictResponse({
    description: 'Akt hali topshirilmagan yoki skan allaqachon yuklangan',
  })
  @ApiServiceUnavailableResponse({
    description: 'So‘rov kech yetib keldi — qayta yuboring',
  })
  async signed(
    @Param('id') raw: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerReturnSignedResultDto> {
    const id = actRef(raw);
    // saqlashdan oldin: akt, holat, skan yo‘qligi — xatoda file-service ga hech narsa yozilmaydi
    const checked = await sendRpc<WholesalerReturnSignedCheckResult>(
      this.inventory,
      { cmd: WHOLESALER_RETURN_RPC.SIGNED_CHECK },
      { id },
    );
    const stored = await storeSignedAct(
      this.files,
      checked.actId,
      checkSignedActUpload(file),
    );
    let act: WholesalerReturnActDto;
    try {
      act = await sendRpc<WholesalerReturnActDto>(
        this.inventory,
        { cmd: WHOLESALER_RETURN_RPC.SIGNED_ATTACH },
        {
          id,
          objectKey: stored.objectKey,
          fileName: stored.fileName,
          contentType: stored.contentType,
          size: stored.size,
          actorId: user.sub,
          deadline: disputeRpcDeadline(),
        },
      );
    } catch (error) {
      if (isRejected(error))
        await discardSignedAct(this.files, stored.objectKey);
      // javob kelmadi (500, 504) — yozilgan bo‘lishi mumkin: fayl qoladi, holat auditda
      else
        this.audit(
          user.sub,
          'warehouse.wholesaler-return.act.signed',
          checked.number,
          ip,
          { fileName: stored.fileName, size: stored.size, unknown: true },
        );
      throw error;
    }
    this.audit(user.sub, 'warehouse.wholesaler-return.act.signed', act.id, ip, {
      fileName: stored.fileName,
      size: stored.size,
    });
    return { id: act.id, signedScan: act.signedScan! };
  }

  private names() {
    return { catalog: this.catalog, identity: this.identity };
  }

  private async named(act: WholesalerReturnActDto) {
    const [result] = await enrichWholesalerReturnActs(this.names(), [act]);
    return result;
  }

  /** Optovik va variantlar (saralashdagi brak egasi va optovik nomi — R6); o‘chirilgan mahsulotlar ham. */
  private catalogVariants(data: {
    wholesalerId?: string;
  }): Promise<CatalogAttentionVariantsResult> {
    return sendRpc<CatalogAttentionVariantsResult>(
      this.catalog,
      { cmd: WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS },
      data,
    );
  }

  /** Saralanmagan qaytgan posilkalar — ko‘rinish ma’lumoti: 1,5 s ichida javob bo‘lmasa 0. */
  private async sortingReturns(): Promise<number> {
    try {
      const list = await firstValueFrom(
        this.checkout
          .send<unknown[]>({ cmd: WAREHOUSE_RPC.RETURNS }, {})
          .pipe(timeout(NAMES_TIMEOUT_MS)),
      );
      return Array.isArray(list) ? list.length : 0;
    } catch (error) {
      this.logger.warn(
        `saralanmagan posilkalar olinmadi — ${(error as Error)?.message}`,
      );
      return 0;
    }
  }

  private audit(
    actorId: string,
    action: string,
    entityId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): void {
    try {
      void sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId,
          action,
          entityType: 'WholesalerReturnAct',
          entityId,
          meta: { ...meta, ip: ip ?? null },
        },
      ).catch((error: unknown) =>
        this.logger.warn(
          `${action} (${entityId}): audit yozilmadi — ${(error as Error)?.message}`,
        ),
      );
    } catch (error) {
      this.logger.warn(
        `${action} (${entityId}): audit yozilmadi — ${(error as Error)?.message}`,
      );
    }
  }
}
