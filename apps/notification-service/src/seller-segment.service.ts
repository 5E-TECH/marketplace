import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  AdminSellerQuality,
  BroadcastContact,
  BroadcastOfferDto,
  CatalogOfferSnapshot,
  isLeadBigintId,
  LEAD_CATALOG_RPC,
  RmqClient,
  SELLER_SEGMENT_MAX_ACTIVE_DAYS,
  SELLER_SEGMENT_MAX_RECIPIENTS,
  SELLER_SEGMENT_RPC,
  SellerSegmentDto,
  SellerSegmentLeadResult,
  sendRpc,
} from '@app/common';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const QUALITIES = Object.values(AdminSellerQuality) as string[];

const bad = (message: string) => new BadRequestException(message);

/** YYYY-MM-DD haqiqiy kalendar sanasimi (2026-02-30 — yo‘q). */
function validDay(value: unknown, field: string): string {
  const day = String(value);
  const at = new Date(`${day}T00:00:00Z`);
  if (
    !DAY.test(day) ||
    Number.isNaN(at.getTime()) ||
    at.toISOString().slice(0, 10) !== day
  )
    throw bad(`${field} YYYY-MM-DD sana bo‘lsin`);
  return day;
}

/**
 * BE-87 (ADM-7): sotuvchilar segmenti — har servis o‘z ma’lumotini beradi (ADR 0001):
 * - catalog — kategoriya (va ichki kategoriyalari) mahsulotlari;
 * - lead — faollik (oxirgi N kunda lid), kategoriya offeriga sahifa, sifat holati;
 * - identity — faol, bloklanmagan, o‘chirilmagan AFFILIATE va ro‘yxatdan o‘tgan sana; yakuniy ro‘yxat shu yerda.
 * Ro‘yxat yuborish bosilganda bir marta olinadi va `broadcast_recipient` ga yoziladi.
 */
@Injectable()
export class SellerSegmentService {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  /**
   * Mikroservisda ValidationPipe yo‘q — gateway tekshirgan bo‘lsa ham shu yerda qayta. Natija kalitlari tartibi
   * barqaror (token shundan hisoblanadi); bo‘sh qiymatlar tushiriladi.
   */
  normalize(input: unknown): SellerSegmentDto {
    if (input !== undefined && input !== null && typeof input !== 'object')
      throw bad('segment obyekt bo‘lsin');
    const raw = (input ?? {}) as Record<string, unknown>;
    const present = (key: string) =>
      raw[key] !== undefined && raw[key] !== null && raw[key] !== '';
    const segment: SellerSegmentDto = {};
    if (present('activeDays')) {
      const days = Number(raw.activeDays);
      if (
        !Number.isInteger(days) ||
        days < 1 ||
        days > SELLER_SEGMENT_MAX_ACTIVE_DAYS
      )
        throw bad(
          `activeDays 1..${SELLER_SEGMENT_MAX_ACTIVE_DAYS} butun son bo‘lsin`,
        );
      segment.activeDays = days;
    }
    if (present('categoryId')) {
      const id = String(raw.categoryId);
      if (!isLeadBigintId(id)) throw bad('categoryId musbat son bo‘lsin');
      segment.categoryId = id;
    }
    if (present('quality')) {
      if (!QUALITIES.includes(String(raw.quality)))
        throw bad(`quality ${QUALITIES.join(', ')} dan biri bo‘lsin`);
      segment.quality = raw.quality as AdminSellerQuality;
    }
    if (present('registeredFrom'))
      segment.registeredFrom = validDay(raw.registeredFrom, 'registeredFrom');
    if (present('registeredTo'))
      segment.registeredTo = validDay(raw.registeredTo, 'registeredTo');
    if (
      segment.registeredFrom &&
      segment.registeredTo &&
      segment.registeredFrom > segment.registeredTo
    )
      throw bad('registeredFrom registeredTo dan katta bo‘lmasin');
    return segment;
  }

  /** Segmentdagi sotuvchilar id’lari (o‘sish tartibida). */
  async resolve(segment: SellerSegmentDto): Promise<string[]> {
    let productIds: string[] | undefined;
    if (segment.categoryId) {
      const category = await sendRpc<{ productIds: string[] }>(
        this.catalog,
        { cmd: SELLER_SEGMENT_RPC.CATEGORY_PRODUCTS },
        { categoryId: segment.categoryId },
      );
      productIds = (category?.productIds ?? []).map(String);
    }
    let lead: SellerSegmentLeadResult = { include: null, exclude: [] };
    if (segment.activeDays || productIds || segment.quality)
      lead = await sendRpc<SellerSegmentLeadResult>(
        this.lead,
        { cmd: SELLER_SEGMENT_RPC.LEAD_AFFILIATES },
        {
          activeDays: segment.activeDays,
          productIds,
          quality: segment.quality,
        },
      );
    if (lead.include && !lead.include.length) return [];
    const { ids } = await sendRpc<{ ids: string[] }>(
      this.identity,
      { cmd: SELLER_SEGMENT_RPC.IDENTITY_IDS },
      {
        registeredFrom: segment.registeredFrom,
        registeredTo: segment.registeredTo,
        ids: lead.include,
        excludeIds: lead.exclude,
      },
    );
    if (ids.length > SELLER_SEGMENT_MAX_RECIPIENTS)
      throw bad(
        `Segmentda ${ids.length} sotuvchi — bir xabarga ${SELLER_SEGMENT_MAX_RECIPIENTS} tagacha; segmentni toraytiring`,
      );
    return ids.map(String);
  }

  /** Hali faol, bloklanmagan, o‘chirilmagan sotuvchilar aloqasi (yuborish paytida). */
  async contacts(ids: string[]): Promise<Map<string, BroadcastContact>> {
    if (!ids.length) return new Map();
    const rows = await sendRpc<BroadcastContact[]>(
      this.identity,
      { cmd: SELLER_SEGMENT_RPC.IDENTITY_CONTACTS },
      { ids },
    );
    return new Map((rows ?? []).map((row) => [String(row.id), row]));
  }

  /** Xabardagi offer: sotuvchilarga ochiq bo‘lishi shart — aks holda «Sahifa yaratish» ishlamaydi (400). */
  async offer(offerId: string | null): Promise<BroadcastOfferDto | null> {
    if (!offerId) return null;
    const offer = await sendRpc<CatalogOfferSnapshot | null>(
      this.catalog,
      { cmd: LEAD_CATALOG_RPC.OFFER_GET },
      { productId: offerId },
    );
    if (!offer || !offer.cpaAvailable || offer.withdrawn)
      throw bad(
        'Offer topilmadi yoki sotuvchilarga ochiq emas — sahifa yaratib bo‘lmaydi',
      );
    return { id: String(offer.productId), name: offer.name };
  }
}
