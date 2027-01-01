import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  OrderRecipientAddress,
  ParcelRecipientUpdateInput,
  ParcelRecipientUpdateResult,
} from '@app/common';
import { ElchiApiClient, ElchiApiError } from './elchi-api.client';
import { GeoLookupService } from './geo-lookup.service';

const ID = /^[1-9]\d{0,18}$/;

interface Row {
  id: string;
  seq: number;
  status: string;
  shipmentId: string | null;
  sent: boolean;
  recipient: OrderRecipientAddress | null;
}

type Refusal = Extract<ParcelRecipientUpdateResult, { ok: false }>;
const refuse = (code: Refusal['code'], message: string): Refusal => ({
  ok: false,
  code,
  message,
});

/**
 * BE-143 (FE-74): buyurtma manzili tuzatilganda posilka so‘rovlari (`integration.parcel_request`) va Elchi’dagi
 * posilkalar. Qatorlar qulf ostida; hamma qator tekshirilgach Elchi chaqiriladi, oxirida so‘rov tanasidagi
 * `recipient` yangilanadi. Elchi birorta posilkani rad etsa — bizda hech narsa o‘zgarmaydi, oldin yangilangan
 * posilka (bo‘lingan buyurtma) eski manzilga qaytariladi.
 */
@Injectable()
export class ParcelAddressService {
  private readonly logger = new Logger(ParcelAddressService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly geo: GeoLookupService,
    private readonly elchi: ElchiApiClient,
  ) {}

  async updateRecipient(
    input: ParcelRecipientUpdateInput,
  ): Promise<ParcelRecipientUpdateResult> {
    const orderId = String(input?.orderId ?? '');
    const next = input?.recipient;
    if (
      !ID.test(orderId) ||
      !next?.regionSoato ||
      !next?.districtSoato ||
      !next?.addressLine?.trim()
    )
      return refuse('ADDRESS_INVALID', 'Buyurtma yoki manzil to‘liq emas');
    const geo = await this.geo.resolveAddress(next);
    if (!geo.ok) return refuse('ADDRESS_INVALID', geo.error);
    const elchiBody = {
      address: next.addressLine.trim(),
      region_id: geo.elchiRegionId,
      district_id: geo.elchiDistrictId,
    };

    return this.dataSource.transaction(async (manager) => {
      const rows = (await manager.query(
        `SELECT id::text AS id, parcel_seq AS seq, status, shipment_id AS "shipmentId",
                last_create_at IS NOT NULL AS sent, payload->'recipient' AS recipient
           FROM integration.parcel_request
          WHERE order_id = $1 ORDER BY parcel_seq FOR UPDATE`,
        [orderId],
      )) as Row[];
      if (!rows.length)
        return refuse(
          'NOT_QUEUED',
          'Posilka so‘rovi hali navbatga tushmagan — birozdan keyin qayta urinib ko‘ring',
        );
      for (const row of rows) {
        if (row.status === 'CANCELLED' || row.status === 'CANCEL_PENDING')
          return refuse('CANCELLED', 'Posilka bekor qilingan');
        // Yaratish so‘rovi yuborilgan, javobi yozilmagan: Elchi takror so‘rovga eski posilkani qaytaradi
        if (
          (row.status === 'PENDING' && row.sent) ||
          (row.status === 'CREATED' && !row.shipmentId)
        )
          return refuse(
            'SENDING',
            'Posilka hozir Elchi’ga yuborilmoqda — birozdan keyin qayta urinib ko‘ring',
          );
      }

      const created = rows.filter((row) => row.status === 'CREATED');
      const updated: Row[] = [];
      for (const row of created) {
        try {
          await this.elchi.updateShipmentAddress(row.shipmentId!, elchiBody);
          updated.push(row);
        } catch (error) {
          await this.restore(orderId, updated);
          return this.elchiRefusal(orderId, row.seq, error);
        }
      }

      await manager.query(
        `UPDATE integration.parcel_request
            SET payload = jsonb_set(jsonb_set(jsonb_set(payload,
                  '{recipient,regionSoato}', to_jsonb($2::text)),
                  '{recipient,districtSoato}', to_jsonb($3::text)),
                  '{recipient,addressLine}', to_jsonb($4::text)),
                updated_at = now()
          WHERE id = ANY($1::bigint[])`,
        [
          rows.map((row) => row.id),
          next.regionSoato,
          next.districtSoato,
          elchiBody.address,
        ],
      );
      return {
        ok: true as const,
        parcels: rows.map((row) => ({
          seq: Number(row.seq),
          action:
            row.status === 'CREATED'
              ? ('ELCHI_UPDATED' as const)
              : row.status === 'FAILED'
                ? ('FAILED' as const)
                : ('QUEUED' as const),
        })),
      };
    });
  }

  private elchiRefusal(orderId: string, seq: number, error: unknown): Refusal {
    this.logger.warn(
      `Buyurtma ${orderId}, ${seq}-posilka: Elchi manzilni yangilamadi — ${(error as Error)?.message}`,
    );
    if (error instanceof ElchiApiError && error.status < 500)
      return refuse(
        'ELCHI_REFUSED',
        `Elchi manzilni o‘zgartirmadi: ${error.message}`,
      );
    return refuse(
      'ELCHI_UNAVAILABLE',
      'Elchi javob bermadi — manzil o‘zgarmadi, qayta urinib ko‘ring',
    );
  }

  /** Bo‘lingan buyurtmada keyingi posilka rad etilsa — oldin yangilanganini eski manzilga qaytarish (imkon qadar). */
  private async restore(orderId: string, rows: Row[]): Promise<void> {
    for (const row of rows) {
      const old = row.recipient;
      try {
        if (!old) throw new Error('eski manzil yo‘q');
        const geo = await this.geo.resolveAddress(old);
        if (!geo.ok) throw new Error(geo.error);
        await this.elchi.updateShipmentAddress(row.shipmentId!, {
          address: old.addressLine,
          region_id: geo.elchiRegionId,
          district_id: geo.elchiDistrictId,
        });
      } catch (error) {
        this.logger.error(
          `Buyurtma ${orderId}, ${row.seq}-posilka: Elchi’da yangi manzil qoldi, eskisiga qaytmadi — ${(error as Error)?.message}`,
        );
      }
    }
  }
}
