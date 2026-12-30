import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Logger,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  compareDeliveries,
  DELIVERIES_MAX_DEPTH,
  DELIVERY_STATES,
  DeliverySourceQuery,
  DeliverySourceResult,
  DeliveryState,
  INTEGRATION_DELIVERIES_RPC,
  IntegrationDeliveriesPageDto,
  IntegrationDeliveriesQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UserNamesClient,
} from '@app/common';

/** Bitta manba shu vaqtda javob bermasa — u `unavailable` ga yoziladi, qolgani ko‘rsatiladi. */
export const DELIVERIES_SOURCE_TIMEOUT_MS = 8_000;

/**
 * BE-142 (FE-37 §4.2, karta TC3): yuborishlar jurnali — postback, Meta CAPI, TikTok (lead-service) va SMS
 * (notification-service) bitta ro‘yxatda. Har manbadan `sahifa × hajm` gacha qator olinadi va bir xil tartib bilan
 * birlashtiriladi: muammolilar (navbatda, xato) tepada, keyin yangisi. Faqat o‘qish.
 */
@ApiTags('admin-integration')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@ApiForbiddenResponse({ description: 'ADMIN va SUPERADMIN dan boshqa rol' })
@Controller('admin/integration')
export class AdminIntegrationDeliveriesController {
  private readonly logger = new Logger(
    AdminIntegrationDeliveriesController.name,
  );
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.NOTIFICATION) private readonly notification: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  @Get('deliveries')
  @ApiOperation({
    summary: 'Yuborishlar jurnali: postback, Meta CAPI, TikTok va SMS',
    description:
      'Filtrlar: `channel`, `status` (PENDING, FAILED, SKIPPED, SENT), `event`, `search` — buyurtma yoki lid raqami ' +
      '(L-1071 ham), `from`/`to` — Toshkent kuni. Tartib: muammolilar tepada, keyin yangisi. `counts` — holat filtrisiz. ' +
      'Qabul qiluvchi sirsiz: postback — domen, SMS — oxirgi 4 raqam; token, imzo, matn yo‘q. SMS da `responseCode` null. ' +
      'Manba javob bermasa — `unavailable` da, qolgan kanallar ko‘rsatiladi. Chuqurlik: sahifa × hajm ≤ 2000.',
  })
  @ApiOkResponse({ type: IntegrationDeliveriesPageDto })
  @ApiBadRequestResponse({
    description: 'Filtr noto‘g‘ri yoki sahifa juda chuqur',
  })
  async deliveries(
    @Query() query: IntegrationDeliveriesQueryDto,
  ): Promise<IntegrationDeliveriesPageDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const take = page * limit;
    if (take > DELIVERIES_MAX_DEPTH)
      throw new BadRequestException(
        `Sahifa juda chuqur: page × limit ≤ ${DELIVERIES_MAX_DEPTH}, filtr bilan toraytiring`,
      );
    const source: DeliverySourceQuery = {
      channel: query.channel,
      status: query.status,
      event: query.event,
      ref: query.search ? query.search.replace(/^[Ll]-/, '') : undefined,
      from: query.from,
      to: query.to,
      take,
    };
    const wantLead = query.channel !== 'SMS';
    const wantSms = !query.channel || query.channel === 'SMS';
    const unavailable: string[] = [];
    const ask = (name: string, client: ClientProxy, cmd: string) =>
      sendRpc<DeliverySourceResult>(
        client,
        { cmd },
        source,
        DELIVERIES_SOURCE_TIMEOUT_MS,
      ).catch((error: Error & { status?: number; statusCode?: number }) => {
        const status = error?.status ?? error?.statusCode;
        if (status === 400) throw error;
        this.logger.warn(
          `Yuborishlar jurnali: ${name} javob bermadi — ${error?.message}`,
        );
        unavailable.push(name);
        return null;
      });
    const [lead, sms] = await Promise.all([
      wantLead ? ask('LEAD', this.lead, INTEGRATION_DELIVERIES_RPC.LEAD) : null,
      wantSms
        ? ask('SMS', this.notification, INTEGRATION_DELIVERIES_RPC.SMS)
        : null,
    ]);
    const counts = Object.fromEntries(
      DELIVERY_STATES.map((s) => [s, 0]),
    ) as Record<DeliveryState, number>;
    for (const part of [lead, sms])
      for (const s of DELIVERY_STATES)
        counts[s] += Number(part?.counts?.[s] ?? 0);
    const all = DELIVERY_STATES.reduce((sum, s) => sum + counts[s], 0);
    const total = query.status ? counts[query.status] : all;
    const merged = [...(lead?.items ?? []), ...(sms?.items ?? [])].sort(
      compareDeliveries,
    );
    const slice = merged.slice((page - 1) * limit, page * limit);
    const sellers = await this.names
      .lookup(slice.map((r) => r.affiliateId))
      .catch(() => new Map<string, { name?: string }>());
    return {
      items: slice.map(({ affiliateId, ...row }) => ({
        ...row,
        sellerName: (affiliateId && sellers.get(affiliateId)?.name) || null,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      counts: { ALL: all, ...counts },
      unavailable,
    };
  }
}
