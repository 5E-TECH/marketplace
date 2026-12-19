import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  AffiliateCreativeType,
  AffiliateOfferDetailDto,
  AffiliateOfferDto,
  AffiliateOfferSort,
  AffiliateOffersPageDto,
  AffiliateOffersQueryDto,
  CatalogOfferSnapshot,
  LeadStatus,
  missingOfferScripts,
  OFFER_SCRIPTS_REQUIRED_ENV,
  OfferContentDto,
  offerResultsPeriod,
  offerScriptsMissingMessage,
  offerScriptsRequired,
  UpdateOfferContentDto,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';
import { Lead, OfferContent } from './entities';
import { isOfferVisible, maxSalePrice, percent } from './offer-math';
import {
  OfferSalesRates,
  PlatformStatsService,
} from './platform-stats.service';

/** Yaroqli lid: yaroqsiz va birlashtirilgandan boshqa hammasi (tasdiq foizining maxraji). */
const NOT_VALID = [LeadStatus.INVALID, LeadStatus.MERGED];
/** EPC va sotilish foizi keshi [taklif]: katalogning har so‘rovi statistikani qayta hisoblamasin. */
export const OFFER_RATES_TTL_MS = 60_000;
/** Sotuvchi daromadini (moliya) kutish [taklif; admin «Natijalar» bilan bir xil] — katalog uning ortidan osilmasin. */
const OFFER_INCOME_TIMEOUT_MS = 3_000;

/**
 * Offerlar katalogi sotuvchi uchun (BE-11, SOT-2) va offer matnlari (FE-12). Tasdiq foizi lid-servisdan; EPC va
 * sotilish foizi (QA 2026-12-16) — admin ko‘rsatkichlarining offer qatori (`PlatformStatsService.offerRates`, hamma
 * sotuvchilar, oxirgi 365 kun [taklif]): hamma offer uchun bitta hisob, 60 s keshda.
 */
@Injectable()
export class OfferService {
  private readonly logger = new Logger(OfferService.name);
  private salesCache: {
    at: number;
    value: Map<string, OfferSalesRates>;
  } | null = null;
  private salesPending: Promise<Map<string, OfferSalesRates>> | null = null;

  constructor(
    @InjectRepository(Lead) private readonly leads: Repository<Lead>,
    @InjectRepository(OfferContent)
    private readonly contents: Repository<OfferContent>,
    private readonly catalog: CatalogOfferClient,
    private readonly stats: PlatformStatsService,
    // BE-90: OPR-10 bayrog‘i (`OFFER_SCRIPTS_REQUIRED`)
    @Optional() private readonly config?: ConfigService,
  ) {}

  async listForAffiliate(
    query: AffiliateOffersQueryDto,
  ): Promise<AffiliateOffersPageDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const offers = (
      await this.catalog.list({
        search: query.search,
        categoryId: query.categoryId,
      })
    ).filter(isOfferVisible);
    const [rates, sales] = await Promise.all([
      this.approveRates(offers.map((o) => o.productId)),
      this.salesRates(),
    ]);
    let items = offers.map((o) =>
      this.toDto(o, rates.get(o.productId) ?? null, sales.get(o.productId)),
    );

    if (query.minApproveRate !== undefined)
      items = items.filter(
        (i) => i.approveRate !== null && i.approveRate >= query.minApproveRate!,
      );
    items.sort(
      this.comparator(query.sort ?? AffiliateOfferSort.NEWEST, offers),
    );

