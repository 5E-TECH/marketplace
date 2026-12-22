import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  METRICS_GATES_RPC,
  MetricsGatesDto,
  MetricsGatesQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

/** Ko‘p haftalik hisob (har hafta BE-46 jami + 2 so‘rov) — umumiy 10 s dan uzunroq muddat [taklif]. */
export const GATES_RPC_TIMEOUT_MS = 30_000;

/**
 * BE-123 (TZ 10-bo‘lim): darvozalar kuzatuvi — faqat SUPERADMIN. Hisob lead-service da (`lead.stats.gates`),
 * mezon qiymatlari `apps/lead-service/src/gate-criteria.ts` da.
 */
@ApiTags('admin-metrics')
@ApiBearerAuth()
@Roles(Role.SUPERADMIN)
@Controller('admin/metrics/gates')
export class AdminGatesController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get()
  @ApiOperation({
    summary:
      'Darvozalar (TZ 10): A va B mezonlari haftalik, ketma-ket haftalar',
    description:
      'To‘liq haftalar (Dush–Yak, Toshkent), eskidan yangiga. Har mezon: oxirgi hafta qiymati, holati (MET / NOT_MET / NO_DATA), ketma-ket haftalar soni va tarixi. «Hissa» va «oylik operatsion foyda» xarajat kiritilmaguncha (EQ-21) — NO_DATA: bajarilmagan deb hisoblanmaydi va ketma-ketlikni buzmaydi, lekin darvoza `passed` bo‘lmaydi.',
  })
  @ApiOkResponse({ type: MetricsGatesDto })
  @ApiForbiddenResponse({ description: 'SUPERADMIN dan boshqa rol' })
  gates(@Query() query: MetricsGatesQueryDto): Promise<MetricsGatesDto> {
    return sendRpc<MetricsGatesDto>(
      this.lead,
      { cmd: METRICS_GATES_RPC },
      { weeks: query.weeks, to: query.to },
      GATES_RPC_TIMEOUT_MS,
    );
  }
}
