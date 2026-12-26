import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  FINANCE_DASHBOARD_RPC,
  FinanceDashboardDto,
  FinanceDashboardQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import {
  onReconciliationTimeout,
  RECONCILIATION_TIMEOUT_RETRY_MESSAGE,
} from '../withdrawals/reconciliation-timeout';

/**
 * BE-105 (MOL-9, 9-bo‘lim «Moliya» paneli): moliya bitta panelda kunlik pul oqimi, HOLD va AVAILABLE qoldiqlarni,
 * Elchi’dan kutilayotgan pulni, sverka farqi va pul yechish medianasini ko‘radi. Faqat o‘qish. Rollar — moliya
 * hisoblari (BE-62) bilan bir xil: FINANCE va SUPERADMIN [taklif].
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.SUPERADMIN)
@Controller('admin/finance')
export class AdminFinanceDashboardController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  @Get('dashboard')
  @ApiOperation({
    summary:
      'Moliya paneli: kunlik pul oqimi, qoldiqlar, Elchi’dan kutilayotgan',
    description:
      '`days` — davrdagi har Toshkent kuni (bo‘sh kun — nollar): Elchi o‘tkazmalari (sverka `elchiTotal`, rad to‘lovi ayirilgan) va rad to‘lovi — o‘tkazma kuni; sotuvchilarga (kartaga), soliq (1%) va optoviklarga to‘lov — «To‘landi» kuni; `net` = Elchi − sotuvchilar − optoviklar (soliq kirmaydi [taklif]); sverka farqi va yechish medianasi — 9-bo‘lim (`GET /admin/metrics`) bilan bir xil. ' +
      '`balances` — hisob turi bo‘yicha joriy HOLD/AVAILABLE (BE-62 `accounts` bilan bir xil); `elchiAwaiting` — hozir Elchi’dan kutilayotgan pul (BE-62 `elchi-account`). Ikkalasi davrga bog‘liq emas.',
  })
  @ApiOkResponse({ type: FinanceDashboardDto })
  @ApiBadRequestResponse({
    description: '`from`/`to` sana emas, `from > to` yoki 366 kundan uzun',
  })
  @ApiForbiddenResponse({ description: 'FINANCE va SUPERADMIN dan boshqa rol' })
  @ApiServiceUnavailableResponse({
    description: `O‘qish 8 s dan oshdi — \`errorCode\` RECONCILIATION_TIMEOUT: «${RECONCILIATION_TIMEOUT_RETRY_MESSAGE}»`,
  })
  dashboard(
    @Query() query: FinanceDashboardQueryDto,
  ): Promise<FinanceDashboardDto> {
    return sendRpc<FinanceDashboardDto>(
      this.finance,
      { cmd: FINANCE_DASHBOARD_RPC.DASHBOARD },
      { from: query.from, to: query.to },
    ).catch(onReconciliationTimeout(RECONCILIATION_TIMEOUT_RETRY_MESSAGE));
  }
}
