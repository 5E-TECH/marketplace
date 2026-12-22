import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ELCHI_STATUS_BATCH_MAX,
  ElchiShipmentResult,
  ElchiShipmentsStatusResult,
  runAsLeader,
} from '@app/common';
import { GeoCache } from './entities/geo-cache.entity';
import {
  CreateElchiShipmentInput,
  ElchiApiClient,
  ElchiDistrict,
  ElchiRegion,
} from './elchi-api.client';

export interface GeoSyncResult {
  regions: number;
  districts: number;
  added: number;
  updated: number;
  deleted: number;
}

@Injectable()
export class ElchiIntegrationService {
  private readonly logger = new Logger(ElchiIntegrationService.name);

  constructor(
    @InjectRepository(GeoCache)
    private readonly geoRepo: Repository<GeoCache>,
    private readonly elchi: ElchiApiClient,
  ) {}

  /** Bir vaqtda bitta sinxronlash (BE-38): toza bazada parallel so‘rovlar bir xil qatorni ikki marta yozmaydi. */
  private geoSyncInFlight: Promise<GeoSyncResult> | null = null;

  /**
   * Elchi viloyat/tuman ma'lumotini geo_cache'ga sinxronlaydi (upsert).
   * Marketplace manzilini Elchi region/district'ga moslash uchun.
   * Parallel chaqiruvlar bitta ishga qo‘shiladi (uq_geo_kind_elchi buzilmaydi).
   */
  syncGeoCache(): Promise<GeoSyncResult> {
    this.geoSyncInFlight ??= this.runGeoSync().finally(() => {
      this.geoSyncInFlight = null;
    });
    return this.geoSyncInFlight;
  }

  private async runGeoSync(): Promise<GeoSyncResult> {
    // Ikkala tashqi so‘rov ham muvaffaqiyatli bo‘lmaguncha bazani o‘zgartirmaymiz.
    const [regions, districts] = await Promise.all([
      this.elchi.getRegions(),
      this.elchi.getDistricts(),
    ]);
    if (regions.length === 0 || districts.length === 0) {
      throw new Error(
        'Elchi geo ro‘yxati bo‘sh qaytdi; mavjud cache o‘zgartirilmadi',
      );
    }

    const existing = await this.geoRepo.find();
    const byKey = new Map(
      existing.map((row) => [`${row.kind}:${row.elchiId}`, row]),
    );
    const activeKeys = new Set<string>();
    let added = 0;
    let updated = 0;
    let deleted = 0;

    for (const region of regions) {
      const counts = await this.reconcileGeoRow(
        byKey,
        activeKeys,
        'region',
        region,
        null,
      );
      added += counts.added;
      updated += counts.updated;
    }
    for (const district of districts) {
      const counts = await this.reconcileGeoRow(
        byKey,
        activeKeys,
        'district',
        district,
        district.region_id,
      );
      added += counts.added;
      updated += counts.updated;
    }

    for (const row of existing) {
      const key = `${row.kind}:${row.elchiId}`;
      if (!activeKeys.has(key) && !row.isDeleted) {
        row.isDeleted = true;
        await this.geoRepo.save(row);
        deleted++;
      }
    }

    const result = {
      regions: regions.length,
      districts: districts.length,
      added,
      updated,
      deleted,
    };
    this.logger.log(
      `Geo sync yakunlandi: regions=${result.regions}, districts=${result.districts}, added=${added}, updated=${updated}, deleted=${deleted}`,
    );
    return result;
  }

  @Cron('0 0 2 * * *', {
    name: 'elchi-geo-cache-daily-sync',
    timeZone: 'Asia/Tashkent',
  })
  async syncGeoCacheDailyTick(): Promise<void> {
    await runAsLeader(
      this.geoRepo.manager.connection,
      'elchi-geo-cache-daily-sync',
      () => this.syncGeoCacheDaily(),
    );
  }

  /** C1.44 — Elchi geo keshini har kuni Toshkent vaqti bilan 02:00 da yangilaydi. */
  async syncGeoCacheDaily(): Promise<void> {
    try {
      await this.syncGeoCache();
    } catch (error) {
      this.logger.error(`Kunlik geo sync xato: ${(error as Error).message}`);
    }
  }

  async getRegions(): Promise<
    Array<{ id: string; name: string; satoCode: string }>
  > {
    let regions = await this.geoRepo.find({
      where: { kind: 'region', isDeleted: false },
      order: { elchiId: 'ASC' },
    });
    if (regions.length === 0 || regions.some((row) => !row.satoCode)) {
      await this.syncGeoCache();
      regions = await this.geoRepo.find({
        where: { kind: 'region', isDeleted: false },
        order: { elchiId: 'ASC' },
      });
    }
    return regions.map((r) => ({
      id: String(r.elchiId),
      name: r.name,
      satoCode: String(r.satoCode),
    }));
  }

