import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  AffiliateCreativeType,
  AffiliateStreamStatus,
  CatalogOfferSnapshot,
  CreateLandingClickDto,
  LandingClickCreatedDto,
  LandingPageDto,
  LandingPageSpecDto,
  LandingPageState,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';
import { DeliveryTestService } from './delivery-test.service';
import { offerInMode, salePriceInMode } from './page-delivery-mode';
import { Click, OfferContent, Stream } from './entities';

/**
 * Sotuvchi sahifasi uchun ochiq API (BE-11): sahifa ma’lumoti va kliklar.
 * Javobda bazaviy narx, sotuvchi haqi va optovik ma’lumoti yo‘q (TC13). Variant klikka yoziladi,
 * sotuvchi javoblariga chiqmaydi (TC8).
 */
@Injectable()
export class LandingService {
  constructor(
    @InjectRepository(Stream) private readonly streams: Repository<Stream>,
    @InjectRepository(Click) private readonly clicks: Repository<Click>,
    @InjectRepository(OfferContent)
    private readonly contents: Repository<OfferContent>,
    private readonly catalog: CatalogOfferClient,
    // BE-102: sinovdagi sahifa o‘z rejimini ko‘rsatadi
    @Optional() private readonly deliveryTests?: DeliveryTestService,
  ) {}

  async getLanding(code: string): Promise<LandingPageDto> {
    const stream = await this.streamByCode(code);
    const [offer, content] = await Promise.all([
      this.catalog.get(stream.productId),
      this.contents.findOne({
        where: { productId: stream.productId, isDeleted: false },
      }),
    ]);
    if (!offer) throw new NotFoundException('Bunday sotuvchi sahifasi yo‘q');
    const mode =
      (await this.deliveryTests?.modeForStream(stream))?.mode ?? null;
    const shown = offerInMode(offer, mode);
    return {
      code: stream.code,
      state: landingState(stream, offer),
      template: stream.template,
      product: {
        id: offer.productId,
        name: offer.name,
        subtitle: offer.subtitle,
        images: offer.images,
        videoUrl:
          offer.videoUrl ??
          offer.creatives.find((c) => c.type === 'VIDEO')?.url ??
          null,
        creatives: offer.creatives.map((c) => ({
          id: c.id,
          type:
            c.type === 'VIDEO'
              ? AffiliateCreativeType.VIDEO
              : AffiliateCreativeType.IMAGE,
          url: c.url,
        })),
        description: offer.description,
        highlights: content?.highlights ?? [],
        boxContents: content?.boxContents ?? [],
        specs: specsOf(offer),
        isBad: offer.isBad,
      },
      price: {
        salePrice: salePriceInMode(Number(stream.salePrice), offer, mode),
        centerDeliveryFee: shown.centerDeliveryFee,
        addressDeliveryFee: shown.addressDeliveryFee,
        // sinov yo‘q bo‘lsa javob avvalgidek qoladi (maydon qo‘shilmaydi)
        ...(shown === offer || !mode ? {} : { deliveryMode: mode }),
      },
      metaPixelId: stream.metaPixelId,
      tiktokPixelId: stream.tiktokPixelId,
      blocks: await this.liveBlocks(stream.id),
    };
  }

  /** BE-116 (LID-7): faqat admin tasdiqlagan oxirgi versiya bloklari ochiq sahifada; yo‘q — null. */
  private async liveBlocks(
    streamId: string,
  ): Promise<LandingPageDto['blocks']> {
    const [row] = (await this.streams.manager.query(
      `SELECT blocks FROM lead.landing_version
        WHERE stream_id = $1 AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`,
      [streamId],
    )) as Array<{ blocks: LandingPageDto['blocks'] }>;
    return row?.blocks ?? null;
  }

  /** TC7: klik shu sahifa va sotuvchiga yoziladi (sub, utm, variant, IP, user agent bilan). */
  async createClick(
    dto: CreateLandingClickDto,
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<LandingClickCreatedDto> {
    const stream = await this.streamByCode(dto.code);
    const click = await this.clicks.save(
      this.clicks.create({
        streamId: stream.id,
        variant: dto.variant ?? null,
        sub1: dto.sub1 ?? null,
        sub2: dto.sub2 ?? null,
        sub3: dto.sub3 ?? null,
        sub4: dto.sub4 ?? null,
        sub5: dto.sub5 ?? null,
        utmSource: dto.utmSource ?? null,
        utmMedium: dto.utmMedium ?? null,
        utmCampaign: dto.utmCampaign ?? null,
        utmContent: dto.utmContent ?? null,
        utmTerm: dto.utmTerm ?? null,
        fbclid: dto.fbclid ?? null,
        fbp: dto.fbp ?? null,
        fbc: dto.fbc ?? null,
        ttclid: dto.ttclid ?? null,
        ttp: dto.ttp ?? null,
        ip: meta.ip,
        userAgent: meta.userAgent,
      }),
    );
    return { clickId: click.id };
  }

  private async streamByCode(code: string): Promise<Stream> {
    const stream = await this.streams.findOne({
      where: { code, isDeleted: false },
    });
    if (!stream) throw new NotFoundException('Bunday sotuvchi sahifasi yo‘q');
    return stream;
  }
}

/**
 * Sahifa holati (BE-11 TC10–TC12; holat-matnlari.md sf-landing-toxtatilgan).
 * Sabab → holat moslashuvi [taklif], ega tasdiqlaydi. Sotuvchi bloklangani mijozga aytilmaydi.
 */
export function landingState(
  stream: Pick<Stream, 'status'>,
  offer: CatalogOfferSnapshot,
): LandingPageState {
  if (offer.withdrawn) return LandingPageState.WITHDRAWN;
  if (
    stream.status !== AffiliateStreamStatus.ACTIVE ||
    !offer.cpaAvailable ||
    offer.approvedPrice === null
  )
    return LandingPageState.NOT_ACCEPTED;
  // BE-16: noma’lum qoldiq (inventory javob bermadi) — sahifa ochiq, pullik lid yo‘qolmasin
  if (offer.stock !== null && offer.stock <= 0)
    return LandingPageState.OUT_OF_STOCK;
  return LandingPageState.OPEN;
}

/** «Xususiyatlar»: atributlar, og‘irlik, kategoriya [taklif] (holat-matnlari.md standart-1). */
export function specsOf(offer: CatalogOfferSnapshot): LandingPageSpecDto[] {
  const specs = offer.attributes
    .filter((a) => a.name && a.value)
    .map((a) => ({ name: a.name, value: a.value }));
  if (offer.weightGrams && offer.weightGrams > 0)
    specs.push({
      name: 'Og‘irlik',
      value: `${Number((offer.weightGrams / 1000).toFixed(3))} kg`,
    });
  if (offer.categoryName)
    specs.push({ name: 'Kategoriya', value: offer.categoryName });
  return specs;
}
