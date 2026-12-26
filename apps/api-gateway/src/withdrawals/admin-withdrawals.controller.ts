import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
  Put,
  Query,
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
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminWithdrawalQueryDto,
  AffiliateSelfEmployedDto,
  CreateOperatorWithdrawalDto,
  CurrentUser,
  ErrorCode,
  FINANCE_WITHDRAWAL_RPC,
  OPERATOR_FEE_RPC,
  OperatorPayee,
  OperatorWithdrawalInput,
  PayoutResultDto,
  RejectWithdrawalDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SetSelfEmployedDto,
  WithdrawalDto,
  WithdrawalOwnerType,
  WithdrawalPageDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { currentFullName, recheckOnNameChange } from './name-recheck';
import { writeAudit } from '../admin/audit-write';

/**
 * Moliya: pul yechish so‘rovlari (BE-23; MOL-5, FE-20). Tasdiq, rad va «To‘landi» — moliya xodimi (T01:170);
 * FINANCE va SUPERADMIN (BE-05). Ro‘yxatni ADMIN ham ko‘radi (eski payout kabi).
 * BE-27 (ADM-6, QA 2026-12-16): tasdiq, rad, «To‘landi» va qo‘lda natija markaziy audit jurnalida
 * (`entityType=WithdrawalRequest`) — kim, qachon, eski va yangi holat; kutib yoziladi (`writeAudit`).
 * BE-68: sotuvchiga «Pul o‘tkazildi» hodisasi (`finance.withdrawal.paid`) endi finance-service da, «To‘landi» jurnali
 * bilan bitta tranzaksiyada outboxga yoziladi — gateway yubormaydi.
 * BE-81: YaTT operator so‘rovlari ham shu ro‘yxatda va shu amallar bilan (`ownerType = OPERATOR`).
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance')
export class AdminWithdrawalsController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('withdrawals')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Pul yechish so‘rovlari (holat, sotuvchi yoki operator filtri)',
    description:
      'BE-81: YaTT operator so‘rovlari ham shu yerda — `ownerType = OPERATOR`, pul `payeeName` (STIR `payeeTin`) ga.',
  })
  @ApiOkResponse({ type: WithdrawalPageDto })
  list(@Query() query: AdminWithdrawalQueryDto): Promise<WithdrawalPageDto> {
    return sendRpc(
      this.finance,
      { cmd: FINANCE_WITHDRAWAL_RPC.ADMIN_LIST },
      { query },
    );
  }

  @Post('withdrawals/:id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Tasdiqlash',
    description:
      '5 mln dan katta so‘rov ikki xil xodim tasdig‘idan keyin «Tasdiqlandi» bo‘ladi; bir xodim ikki marta tasdiqlay olmaydi. Maqomi tasdiqlanmagan sotuvchi — 400. BE-81: o‘z puliga — 409; operator o‘rniga ochilgan so‘rovni ochgan xodim tasdiqlamaydi — 409; o‘zi so‘rov yuborgan operatorning ish joyi yopilgan bo‘lsa — 409 (rad etib, operator o‘rniga oching).',
  })
  @ApiOkResponse({ type: WithdrawalDto })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'INVALID_STATE: holat mos emas yoki shu xodim tasdiqlagan; NAME_CHANGED: ism tasdiqlangandan farq qiladi — maqom qayta tekshiruvda',
  })
  async approve(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') approverId: string,
    @Ip() ip?: string,
  ): Promise<WithdrawalDto> {
    // pul shundan keyin o‘tkaziladi — maqom tasdiqlangan ism bilan hali mos ekani shu yerda tekshiriladi (BE-25 5-tur)
    const before = await sendRpc<WithdrawalDto>(
      this.finance,
      { cmd: FINANCE_WITHDRAWAL_RPC.GET },
      { id },
    );
    const approve = (payee: {
      currentFullName?: string;
      payeeActive?: boolean;
    }) =>
      sendRpc<WithdrawalDto>(
        this.finance,
        { cmd: FINANCE_WITHDRAWAL_RPC.APPROVE },
        { id, approverId, ...payee },
      );
    const { affiliateId } = before;
    let result: WithdrawalDto;
    // BE-81: YaTT operatorda maqom yo‘q, ism va STIR so‘rovga muhrlangan — hozir ishlayotgani tekshiriladi
    if (before.ownerType === WithdrawalOwnerType.OPERATOR)
      result = await approve({
        payeeActive: (await this.operatorPayee(affiliateId)).active,
      });
    else {
      const fullName = await currentFullName(this.identity, affiliateId);
      result = await recheckOnNameChange(
        { finance: this.finance, identity: this.identity },
        { affiliateId, fullName, actorId: approverId },
        () => approve({ currentFullName: fullName }),
      );
    }
    // har tasdiq yoziladi: 5 mln dan katta so‘rovda birinchi tasdiqdan keyin holat o‘zgarmaydi, tasdiqlar soni oshadi
    await this.audit(approverId, 'withdrawal.approve', id, ip, before, result, {
      approvals: result.approvals?.length ?? null,
      requiredApprovals: result.requiredApprovals ?? null,
    });
    return result;
  }

  @Post('withdrawals/:id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Rad etish (sabab bilan); band summa bo‘shaydi' })
  @ApiOkResponse({ type: WithdrawalDto })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description: 'INVALID_STATE: to‘langan yoki rad etilgan',
  })
  async reject(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') rejectedBy: string,
    @Body() dto: RejectWithdrawalDto,
    @Ip() ip?: string,
  ): Promise<WithdrawalDto> {
    const before = await sendRpc<WithdrawalDto>(
      this.finance,
      { cmd: FINANCE_WITHDRAWAL_RPC.GET },
      { id },
    );
    const result = await sendRpc<WithdrawalDto>(
      this.finance,
      { cmd: FINANCE_WITHDRAWAL_RPC.REJECT },
      { id, rejectedBy, reason: dto.reason },
    );
    await this.audit(rejectedBy, 'withdrawal.reject', id, ip, before, result, {
      reason: dto.reason,
    });
    return result;
  }

  @Post('withdrawals/:id/paid')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: '«To‘landi»: moliya kartaga qo‘lda o‘tkazdi',
    description:
      'Faqat tasdiqlangan so‘rov; ledgerga jurnal: sotuvchidan −summa, 1% soliq alohida qator. Takror bosilsa — o‘sha natija.',
  })
  @ApiOkResponse({ type: WithdrawalDto })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'INVALID_STATE: tasdiqlanmagan, tasdiqlar yetmaydi yoki balans yetmaydi',
  })
  async paid(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') paidBy: string,
    @Ip() ip?: string,
  ): Promise<WithdrawalDto> {
    const before = await sendRpc<WithdrawalDto>(
      this.finance,
      { cmd: FINANCE_WITHDRAWAL_RPC.GET },
      { id },
    );
    const result = await sendRpc<WithdrawalDto>(
      this.finance,
      { cmd: FINANCE_WITHDRAWAL_RPC.PAID },
      { id, paidBy },
    );
    // takror bosish — o‘sha natija, holat o‘zgarmagan: auditga ikkinchi marta yozilmaydi
    if (before.status !== result.status)
      await this.audit(paidBy, 'withdrawal.paid', id, ip, before, result, {
        taxAmount: result.taxAmount,
        netAmount: result.netAmount,
        payoutMode: result.payoutMode ?? null,
      });
    // BE-24 (TC4) sotuvchiga «Pul o‘tkazildi» — BE-68 dan finance outboxidan (takror bosish yangi hodisa bermaydi)
    return result;
  }

  @Post('withdrawals/:id/payout-result')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Kartaga yuborilgan so‘rov natijasini qo‘lda kiritish (BE-32)',
    description:
      'Provayder javobi kelmagan (`PAYING`) so‘rov: moliya provayder kabinetida tekshirib `PAID` (pul tushgan — jurnal yoziladi) yoki `FAILED` (tushmagan — pul «Mavjud» da qoladi) kiritadi. Izoh majburiy, auditga yoziladi.',
  })
  @ApiOkResponse({ type: WithdrawalDto })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description: 'INVALID_STATE: so‘rov kartaga yuborilmagan (`PAYING` emas)',
  })
  async payoutResult(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') actorId: string,
    @Body() dto: PayoutResultDto,
    @Ip() ip: string,
  ): Promise<WithdrawalDto> {
    const result = await sendRpc<WithdrawalDto>(
      this.finance,
      { cmd: FINANCE_WITHDRAWAL_RPC.PAYOUT_RESULT },
      { id, result: dto.result, note: dto.note, actorId },
    );
    await writeAudit(this.identity, {
      actorId,
      action: 'withdrawal.payout.resolve',
      entityType: 'WithdrawalRequest',
      entityId: id,
      meta: { result: dto.result, note: dto.note },
      ip,
    });
    return result;
  }

  @Post('operators/:id/withdrawals')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Ish joyi yopilgan operator o‘rniga pul yechish so‘rovi (BE-81)',
    description:
      'Tasdig‘i qaytarilgan, bloklangan, roli almashgan yoki o‘chirilgan YaTT operator kabinetga kira olmaydi, ishlagan puli ' +
      'esa hisobida qoladi [taklif]. Ishlayotgan operator so‘rovni o‘zi yuboradi — 409. Eng kam summa qo‘llanmaydi; ' +
      'so‘rovni boshqa xodim tasdiqlaydi. Izoh majburiy, auditga yoziladi.',
  })
  @ApiCreatedResponse({ type: WithdrawalDto })
  @ApiBadRequestResponse({
    description:
      '`WITHDRAWAL_DAILY_LIMIT` (bugun so‘rov bor), `WITHDRAWAL_OVER_AVAILABLE`; izoh yoki summa noto‘g‘ri',
  })
  @ApiNotFoundResponse({ description: 'Operator topilmadi' })
  @ApiConflictResponse({
    description:
      'INVALID_STATE: operator ishlayapti yoki tasdiqlangan YaTT arizasi yo‘q',
  })
  async createForOperator(
    @Param('id', ParseLeadIdPipe) operatorId: string,
    @CurrentUser('sub') requestedBy: string,
    @Body() dto: CreateOperatorWithdrawalDto,
    @Ip() ip?: string,
  ): Promise<WithdrawalDto> {
    const input: OperatorWithdrawalInput = {
      payee: await this.operatorPayee(operatorId),
      amount: dto.amount,
      requestedBy,
      comment: dto.comment,
    };
    const result = await sendRpc<WithdrawalDto>(
      this.finance,
      { cmd: OPERATOR_FEE_RPC.WITHDRAWAL_CREATE },
      input,
    );
    await writeAudit(this.identity, {
      actorId: requestedBy,
      action: 'withdrawal.create-for-operator',
      entityType: 'WithdrawalRequest',
      entityId: result.id,
      meta: { operatorId, amount: result.amount, comment: dto.comment },
      ip,
    });
    return result;
  }

  @Put('affiliates/:id/self-employed')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'O‘zini o‘zi band qilganlik belgisi — arizasiz, qo‘lda',
    description:
      'Belgisiz sotuvchining so‘rovi rad etiladi (T01:471). Sotuvchi ariza yuborgan bo‘lsa — `admin/finance/self-employed` da tasdiqlanadi (bu yerda 409 ALREADY_PENDING).',
  })
  @ApiOkResponse({ type: AffiliateSelfEmployedDto })
  async setSelfEmployed(
    @Param('id', ParseLeadIdPipe) affiliateId: string,
    @CurrentUser('sub') updatedBy: string,
    @Body() dto: SetSelfEmployedDto,
    @Ip() ip: string,
  ): Promise<AffiliateSelfEmployedDto> {
    // qo‘lda tasdiq ham ism bilan bog‘lanadi: ism o‘zgarsa qayta tekshiriladi (BE-25 5-tur)
    const fullName = dto.selfEmployed
      ? await currentFullName(this.identity, affiliateId)
      : '';
    if (dto.selfEmployed && !fullName)
      throw new ConflictException({
        message: 'Sotuvchi profilida ism va familiya yo‘q',
        errorCode: ErrorCode.PROFILE_NAME_REQUIRED,
      });
    const result = await recheckOnNameChange(
      { finance: this.finance, identity: this.identity },
      { affiliateId, fullName, actorId: updatedBy },
      () =>
        sendRpc<AffiliateSelfEmployedDto>(
          this.finance,
          { cmd: FINANCE_WITHDRAWAL_RPC.SELF_EMPLOYED_SET },
          { affiliateId, selfEmployed: dto.selfEmployed, updatedBy, fullName },
        ),
    );
    await writeAudit(this.identity, {
      actorId: updatedBy,
      action: 'self-employed.manual',
      entityType: 'User',
      entityId: affiliateId,
      meta: { affiliateId, selfEmployed: dto.selfEmployed },
      ip,
    });
    return result;
  }

  private operatorPayee(operatorId: string): Promise<OperatorPayee> {
    return sendRpc(
      this.identity,
      { cmd: OPERATOR_FEE_RPC.PAYEE },
      { operatorId },
    );
  }

  /** Pul yechish amali auditi: sotuvchi, summa, eski va yangi holat (`before`/`after`) va amalga xos maydonlar. */
  private audit(
    actorId: string,
    action: string,
    id: string,
    ip: string | undefined,
    before: WithdrawalDto,
    after: WithdrawalDto,
    extra: Record<string, unknown>,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId,
      action,
      entityType: 'WithdrawalRequest',
      entityId: id,
      meta: {
        // BE-81: operator so‘rovida `affiliateId` — operator ID si
        ownerType: after.ownerType ?? WithdrawalOwnerType.AFFILIATE,
        affiliateId: after.affiliateId ?? before.affiliateId ?? null,
        amount: after.amount ?? before.amount ?? null,
        before: before.status ?? null,
        after: after.status ?? null,
        ...extra,
      },
      ip,
    });
  }
}
