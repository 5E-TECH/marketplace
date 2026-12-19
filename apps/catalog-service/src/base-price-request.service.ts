import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  BASE_PRICE_REVIEWED_EVENT,
  BasePriceApproveInput,
  BasePriceQueueDto,
  BasePriceQueueItemDto,
  BasePriceRejectInput,
  BasePriceRequestInput,
  BasePriceRequestStatus,
  BasePriceRequestViewDto,
  BasePriceReviewedEvent,
  MAX_MONEY,
  ProductStatus,
  recordOutboxEvent,
  ShopStatus,
} from '@app/common';
import { BasePriceRequest } from './entities/base-price-request.entity';
import { Product } from './entities/product.entity';
import { Shop } from './entities/shop.entity';
import { PricingContext, PricingService, PricingView } from './pricing.service';

const { PENDING, APPROVED, REJECTED } = BasePriceRequestStatus;
const ID = /^[1-9]\d{0,18}$/;
/** Qisman UNIQUE indeks — mahsulotga bitta ochiq so‘rov. */
const OPEN_INDEX = 'uq_catalog_base_price_request_open';
const REASON_MIN = 3;
const REASON_MAX = 1000;

/** Kabinetning «Sotuvda» yorlig‘i (BE-25 `PRODUCT_TAB_SQL` bilan bir qoida): so‘rov faqat shu mahsulotga [taklif]. */
const ON_SALE: ReadonlySet<ProductStatus> = new Set([
  ProductStatus.ACTIVE,
  ProductStatus.OUT_OF_STOCK,
]);

/** Kabinetda mahsulot taklif qilib bo‘lmaydigan optovik holatlari (BE-30 `BLOCKED` bilan bir xil). */
const BLOCKED_SHOP: ReadonlySet<ShopStatus> = new Set([
  ShopStatus.REJECTED,
  ShopStatus.SUSPENDED,
]);

const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });
const requestNotFound = () =>
  new NotFoundException('Bazaviy narx so‘rovi topilmadi');
const closed = (status: BasePriceRequestStatus) =>
  new ConflictException(
    `So‘rov allaqachon ko‘rib chiqilgan (${status}) — qayta qaror berilmaydi`,
  );
const pendingExists = () =>
  new ConflictException(
    'Bu mahsulotda ko‘rib chiqilmagan bazaviy narx so‘rovi bor — admin qaroridan keyin yangisini yuboring',
  );

/** Sabab: trim, 3–1000 belgi; yo‘q yoki qisqa — 400 (`details[field]`). */
function reasonOf(value: unknown, field = 'reason'): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < REASON_MIN)
    throw fieldError(field, `Sabab majburiy (kamida ${REASON_MIN} belgi)`);
  if (text.length > REASON_MAX)
    throw fieldError(field, `Sabab ${REASON_MAX} belgidan oshmaydi`);
  return text;
}

function requestView(row: BasePriceRequest): BasePriceRequestViewDto {
  return {
    id: String(row.id),
    productId: String(row.productId),
    status: row.status,
    currentBasePrice: row.currentBasePrice,
    newBasePrice: row.newBasePrice,
    reason: row.reason,
    requestedAt: new Date(row.createdAt).toISOString(),
    decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
    decisionNote: row.decisionNote,
  };
}

/**
 * BE-100 (TZ 6.9 OPT-6, 6.13 NRX-6): optovik sotuvdagi mahsulotining bazaviy narxini o‘zgartirishni so‘raydi, admin
 * «Moderatsiya → Bazaviy narx» navbatida qaror beradi.
 *
 * - Hisob — BE-09 kalkulyatori (`PricingService`), yangi formula yo‘q: oldindan ko‘rishda mahsulot nusxasi yangi
 *   bazaviy narx bilan hisoblanadi.
 * - Tasdiq — bitta tranzaksiyada: so‘rov va mahsulot qatori qulflanadi, NRX-6 tekshiruvi (`assessDecision`: qizil —
 *   400, to‘q sariq — sabab majburiy) va yangi narx qarori (`recordDecision`: to‘q sariqda superadminga xabar — mavjud
 *   mexanizm) bazaviy narx bilan birga yoziladi. Mijoz narxi berilmasa — joriy tasdiqlangan narx saqlanadi [taklif].
 * - Yaratilgan buyurtmalar o‘zgarmaydi: checkout narx nusxasini buyurtmaga muhrlaydi (NRX-10); yangi qiymatlar faqat
 *   keyingi `catalog.order.snapshot*` javobida.
 * - Qaror xabari (optovikka va sotuvchilarga) — BE-68: shu tranzaksiyada outboxga, `eventId` bilan.
 */
