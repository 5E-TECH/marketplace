import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource, EntityManager } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  ErrorCode,
  LeadAddressResolution,
  LeadOrderStatus,
  ORDER_ADDRESS_RPC,
  ORDER_EVENTS,
  OrderAddressParcelDto,
  OrderAddressUpdateDto,
  OrderRecipientAddress,
  ParcelElchiState,
  ParcelRecipientUpdateResult,
  RmqClient,
} from '@app/common';
import { LeadOrderStatusService } from './lead-order-status.service';

const ID = /^[1-9]\d{0,18}$/;
/** Elchi’ga topshirilgunga qadar (admin «qayta yuborish» bilan bir xil). */
const BEFORE_HANDOVER: string[] = [
  LeadOrderStatus.CONFIRMED,
  LeadOrderStatus.PICKING,
  LeadOrderStatus.PACKED,
];
const GEO_TIMEOUT_MS = 3_000;
/** Integratsiya Elchi’ni 8 s gacha kutadi — undan uzunroq, gateway kutishidan qisqa [taklif]. */
const PARCEL_TIMEOUT_MS = 11_000;
const EMIT_TIMEOUT_MS = 1_500;
const REASON_MIN = 3;
const REASON_MAX = 500;
const LINE_MAX = 255;

export interface OrderAddressUpdateInput extends OrderRecipientAddress {
  orderId: string;
  whereDeliver?: CheckoutDeliveryDestination | null;
  reason: string;
  actor: { id: string; role: string };
}

interface LockedRow {
  status: string;
  regionSoato: string;
  districtSoato: string;
  addressLine: string;
  whereDeliver: string;
  parcelId: string;
  state: string | null;
}

/**
 * BE-143 (FE-74, FE-26): nazoratchi yoki admin buyurtma manzilini Elchi’ga topshirilgunga qadar tuzatadi.
 * - viloyat, tuman, ko‘cha; yetkazish turi o‘zgarmaydi (narx o‘zgaradi) — 409 [taklif];
 * - posilka Elchi’ga hali yuborilmagan — navbatdagi so‘rov yangilanadi; Elchi’da yaratilgan — Elchi’da ham
 *   yangilanadi (Elchi rad etsa bizda ham o‘zgarmaydi); rad etilgan — yangi manzil bilan qayta yuboriladi;
 *   aynan yuborilayotgan payt — 409;
 * - ochiq «Manzil noto‘g‘ri» belgisi «Hal qilindi» bilan yopiladi (FE-74 §2). Audit — gateway da.
 */
@Injectable()
export class AdminOrderAddressService {
  private readonly logger = new Logger(AdminOrderAddressService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly statuses: LeadOrderStatusService,
    @Inject(RmqClient.INTEGRATION) private readonly integration: ClientProxy,
  ) {}

