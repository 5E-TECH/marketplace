import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  PlatformMetricsDto,
  PlatformMetricsQueryDto,
  RmqClient,
  Role,
  Roles,
} from '@app/common';
import { loadPlatformMetrics } from './platform-metrics.load';

/**
 * BE-46 (FE-22, ADM-5, TZ 9-bo‘lim): platforma ko‘rsatkichlari — faqat ADMIN va SUPERADMIN (TC5).
 * Lid voronkasi lead-service dan (BE-28 ta’riflari bilan, TC2), moliya qismi (hissa, sverka farqi, pul yechish
 * muddati) finance dan — faqat kun kesimida. Upsell (9-bo‘lim, 7-qator) 2-bosqichda.
 */
@ApiTags('admin-metrics')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/metrics')
export class AdminMetricsController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Platforma ko‘rsatkichlari (TZ 9): kun, sotuvchi, operator yoki offer kesimida',
    description:
      'Davr — Toshkent kunlari, `to` kiradi, ko‘pi bilan 366 kun. Har ko‘rsatkich o‘z hodisasi kuni bo‘yicha (lid — kelgan, tasdiq — tasdiqlangan, sotuv — yetkazilgan kuni). Moliya qismi faqat kun kesimida, boshqa kesimda null.',
  })
  @ApiOkResponse({ type: PlatformMetricsDto })
  @ApiForbiddenResponse({ description: 'ADMIN va SUPERADMIN dan boshqa rol' })
  @ApiServiceUnavailableResponse({
    description:
      'errorCode RECONCILIATION_TIMEOUT — moliya qismi muddatdan (8 s) oshdi: davrni qisqartirib qayta urinib ko‘ring',
  })
  metrics(
    @Query() query: PlatformMetricsQueryDto,
  ): Promise<PlatformMetricsDto> {
    return loadPlatformMetrics(this.lead, this.finance, query);
  }
}
