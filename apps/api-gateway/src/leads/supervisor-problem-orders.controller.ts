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
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  PROBLEM_ORDERS_RPC,
  ProblemOrderHistoryDto,
  ProblemOrderResolutionDto,
  ProblemOrdersPageDto,
  ProblemOrdersQueryDto,
  ResolveProblemOrderDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';
import { auditOrderAction } from './order-audit';

/**
 * BE-96 (TZ 6.5 BUY-7): muammoli buyurtmalar — nazoratchi ro‘yxati (sabab tabi bilan, sahifalab) va «Hal qilindi»
 * (izoh majburiy, tarixda kim va qachon). Nazoratchi, admin va superadmin; sotuvchi, operator va boshqalar — 403.
 * Ro‘yxat checkout-service da hisoblanadi; mijoz telefoni niqoblangan, manzil satri faqat «Manzil noto‘g‘ri» qatorida.
 */
@ApiTags('supervisor')
@ApiBearerAuth()
@Roles(Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN)
@Controller('supervisor/problem-orders')
export class SupervisorProblemOrdersController {
  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Muammoli buyurtmalar: 3 kundan ortiq bir holatda, manzil noto‘g‘ri, mijoz qayta so‘ragan',
    description:
      'Tab — `reason` (berilmasa hammasi); har qator — buyurtma × sabab, eng eski muammo tepada. `counts` — tablar soni. ' +
      '«3 kundan ortiq» — shu holatda to‘liq kunlar > 3 (4 × 24 soatdan keyin); Yopildi, Bekor qilindi, Qaytib keldi ' +
      'kirmaydi. Manzil va qayta so‘rov — faqat yetkazilmagan buyurtmada. Hal qilingani qayta chiqmaydi: «3 kundan ' +
      'ortiq» — holat o‘zgarmasa keyingi 3 kun, boshqalar — yangi signal kelmaguncha. Nazoratchiga har kuni 08:00 ' +
      '(Toshkent) panel xabari.',
  })
  @ApiOkResponse({ type: ProblemOrdersPageDto })
  @ApiBadRequestResponse({ description: 'reason, page yoki limit noto‘g‘ri' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(@Query() query: ProblemOrdersQueryDto): Promise<ProblemOrdersPageDto> {
    return sendRpc(
      this.checkout,
      { cmd: PROBLEM_ORDERS_RPC.LIST },
      { query: { ...query } },
    );
  }

  @Get(':orderId/history')
  @ApiOperation({
    summary:
      'Buyurtmaning muammo tarixi: «Hal qilindi» (kim, qachon, izoh) va signallar',
  })
  @ApiOkResponse({ type: ProblemOrderHistoryDto })
  @ApiNotFoundResponse({ description: 'Lid buyurtmasi topilmadi' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  history(
    @Param('orderId', ParseLeadIdPipe) orderId: string,
  ): Promise<ProblemOrderHistoryDto> {
    return sendRpc(
      this.checkout,
      { cmd: PROBLEM_ORDERS_RPC.HISTORY },
      { orderId },
    );
  }

  @Post(':orderId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Hal qilindi» — sabab va izoh bilan',
    description:
      'Izoh majburiy (3–1000 belgi). Tarixga kim, qachon, izoh va o‘sha paytdagi holat yoziladi; audit jurnalida ham.',
  })
  @ApiOkResponse({ type: ProblemOrderResolutionDto })
  @ApiBadRequestResponse({ description: 'Izoh yo‘q yoki sabab noto‘g‘ri' })
  @ApiNotFoundResponse({ description: 'Lid buyurtmasi topilmadi' })
  @ApiConflictResponse({
    description:
      'errorCode INVALID_STATE — buyurtma bu sabab bo‘yicha ro‘yxatda emas (allaqachon hal qilingan)',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async resolve(
    @Param('orderId', ParseLeadIdPipe) orderId: string,
    @Body() dto: ResolveProblemOrderDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<ProblemOrderResolutionDto> {
    const result = await sendRpc<ProblemOrderResolutionDto>(
      this.checkout,
      { cmd: PROBLEM_ORDERS_RPC.RESOLVE },
      {
        orderId,
        reason: dto.reason,
        note: dto.note,
        actor: { id: user.sub, role: user.role },
      },
    );
    auditOrderAction(this.identity, user, 'order.problem.resolve', orderId, {
      reason: dto.reason,
      note: dto.note,
      ip: ip || null,
    });
    return result;
  }
}