@Injectable()
export class BasePriceRequestService {
  private readonly logger = new Logger(BasePriceRequestService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly pricing: PricingService,
  ) {}

  // ------------------------------------------------------------------ optovik

  /**
   * Tekshiruv tartibi: optovik → o‘z mahsuloti (yo‘q — 404, boshqa optovikniki — 403) → optovik rad etilmagan va
   * to‘xtatilmagan (403) → sotuvda (409) → hisob uchun
   * bazaviy narx va og‘irlik (400) → yangi narx joriysidan farq qiladi (400) → [oldindan ko‘rish shu yerda tugaydi] →
   * sabab (400) → ochiq so‘rov yo‘q (409).
   */
  async request(input: BasePriceRequestInput) {
    const dto = input?.dto ?? ({} as BasePriceRequestInput['dto']);
    const newBasePrice = Number(dto.newBasePrice);
    if (
      !Number.isSafeInteger(newBasePrice) ||
      newBasePrice < 1 ||
      newBasePrice > MAX_MONEY
    )
      throw fieldError('newBasePrice', 'Yangi bazaviy narx — musbat butun son');
    const shop = await this.ownShop(input?.ownerUserId);
    const product = await this.ownProduct(shop, input?.productId);
    // mahsulot taklifi kabi (BE-30): rad etilgan yoki to‘xtatilgan optovik so‘rov bermaydi
    if (BLOCKED_SHOP.has(shop.status))
      throw new ForbiddenException(
        `Optovik holati ${shop.status} — bazaviy narx so‘rovi yopiq`,
      );
    if (!ON_SALE.has(product.status) || product.isBlocked)
      throw new ConflictException(
        'Bazaviy narxni faqat sotuvdagi mahsulot uchun o‘zgartirish mumkin',
      );
    if (product.basePrice == null || !product.weightGrams)
      throw new BadRequestException(
        'Narx hisoblash uchun bazaviy narx va og‘irlik kerak (BE-07)',
      );
    if (newBasePrice === product.basePrice)
      throw fieldError(
        'newBasePrice',
        'Yangi bazaviy narx joriysi bilan bir xil',
      );
    const ctx = await this.pricing.context();
    const pricing = this.wholesalerPricing(
      product,
      this.pricing.view(this.withBasePrice(product, newBasePrice), ctx, {}),
    );
    if (dto.preview === true) return { request: null, pricing };

    const reason = reasonOf(dto.reason);
    const repo = this.dataSource.getRepository(BasePriceRequest);
    if (
      await repo.exists({
        where: { productId: String(product.id), status: PENDING },
      })
    )
      throw pendingExists();
    try {
      const saved = await repo.save(
        repo.create({
          productId: String(product.id),
          shopId: String(shop.id),
          status: PENDING,
          currentBasePrice: product.basePrice,
          newBasePrice,
          reason,
          requestedBy: String(input.ownerUserId),
        }),
      );
      return { request: requestView(saved), pricing };
    } catch (error) {
      // poyga: ikki so‘rov bir vaqtda — ikkinchisini qisman UNIQUE indeks to‘xtatadi
      if (isUniqueViolation(error, OPEN_INDEX)) throw pendingExists();
      throw error;
    }
  }

  /** Mahsulotning oxirgi so‘rovi (har qanday holatda); yo‘q — null. Egalik — `request` bilan bir xil. */
  async latest(input: {
    ownerUserId: string;
    productId: string;
  }): Promise<BasePriceRequestViewDto | null> {
    const shop = await this.ownShop(input?.ownerUserId);
    const product = await this.ownProduct(shop, input?.productId);
    const row = await this.dataSource.getRepository(BasePriceRequest).findOne({
      where: { productId: String(product.id), isDeleted: false },
      order: { id: 'DESC' },
    });
    return row ? requestView(row) : null;
  }

