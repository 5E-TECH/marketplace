import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  ELCHI_FORECAST_RPC,
  ElchiForecastDispatchPageDto,
  ElchiForecastDispatchQueryDto,
  ElchiForecastDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

/**
 * BE-101 (TZ 6.7 ELC-7, 11-bo‘lim): Elchi quvvat prognozi — admin va superadmin [taklif]: hozirgi prognoz va kunlik
 * yuborish tarixi (holat, urinishlar, xato). Hisob va yuborish checkout-service da.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/elchi-forecast')
export class AdminElchiForecastController {
  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Elchi quvvat prognozi: viloyatlar bo‘yicha ertangi va keyingi kunlar posilka soni',
    description:
      'Hozirgi holat bo‘yicha hisoblanadi (saqlanmaydi, yuborilmaydi). Ertangi kun — tasdiqlangan, hali Elchi’ga ' +
      'topshirilmagan buyurtmalar (CONFIRMED, PICKING, PACKED) + oxirgi 4 hafta haftaning shu kunidagi yangi buyurtmalar ' +
      'o‘rtachasi; keyingi kunlar — faqat o‘rtacha (yuqoriga yaxlitlangan). Elchi’ga har kuni 18:00 (Toshkent, sozlama) ' +
      'yuboriladi — tarix: `GET admin/elchi-forecast/dispatches`.',
  })
  @ApiOkResponse({ type: ElchiForecastDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  preview(): Promise<ElchiForecastDto> {
    return sendRpc(this.checkout, { cmd: ELCHI_FORECAST_RPC.PREVIEW }, {});
  }

  @Get('dispatches')
  @ApiOperation({
    summary:
      'Elchi prognozi yuborish tarixi (kunga bitta qator, yangisi tepada)',
    description:
      'Holat: SENT — yuborildi; PENDING — qayta urinish kutilmoqda; FAILED — urinishlar tugadi, adminga xabar ' +
      'berildi; SKIPPED — kanal o‘chiq (EQ-06 gacha), prognoz saqlandi. `forecast` — yuborilgan nusxa.',
  })
  @ApiOkResponse({ type: ElchiForecastDispatchPageDto })
  @ApiBadRequestResponse({ description: 'page yoki limit noto‘g‘ri' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  dispatches(
    @Query() query: ElchiForecastDispatchQueryDto,
  ): Promise<ElchiForecastDispatchPageDto> {
    return sendRpc(
      this.checkout,
      { cmd: ELCHI_FORECAST_RPC.DISPATCHES },
      { query: { ...query } },
    );
  }
}