    const total = items.length;
    return {
      items: items.slice((page - 1) * limit, page * limit),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * BE-08 (QA TC5): sotuvchi offer kartasi — kreativlar (video ochiq havola bilan) va tafsilot. Sotuvchiga yopiq
   * offer (CPA o‘chiq, olib tashlangan, narx tasdiqlanmagan) — 404, ro‘yxatdagi bilan bir xil qoida.
   */
  async getForAffiliate(productId: string): Promise<AffiliateOfferDetailDto> {
    const id = String(productId ?? '');
    const o = /^[1-9]\d{0,18}$/.test(id) ? await this.catalog.get(id) : null;
    if (!isOfferVisible(o)) throw new NotFoundException('Offer topilmadi');
    const [rates, sales, content] = await Promise.all([
      this.approveRates([o.productId]),
      this.salesRates(),
      this.contents.findOne({
        where: { productId: o.productId, isDeleted: false },
      }),
    ]);
    const base = this.toDto(
      o,
      rates.get(o.productId) ?? null,
      sales.get(o.productId),
    );
    return {
      ...base,
      categoryName: o.categoryName,
      subtitle: o.subtitle,
      description: o.description,
      boxContents: content?.boxContents?.length
        ? content.boxContents.join(', ')
        : null,
      weightKg: o.weightGrams === null ? null : o.weightGrams / 1000,
      deliveryMode: null,
      centerDeliveryFee: o.centerDeliveryFee,
      addressDeliveryFee: o.addressDeliveryFee,
      isBad: o.isBad,
      state: base.stock > 0 ? 'OPEN' : 'OUT_OF_STOCK',
      stoppedAt: null,
      stopReason: null,
      onSaleSince: String(o.createdAt).slice(0, 10),
      results: null,
      priceSplit: null,
      creatives: o.creatives.map((c) => ({
        id: c.id,
        type:
          c.type === 'VIDEO'
            ? AffiliateCreativeType.VIDEO
            : AffiliateCreativeType.IMAGE,
        url: c.url,
        caption: null,
        processing: false,
        approvedAt: c.createdAt ?? String(o.createdAt),
      })),
    };
  }

  async getContent(productId: string): Promise<OfferContentDto> {
    const row = await this.contents.findOne({
      where: { productId, isDeleted: false },
    });
    return this.contentDto(productId, row);
  }

  async updateContent(
    productId: string,
    actorId: string,
    dto: UpdateOfferContentDto,
  ): Promise<OfferContentDto> {
    const clean = (list: string[]) =>
      list.map((s) => s.trim()).filter((s) => s.length > 0);
    const existing = await this.contents.findOne({ where: { productId } });
    const row = existing ?? this.contents.create({ productId });
    if (dto.callScript !== undefined)
      row.callScript = dto.callScript?.trim() || null;
    if (dto.callScriptRu !== undefined)
      row.callScriptRu = dto.callScriptRu?.trim() || null;
    await this.assertScriptsForActive(productId, row);
    row.highlights = clean(dto.highlights);
    row.boxContents = clean(dto.boxContents);
    row.updatedBy = actorId;
    row.isDeleted = false;
    return this.contentDto(productId, await this.contents.save(row));
  }

  /** BE-90 (OPR-10): bayroq yoqilgan bo‘lsa. */
  scriptsRequired(): boolean {
    return offerScriptsRequired(this.config?.get(OFFER_SCRIPTS_REQUIRED_ENV));
  }

  /**
   * BE-90 (OPR-10): bayroq yoqilganda faol (sotuvchilarga ochiq, katalog `cpaAvailable`) offerda skriptni bo‘shatib
   * bo‘lmaydi — 400. Faol bo‘lmagan offerga skriptlar bosqichma-bosqich yoziladi; faollashtirishda katalog tekshiradi.
   * Katalog javob bermasa — saqlanadi [taklif]: ru operator baribir o‘zbekchasini oladi, matn yo‘qolmasin.
   */
  private async assertScriptsForActive(
    productId: string,
    row: Pick<OfferContent, 'callScript' | 'callScriptRu'>,
  ): Promise<void> {
    if (!this.scriptsRequired()) return;
    const missing = missingOfferScripts(row);
    if (!missing.length) return;
    let active: boolean;
    try {
      active = !!(await this.catalog.get(productId))?.cpaAvailable;
    } catch (error) {
      this.logger.warn(
        `OPR-10: offer ${productId} holati olinmadi — skript tekshiruvisiz saqlandi: ${(error as Error)?.message}`,
      );
      return;
    }
    if (active)
      throw new BadRequestException(offerScriptsMissingMessage(missing));
  }

  private async approveRates(
    productIds: string[],
  ): Promise<Map<string, number | null>> {
    if (!productIds.length) return new Map();
    const rows = await this.leads
      .createQueryBuilder('l')
      .select('l.product_id', 'productId')
      .addSelect(
        `COUNT(*) FILTER (WHERE l.status NOT IN (:...notValid))::int`,
        'valid',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE l.status = :confirmed)::int`,
        'confirmed',
      )
      .where({ productId: In(productIds), isDeleted: false })
      .setParameters({ notValid: NOT_VALID, confirmed: LeadStatus.CONFIRMED })
      .groupBy('l.product_id')
      .getRawMany<{ productId: string; valid: number; confirmed: number }>();
    return new Map(
      rows.map((r) => [String(r.productId), percent(r.confirmed, r.valid)]),
    );
  }

  /**
   * Hamma offerning EPC va sotilish foizi (offer ID → qiymat): keshdan, eskirgan bo‘lsa — bitta hisob (bir vaqtdagi
   * so‘rovlar shu bitta hisobni kutadi). Xato keshlanmaydi.
   */
  private salesRates(): Promise<Map<string, OfferSalesRates>> {
    const at = Date.now();
    if (this.salesCache && at - this.salesCache.at < OFFER_RATES_TTL_MS)
      return Promise.resolve(this.salesCache.value);
    this.salesPending ??= (async () => {
      const { from, to } = offerResultsPeriod(new Date(at));
      const value = await this.stats.offerRates(
        from,
        to,
        OFFER_INCOME_TIMEOUT_MS,
      );
      this.salesCache = { at, value };
      return value;
    })().finally(() => {
      this.salesPending = null;
    });
    return this.salesPending;
  }

  private toDto(
    o: CatalogOfferSnapshot,
    approveRate: number | null,
    sales: OfferSalesRates | undefined,
  ): AffiliateOfferDto {
    return {
      productId: o.productId,
      name: o.name,
      imageUrl: o.images[0] ?? null,
      approvedPrice: o.approvedPrice!,
      maxSalePrice: maxSalePrice(o)!,
      affiliateFee: o.affiliateFee ?? 0,
      epc: sales?.epc ?? null,
      approveRate,
      saleRate: sales?.saleRate ?? null,
      stock: o.stock ?? 0, // noma’lum — 0 ko‘rinadi (yangi sahifa ochilmaydi)
      hasVideo: o.creatives.some((c) => c.type === 'VIDEO') || !!o.videoUrl,
      creatives: o.creatives.map((c) => ({
        id: c.id,
        type:
          c.type === 'VIDEO'
            ? AffiliateCreativeType.VIDEO
            : AffiliateCreativeType.IMAGE,
        url: c.url,
      })),
    };
  }

  /** Bo‘sh qiymatlar oxirida. NEWEST — katalogdagi yaratilish vaqti bo‘yicha. */
  private comparator(sort: AffiliateOfferSort, offers: CatalogOfferSnapshot[]) {
    const createdAt = new Map(offers.map((o) => [o.productId, o.createdAt]));
    const desc = (a: number | null, b: number | null) =>
      a === null ? (b === null ? 0 : 1) : b === null ? -1 : b - a;
    return (a: AffiliateOfferDto, b: AffiliateOfferDto): number => {
      switch (sort) {
        case AffiliateOfferSort.FEE:
          return b.affiliateFee - a.affiliateFee;
        case AffiliateOfferSort.EPC:
          return desc(a.epc, b.epc);
        case AffiliateOfferSort.APPROVE_RATE:
          return desc(a.approveRate, b.approveRate);
        default:
          return (createdAt.get(b.productId) ?? '').localeCompare(
            createdAt.get(a.productId) ?? '',
          );
      }
    };
  }

  private contentDto(
    productId: string,
    row: OfferContent | null,
  ): OfferContentDto {
    return {
      productId,
      callScript: row?.callScript ?? null,
      callScriptRu: row?.callScriptRu ?? null,
      bothScriptsRequired: this.scriptsRequired(),
      highlights: row?.highlights ?? [],
      boxContents: row?.boxContents ?? [],
      updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
    };
  }
}
