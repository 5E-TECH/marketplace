import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { IsNull, QueryFailedError, Repository } from 'typeorm';
import {
  AffiliateStreamDto,
  AffiliateStreamsPageDto,
  AffiliateStreamStatus,
  assertSafeUrlResolved,
  CatalogOfferSnapshot,
  encryptSecret,
  StreamTemplate,
  UpdateAffiliateStreamDto,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';
import { Click, Lead, Stream } from './entities';
import {
  canOpenStream,
  effectiveSalePrice,
  hasVideo,
  maxSalePrice,
} from './offer-math';
import { StreamCounts, streamCounts } from './stream-counts';

const CODE_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const CODE_LENGTH = 6;
const CODE_ATTEMPTS = 5;

/** Postgres unique_violation. */
const isUniqueViolation = (err: unknown) =>
  err instanceof QueryFailedError &&
  (err as QueryFailedError & { code?: string }).code === '23505';

/**
 * Sotuvchi sahifasi (oqim, BE-11): bir tugma bilan yaratish, sozlamalar, ro‘yxat.
 * Sahifa yaratilganda sotuvchiga bog‘lanadi va bu bog‘lanish o‘zgarmaydi (SOT-3).
 */
@Injectable()
export class StreamService {
  constructor(
    @InjectRepository(Stream) private readonly streams: Repository<Stream>,
    @InjectRepository(Click) private readonly clicks: Repository<Click>,
    @InjectRepository(Lead) private readonly leads: Repository<Lead>,
    private readonly catalog: CatalogOfferClient,
    private readonly config: ConfigService,
  ) {}

  /** «Sahifa yaratish» — faqat offer ID: standart shablon, tasdiqlangan narx, unikal kod (TC1–TC3, TC5). */
  async create(
    affiliateId: string,
    productId: string,
  ): Promise<AffiliateStreamDto> {
    const offer = await this.catalog.get(productId);
    if (!offer) throw new NotFoundException('Offer topilmadi');
    if (!canOpenStream(offer))
      throw new ConflictException(
        !offer.cpaAvailable || offer.withdrawn || offer.approvedPrice === null
          ? 'Offer sotuvchilarga ochiq emas'
          : !hasVideo(offer)
            ? 'Offerda video yo‘q: sahifa ochilmaydi'
            : 'Qoldiq yo‘q: bu offerga sahifa ochilmaydi',
      );
    for (let attempt = 1; ; attempt++) {
      try {
        const stream = await this.streams.save(
          this.streams.create({
            code: this.newCode(),
            affiliateId,
            productId,
            salePrice: String(offer.approvedPrice),
            status: AffiliateStreamStatus.ACTIVE,
            template: StreamTemplate.STANDART,
          }),
        );
        return this.toDto(stream, offer, { clicks: 0, leads: 0 });
      } catch (err) {
        if (!isUniqueViolation(err) || attempt >= CODE_ATTEMPTS) throw err;
      }
    }
  }

  /** Sozlamalar: shablon, narx (tasdiqlangandan +10% gacha), sub, piksel, postback (TC4, TC6). */
  async update(
    affiliateId: string,
    streamId: string,
    patch: UpdateAffiliateStreamDto,
  ): Promise<AffiliateStreamDto> {
    const stream = await this.streams.findOne({
      where: { id: streamId, affiliateId, isDeleted: false },
    });
    if (!stream) throw new NotFoundException('Sahifa bu sotuvchiniki emas');
    const offer = await this.catalog.get(stream.productId);

    // BE-55: faqat o‘zgargan ustunlar yoziladi, holat hech qachon — parallel admin to‘xtatishi ustidan yozilmaydi
    const changes: Partial<Stream> = {};
    if (patch.salePrice !== undefined) {
      const max = offer ? maxSalePrice(offer) : null;
      if (!offer || offer.approvedPrice === null || max === null)
        throw new ConflictException('Offer narxi tasdiqlanmagan');
      if (patch.salePrice < offer.approvedPrice || patch.salePrice > max)
        throw new BadRequestException({
          message: [
            `salePrice ${offer.approvedPrice} dan ${max} gacha bo‘lishi kerak`,
          ],
        });
      changes.salePrice = String(patch.salePrice);
    }
    if (patch.template != null) changes.template = patch.template;
    for (const key of ['sub1', 'sub2', 'sub3', 'sub4', 'sub5'] as const)
      if (patch[key] !== undefined) changes[key] = patch[key] || null;
    if (patch.metaPixelId !== undefined)
      changes.metaPixelId = patch.metaPixelId || null;
    if (patch.tiktokPixelId !== undefined)
      changes.tiktokPixelId = patch.tiktokPixelId || null;
    if (patch.postbackUrl !== undefined) {
      if (patch.postbackUrl) await this.assertPostbackUrl(patch.postbackUrl);
      changes.postbackUrl = patch.postbackUrl || null;
    }
    // FE-28 §7: sir va token saqlangan vaqt; o‘chirilsa — bo‘sh
    const now = new Date();
    if (patch.postbackSecret !== undefined) {
      changes.postbackSecretEnc = patch.postbackSecret
        ? encryptSecret(patch.postbackSecret, this.secretKey())
        : null;
      changes.postbackSecretSetAt = patch.postbackSecret ? now : null;
    }
    if (patch.capiToken !== undefined) {
      changes.capiTokenEnc = patch.capiToken
        ? encryptSecret(patch.capiToken, this.secretKey())
        : null;
      changes.capiTokenSetAt = patch.capiToken ? now : null;
    }
    // BE-111: TikTok Events API tokeni — CAPI tokeni bilan bir xil shifrlash
    if (patch.tiktokToken !== undefined) {
      changes.tiktokTokenEnc = patch.tiktokToken
        ? encryptSecret(patch.tiktokToken, this.secretKey())
        : null;
      changes.tiktokTokenSetAt = patch.tiktokToken ? now : null;
    }

    if (Object.keys(changes).length)
      await this.streams.update(
        { id: stream.id, affiliateId, isDeleted: false },
        changes,
      );
    const saved = await this.streams.findOneByOrFail({ id: stream.id });
    const [counts] = await this.counts([saved.id]);
    return this.toDto(saved, offer, counts ?? { clicks: 0, leads: 0 });
  }

  /** «Mening sahifalarim» (SOT-3). */
  async list(
    affiliateId: string,
    page = 1,
    limit = 20,
  ): Promise<AffiliateStreamsPageDto> {
    const [rows, total] = await this.streams.findAndCount({
      where: { affiliateId, isDeleted: false },
      order: { id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    const offers = rows.length
      ? await this.catalog.list({
          productIds: [...new Set(rows.map((r) => r.productId))],
        })
      : [];
    const byProduct = new Map(offers.map((o) => [o.productId, o]));
    const counts = await this.counts(rows.map((r) => r.id));
    const byStream = new Map(
      rows.map((r, i) => [r.id, counts[i] ?? { clicks: 0, leads: 0 }]),
    );
    return {
      items: rows.map((r) =>
        this.toDto(r, byProduct.get(r.productId) ?? null, byStream.get(r.id)!),
      ),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Sotuvchi bloklanganda uning hamma sahifasi to‘xtaydi (TC11: «bu havola orqali qabul qilinmaydi»);
   * blok olinganda qayta ochiladi. Chaqiruvchi — admin sotuvchini bloklash (BE-27).
   */
  async setAffiliateStreamsStatus(
    affiliateId: string,
    status: AffiliateStreamStatus,
  ): Promise<{ updated: number }> {
    // BE-35: firibgarlik sababli, BE-55: admin to‘xtatgan sahifa blok olinganda qayta ochilmaydi
    const res = await this.streams.update(
      status === AffiliateStreamStatus.ACTIVE
        ? {
            affiliateId,
            isDeleted: false,
            fraudStoppedAt: IsNull(),
            adminStoppedAt: IsNull(),
          }
        : { affiliateId, isDeleted: false },
      { status },
    );
    return { updated: res.affected ?? 0 };
  }

  /**
   * BE-25 / FE-07: «Balans harakatlari» sahifa filtri — sotuvchi o‘z sahifasi kodi bo‘yicha ID (o‘chirilgan sahifa
   * ham: eski haq yozuvlari unga bog‘langan). Boshqa sotuvchiniki yoki yo‘q — null (`uq_lead_stream_code` bo‘yicha).
   */
  async idByCode(
    affiliateId: unknown,
    code: unknown,
  ): Promise<{ id: string | null }> {
    if (
      !/^[1-9]\d{0,18}$/.test(String(affiliateId ?? '')) ||
      typeof code !== 'string' ||
      !/^[A-Za-z0-9]{1,32}$/.test(code)
    )
      return { id: null };
    const stream = await this.streams.findOne({
      where: { code, affiliateId: String(affiliateId) },
      select: { id: true },
    });
    return { id: stream ? String(stream.id) : null };
  }

  /** BE-47: shu mahsulotda sahifasi (oqimi) bor sotuvchilar — «Offer qoldig‘i tugadi» xabari uchun. */
  async affiliatesOf(productId: string): Promise<string[]> {
    if (!/^[1-9]\d{0,18}$/.test(String(productId ?? ''))) return [];
    const rows = (await this.streams.query(
      `SELECT DISTINCT affiliate_id::text AS id FROM lead.stream
        WHERE product_id = $1 AND is_deleted = FALSE`,
      [String(productId)],
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  /** Hamma vaqtdagi kliklar va lidlar (`streamIds` tartibida); admin sahifalar ro‘yxati ham ishlatadi (BE-55). */
  counts(streamIds: string[]): Promise<StreamCounts[]> {
    return streamCounts(this.clicks, this.leads, streamIds);
  }

  private toDto(
    stream: Stream,
    offer: CatalogOfferSnapshot | null,
    counts: { clicks: number; leads: number },
  ): AffiliateStreamDto {
    return {
      id: stream.id,
      code: stream.code,
      link: this.link(stream.code),
      productId: stream.productId,
      productName: offer?.name ?? '',
      template: stream.template,
      salePrice: effectiveSalePrice(Number(stream.salePrice), offer),
      status: stream.status,
      sub1: stream.sub1,
      sub2: stream.sub2,
      sub3: stream.sub3,
      sub4: stream.sub4,
      sub5: stream.sub5,
      metaPixelId: stream.metaPixelId,
      tiktokPixelId: stream.tiktokPixelId,
      postbackUrl: stream.postbackUrl,
      hasPostbackSecret: !!stream.postbackSecretEnc,
      hasCapiToken: !!stream.capiTokenEnc,
      postbackSecretSetAt: stream.postbackSecretEnc
        ? (stream.postbackSecretSetAt?.toISOString() ?? null)
        : null,
      capiTokenSetAt: stream.capiTokenEnc
        ? (stream.capiTokenSetAt?.toISOString() ?? null)
        : null,
      hasTiktokToken: !!stream.tiktokTokenEnc,
      tiktokTokenSetAt: stream.tiktokTokenEnc
        ? (stream.tiktokTokenSetAt?.toISOString() ?? null)
        : null,
      clicks: counts.clicks,
      leads: counts.leads,
      sales: null,
      createdAt: stream.createdAt,
    };
  }

  /** Tayyor havola. Domen EQ-05 da: `LEAD_LANDING_BASE_URL` (masalan https://<domen>). */
  link(code: string): string {
    const base = (
      this.config.get<string>('LEAD_LANDING_BASE_URL') ?? ''
    ).replace(/\/+$/, '');
    return `${base}/${code}`;
  }

  /** BE-14 TC3, TC4: ichki manzil yoki ichki IP ga ochiladigan domen saqlanmaydi. */
  private async assertPostbackUrl(url: string): Promise<void> {
    try {
      await assertSafeUrlResolved(url, this.resolveHost);
    } catch (err) {
      throw new BadRequestException({
        message: [`postbackUrl ${(err as Error).message}`],
      });
    }
  }

  /** Testlar DNS ni almashtira olishi uchun. */
  resolveHost?: (host: string) => Promise<Array<{ address: string }>>;

  private newCode(): string {
    const bytes = randomBytes(CODE_LENGTH);
    let code = '';
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    return code;
  }

  private secretKey(): string {
    return this.config.getOrThrow<string>('INTEGRATION_CREDENTIAL_SECRET');
  }
}