  // ------------------------------------------------------------------ admin

  /**
   * «Moderatsiya → Bazaviy narx»: ochiq so‘rovlar, eskisi oldin, sahifalashsiz (pilotda mahsulot kam — narx navbati
   * kabi). Har qatorda yangi bazaviy narx bilan qisqa hisob; hisoblab bo‘lmasa — null (ro‘yxat yiqilmaydi).
   */
  async queue(): Promise<BasePriceQueueDto> {
    const rows = await this.dataSource.getRepository(BasePriceRequest).find({
      where: { status: PENDING, isDeleted: false },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    if (!rows.length) return { items: [], total: 0 };
    const products = await this.dataSource
      .getRepository(Product)
      .createQueryBuilder('product')
      .innerJoinAndSelect('product.shop', 'shop')
      .where('product.id IN (:...ids)', {
        ids: [...new Set(rows.map((r) => String(r.productId)))],
      })
      .getMany();
    const byId = new Map(products.map((p) => [String(p.id), p]));
    let ctx: PricingContext | null = null;
    try {
      ctx = await this.pricing.context();
    } catch (error) {
      this.logger.warn(
        `Bazaviy narx navbati: sozlama o‘qilmadi — ${(error as Error)?.message}`,
      );
    }
    const items: BasePriceQueueItemDto[] = [];
    for (const row of rows) {
      const product = byId.get(String(row.productId));
      if (!product) continue;
      items.push({
        ...requestView(row),
        productName: product.name,
        wholesalerId: String(product.shopId),
        wholesalerName: product.shop?.name ?? '',
        requestedBy: String(row.requestedBy),
        approvedPrice: product.approvedPrice,
        priceStatus: product.priceStatus,
        affiliateFee: product.affiliateFee,
        pricing: ctx ? this.queuePricing(product, row, ctx) : null,
      });
    }
    return { items, total: items.length };
  }

  /**
   * Tasdiq: yangi narx qarori yangi bazaviy narx bilan (NRX-6). `preview: true` — hisob (qizil ham ko‘rinadi), hech
   * narsa yozilmaydi. So‘rov yopilgan — 409; mahsulot o‘chirilgan yoki bazaviy narxi so‘rovdan keyin o‘zgargan — 409
   * (admin rad etadi, optovik yangisini yuboradi).
   */
  async approve(input: BasePriceApproveInput) {
    const requestId = String(input?.requestId ?? '');
    if (!ID.test(requestId)) throw requestNotFound();
    const dto = input?.dto ?? {};
    const ctx = await this.pricing.context();

    if (dto.preview === true) {
      const row = await this.dataSource
        .getRepository(BasePriceRequest)
        .findOne({ where: { id: requestId, isDeleted: false } });
      if (!row) throw requestNotFound();
      const product = await this.dataSource
        .getRepository(Product)
        .findOne({ where: { id: String(row.productId) } });
      if (!product) throw requestNotFound();
      const draft = this.withBasePrice(product, row.newBasePrice);
      const affiliateFee = dto.affiliateFee ?? undefined;
      const price = this.defaultPrice(draft, ctx, dto.price, affiliateFee);
      return {
        request: requestView(row),
        decision: null,
        ...this.pricing.view(draft, ctx, { price, affiliateFee }),
      };
    }

    const actorId = String(input?.actorId ?? '');
    const result = await this.dataSource.transaction(async (m) => {
      const row = await this.lockRequest(m, requestId);
      const product = await this.lockProduct(m, row);
      if (product.basePrice !== row.currentBasePrice)
        throw new ConflictException(
          `Bazaviy narx so‘rovdan keyin o‘zgargan (${row.currentBasePrice} → ${product.basePrice}) — so‘rovni rad eting, optovik yangisini yuboradi`,
        );
      const draft = this.withBasePrice(product, row.newBasePrice);
      const price = this.defaultPrice(draft, ctx, dto.price, dto.affiliateFee);
      const assessed = this.pricing.assessDecision(draft, ctx, {
        price,
        affiliateFee: dto.affiliateFee,
        reason: dto.reason,
      });
      const { decision, updated } = await this.pricing.recordDecision(
        m,
        draft,
        ctx,
        assessed,
        actorId,
        { basePrice: row.newBasePrice },
      );
      row.status = APPROVED;
      row.decidedBy = actorId;
      row.decidedAt = new Date();
      row.decisionNote = assessed.reason;
      row.priceDecisionId = String(decision.id);
      const saved = await m.getRepository(BasePriceRequest).save(row);
      await this.recordReviewed(m, saved, product, updated.approvedPrice);
      return { request: saved, decision, updated };
    });
    // o‘sha `ctx` bilan — javob `decision.calculation` ga mos (`PricingService.decide` kabi)
    return {
      request: requestView(result.request),
      decision: this.pricing.decisionView(result.decision),
      ...this.pricing.view(result.updated, ctx, {}),
    };
  }

  /** Rad: sabab majburiy (400); so‘rov yopilgan — 409. Bazaviy va mijoz narxi o‘zgarmaydi. */
  async reject(input: BasePriceRejectInput): Promise<BasePriceRequestViewDto> {
    const requestId = String(input?.requestId ?? '');
    const note = reasonOf(input?.dto?.reason);
    if (!ID.test(requestId)) throw requestNotFound();
    const actorId = String(input?.actorId ?? '');
    const saved = await this.dataSource.transaction(async (m) => {
      const row = await this.lockRequest(m, requestId);
      const product = await m
        .getRepository(Product)
        .findOne({ where: { id: String(row.productId) } });
      row.status = REJECTED;
      row.decidedBy = actorId;
      row.decidedAt = new Date();
      row.decisionNote = note;
      const done = await m.getRepository(BasePriceRequest).save(row);
      if (product)
        await this.recordReviewed(m, done, product, product.approvedPrice);
      return done;
    });
    return requestView(saved);
  }

  // ------------------------------------------------------------------ yordamchilar

  /** Mahsulot nusxasi yangi bazaviy narx bilan — kalkulyator uchun (bazaga yozilmaydi). */
  private withBasePrice(product: Product, basePrice: number): Product {
    return Object.assign(Object.create(Product.prototype) as Product, {
      ...product,
      basePrice,
    });
  }

  /** Sukut tasdiq narxi: berilgani, bo‘lmasa joriy tasdiqlangan narx (mijoz narxi o‘zgarmaydi), bo‘lmasa yangi tavsiya. */
  private defaultPrice(
    draft: Product,
    ctx: PricingContext,
    price: number | undefined,
    affiliateFee: number | undefined,
  ): number {
    if (price != null) return Number(price);
    if (draft.approvedPrice != null) return draft.approvedPrice;
    return this.pricing.view(draft, ctx, { affiliateFee }).calculation
      .recommended;
  }

  private queuePricing(
    product: Product,
    row: BasePriceRequest,
    ctx: PricingContext,
  ): BasePriceQueueItemDto['pricing'] {
    try {
      const draft = this.withBasePrice(product, row.newBasePrice);
      const price = this.defaultPrice(draft, ctx, undefined, undefined);
      const { calculation, evaluation } = this.pricing.view(draft, ctx, {
        price,
      });
      return {
        recommended: calculation.recommended,
        yellowFrom: calculation.yellowFrom,
        orangeFrom: calculation.orangeFrom,
        price,
        status: evaluation.status,
      };
    } catch (error) {
      this.logger.warn(
        `Bazaviy narx navbati: so‘rov ${row.id} hisoblanmadi — ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /**
   * Optovikka ko‘rinadigan hisob — `GET /wholesaler/products/:id/pricing` shaklida (BE-30): yaxlitlanmagan tavsiya va
   * eng katta haq, ichki siyosat va Elchi tarifi berilmaydi. `basePrice` — yangi, `currentBasePrice` — joriy.
   */
  private wholesalerPricing(product: Product, view: PricingView) {
    const { recommendedBaseExact: _exact, ...calculation } = view.calculation;
    const { maxAffiliateFee: _max, ...evaluation } = view.evaluation;
    return {
      productId: String(product.id),
      basePrice: view.calculation.basePrice,
      currentBasePrice: product.basePrice,
      affiliateFee: product.affiliateFee,
      calculation: { ...calculation, deliveryMode: view.params.deliveryMode },
      evaluation,
      approvedPrice: product.approvedPrice,
      priceStatus: product.priceStatus,
    };
  }

  /** Qaror hodisasi — shu tranzaksiyada outboxga (BE-68), bir so‘rovga bitta `eventId`. */
  private async recordReviewed(
    m: EntityManager,
    row: BasePriceRequest,
    product: Product,
    approvedPrice: number | null,
  ) {
    const owner = (await m.query(
      `SELECT owner_user_id::text AS "ownerUserId" FROM catalog.shop WHERE id = $1`,
      [String(row.shopId)],
    )) as Array<{ ownerUserId: string | null }>;
    const payload: BasePriceReviewedEvent = {
      eventId: `base-price-request:${row.id}`,
      requestId: String(row.id),
      productId: String(row.productId),
      productName: product.name,
      wholesalerId: String(row.shopId),
      ownerUserId: owner[0]?.ownerUserId ?? null,
      decision: row.status as BasePriceReviewedEvent['decision'],
      currentBasePrice: row.currentBasePrice,
      newBasePrice: row.newBasePrice,
      note: row.decisionNote,
      previousApprovedPrice: product.approvedPrice,
      approvedPrice,
      at: new Date(row.decidedAt ?? Date.now()).toISOString(),
    };
    await recordOutboxEvent(m, 'catalog', {
      aggregateType: 'base_price_request',
      aggregateId: String(row.id),
      eventType: BASE_PRICE_REVIEWED_EVENT,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  private async lockRequest(
    m: EntityManager,
    id: string,
  ): Promise<BasePriceRequest> {
    const row = await m.getRepository(BasePriceRequest).findOne({
      where: { id, isDeleted: false },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) throw requestNotFound();
    if (row.status !== PENDING) throw closed(row.status);
    return row;
  }

  private async lockProduct(
    m: EntityManager,
    row: BasePriceRequest,
  ): Promise<Product> {
    const product = await m.getRepository(Product).findOne({
      where: { id: String(row.productId) },
      lock: { mode: 'pessimistic_write' },
    });
    if (!product || product.isDeleted)
      throw new ConflictException('Mahsulot o‘chirilgan — so‘rovni rad eting');
    return product;
  }

  private async ownShop(ownerUserId: unknown): Promise<Shop> {
    if (!ID.test(String(ownerUserId ?? '')))
      throw new ForbiddenException('Optovik aniqlanmadi');
    const shop = await this.dataSource.getRepository(Shop).findOne({
      where: { ownerUserId: String(ownerUserId), isDeleted: false },
    });
    if (!shop)
      throw new NotFoundException(
        'Optovik yozuvi yo‘q — ro‘yxatni yakunlang (rekvizitlar)',
      );
    return shop;
  }

  /** Yo‘q yoki o‘chirilgan — 404; boshqa optovikniki — 403 (BE-30 `ownProduct` qoidasi). */
  private async ownProduct(shop: Shop, productId: unknown): Promise<Product> {
    const id = String(productId ?? '');
    const product = ID.test(id)
      ? await this.dataSource
          .getRepository(Product)
          .findOne({ where: { id, isDeleted: false } })
      : null;
    if (!product) throw new NotFoundException('Mahsulot topilmadi');
    if (String(product.shopId) !== String(shop.id))
      throw new ForbiddenException('Boshqa optovikning mahsuloti');
    return product;
  }
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  const driver = (error as QueryFailedError)?.driverError as
    { code?: string; constraint?: string } | undefined;
  return (
    error instanceof QueryFailedError &&
    driver?.code === '23505' &&
    driver.constraint === constraint
  );
}