  async getDistricts(
    regionId: string,
  ): Promise<
    Array<{ id: string; regionId: string; name: string; satoCode: string }>
  > {
    let districts = await this.geoRepo.find({
      where: {
        kind: 'district',
        elchiRegionId: String(regionId),
        isDeleted: false,
      },
      order: { elchiId: 'ASC' },
    });
    const needsSatoBackfill = districts.some((row) => !row.satoCode);
    if (needsSatoBackfill) {
      await this.syncGeoCache();
      districts = await this.geoRepo.find({
        where: {
          kind: 'district',
          elchiRegionId: String(regionId),
          isDeleted: false,
        },
        order: { elchiId: 'ASC' },
      });
    } else if (districts.length === 0) {
      const totalDistricts = await this.geoRepo.count({
        where: { kind: 'district', isDeleted: false },
      });
      if (totalDistricts === 0) {
        await this.syncGeoCache();
        districts = await this.geoRepo.find({
          where: {
            kind: 'district',
            elchiRegionId: String(regionId),
            isDeleted: false,
          },
          order: { elchiId: 'ASC' },
        });
      }
    }
    return districts.map((d) => ({
      id: String(d.elchiId),
      regionId: String(d.elchiRegionId ?? regionId),
      name: d.name,
      satoCode: String(d.satoCode),
    }));
  }

  /** Eski do‘kon buyurtmasi (checkout `confirm-sales-order`, EQ-19): `elchi_market_id` ni chaqiruvchi beradi. */
  async createShipment(
    input: CreateElchiShipmentInput,
  ): Promise<ElchiShipmentResult> {
    return this.elchi.createShipment(input);
  }

  /** Mavjud posilka tokenini Elchi'dan qayta olish (C1.45 tiklash yo'li). */
  async getShipment(shipmentId: string): Promise<ElchiShipmentResult> {
    return this.elchi.getShipment(String(shipmentId));
  }

  /**
   * BE-46: 100 tagacha posilka holati (moliyaning kunlik tekshiruvi). Bo‘sh, takror va noto‘g‘ri ID lar tashlanadi;
   * chegaradan ko‘p — 400 (moliya o‘zi bo‘lib yuboradi).
   */
  async shipmentsStatus(input: {
    shipmentIds?: unknown;
  }): Promise<ElchiShipmentsStatusResult> {
    const ids = [
      ...new Set(
        (Array.isArray(input?.shipmentIds) ? input.shipmentIds : [])
          .map((id) => String(id ?? '').trim())
          .filter((id) => /^[1-9]\d{0,18}$/.test(id)),
      ),
    ];
    if (ids.length > ELCHI_STATUS_BATCH_MAX)
      throw new BadRequestException(
        `Bir so‘rovda ${ELCHI_STATUS_BATCH_MAX} tadan ko‘p posilka bo‘lmaydi`,
      );
    try {
      return await this.elchi.getShipmentsStatus(ids);
    } catch (error) {
      // xato matni moliyaga yetib borsin (RPC xatosi «Internal server error» bo‘lib qolardi) — hammasi FAILED
      const message = String((error as Error)?.message ?? error).slice(0, 300);
      this.logger.warn(`Elchi posilka holatlari olinmadi: ${message}`);
      return {
        items: [],
        notFound: [],
        failed: ids.map((shipmentId) => ({ shipmentId, error: message })),
      };
    }
  }

  private async reconcileGeoRow(
    byKey: Map<string, GeoCache>,
    activeKeys: Set<string>,
    kind: 'region' | 'district',
    source: ElchiRegion | ElchiDistrict,
    elchiRegionId: string | null,
  ): Promise<{ added: number; updated: number }> {
    const key = `${kind}:${source.id}`;
    activeKeys.add(key);
    const existing = byKey.get(key);
    if (!existing) {
      const created = this.geoRepo.create({
        kind,
        elchiId: source.id,
        name: source.name,
        satoCode: source.sato_code,
        elchiRegionId,
        isDeleted: false,
      });
      await this.geoRepo.save(created);
      byKey.set(key, created);
      return { added: 1, updated: 0 };
    }

    const restored = existing.isDeleted;
    const changed =
      existing.name !== source.name ||
      existing.satoCode !== source.sato_code ||
      existing.elchiRegionId !== elchiRegionId ||
      restored;
    if (!changed) return { added: 0, updated: 0 };

    existing.name = source.name;
    existing.satoCode = source.sato_code;
    existing.elchiRegionId = elchiRegionId;
    existing.isDeleted = false;
    await this.geoRepo.save(existing);
    return { added: restored ? 1 : 0, updated: restored ? 0 : 1 };
  }
}
