import {
  Controller,
  Get,
  Inject,
  Ip,
  Logger,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  AdminShipmentsQueryDto,
  AdminWebhooksQueryDto,
  CurrentUser,
  GeoSyncResultDto,
  JwtUser,
  PARCEL_QUEUE_RPC,
  ParcelQueueState,
  Role,
  Roles,
  RmqClient,
  sendRpc,
} from '@app/common';
import {
  ADMIN_INTEGRATION_SHIPMENTS_PAGE_EXAMPLE,
  ADMIN_INTEGRATION_WEBHOOKS_PAGE_EXAMPLE,
} from './admin-m1.examples';

/** Navbat holati ro‘yxatga qo‘shimcha: integratsiya shu vaqtda javob bermasa `queue` null (ro‘yxat baribir ochiladi). */
export const PARCEL_QUEUE_TIMEOUT_MS = 3_000;

type ShipmentRow = Record<string, unknown> & {
  salesOrderId?: string | null;
  parcelSeq?: number | null;
};

/** C1.44 — Elchi hududlar keshini admin tomonidan boshqarish. */
@ApiTags('admin-integration')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/integration')
export class AdminIntegrationController {
  private readonly logger = new Logger(AdminIntegrationController.name);

  constructor(
    @Inject(RmqClient.INTEGRATION) private readonly integration: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
  ) {}

  @Post('geo/sync')
  @ApiOperation({ summary: 'Elchi viloyat/tuman keshini hozir sinxronlash' })
  @ApiOkResponse({ type: GeoSyncResultDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async syncGeo(@CurrentUser() admin: JwtUser, @Ip() ip: string) {
    const result = await sendRpc<GeoSyncResultDto>(
      this.integration,
      { cmd: 'integration.geo.sync' },
      {},
    );
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: admin.sub,
        action: 'integration.geo.sync',
        entityType: 'GeoCache',
        entityId: null,
        meta: { ip: ip ?? null, ...result },
      },
    ).catch(() => undefined);
    return result;
  }

  @Get('shipments')
  @ApiOperation({
    summary: 'Elchi posilkalari va Elchi’ga topshirilmagan buyurtmalar',
    description:
      '`shipmentState`: `all` (sukut), `created` — posilkasi bor, ' +
      '`missing` — tasdiqlangan/to‘langan, lekin posilkasi yaratilmagan ' +
      '(qotib qolgan). Qatorda `orderStatus` va `paymentMethod` ham bor.',
  })
  @ApiOkResponse({
    description:
      'Posilka (`shipmentId` — Elchi raqami, yaratilmagan bo‘lsa null) va buyurtma holati; summa butun so‘m. ' +
      '`parcelSeq` — bo‘lingan buyurtmada posilka tartib raqami. `queue` — Elchi’ga yuborish navbatidagi so‘rov ' +
      '(holat, urinishlar, oxirgi xato va uning kodi, oxirgi va keyingi urinish vaqti); navbatda yo‘q yoki ' +
      'integratsiya javob bermasa — null',
    schema: { example: ADMIN_INTEGRATION_SHIPMENTS_PAGE_EXAMPLE },
  })
  async shipments(@Query() query: AdminShipmentsQueryDto) {
    const page = await sendRpc<{ items?: ShipmentRow[] }>(
      this.checkout,
      { cmd: 'checkout.admin.integration.shipments-list' },
      { query },
    );
    const items = Array.isArray(page?.items) ? page.items : [];
    if (!items.length) return page;
    const queue = await this.queueOf(items);
    return {
      ...page,
      items: items.map((row) => ({
        ...row,
        queue:
          queue?.get(`${row.salesOrderId}:${Number(row.parcelSeq ?? 1)}`) ??
          null,
      })),
    };
  }

  /**
   * BE-142 (FE-37 §1.4): sahifadagi posilkalar uchun navbat holati — bitta RPC. Integratsiya javob bermasa yoki
   * xato qaytarsa — null (har qatorda `queue: null`), ro‘yxatning o‘zi yiqilmaydi.
   */
  private async queueOf(
    items: ShipmentRow[],
  ): Promise<Map<
    string,
    Omit<ParcelQueueState, 'orderId' | 'parcelSeq'>
  > | null> {
    const parcels = items
      .filter((row) => row.salesOrderId)
      .map((row) => ({
        orderId: String(row.salesOrderId),
        parcelSeq: Number(row.parcelSeq ?? 1),
      }));
    if (!parcels.length) return new Map();
    try {
      const rows = await sendRpc<ParcelQueueState[]>(
        this.integration,
        { cmd: PARCEL_QUEUE_RPC.STATE },
        { parcels },
        PARCEL_QUEUE_TIMEOUT_MS,
      );
      const map = new Map<
        string,
        Omit<ParcelQueueState, 'orderId' | 'parcelSeq'>
      >();
      for (const { orderId, parcelSeq, ...state } of Array.isArray(rows)
        ? rows
        : [])
        map.set(`${orderId}:${parcelSeq}`, state);
      return map;
    } catch (error) {
      this.logger.warn(
        `Posilkalar ro‘yxati: navbat holati olinmadi — ${(error as Error).message}`,
      );
      return null;
    }
  }

  @Get('webhooks')
  @ApiOperation({ summary: 'Elchi webhook xabarlari tarixi' })
  @ApiOkResponse({
    description:
      '`result`: APPLIED, NOOP, REJECTED, IGNORED (webhook javobidagi kabi), DUPLICATE — takroriy hodisa (holatga ta’siri ' +
      'yo‘q, `duplicateOf` — asl yozuv qayta ishlangan vaqt); `id` — qator kaliti; `payload` — Elchi yuborgan xabar; ' +
      '`counts` — natija bo‘yicha sonlar (natija filtrisiz)',
    schema: { example: ADMIN_INTEGRATION_WEBHOOKS_PAGE_EXAMPLE },
  })
  webhooks(@Query() query: AdminWebhooksQueryDto) {
    return sendRpc(
      this.checkout,
      { cmd: 'checkout.admin.integration.webhooks-list' },
      { query },
    );
  }
}
