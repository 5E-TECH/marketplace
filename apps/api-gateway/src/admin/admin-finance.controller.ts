import { Body, Controller, Get, Inject, Post, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  COD_DAILY_CHECK_RPC,
  CodDailyCheckDto,
  CodDailyCheckQueryDto,
  Role,
  Roles,
  RmqClient,
  sendRpc,
} from '@app/common';

/**
 * BE-70: eski do‘kon moliyasi yo‘llari (`ledger`, `payouts`, `reports`, `commissions`) o‘chirildi — 404.
 * Moliya hisoblari, sverka va yechib olishlar — BE-22/BE-46/BE-62 controllerlarida.
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance')
export class AdminFinanceController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  /** BE-21 (TZ ELC-4): kunlik COD sverkasi — Elchi o‘tkazmalari buyurtma jurnali bilan. */
  @Get('cod-reconciliation')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERVISOR, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Kunlik COD sverkasi (sana bo‘yicha; bo‘sh — kecha)',
    description:
      'Har kuni 09:00 (Toshkent) hisoblanadi. Mos kelmagan buyurtmalar ro‘yxati bilan; farq bo‘lsa moliya va nazoratchiga xabar ketgan.',
  })
  @ApiOkResponse({ type: CodDailyCheckDto })
  @ApiNotFoundResponse({ description: 'Bu kun uchun sverka hali yo‘q' })
  codDailyCheck(@Query() query: CodDailyCheckQueryDto) {
    return sendRpc(
      this.finance,
      { cmd: COD_DAILY_CHECK_RPC.GET },
      { date: query.date },
    );
  }

  @Post('cod-reconciliation/run')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Kunlik COD sverkasini qayta hisoblash',
    description: 'Natija yangilanadi; farq xabari bir kun uchun bir marta.',
  })
  @ApiOkResponse({ type: CodDailyCheckDto })
  codDailyCheckRun(@Body() body: CodDailyCheckQueryDto) {
    return sendRpc(
      this.finance,
      { cmd: COD_DAILY_CHECK_RPC.RUN },
      { date: body?.date },
    );
  }
}