  async update(input: OrderAddressUpdateInput): Promise<OrderAddressUpdateDto> {
    const orderId = String(input?.orderId ?? '');
    if (!ID.test(orderId))
      throw new NotFoundException(`Buyurtma #${orderId} topilmadi`);
    const next = this.addressOf(input);
    const reason = String(input?.reason ?? '').trim();
    if (reason.length < REASON_MIN || reason.length > REASON_MAX)
      throw new BadRequestException({
        message: [`reason ${REASON_MIN}–${REASON_MAX} belgi bo‘lishi kerak`],
      });
    const actorId = String(input?.actor?.id ?? '');
    if (!ID.test(actorId)) throw new BadRequestException('actor noto‘g‘ri');
    await this.checkGeo(next);

    return this.dataSource.transaction(async (manager) => {
      const rows = (await manager.query(
        `SELECT o.status, o.region_soato AS "regionSoato", o.district_soato AS "districtSoato",
                o.delivery_address AS "addressLine", o.where_deliver AS "whereDeliver",
                p.id::text AS "parcelId", p.elchi_state AS state
           FROM checkout.sales_order o JOIN checkout.parcel p ON p.sales_order_id = o.id
          WHERE o.id = $1 AND o.source IS NOT NULL ORDER BY p.id FOR UPDATE OF o, p`,
        [orderId],
      )) as LockedRow[];
      const [order] = rows;
      if (!order) throw new NotFoundException(`Buyurtma #${orderId} topilmadi`);
      if (!BEFORE_HANDOVER.includes(order.status))
        throw new ConflictException({
          message: 'Posilka Elchi’ga topshirilgan — manzil o‘zgarmaydi',
          errorCode: ErrorCode.INVALID_STATE,
        });
      if (input.whereDeliver && input.whereDeliver !== order.whereDeliver)
        throw new ConflictException({
          message:
            'Yetkazish turini o‘zgartirib bo‘lmaydi: narx o‘zgaradi — faqat manzilni tuzating',
          errorCode: ErrorCode.INVALID_STATE,
        });
      const previous: OrderRecipientAddress = {
        regionSoato: order.regionSoato,
        districtSoato: order.districtSoato,
        addressLine: order.addressLine,
      };
      const base = {
        orderId,
        previous,
        current: next,
        reprintLabel: false,
        problemResolved: false,
      };
      if (
        previous.regionSoato === next.regionSoato &&
        previous.districtSoato === next.districtSoato &&
        previous.addressLine === next.addressLine
      )
        return { ...base, current: previous, changed: false, parcels: [] };

      const parcels = await this.updateParcels(orderId, next);
      await manager.query(
        `UPDATE checkout.sales_order
            SET region_soato = $2, district_soato = $3, delivery_address = $4, updated_at = now()
          WHERE id = $1`,
        [orderId, next.regionSoato, next.districtSoato, next.addressLine],
      );
      const failed = rows.filter(
        (row) => row.state === ParcelElchiState.FAILED,
      );
      if (failed.length) await this.resend(manager, orderId, failed);
      const problemResolved = await this.resolveProblem(
        manager,
        orderId,
        reason,
        input.actor,
      );
      this.logger.log(
        `Buyurtma ${orderId}: manzil tuzatildi (${actorId}), posilkalar: ${parcels.map((p) => `${p.seq}:${p.action}`).join(', ')}`,
      );
      return {
        ...base,
        changed: true,
        parcels,
        reprintLabel: order.status === LeadOrderStatus.PACKED,
        problemResolved,
      };
    });
  }

  private addressOf(input: OrderAddressUpdateInput): OrderRecipientAddress {
    const text = (value: unknown) =>
      typeof value === 'string' ? value.trim() : '';
    const address = {
      regionSoato: text(input?.regionSoato),
      districtSoato: text(input?.districtSoato),
      addressLine: text(input?.addressLine),
    };
    const missing = (
      ['regionSoato', 'districtSoato', 'addressLine'] as const
    ).filter((field) => !address[field]);
    if (missing.length)
      throw new BadRequestException({
        message: missing.map((field) => `${field} bo‘sh bo‘lmasin`),
      });
    if (address.addressLine.length > LINE_MAX)
      throw new BadRequestException({
        message: [`addressLine ${LINE_MAX} belgidan oshmasin`],
      });
    return address;
  }

  /** Viloyat va tuman Elchi geo keshida (lid manzili bilan bir xil qoida, BE-38); qulfdan oldin. */
  private async checkGeo(address: OrderRecipientAddress): Promise<void> {
    let result: LeadAddressResolution;
    try {
      result = await firstValueFrom(
        this.integration
          .send<LeadAddressResolution>(
            { cmd: 'integration.geo.resolve-address' },
            {
              regionSoato: address.regionSoato,
              districtSoato: address.districtSoato,
            },
          )
          .pipe(timeout(GEO_TIMEOUT_MS)),
      );
    } catch {
      throw new ServiceUnavailableException(
        'Manzilni tekshirib bo‘lmadi — qayta urinib ko‘ring',
      );
    }
    if (!result?.ok)
      throw new BadRequestException({
        message: [result?.error ?? 'Manzil topilmadi'],
      });
  }

