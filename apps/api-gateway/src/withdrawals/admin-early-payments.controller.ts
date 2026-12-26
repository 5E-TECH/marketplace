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
  Res,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  AdminEarlyPaymentQueryDto,
  CurrentUser,
  EARLY_PAYMENT_RPC,
  EarlyPaymentDto,
  EarlyPaymentPageDto,
  RejectEarlyPaymentDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import { writeAudit } from '../admin/audit-write';

/**
 * BE-120 (TZ 6.8 MOL-10): moliya — optovikka erta to‘lov so‘rovlari. Rollar pul yechishdagidek (BE-23): ko‘rish —
 * ADMIN ham; tasdiq, rad, bank fayli va «To‘landi» — FINANCE va SUPERADMIN.
 * Har amal markaziy auditda (`entityType=EarlyPayment`), eski va yangi holat bilan.
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance/early-payments')
export class AdminEarlyPaymentsController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Optoviklarning erta to‘lov so‘rovlari (holat, optovik filtri)',
  })
  @ApiOkResponse({ type: EarlyPaymentPageDto })
  list(
    @Query() query: AdminEarlyPaymentQueryDto,
  ): Promise<EarlyPaymentPageDto> {
    return sendRpc(this.finance, { cmd: EARLY_PAYMENT_RPC.LIST }, { query });
  }

  @Get(':id')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Bitta so‘rov' })
  @ApiOkResponse({ type: EarlyPaymentDto })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  get(@Param('id', ParseLeadIdPipe) id: string): Promise<EarlyPaymentDto> {
    return sendRpc(this.finance, { cmd: EARLY_PAYMENT_RPC.GET }, { id });
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Tasdiqlash',
    description:
      'Optovikning ochiq erta to‘lovlari shu so‘rov bilan 5 mln so‘mdan oshsa (`requiredApprovals` 2), ikki xil xodim ' +
      'tasdig‘idan keyin `APPROVED` bo‘ladi. Mavjud summa qayta tekshiriladi.',
  })
  @ApiOkResponse({ type: EarlyPaymentDto })
  @ApiForbiddenResponse({ description: 'So‘rovni yuborgan odamning o‘zi' })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'INVALID_STATE: holat mos emas, shu xodim tasdiqlagan yoki mavjud summa yetmaydi',
  })
  async approve(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') approverId: string,
    @Ip() ip?: string,
  ): Promise<EarlyPaymentDto> {
    const before = await this.get(id);
    const after = await sendRpc<EarlyPaymentDto>(
      this.finance,
      { cmd: EARLY_PAYMENT_RPC.APPROVE },
      { id, approverId },
    );
    await this.audit('approve', approverId, ip, before, after);
    return after;
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Rad etish (sabab bilan); band summa bo‘shaydi',
    description: 'Bank fayli olinmaguncha (`REQUESTED`, `APPROVED`).',
  })
  @ApiOkResponse({ type: EarlyPaymentDto })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description: 'INVALID_STATE: bank faylida, to‘langan yoki yopilgan',
  })
  async reject(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') rejectedBy: string,
    @Body() dto: RejectEarlyPaymentDto,
    @Ip() ip?: string,
  ): Promise<EarlyPaymentDto> {
    const before = await this.get(id);
    const after = await sendRpc<EarlyPaymentDto>(
      this.finance,
      { cmd: EARLY_PAYMENT_RPC.REJECT },
      { id, rejectedBy, reason: dto.reason },
    );
    await this.audit('reject', rejectedBy, ip, before, after, {
      reason: dto.reason,
    });
    return after;
  }

  @Get(':id/bank-file')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Bank to‘lov topshiriqnomasi fayli — bitta so‘rov, bitta to‘lov',
    description:
      'Tasdiqlangan so‘rov `EXPORTED` bo‘ladi: rad etib bo‘lmaydi va keyingi haftalik aktdan ayriladi. Format haftalik ' +
      'akt fayli bilan bir xil. Qayta yuklash — o‘sha hujjat raqami va summa; `PAID` dan keyin — 409.',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'CSV (UTF-8 BOM, «;»): `bank-topshiriqnoma_ET-000012.csv`',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'INVALID_STATE: tasdiqlanmagan, mavjud summa yetmaydi, to‘lovchi yoki optovik rekviziti to‘liq emas',
  })
  async bankFile(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') actorId: string,
    @Res({ passthrough: true }) res: Response,
    @Ip() ip?: string,
  ) {
    const before = await this.get(id);
    const file = await sendRpc<LabelDocument>(
      this.finance,
      { cmd: EARLY_PAYMENT_RPC.BANK_FILE },
      { id, exportedBy: actorId },
    );
    await this.audit('bank-file', actorId, ip, before, await this.get(id));
    return labelPdf(res, file);
  }

  @Post(':id/paid')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: '«To‘landi»: moliya bankda o‘tkazdi',
    description:
      'Faqat bank faylidan keyin. Ledger: optovikdan −`amount`, platformaga +`feeAmount`, bankdan `netAmount`. Takror — o‘sha natija.',
  })
  @ApiOkResponse({ type: EarlyPaymentDto })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({ description: 'INVALID_STATE: bank fayli olinmagan' })
  async paid(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') paidBy: string,
    @Ip() ip?: string,
  ): Promise<EarlyPaymentDto> {
    const before = await this.get(id);
    const after = await sendRpc<EarlyPaymentDto>(
      this.finance,
      { cmd: EARLY_PAYMENT_RPC.PAID },
      { id, paidBy },
    );
    await this.audit('paid', paidBy, ip, before, after);
    return after;
  }

  /** Takror bosish (holat ham, tasdiqlar soni ham o‘zgarmagan) auditga yozilmaydi. */
  private async audit(
    action: string,
    actorId: string,
    ip: string | undefined,
    before: EarlyPaymentDto,
    after: EarlyPaymentDto,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    if (
      before.status === after.status &&
      before.approvals.length === after.approvals.length
    )
      return;
    await writeAudit(this.identity, {
      actorId,
      action: `early-payment.${action}`,
      entityType: 'EarlyPayment',
      entityId: after.id,
      meta: {
        number: after.number,
        wholesalerId: after.wholesalerId,
        amount: after.amount,
        feePercent: after.feePercent,
        feeAmount: after.feeAmount,
        netAmount: after.netAmount,
        approvals: after.approvals.length,
        requiredApprovals: after.requiredApprovals,
        before: before.status,
        after: after.status,
        ...extra,
      },
      ip,
    });
  }
}