  private async updateParcels(
    orderId: string,
    recipient: OrderRecipientAddress,
  ): Promise<OrderAddressParcelDto[]> {
    let result: ParcelRecipientUpdateResult;
    try {
      result = await firstValueFrom(
        this.integration
          .send<ParcelRecipientUpdateResult>(
            { cmd: ORDER_ADDRESS_RPC.PARCEL_RECIPIENT },
            { orderId, recipient },
          )
          .pipe(timeout(PARCEL_TIMEOUT_MS)),
      );
    } catch (error) {
      this.logger.warn(
        `Buyurtma ${orderId}: posilka manzili yangilanmadi — ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(
        'Posilka navbati javob bermadi — manzil o‘zgarmadi, qayta urinib ko‘ring',
      );
    }
    if (!result.ok) {
      if (result.code === 'ADDRESS_INVALID')
        throw new BadRequestException({ message: [result.message] });
      if (result.code === 'ELCHI_UNAVAILABLE')
        throw new ServiceUnavailableException(result.message);
      throw new ConflictException({
        message: result.message,
        errorCode: ErrorCode.INVALID_STATE,
        details: [{ field: 'parcel', code: result.code }],
      });
    }
    return result.parcels.map((parcel) => ({
      seq: parcel.seq,
      action: parcel.action === 'FAILED' ? 'RESENT' : parcel.action,
    }));
  }

  /** Rad etilgan posilka yangi manzil bilan navbatga (admin «qayta yuborish» kabi). */
  private async resend(
    manager: EntityManager,
    orderId: string,
    failed: LockedRow[],
  ): Promise<void> {
    await manager.query(
      `UPDATE checkout.parcel SET elchi_state = 'PENDING', elchi_error = NULL, updated_at = now()
        WHERE id = ANY($1::bigint[])`,
      [failed.map((row) => row.parcelId)],
    );
    const event = await this.statuses.buildEvent(
      manager,
      orderId,
      null,
      LeadOrderStatus.CONFIRMED,
    );
    try {
      await firstValueFrom(
        this.integration
          .emit(ORDER_EVENTS.STATUS_CHANGED, event)
          .pipe(timeout(EMIT_TIMEOUT_MS)),
        { defaultValue: undefined },
      );
    } catch (error) {
      this.logger.warn(
        `Buyurtma ${orderId}: Elchi navbatiga qayta yuborilmadi — ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(
        'Navbat javob bermadi — qayta urinib ko‘ring',
      );
    }
  }

  /** Oxirgi «Hal qilindi» dan keyin operator «Manzil noto‘g‘ri» belgisi bo‘lsa — yopiladi. */
  private async resolveProblem(
    manager: EntityManager,
    orderId: string,
    reason: string,
    actor: { id: string; role: string },
  ): Promise<boolean> {
    const rows = (await manager.query(
      `INSERT INTO checkout.problem_order_resolution
         (order_id, reason, note, order_status, status_since, resolved_by, resolved_role, resolved_at)
       SELECT so.id, 'ADDRESS_INVALID', $2, so.status,
              COALESCE((SELECT max(h.created_at) FROM checkout.order_status_history h
                         WHERE h.order_id = so.id AND h.accepted AND h.to_status = so.status), so.created_at),
              $3, $4, clock_timestamp()
         FROM checkout.sales_order so
        WHERE so.id = $1
          AND EXISTS (
            SELECT 1 FROM checkout.order_problem_signal s
             WHERE s.order_id = so.id AND s.reason = 'ADDRESS_INVALID'
               AND s.occurred_at > COALESCE(
                 (SELECT max(x.resolved_at) FROM checkout.problem_order_resolution x
                   WHERE x.order_id = so.id AND x.reason = 'ADDRESS_INVALID'), '-infinity'))
       RETURNING id`,
      [
        orderId,
        `Manzil tuzatildi: ${reason}`.slice(0, REASON_MAX + 20),
        actor.id,
        String(actor.role ?? '').slice(0, 20) || null,
      ],
    )) as unknown[];
    return rows.length > 0;
  }
}
