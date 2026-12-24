import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager,
  In,
  IsNull,
  LessThanOrEqual,
  Repository,
} from 'typeorm';
import {
  calculatePrice,
  CatalogDeliveryModeView,
  DeliveryDisplayMode,
  DeliveryKind,
  deliveryView,
  ElchiTariff,
  ElchiTariffUpdateValues,
  ElchiTariffValues,
  elchiTariffFor,
  evaluatePrice,
  extraKgFor,
  GlobalPricePolicyValues,
  MarketCheckDto,
  marketCheck,
  maxSalePriceFor,
  PriceDecisionDto,
  PolicyPreviewItem,
  policyPreviewItem,
  PolicyPreviewSample,
  PolicyScheduleCancelInput,
  PricePolicyValues,
  PriceStatus,
  pricingModes,
  PricingParams,
  recommendedAffiliateFee,
  recordOutboxEvent,
  repeatPurchasePrice,
  RepeatPriceQuote,
  CatalogRepeatQuote,
} from '@app/common';
import { Product } from './entities/product.entity';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
  PricePolicySchedule,
  PricePolicyScope,
} from './entities/pricing.entity';

const PARAM_KEYS = [
  'kSale70',
  'kSale100',
  'targetMargin',
  'taxRate',
  'paymentRate',
  'callCenterFee',
  'affiliateCoef',
  'adCost',
  'markupCapPercent',
  'deliveryMode',
  'visibleCenter',
  'visibleAddress',
] as const satisfies ReadonlyArray<keyof PricingParams>;

/** Bir so‘rov ichida qayta o‘qilmaydigan sozlamalar: hamma daraja va joriy tarif. */
export interface PricingContext {
  policies: PricePolicy[];
  tariff: ElchiTariff;
  /** Joriy tarif kuchga kirgan vaqt. */
  tariffSince: Date;
}

/** NRX-6 tekshiruvidan o‘tgan narx qarori (hali saqlanmagan) — `PricingService.assessDecision`. */
export interface AssessedDecision {
  price: number;
  affiliateFee: number;
  /** Bo‘sh — null; to‘q sariqda doim bor. */
  reason: string | null;
  view: PricingView;
}

/** Narx hisobi ko‘rinishi (`GET /admin/products/:id/pricing` javobi). */
export type PricingView = ReturnType<PricingService['view']>;

/** Mahsulot narxi bo‘yicha offer maydonlari (BE-11 shartnomasi `CatalogOfferSnapshot`). */
export interface OfferPricing {
  approvedPrice: number | null;
  maxSalePrice: number | null;
  centerDeliveryFee: number;
  addressDeliveryFee: number;
  /** BE-102: yetkazish rejimi sinovi uchun har rejim qiymatlari (narx tasdiqlangan bo‘lsa). */
  deliveryModes?: Partial<
    Record<DeliveryDisplayMode, CatalogDeliveryModeView>
  > | null;
}

const DELIVERY_MODES = Object.values(DeliveryDisplayMode);

/** BE-102: sinov rejimi berilgan bo‘lsa — sozlama shu rejim bilan (noto‘g‘ri qiymat e’tiborsiz, sukut rejimi). */
export function paramsInMode(
  params: PricingParams,
  mode: DeliveryDisplayMode | null | undefined,
): PricingParams {
  return mode && DELIVERY_MODES.includes(mode) && mode !== params.deliveryMode
    ? { ...params, deliveryMode: mode }
    : params;
}

/**
 * BE-09: narx kalkulyatori xizmati (TZ 2-bo‘lim, 6.13). Hisob — `@app/common` `price-calculator` (sof funksiyalar);
 * bu yerda sozlamalar darajasi, Elchi tarifi, narx qarori va offer maydonlari.
 */
/** BE-09 (NRX-6): to‘q sariq narx tasdiqlandi — superadminga (notification-service). */
export const PRICE_ORANGE_EVENT = 'price.decision.orange';

@Injectable()
export class PricingService {
  private readonly logger = new Logger(PricingService.name);

  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
    @InjectRepository(PricePolicy)
    private readonly policies: Repository<PricePolicy>,
    @InjectRepository(ElchiTariffEntity)
    private readonly tariffs: Repository<ElchiTariffEntity>,
    @InjectRepository(PriceDecision)
    private readonly decisions: Repository<PriceDecision>,
  ) {}

  /**
   * Hisob konteksti `now` paytida: darajalar, joriy Elchi tarifi. BE-25 (FE-14 §1): vaqti kelgan rejalashtirilgan global
   * sozlama shu yerda ustiga qo‘yiladi — narx hisobi, offer, buyurtma nusxasi va yetkazish hammasi effektiv qiymatni oladi.
   */
  async context(now = new Date()): Promise<PricingContext> {
    const [policies, tariff, due] = await Promise.all([
      this.policies.find({ where: { isDeleted: false } }),
      this.currentTariff(now),
      this.pendingSchedules(this.policies.manager, now),
    ]);
    const { effectiveFrom, ...values } = tariff;
    return {
      policies: policies.map((row) =>
        row.scope === PricePolicyScope.GLOBAL ? overlay(row, due) : row,
      ),
      tariff: values,
      tariffSince: effectiveFrom,
    };
  }

  /** Global → kategoriya → mahsulot; bo‘sh maydon yuqori darajadan (TZ 2.4 «Sozlama tartibi»). */
  paramsFor(
    product: Pick<Product, 'id' | 'categoryId'>,
    ctx: PricingContext,
  ): PricingParams {
    const layers = this.layersFor(product, ctx);
    if (!layers[0])
      throw new ConflictException(
        'Narx kalkulyatorining global sozlamasi yo‘q',
      );
    const params = {} as Record<string, unknown>;
    for (const layer of layers)
      if (layer)
        for (const key of PARAM_KEYS)
          if (layer[key] !== null && layer[key] !== undefined)
            params[key] = layer[key];
    return params as unknown as PricingParams;
  }

  /** Global, kategoriya, mahsulot darajasi (bo‘lmagani — undefined). */
  private layersFor(
    product: Pick<Product, 'id' | 'categoryId'>,
    ctx: PricingContext,
  ): Array<PricePolicy | undefined> {
    const find = (scope: PricePolicyScope, id: string | null) =>
      ctx.policies.find(
        (p) => p.scope === scope && (p.scopeId ?? null) === (id ?? null),
      );
    return [
      find(PricePolicyScope.GLOBAL, null),
      product.categoryId
        ? find(PricePolicyScope.CATEGORY, String(product.categoryId))
        : undefined,
      find(PricePolicyScope.PRODUCT, String(product.id)),
    ];
  }

  /** BE-25 (FE-13): yetkazish rejimi qaysi darajadan — «qisman, global sozlamadan». */
  private deliveryModeSource(
    product: Pick<Product, 'id' | 'categoryId'>,
    ctx: PricingContext,
  ): PricePolicyScope {
    const [, category, own] = this.layersFor(product, ctx);
    if (own?.deliveryMode) return PricePolicyScope.PRODUCT;
    if (category?.deliveryMode) return PricePolicyScope.CATEGORY;
    return PricePolicyScope.GLOBAL;
  }

  /**
   * BE-25 (FE-23 §5): mahsulot hali yo‘q (optovik taklif formasi) — bazaviy narx, og‘irlik va kategoriya (narx siyosati
   * qatlami) bo‘yicha o‘sha kalkulyator; mahsulot darajasidagi siyosat yo‘q, sotuvchi haqi — tavsiya, narx — tavsiya.
   */
  async preview(input: {
    basePrice: number;
    weightGrams: number;
    categoryId?: string | null;
  }) {
    const draft = this.products.create({
      id: '0', // mahsulot qatlami yo‘q: `PRODUCT` siyosati `0` ga hech qachon yozilmaydi
      categoryId: input.categoryId ?? null,
      basePrice: input.basePrice,
      weightGrams: input.weightGrams,
      affiliateFee: null,
      approvedPrice: null,
      priceStatus: null,
      marketTotal: null,
    });
    return this.view(draft, await this.context(), {});
  }

  /** Mahsulot uchun to‘liq hisob: tavsiya, chegaralar, yetkazish, kiritilgan (yoki tasdiqlangan) narx holati. */
  async calculate(
    productId: string,
    query: { price?: number; affiliateFee?: number } = {},
  ) {
    const product = await this.product(productId);
    const ctx = await this.context();
    return this.view(product, ctx, query);
  }

  /**
   * NRX-6: narxni tasdiqlash. Qizil — saqlanmaydi; to‘q sariq — faqat sabab bilan, superadminga xabar.
   * Javob — `decision` va qarordan KEYINGI hisob (`calculate` bilan bir xil; FE-13).
   */
  async decide(productId: string, actorId: string, dto: PriceDecisionDto) {
    const product = await this.product(productId);
    const ctx = await this.context();
    const assessed = this.assessDecision(product, ctx, dto);
    const { decision, updated } = await this.decisions.manager.transaction(
      (m) => this.recordDecision(m, product, ctx, assessed, actorId),
    );

    // o‘sha `ctx` bilan — javob `decision.calculation` ga mos (tarif so‘rov paytida o‘zgarsa ham)
    return {
      decision: this.decisionView(decision),
      ...this.view(updated, ctx, {}),
    };
  }

  /**
   * NRX-6 tekshiruvi (saqlashdan oldin): sotuvchi haqi bor, qizil emas, to‘q sariqda sabab bor. `product` — qaror asosi
   * (BE-100: bazaviy narxi so‘ralgan yangi narx bilan almashtirilgan nusxa).
   */
  assessDecision(
    product: Product,
    ctx: PricingContext,
    dto: PriceDecisionDto,
  ): AssessedDecision {
    const affiliateFee = dto.affiliateFee ?? product.affiliateFee;
    if (affiliateFee == null)
      throw new BadRequestException(
        'Sotuvchi haqi kiritilmagan (mahsulotda ham yo‘q)',
      );
    const view = this.view(product, ctx, { price: dto.price, affiliateFee });
    const evaluation = view.evaluation;
    if (evaluation.status === PriceStatus.RED)
      throw new BadRequestException({
        message:
          'Qizil narx: har bir buyurtma sotilsa ham platforma zarar ko‘radi — saqlanmaydi',
        details: [
          {
            field: 'price',
            error: `Eng kam narx ${view.calculation.orangeFrom}`,
          },
        ],
      });
    const reason = dto.reason?.trim() || null;
    if (evaluation.status === PriceStatus.ORANGE && !reason)
      throw new BadRequestException(
        'To‘q sariq narx: sabab majburiy (platforma yoki sotuvchi zarar ko‘radi)',
      );
    return { price: dto.price, affiliateFee, reason, view };
  }

  /**
   * Narx qarorini chaqiruvchi tranzaksiyasida yozadi: `price_decision`, mahsulot narxi va (BE-100) `basePrice` berilsa —
   * bazaviy narx ham; to‘q sariq — superadminga xabar outboxga. Javob — yozilgan qaror va qayta o‘qilgan mahsulot.
   */
  async recordDecision(
    m: EntityManager,
    product: Product,
    ctx: PricingContext,
    assessed: AssessedDecision,
    actorId: string,
    options: { basePrice?: number } = {},
  ): Promise<{ decision: PriceDecision; updated: Product }> {
    const { view, affiliateFee, reason } = assessed;
    const evaluation = view.evaluation;
    const saved = await m.getRepository(PriceDecision).save(
      m.getRepository(PriceDecision).create({
        productId: String(product.id),
        price: assessed.price,
        basePrice: options.basePrice ?? product.basePrice!,
        affiliateFee,
        recommended: view.calculation.recommended,
        status: evaluation.status,
        reason,
        calculation: {
          params: view.params,
          calculation: view.calculation,
          evaluation,
          tariff: ctx.tariff,
        },
        decidedBy: String(actorId),
      }),
    );
    await m.getRepository(Product).update(
      { id: product.id },
      {
        approvedPrice: assessed.price,
        priceStatus: evaluation.status,
        affiliateFee,
        // Eski storefront va qidiruv `price` dan o‘qiydi — tasdiqlangan narx bilan bir xil
        price: assessed.price,
        // BE-100: bazaviy narx faqat so‘rov tasdig‘ida — oddiy qaror uni qayta yozmaydi (parallel o‘zgarish yo‘qolmasin)
        ...(options.basePrice === undefined
          ? {}
          : { basePrice: options.basePrice }),
      },
    );
    // BE-68: superadminga xabar qaror bilan bitta tranzaksiyada outboxga — rollback bo‘lsa xabar ham yo‘q,
    // navbat yoki notification-service ishlamasa relay keyin yuboradi (TC4)
    if (evaluation.status === PriceStatus.ORANGE)
      await recordOutboxEvent(m, 'catalog', {
        aggregateType: 'product',
        aggregateId: String(product.id),
        eventType: PRICE_ORANGE_EVENT,
        payload: {
          eventId: `price-decision:${saved.id}`,
          productId: String(product.id),
          productName: product.name,
          price: saved.price,
          recommended: saved.recommended,
          reason: saved.reason,
          decidedBy: saved.decidedBy,
        },
      });
    // shu tranzaksiyada qayta o‘qiladi: qator qulfi bizda — javobda boshqa parallel qaror bo‘lmaydi
    const after = await m
      .getRepository(Product)
      .findOneByOrFail({ id: product.id });
    return { decision: saved, updated: after };
  }

  async history(productId: string) {
    await this.product(productId);
    const rows = await this.decisions.find({
      where: { productId: String(productId), isDeleted: false },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    return rows.map((row) => this.decisionView(row));
  }

  /**
   * NRX-5: raqobatchida mijoz jami bilan solishtirish; summa va manbasi mahsulotda saqlanadi (ustama chegarasi uchun,
   * NRX-4). `preview` — faqat natija, saqlanmaydi (BE-25, FE-13).
   */
  async marketCheck(productId: string, dto: MarketCheckDto) {
    const { competitorTotal } = dto;
    const product = await this.product(productId);
    const ctx = await this.context();
    const params = this.paramsFor(product, ctx);
    // sotuvchi haqi — hisob ekrani bilan bir xil (mahsulotda bo‘lmasa — tavsiya)
    const calc = calculatePrice(params, ctx.tariff, {
      ...this.inputs(product),
      affiliateFee: product.affiliateFee ?? recommendedAffiliateFee(params),
    });
    const result = marketCheck(params, calc, competitorTotal);
    const source = dto.source?.trim() || null;
    if (dto.preview) return { ...result, source, checkedAt: null };
    const checkedAt = new Date();
    await this.products.update(
      { id: product.id },
      {
        marketTotal: competitorTotal,
        marketSource: source,
        marketCheckedAt: checkedAt,
        // narx navbatidagi o‘rni (`queuedAt`) bozor narxi kiritilgani uchun o‘zgarmasin
        updatedAt: () => '"updated_at"',
      },
    );
    return { ...result, source, checkedAt };
  }

  /** Sozlama darajasi (o‘qish). Global — effektiv qiymat va rejalashtirilganlar (BE-25, FE-14 §1). */
  async getPolicy(scope: PricePolicyScope, scopeId: string | null) {
    if (scope === PricePolicyScope.GLOBAL)
      return this.globalView(this.policies.manager);
    const row = await this.policies.findOne({
      where: {
        scope,
        scopeId: scopeId === null ? (null as never) : scopeId,
        isDeleted: false,
      },
    });
    return this.policyView(row, scope, scopeId);
  }

  /**
   * ADM-2: sozlamani o‘zgartirish. Global darajada bo‘sh qiymat yo‘q; ko‘rinadigan yetkazish tarifdan oshmaydi.
   * BE-25 (FE-14 §1): global darajada `effectiveFrom` (kelajak) — rejalashtiriladi; `comment` shu qatorda saqlanadi
   * (darhol o‘zgarishda izoh faqat auditda — avvalgidek). Javob: `before`/`after` — audit uchun, `view` — mijozga.
   */
  async setPolicy(
    scope: PricePolicyScope,
    scopeId: string | null,
    dto: GlobalPricePolicyValues,
    actorId: string,
    comment: string | null = null,
  ): Promise<{
    before: unknown;
    after: unknown;
    effectiveFrom?: string;
    view?: unknown;
  }> {
    const { effectiveFrom, ...values } = dto ?? {};
    if (scope !== PricePolicyScope.GLOBAL) {
      if (effectiveFrom != null)
        throw new BadRequestException(
          'Rejalashtirish faqat global sozlamada (kategoriya va mahsulot — darhol)',
        );
      return this.writePolicy(
        this.policies.manager,
        scope,
        scopeId,
        values,
        actorId,
      );
    }
    const at = scheduleTime(effectiveFrom);
    return this.policies.manager.transaction(async (m) => {
      // global sozlamaga parallel yozuvlar ketma-ket: rejalashtirilganlar va darhol o‘zgarish bir-birini ko‘radi
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        GLOBAL_POLICY_LOCK,
      ]);
      if (at) return this.scheduleGlobal(m, values, at, actorId, comment);
      const now = new Date();
      // vaqti kelgan rejalashtirilganlar avval sozlamaga yoziladi — aks holda ular darhol o‘zgarish ustiga qo‘yilardi
      await this.applyDue(m, now);
      const result = await this.writePolicy(m, scope, null, values, actorId);
      await this.assertLaterSchedules(m, now);
      return { ...result, view: await this.globalView(m) };
    });
  }

  /** Darajaga darhol yozish (BE-09 qoidalari): global — bo‘sh maydon yo‘q, soliq + to‘lov < 50%, NRX-8. */
  private async writePolicy(
    m: EntityManager,
    scope: PricePolicyScope,
    scopeId: string | null,
    dto: PricePolicyValues,
    actorId: string,
  ) {
    if (scope === PricePolicyScope.PRODUCT) await this.product(scopeId!);
    const repo = m.getRepository(PricePolicy);
    const existing = await repo.findOne({
      where: {
        scope,
        scopeId: scopeId === null ? (null as never) : scopeId,
        isDeleted: false,
      },
    });
    const row = existing ?? repo.create({ scope, scopeId: scopeId ?? null });
    const before = existing ? this.policyView(existing, scope, scopeId) : null;
    for (const key of PARAM_KEYS)
      if (dto[key] !== undefined)
        (row as unknown as Record<string, unknown>)[key] = dto[key];
    if (scope === PricePolicyScope.GLOBAL)
      for (const key of PARAM_KEYS)
        if (row[key] === null || row[key] === undefined)
          throw new BadRequestException(
            `Global sozlamada ${key} bo‘sh bo‘lmaydi`,
          );
    row.updatedBy = String(actorId);
    const tax = Number(row.taxRate ?? 0);
    const pay = Number(row.paymentRate ?? 0);
    if ((row.taxRate != null || row.paymentRate != null) && tax + pay >= 0.5)
      throw new BadRequestException(
        'Soliq va to‘lov foizlari yig‘indisi 50% dan kam bo‘lishi kerak',
      );
    await this.assertVisibleWithinTariff(row, scope, scopeId, dto);
    const saved = await repo.save(row);
    return { before, after: this.policyView(saved, scope, scopeId) };
  }

  /**
   * BE-25 (FE-14 §1): global sozlamani `at` paytga rejalashtirish. Faqat berilgan maydonlar saqlanadi; tekshiruv — shu
   * paytdagi sozlama (joriy + undan oldingi rejalashtirilganlar) va shu paytdagi Elchi tarifi bilan (NRX-8). Keyinroq
   * rejalashtirilganlar ham yangi qiymat bilan qayta tekshiriladi.
   */
  private async scheduleGlobal(
    m: EntityManager,
    dto: PricePolicyValues,
    at: Date,
    actorId: string,
    comment: string | null,
  ) {
    const keys = PARAM_KEYS.filter((key) => dto[key] !== undefined);
    if (!keys.length)
      throw new BadRequestException(
        'Rejalashtirish uchun kamida bitta qiymat kerak',
      );
    for (const key of keys)
      if (dto[key] === null)
        throw new BadRequestException(
          `Global sozlamada ${key} bo‘sh bo‘lmaydi`,
        );
    const values = Object.fromEntries(
      keys.map((key) => [key, dto[key]]),
    ) as Record<string, number | string>;
    const base = await this.globalRow(m);
    const pending = await this.pendingSchedules(m);
    if (pending.some((row) => row.effectiveFrom.getTime() === at.getTime()))
      throw new ConflictException(
        'Shu vaqtga allaqachon sozlama rejalashtirilgan',
      );
    const draft = { effectiveFrom: at, values } as PricePolicySchedule;
    const timeline = [...pending, draft].sort(byEffective);
    const stateAt = (time: Date, list = timeline) =>
      paramsOf(
        overlay(
          base,
          list.filter((row) => row.effectiveFrom.getTime() <= time.getTime()),
        ),
      );
    const before = stateAt(at, pending);
    await this.assertGlobalValid(stateAt(at), at, dto.visibleAddress);
    for (const later of pending.filter((row) => row.effectiveFrom > at))
      await this.assertGlobalValid(
        stateAt(later.effectiveFrom),
        later.effectiveFrom,
        undefined,
        `Keyingi rejalashtirilgan sozlama (${later.effectiveFrom.toISOString()}) bilan: `,
      );
    const repo = m.getRepository(PricePolicySchedule);
    await repo.save(
      repo.create({
        scope: PricePolicyScope.GLOBAL,
        scopeId: null,
        values,
        effectiveFrom: at,
        changedBy: String(actorId),
        comment: comment?.trim() || null,
      }),
    );
    return {
      before: Object.fromEntries(keys.map((key) => [key, before[key]])),
      after: values,
      effectiveFrom: at.toISOString(),
      view: await this.globalView(m),
    };
  }

  /**
   * BE-25 (FE-14 §1): hali kuchga kirmagan rejalashtirilgan global sozlamani bekor qilish. Qator o‘chmaydi (kim, qachon,
   * izoh — `cancelled_*`); topilmasa yoki vaqti kelgan bo‘lsa — 404. Javob — bekor qilingan yozuv (auditga).
   */
  async cancelSchedule(input: PolicyScheduleCancelInput) {
    const at = new Date(String(input?.effectiveFrom ?? ''));
    if (!Number.isFinite(at.getTime()))
      throw new BadRequestException('Kuchga kirish vaqti noto‘g‘ri');
    const comment = String(input?.comment ?? '').trim();
    if (comment.length < 3 || comment.length > 500)
      throw new BadRequestException('Izoh majburiy (3–500 belgi)');
    const actorId = String(input?.actorId ?? '');
    if (!/^[1-9]\d{0,18}$/.test(actorId))
      throw new BadRequestException('Kim bekor qilgani noma’lum');
    return this.policies.manager.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        GLOBAL_POLICY_LOCK,
      ]);
      // shart va yozish bitta so‘rovda: vaqti shu lahzada kelgan yozuv bekor bo‘lmaydi
      const rows = (await m.query(
        `WITH u AS (
           UPDATE "catalog"."price_policy_schedule"
              SET "cancelled_at" = now(), "cancelled_by" = $2, "cancel_comment" = $3, "updated_at" = now()
            WHERE "scope" = 'GLOBAL' AND "effective_from" = $1 AND "effective_from" > now()
              AND "applied_at" IS NULL AND "cancelled_at" IS NULL AND "is_deleted" = FALSE
           RETURNING "id"
         )
         SELECT "id" FROM u`,
        [at, actorId, comment],
      )) as Array<{ id: string }>;
      if (!rows.length)
        throw new NotFoundException(
          'Rejalashtirilgan sozlama topilmadi yoki allaqachon kuchga kirgan',
        );
      const row = await m
        .getRepository(PricePolicySchedule)
        .findOneByOrFail({ id: String(rows[0].id) });
      return scheduledView(row);
    });
  }

  /**
   * BE-25 (FE-14 §2): ta’sir hisobi — `params` global (effektiv) sozlama ustiga, joriy Elchi tarifi bilan; BE-09
   * kalkulyatori. Hech narsa saqlanmaydi.
   */
  async previewPolicy(input: {
    params?: PricePolicyValues | null;
    samples: PolicyPreviewSample[];
  }): Promise<{ items: PolicyPreviewItem[] }> {
    const samples = Array.isArray(input?.samples) ? input.samples : [];
    if (samples.length < 1 || samples.length > 20)
      throw new BadRequestException('Namunalar soni 1 dan 20 gacha');
    for (const sample of samples)
      if (!Number.isSafeInteger(sample?.basePrice) || sample.basePrice < 1)
        throw new BadRequestException(
          'Optovik narxi (basePrice) musbat butun son',
        );
    const ctx = await this.context();
    const params = {
      ...this.paramsFor({ id: '0', categoryId: null }, ctx),
    } as unknown as Record<string, unknown>;
    for (const key of PARAM_KEYS) {
      const value = input?.params?.[key];
      if (value !== undefined && value !== null) params[key] = value;
    }
    const merged = params as unknown as PricingParams;
    if (merged.taxRate + merged.paymentRate >= 0.5)
      throw new BadRequestException(
        'Soliq va to‘lov foizlari yig‘indisi 50% dan kam bo‘lishi kerak',
      );
    return {
      items: samples.map((sample) =>
        policyPreviewItem(merged, ctx.tariff, sample),
      ),
    };
  }

  async listTariffs() {
    return this.tariffs.find({
      where: { isDeleted: false },
      order: { effectiveFrom: 'DESC', id: 'DESC' },
    });
  }

  /**
   * NRX-7: yangi tarif qo‘shiladi (eskisi o‘zgarmaydi); buyurtmalar o‘z nusxasini saqlaydi (BE-18, NRX-10).
   * BE-25 (FE-14 §3) [taklif]: o‘tgan vaqt — 400 (o‘tgan buyurtmalar sverkasi va hisobi eski tarif bilan qoladi);
   * berilmasa yoki ko‘pi bilan 1 daqiqa oldin — hozirdan (avvalgidek).
   */
  async addTariff(dto: ElchiTariffValues, actorId: string) {
    const now = Date.now();
    const effectiveFrom = dto.effectiveFrom
      ? new Date(dto.effectiveFrom)
      : new Date(now);
    if (Number.isNaN(effectiveFrom.getTime()))
      throw new BadRequestException('effectiveFrom noto‘g‘ri');
    if (effectiveFrom.getTime() < now - PAST_TOLERANCE_MS)
      throw new BadRequestException(
        'Kuchga kirish vaqti o‘tmishda bo‘lmaydi — o‘tgan buyurtmalar eski tarif bilan qoladi',
      );
    return this.tariffs.save(
      this.tariffs.create({
        centerBase: dto.centerBase,
        baseWeightGrams: dto.baseWeightGrams,
        perExtraKg: dto.perExtraKg,
        addressExtra: dto.addressExtra,
        effectiveFrom: new Date(Math.max(effectiveFrom.getTime(), now)),
        createdBy: String(actorId),
      }),
    );
  }

  /**
   * BE-25 (FE-14 §3): hali kuchga kirmagan tarifni tuzatish — qiymatlar va kuchga kirish vaqti. Kuchga kirgan — 409
   * (yangi tarif kiritiladi, NRX-7); yangi vaqt o‘tgan — 400; topilmasa yoki bekor qilingan — 404.
   */
  async updateTariff(
    id: string,
    dto: ElchiTariffUpdateValues,
    actorId: string,
  ) {
    const at = new Date(String(dto?.effectiveFrom ?? ''));
    if (!Number.isFinite(at.getTime()))
      throw new BadRequestException('Kuchga kirish vaqti noto‘g‘ri');
    return this.tariffs.manager.transaction(async (m) => {
      const repo = m.getRepository(ElchiTariffEntity);
      const row = await this.lockedFutureTariff(
        m,
        id,
        'o‘zgartirilmaydi — yangi tarif kiriting',
      );
      if (at.getTime() <= Date.now())
        throw new BadRequestException('Kuchga kirish vaqti kelajakda bo‘lsin');
      const before = tariffSnapshot(row);
      await repo.update(
        { id: row.id },
        {
          centerBase: dto.centerBase,
          baseWeightGrams: dto.baseWeightGrams,
          perExtraKg: dto.perExtraKg,
          addressExtra: dto.addressExtra,
          effectiveFrom: at,
          updatedBy: String(actorId),
        },
      );
      const after = tariffSnapshot(await repo.findOneByOrFail({ id: row.id }));
      return {
        before,
        after,
        fields: TARIFF_FIELDS.filter((key) => before[key] !== after[key]),
      };
    });
  }

  /**
   * BE-25 (FE-14 §3): kelgusi tarifni bekor qilish — `is_deleted` (ro‘yxat va hisobda yo‘q), kim, qachon, izoh qoladi.
   * Kuchga kirgan — 409; topilmasa — 404. Javob — bekor qilingan tarif (auditga).
   */
  async cancelTariff(id: string, actorId: string, comment?: string | null) {
    return this.tariffs.manager.transaction(async (m) => {
      const row = await this.lockedFutureTariff(m, id, 'bekor qilinmaydi');
      await m.getRepository(ElchiTariffEntity).update(
        { id: row.id },
        {
          isDeleted: true,
          cancelledAt: new Date(),
          cancelledBy: String(actorId),
          cancelComment: comment?.trim() || null,
        },
      );
      return tariffSnapshot(row);
    });
  }

  /** Kelgusi tarif qatori qulf bilan: yo‘q — 404, kuchga kirgan — 409. */
  private async lockedFutureTariff(
    m: EntityManager,
    id: string,
    action: string,
  ): Promise<ElchiTariffEntity> {
    if (!/^[1-9]\d{0,18}$/.test(String(id ?? '')))
      throw new NotFoundException('Tarif topilmadi');
    const row = await m.getRepository(ElchiTariffEntity).findOne({
      where: { id: String(id), isDeleted: false },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) throw new NotFoundException('Tarif topilmadi');
    if (row.effectiveFrom.getTime() <= Date.now())
      throw new ConflictException(`Kuchga kirgan tarif ${action}`);
    return row;
  }

  /**
   * Offer maydonlari: tasdiqlangan narx, eng katta narx (NRX-4), ko‘rinadigan yetkazish (bir dona). Tasdiqlangan narx
   * joriy sozlama bilan qayta baholanadi: asosi (B, A, og‘irlik, rejim, K, tarif) o‘zgarib holati yomonlashgan yoki
   * qizil bo‘lsa — narx tasdiqlanmagan hisoblanadi, offer sotuvdan tushadi (yangi qaror kerak).
   */
  offerPricing(product: Product, ctx: PricingContext): OfferPricing {
    if (product.weightGrams == null || product.basePrice == null)
      return {
        approvedPrice: null,
        maxSalePrice: null,
        centerDeliveryFee: 0,
        addressDeliveryFee: 0,
      };
    const params = this.paramsFor(product, ctx);
    const delivery = deliveryView(params, ctx.tariff, product.weightGrams);
    const approved = this.isApprovalCurrent(product, params, ctx)
      ? product.approvedPrice
      : null;
    return {
      approvedPrice: approved,
      maxSalePrice:
        approved == null
          ? null
          : maxSalePriceFor(params, approved, delivery, product.marketTotal),
      centerDeliveryFee: delivery.visibleCenter,
      addressDeliveryFee: delivery.visibleAddress,
      deliveryModes:
        approved == null
          ? null
          : Object.fromEntries(
              DELIVERY_MODES.map((mode) => {
                const view = deliveryView(
                  paramsInMode(params, mode),
                  ctx.tariff,
                  product.weightGrams!,
                );
                return [
                  mode,
                  {
                    priceAdd: view.hiddenPriceAdd - delivery.hiddenPriceAdd,
                    centerDeliveryFee: view.visibleCenter,
                    addressDeliveryFee: view.visibleAddress,
                  },
                ];
              }),
            ),
    };
  }

  /**
   * BE-102 (NRX-11): sinov rejimida tovar narxi farqi — rejimlar orasidagi yashirilgan yetkazish (narxga qo‘shilgan
   * qismi, TZ 2.4) farqi. Tasdiqlangan narx ham, sahifa narxi ham shunga suriladi: sotuvchi ustamasi o‘zgarmaydi,
   * platforma xizmati yetkazish farqini qoplaydi [taklif].
   */
  modePriceAdd(
    product: Product,
    ctx: PricingContext,
    params: PricingParams,
    mode: DeliveryDisplayMode | null | undefined,
  ): number {
    const inMode = paramsInMode(params, mode);
    if (inMode === params || !product.weightGrams) return 0;
    return (
      deliveryView(inMode, ctx.tariff, product.weightGrams).hiddenPriceAdd -
      deliveryView(params, ctx.tariff, product.weightGrams).hiddenPriceAdd
    );
  }

  /**
   * Ko‘rinadigan yetkazish `quantity` dona uchun (BUY-4, FE-09): jami og‘irlik bo‘yicha Elchi tarifi, tovar narxida
   * yashirilgan qism (bir dona asosida) ayirilgan; bepul rejimda — 0; tarifdan oshmaydi.
   */
  async quote(
    productId: string,
    quantity: number,
    whereDeliver: string,
    deliveryMode?: DeliveryDisplayMode | null,
  ) {
    const product = await this.product(productId);
    const ctx = await this.context();
    const quote = this.quoteFor(
      product,
      ctx,
      quantity,
      whereDeliver,
      deliveryMode,
    );
    // BE-25 (FE-09): operator formasi — ikkala yetkazish turi va «40 000 + 3 × 4 000» izohi
    return {
      ...quote,
      deliveryOptions: {
        [DeliveryKind.CENTER]: this.quoteFor(
          product,
          ctx,
          quantity,
          DeliveryKind.CENTER,
          deliveryMode,
        ).deliveryFee,
        [DeliveryKind.ADDRESS]: this.quoteFor(
          product,
          ctx,
          quantity,
          DeliveryKind.ADDRESS,
          deliveryMode,
        ).deliveryFee,
      },
    };
  }

  /**
   * BE-18: buyurtma narx nusxasi (NRX-10) — tasdiqlangan narxdagi to‘rt qator taqsimoti (TZ 2.2) va `quantity` dona
   * uchun yetkazish (BUY-4). Tasdiq joriy bo‘lmasa (`offerPricing` qoidasi) — `approvedPrice` null, taqsimot tavsiya
   * narxda (buyurtma yaratilmaydi).
   */
  async orderPricing(
    product: Product,
    quantity: number,
    whereDeliver: string,
    deliveryMode?: DeliveryDisplayMode | null,
    /** BE-110: takroriy xarid ulushi, % — berilsa (> 0) javobda `repeat` (taklif yoki null). */
    repeatSharePercent = 0,
  ) {
    const ctx = await this.context();
    const defaults = this.paramsFor(product, ctx);
    // BE-102: sinovdagi lid — hisob shu rejimda, tasdiqlangan narx rejim farqiga surilgan; tasdiq joriymi —
    // mahsulotning o‘z (sukut) rejimida tekshiriladi (narx qarori shu rejimda qilingan)
    const params = paramsInMode(defaults, deliveryMode);
    const calculation = calculatePrice(
      params,
      ctx.tariff,
      this.inputs(product),
    );
    const approvedPrice = this.isApprovalCurrent(product, defaults, ctx)
      ? product.approvedPrice! +
        this.modePriceAdd(product, ctx, defaults, deliveryMode)
      : null;
    const { split } = evaluatePrice(
      params,
      calculation,
      approvedPrice ?? calculation.recommended,
    );
    const delivery = this.quoteFor(
      product,
      ctx,
      quantity,
      whereDeliver,
      deliveryMode,
    );
    // FE-26: tanlanmagan tur — kartadagi izoh uchun (o‘sha qoida)
    const other = this.quoteFor(
      product,
      ctx,
      quantity,
      whereDeliver === DeliveryKind.ADDRESS
        ? DeliveryKind.CENTER
        : DeliveryKind.ADDRESS,
      deliveryMode,
    );
    // BE-110 (SAYT-5): «takroriy» rejim — haq va reklamasiz + ulush; qizil yoki arzon emas — taklif yo‘q (null)
    const repeat =
      repeatSharePercent > 0
        ? {
            repeat: repeatQuote(
              repeatPurchasePrice(
                params,
                ctx.tariff,
                {
                  ...this.inputs(product),
                  affiliateFee: split.affiliate,
                  approvedPrice,
                },
                repeatSharePercent,
              ),
            ),
          }
        : {};
    return {
      ...repeat,
      basePrice: calculation.basePrice,
      recommendedPrice: calculation.recommended,
      approvedPrice,
      affiliateFee: split.affiliate,
      callCenterFee: split.callCenter,
      hiddenDelivery: split.hiddenDelivery,
      platformService: split.platformService,
      delivery: {
        mode: params.deliveryMode,
        shown: delivery.deliveryFee,
        elchiTariff: delivery.elchiTariff,
        shownOther: other.deliveryFee,
      },
    };
  }

  /**
   * BE-34: ko‘p tovarli posilka yetkazishi [taklif]. Elchi tarifi — jami og‘irlik bo‘yicha (ELC-6). Mijozga ko‘rinadigan
   * summa — bitta tovar qoidasi (`quoteFor`) butun posilkaga: bir dona birlik tarifi eng katta «bepul emas» tovardan;
   * hammasi «bepul» bo‘lsa — 0. Bitta tovarda natija `quoteFor` bilan bir xil.
   */
  async combinedDelivery(
    entries: Array<{
      product: Product;
      quantity: number;
      /** BE-102: sinovdagi lid tovari — shu rejimda. */
      deliveryMode?: DeliveryDisplayMode | null;
    }>,
    whereDeliver: string,
  ): Promise<{
    mode: DeliveryDisplayMode;
    shown: number;
    elchiTariff: number;
    shownOther: number;
  }> {
    const ctx = await this.context();
    // har qator bitta tovar qoidalari bilan tekshiriladi (miqdor, og‘irlik, bazaviy narx)
    for (const { product, quantity, deliveryMode } of entries)
      this.quoteFor(product, ctx, quantity, whereDeliver, deliveryMode);
    const kind =
      whereDeliver === DeliveryKind.ADDRESS
        ? DeliveryKind.ADDRESS
        : DeliveryKind.CENTER;
    const chosen = this.combinedFor(entries, ctx, kind);
    // FE-26: tanlanmagan tur — kartadagi izoh uchun (o‘sha qoida)
    const other = this.combinedFor(
      entries,
      ctx,
      kind === DeliveryKind.ADDRESS
        ? DeliveryKind.CENTER
        : DeliveryKind.ADDRESS,
    );
    return { ...chosen, shownOther: other.shown };
  }

  private combinedFor(
    entries: Array<{
      product: Product;
      quantity: number;
      deliveryMode?: DeliveryDisplayMode | null;
    }>,
    ctx: PricingContext,
    kind: DeliveryKind,
  ): { mode: DeliveryDisplayMode; shown: number; elchiTariff: number } {
    const weight = entries.reduce(
      (sum, { product, quantity }) => sum + product.weightGrams! * quantity,
      0,
    );
    const tariff = elchiTariffFor(ctx.tariff, weight, kind);
    const paid = entries
      .map(({ product, deliveryMode }) => {
        const params = paramsInMode(this.paramsFor(product, ctx), deliveryMode);
        const unit = deliveryView(params, ctx.tariff, product.weightGrams!);
        return {
          mode: params.deliveryMode,
          visible:
            kind === DeliveryKind.ADDRESS
              ? unit.visibleAddress
              : unit.visibleCenter,
          unitTariff:
            kind === DeliveryKind.ADDRESS
              ? unit.tariffAddress
              : unit.tariffCenter,
        };
      })
      .filter((line) => line.mode !== DeliveryDisplayMode.FREE)
      .sort((a, b) => b.unitTariff - a.unitTariff);
    if (!paid.length)
      return { mode: DeliveryDisplayMode.FREE, shown: 0, elchiTariff: tariff };
    const ref = paid[0];
    return {
      mode: ref.mode,
      shown: Math.min(tariff, ref.visible + (tariff - ref.unitTariff)),
      elchiTariff: tariff,
    };
  }

  private quoteFor(
    product: Product,
    ctx: PricingContext,
    quantity: number,
    whereDeliver: string,
    deliveryMode?: DeliveryDisplayMode | null,
  ) {
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000)
      throw new BadRequestException('Miqdor 1 dan 1000 gacha butun son');
    if (product.weightGrams == null || product.basePrice == null)
      throw new BadRequestException(
        'Narx hisoblash uchun bazaviy narx va og‘irlik kerak (BE-07)',
      );
    const params = paramsInMode(this.paramsFor(product, ctx), deliveryMode);
    const unit = deliveryView(params, ctx.tariff, product.weightGrams!);
    const kind =
      whereDeliver === DeliveryKind.ADDRESS
        ? DeliveryKind.ADDRESS
        : DeliveryKind.CENTER;
    const tariff = elchiTariffFor(
      ctx.tariff,
      product.weightGrams! * quantity,
      kind,
    );
    const visibleUnit =
      kind === DeliveryKind.ADDRESS ? unit.visibleAddress : unit.visibleCenter;
    const unitTariff =
      kind === DeliveryKind.ADDRESS ? unit.tariffAddress : unit.tariffCenter;
    // Bir donadagi ko‘rinadigan summa + og‘irlik oshgani uchun tarif farqi; «bepul» e’lon qilinganda keyin ham 0 (TZ 2.4)
    const deliveryFee =
      params.deliveryMode === DeliveryDisplayMode.FREE
        ? 0
        : Math.min(tariff, visibleUnit + (tariff - unitTariff));
    const weightGrams = product.weightGrams! * quantity;
    const extraKg = extraKgFor(ctx.tariff, weightGrams);
    const unitExtraKg = extraKgFor(ctx.tariff, product.weightGrams!);
    return {
      deliveryFee,
      elchiTariff: tariff,
      deliveryMode: params.deliveryMode,
      weightGrams,
      // BE-25: deliveryFee = base + extraKg × perExtraKg. Alohida — Elchi bazasidan va hamma ortiqcha kg; qisman — bir
      // dona ko‘rinadigan summasidan va jami og‘irlik qo‘shgan kg; bepulda yo‘q
      deliveryFormula:
        params.deliveryMode === DeliveryDisplayMode.FREE
          ? null
          : {
              ...(params.deliveryMode === DeliveryDisplayMode.SEPARATE
                ? {
                    base: visibleUnit - unitExtraKg * ctx.tariff.perExtraKg,
                    extraKg,
                  }
                : { base: visibleUnit, extraKg: extraKg - unitExtraKg }),
              perExtraKg: ctx.tariff.perExtraKg,
              baseWeightGrams: ctx.tariff.baseWeightGrams,
            },
    };
  }

  /** Narx hisobi ko‘rinishi; BE-100 — bazaviy narxi almashtirilgan nusxa bilan ham (oldindan ko‘rish). */
  view(
    product: Product,
    ctx: PricingContext,
    query: { price?: number; affiliateFee?: number },
  ) {
    const params = this.paramsFor(product, ctx);
    const affiliateFee =
      query.affiliateFee ??
      product.affiliateFee ??
      recommendedAffiliateFee(params);
    const calculation = calculatePrice(params, ctx.tariff, {
      ...this.inputs(product),
      affiliateFee,
    });
    const price =
      query.price ?? product.approvedPrice ?? calculation.recommended;
    const evaluation = evaluatePrice(params, calculation, price);
    return {
      productId: String(product.id),
      /** Tasdiq joriymi: asosi o‘zgarib holati yomonlashgan bo‘lsa — false (offer sotuvdan tushgan, yangi qaror kerak). */
      approvalCurrent: this.isApprovalCurrent(product, params, ctx),
      params: {
        ...params,
        /** BE-25 (FE-13): rejim qaysi darajadan. */
        deliveryModeSource: this.deliveryModeSource(product, ctx),
      },
      tariff: ctx.tariff,
      recommendedAffiliateFee: recommendedAffiliateFee(params),
      calculation,
      evaluation,
      /** BE-25 (FE-13): uch rejim solishtiruvi, shu sotuvchi haqi bilan. */
      modes: pricingModes(params, ctx.tariff, {
        ...this.inputs(product),
        affiliateFee,
      }),
      approvedPrice: product.approvedPrice,
      priceStatus: product.priceStatus,
      marketTotal: product.marketTotal,
      /** BE-25 (FE-13): oxirgi bozor narxi tekshiruvi shu hisob bilan; kiritilmagan — null. */
      market:
        product.marketTotal == null
          ? null
          : {
              ...marketCheck(params, calculation, product.marketTotal),
              source: product.marketSource ?? null,
              checkedAt: product.marketCheckedAt ?? null,
            },
      maxSalePrice:
        product.approvedPrice == null
          ? null
          : maxSalePriceFor(
              params,
              product.approvedPrice,
              calculation.delivery,
              product.marketTotal,
            ),
    };
  }

  /**
   * BE-25 (FE-13): narx navbatiga tushgan vaqt [taklif]. Hali tasdiqlanmagan — mahsulot oxirgi o‘zgargan vaqt; tasdig‘i
   * eskirgan — asosi oxirgi o‘zgargan vaqt: mahsulot, narx sozlamasi darajalari yoki Elchi tarifi.
   */
  queuedAt(product: Product, ctx: PricingContext): Date {
    const times = [new Date(product.updatedAt)];
    if (product.approvedPrice != null)
      times.push(
        new Date(ctx.tariffSince),
        ...this.layersFor(product, ctx).flatMap((layer) =>
          layer ? [new Date(layer.updatedAt)] : [],
        ),
      );
    return new Date(Math.max(...times.map((at) => at.getTime())));
  }

  /** BE-25 (FE-13): narx navbati uchun tavsiya va rejim; hisoblab bo‘lmasa — null (mahsulot baribir navbatda). */
  /**
   * BE-25 (FE-12): ro‘yxatdagi mijoz narxi — amaldagi tasdiqlangan narx, bo‘lmasa (yoki tasdiq eskirgan bo‘lsa) tavsiya;
   * ko‘rinadigan yetkazish (markazgacha, 1 dona).
   * Bazaviy narx, og‘irlik yoki siyosat yo‘q — null (ro‘yxat yiqilmaydi).
   */
  listPrice(
    product: Product,
    ctx: PricingContext,
  ): {
    customer: number;
    recommended: boolean;
    delivery: number;
    deliveryMode: DeliveryDisplayMode;
  } | null {
    if (product.basePrice == null || !product.weightGrams) return null;
    try {
      const params = this.paramsFor(product, ctx);
      const calculation = calculatePrice(params, ctx.tariff, {
        ...this.inputs(product),
        affiliateFee: product.affiliateFee ?? recommendedAffiliateFee(params),
      });
      // tasdiq amalda bo‘lmasa (asosi o‘zgargan) — offer va narx navbati kabi tavsiya
      const current =
        product.approvedPrice != null &&
        this.isApprovalCurrent(product, params, ctx);
      return {
        customer: current ? product.approvedPrice! : calculation.recommended,
        recommended: !current,
        delivery: calculation.delivery.visibleCenter,
        deliveryMode: params.deliveryMode,
      };
    } catch (error) {
      this.logger.warn(
        `Ro‘yxat narxi: ${product.id} hisoblanmadi — ${(error as Error).message}`,
      );
      return null;
    }
  }

  queuePrice(
    product: Product,
    ctx: PricingContext,
  ): { recommended: number; deliveryMode: DeliveryDisplayMode } | null {
    try {
      const params = this.paramsFor(product, ctx);
      const { recommended } = calculatePrice(params, ctx.tariff, {
        ...this.inputs(product),
        affiliateFee: product.affiliateFee ?? recommendedAffiliateFee(params),
      });
      return { recommended, deliveryMode: params.deliveryMode };
    } catch (error) {
      this.logger.warn(
        `Narx navbati: ${product.id} hisoblanmadi — ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** BE-27: tasdiqlangan narx hozir ham amaldami (moderatsiya hisoblagichi uchun). */
  approvalCurrent(product: Product, ctx: PricingContext): boolean {
    return this.isApprovalCurrent(product, this.paramsFor(product, ctx), ctx);
  }

  /**
   * Tasdiq joriymi: joriy sozlamada qizil bo‘lsa yoki yangi zarar paydo bo‘lsa (yashil/sariq qaror endi to‘q sariq) —
   * yo‘q. Yashil → sariq (hech kim zarar ko‘rmaydi, masalan M oshganda) tasdiqni bekor qilmaydi.
   */
  private isApprovalCurrent(
    product: Product,
    params: PricingParams,
    ctx: PricingContext,
  ): boolean {
    if (product.approvedPrice == null || !product.priceStatus) return false;
    if (product.basePrice == null || !product.weightGrams) return false;
    const now = evaluatePrice(
      params,
      calculatePrice(params, ctx.tariff, {
        basePrice: product.basePrice,
        affiliateFee: product.affiliateFee ?? 0,
        weightGrams: product.weightGrams,
      }),
      product.approvedPrice,
    ).status;
    if (now === PriceStatus.RED) return false;
    const lossNow = now === PriceStatus.ORANGE;
    const lossApproved = product.priceStatus === PriceStatus.ORANGE;
    return !lossNow || lossApproved;
  }

  private inputs(product: Product) {
    if (product.basePrice == null || !product.weightGrams)
      throw new BadRequestException(
        'Narx hisoblash uchun bazaviy narx va og‘irlik kerak (BE-07)',
      );
    return {
      basePrice: product.basePrice,
      affiliateFee: product.affiliateFee ?? 0,
      weightGrams: product.weightGrams,
    };
  }

  private async product(productId: string): Promise<Product> {
    if (!/^\d+$/.test(String(productId ?? '')))
      throw new NotFoundException('Mahsulot topilmadi');
    const product = await this.products.findOne({
      where: { id: String(productId), isDeleted: false },
    });
    if (!product) throw new NotFoundException('Mahsulot topilmadi');
    return product;
  }

  private async currentTariff(
    now: Date,
  ): Promise<ElchiTariff & { effectiveFrom: Date }> {
    const row = await this.tariffs.findOne({
      where: { effectiveFrom: LessThanOrEqual(now), isDeleted: false },
      order: { effectiveFrom: 'DESC', id: 'DESC' },
    });
    if (!row) throw new ConflictException('Elchi tarifi kiritilmagan');
    return {
      centerBase: row.centerBase,
      baseWeightGrams: row.baseWeightGrams,
      perExtraKg: row.perExtraKg,
      addressExtra: row.addressExtra,
      effectiveFrom: row.effectiveFrom,
    };
  }

  /** NRX-8 / TC5: ko‘rinadigan summa Elchi tarifidan oshmaydi (mahsulot darajasida — uning og‘irligi bo‘yicha). */
  private async assertVisibleWithinTariff(
    row: PricePolicy,
    scope: PricePolicyScope,
    scopeId: string | null,
    dto: PricePolicyValues,
  ) {
    if (row.visibleCenter == null && row.visibleAddress == null) return;
    const ctx = await this.context();
    const tariff = ctx.tariff;
    let weight = tariff.baseWeightGrams;
    let product: Pick<Product, 'id' | 'categoryId'> = {
      id: '0',
      categoryId: scope === PricePolicyScope.CATEGORY ? scopeId : null,
    };
    if (scope === PricePolicyScope.PRODUCT) {
      const found = await this.product(scopeId!);
      weight = found.weightGrams ?? weight;
      product = found;
    }
    const center = elchiTariffFor(tariff, weight, DeliveryKind.CENTER);
    const address = elchiTariffFor(tariff, weight, DeliveryKind.ADDRESS);
    if (row.visibleCenter != null && row.visibleCenter > center)
      throw new BadRequestException(
        `Ko‘rinadigan yetkazish (markazgacha) Elchi tarifidan (${center}) oshmaydi`,
      );
    if (row.visibleAddress != null && row.visibleAddress > address)
      throw new BadRequestException(
        `Ko‘rinadigan yetkazish (eshikkacha) Elchi tarifidan (${address}) oshmaydi`,
      );
    // Tovar narxidagi yashirilgan qism bitta (markazgacha bo‘yicha): qisman rejimda eshikkacha = eshik tarifi − shu qism
    // (sukut 50 000), aks holda eshik buyurtmasida platforma zarar ko‘radi yoki mijoz tarifdan ortiq to‘laydi
    if (dto.visibleAddress != null) {
      const others = ctx.policies.filter(
        (p) =>
          !(
            p.scope === row.scope &&
            (p.scopeId ?? null) === (row.scopeId ?? null)
          ),
      );
      const params = this.paramsFor(product, {
        ...ctx,
        policies: [...others, row],
      });
      const view = deliveryView(params, tariff, weight);
      if (
        params.deliveryMode === DeliveryDisplayMode.PARTIAL &&
        dto.visibleAddress !== view.visibleAddress
      )
        throw new BadRequestException(
          `Eshikkacha ko‘rinadigan summa markazgacha + eshik qo‘shimchasi bo‘lishi kerak: ${view.visibleAddress}`,
        );
    }
  }

  /** Global daraja qatori (migratsiya TZ sukutini yozadi; yo‘q bo‘lsa — 409). */
  private async globalRow(m: EntityManager): Promise<PricePolicy> {
    const row = await m.getRepository(PricePolicy).findOne({
      where: { scope: PricePolicyScope.GLOBAL, isDeleted: false },
    });
    if (!row)
      throw new ConflictException(
        'Narx kalkulyatorining global sozlamasi yo‘q',
      );
    return row;
  }

  /** Hali qo‘llanmagan va bekor qilinmagan rejalashtirilgan global sozlamalar, vaqt tartibida; `until` — shu paytgacha. */
  private pendingSchedules(
    m: EntityManager,
    until?: Date,
  ): Promise<PricePolicySchedule[]> {
    return m.getRepository(PricePolicySchedule).find({
      where: {
        scope: PricePolicyScope.GLOBAL,
        appliedAt: IsNull(),
        cancelledAt: IsNull(),
        isDeleted: false,
        ...(until ? { effectiveFrom: LessThanOrEqual(until) } : {}),
      },
      order: { effectiveFrom: 'ASC', id: 'ASC' },
    });
  }

  /** BE-25 (FE-14 §1): global ko‘rinish — effektiv qiymat va kelgusi rejalashtirilganlar (eng yaqini birinchi). */
  private async globalView(m: EntityManager, now = new Date()) {
    const row = await this.globalRow(m);
    const pending = await this.pendingSchedules(m);
    const due = pending.filter((item) => item.effectiveFrom <= now);
    return {
      ...this.policyView(overlay(row, due), PricePolicyScope.GLOBAL, null),
      scheduled: pending
        .filter((item) => item.effectiveFrom > now)
        .map(scheduledView),
    };
  }

  /** Vaqti kelgan rejalashtirilganlar global qatorga yoziladi (`applied_at`) — darhol o‘zgarishdan oldin, qulf ichida. */
  private async applyDue(m: EntityManager, now: Date): Promise<void> {
    const due = await this.pendingSchedules(m, now);
    if (!due.length) return;
    await m
      .getRepository(PricePolicy)
      .save(overlay(await this.globalRow(m), due));
    await m
      .getRepository(PricePolicySchedule)
      .update({ id: In(due.map((row) => row.id)) }, { appliedAt: now });
  }

  /** Darhol o‘zgarishdan keyin kelgusi rejalashtirilganlar ham yangi qiymat ustida to‘g‘ri bo‘lsin (NRX-8, 50%). */
  private async assertLaterSchedules(m: EntityManager, now: Date) {
    const pending = (await this.pendingSchedules(m)).filter(
      (row) => row.effectiveFrom > now,
    );
    if (!pending.length) return;
    const base = await this.globalRow(m);
    for (const later of pending)
      await this.assertGlobalValid(
        paramsOf(
          overlay(
            base,
            pending.filter((row) => row.effectiveFrom <= later.effectiveFrom),
          ),
        ),
        later.effectiveFrom,
        undefined,
        `Rejalashtirilgan sozlama (${later.effectiveFrom.toISOString()}) bilan: `,
      );
  }

  /**
   * Global sozlama `at` paytda: soliq + to‘lov < 50%, NRX-8 — ko‘rinadigan yetkazish shu paytdagi Elchi tarifidan
   * oshmaydi; qisman rejimda yuborilgan eshikkacha summa markazgacha + eshik qo‘shimchasiga teng (BE-09 qoidalari).
   */
  private async assertGlobalValid(
    params: PricingParams,
    at: Date,
    sentVisibleAddress?: number | null,
    prefix = '',
  ) {
    if (params.taxRate + params.paymentRate >= 0.5)
      throw new BadRequestException(
        `${prefix}Soliq va to‘lov foizlari yig‘indisi 50% dan kam bo‘lishi kerak`,
      );
    const { effectiveFrom: _since, ...tariff } = await this.currentTariff(at);
    const weight = tariff.baseWeightGrams;
    const center = elchiTariffFor(tariff, weight, DeliveryKind.CENTER);
    const address = elchiTariffFor(tariff, weight, DeliveryKind.ADDRESS);
    if (params.visibleCenter > center)
      throw new BadRequestException(
        `${prefix}Ko‘rinadigan yetkazish (markazgacha) Elchi tarifidan (${center}) oshmaydi`,
      );
    if (params.visibleAddress > address)
      throw new BadRequestException(
        `${prefix}Ko‘rinadigan yetkazish (eshikkacha) Elchi tarifidan (${address}) oshmaydi`,
      );
    if (
      sentVisibleAddress != null &&
      params.deliveryMode === DeliveryDisplayMode.PARTIAL
    ) {
      const view = deliveryView(params, tariff, weight);
      if (sentVisibleAddress !== view.visibleAddress)
        throw new BadRequestException(
          `${prefix}Eshikkacha ko‘rinadigan summa markazgacha + eshik qo‘shimchasi bo‘lishi kerak: ${view.visibleAddress}`,
        );
    }
  }

  private policyView(
    row: PricePolicy | null,
    scope: PricePolicyScope,
    scopeId: string | null,
  ) {
    const values = Object.fromEntries(
      PARAM_KEYS.map((key) => [key, row?.[key] ?? null]),
    );
    return {
      scope,
      scopeId,
      ...values,
      updatedBy: row?.updatedBy ?? null,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  decisionView(row: PriceDecision) {
    return {
      id: String(row.id),
      productId: String(row.productId),
      price: row.price,
      basePrice: row.basePrice,
      affiliateFee: row.affiliateFee,
      recommended: row.recommended,
      status: row.status,
      reason: row.reason,
      decidedBy: String(row.decidedBy),
      createdAt: row.createdAt,
    };
  }
}

/** BE-25 (FE-14 §1): global sozlamaga yozuvlar ketma-ket (rejalashtirish, bekor qilish, darhol o‘zgarish). */
const GLOBAL_POLICY_LOCK = 'catalog.price_policy:GLOBAL';
/** Soat farqi va so‘rov yo‘li uchun: «hozir» deb yuborilgan vaqt bir necha soniya orqada bo‘lishi mumkin (BE-27). */
const PAST_TOLERANCE_MS = 60_000;
const TARIFF_FIELDS = [
  'centerBase',
  'baseWeightGrams',
  'perExtraKg',
  'addressExtra',
  'effectiveFrom',
] as const;

/** Vaqti kelgan rejalashtirilganlar global qator nusxasi ustida (asl qator o‘zgarmaydi). */
function overlay(
  row: PricePolicy,
  due: Array<
    Pick<PricePolicySchedule, 'values' | 'effectiveFrom' | 'changedBy'>
  >,
): PricePolicy {
  if (!due.length) return row;
  const copy = Object.assign(new PricePolicy(), row);
  const target = copy as unknown as Record<string, unknown>;
  for (const item of due) {
    for (const key of PARAM_KEYS) {
      const value = item.values?.[key];
      if (value !== undefined && value !== null) target[key] = value;
    }
    // «oxirgi o‘zgargan» — kuchga kirgan payt (narx navbati tasdiq eskirganini shundan biladi)
    if (!copy.updatedAt || item.effectiveFrom > copy.updatedAt) {
      copy.updatedAt = item.effectiveFrom;
      copy.updatedBy = item.changedBy ?? copy.updatedBy;
    }
  }
  return copy;
}

const paramsOf = (row: PricePolicy): PricingParams =>
  Object.fromEntries(
    PARAM_KEYS.map((key) => [key, row[key]]),
  ) as unknown as PricingParams;

const byEffective = (
  a: Pick<PricePolicySchedule, 'effectiveFrom'>,
  b: Pick<PricePolicySchedule, 'effectiveFrom'>,
) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime();

/** `GET /admin/pricing/policy` → `scheduled[]` qatori (ism — gateway da). */
function scheduledView(row: PricePolicySchedule) {
  return {
    values: Object.fromEntries(
      PARAM_KEYS.filter((key) => row.values?.[key] !== undefined).map((key) => [
        key,
        row.values[key],
      ]),
    ),
    effectiveFrom: new Date(row.effectiveFrom).toISOString(),
    changedBy: row.changedBy == null ? null : String(row.changedBy),
    comment: row.comment ?? null,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
  };
}

/**
 * Rejalashtirish vaqti: berilmagan, hozir yoki ko‘pi bilan 1 daqiqa oldin — null (darhol); o‘tgan — 400. Faqat sana
 * (`2027-01-01`) — Toshkent kuni boshi (BE-27 `effectiveTime` kabi).
 */
function scheduleTime(value: string | null | undefined): Date | null {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  const at = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00+05:00` : text,
  );
  if (!Number.isFinite(at.getTime()))
    throw new BadRequestException('Kuchga kirish vaqti noto‘g‘ri');
  const now = Date.now();
  if (at.getTime() < now - PAST_TOLERANCE_MS)
    throw new BadRequestException(
      'Kuchga kirish vaqti o‘tmishda bo‘lmaydi — o‘tgan hisoblar o‘zgarmaydi',
    );
  return at.getTime() > now ? at : null;
}

/** Audit va javob uchun tarif ko‘rinishi. */
function tariffSnapshot(row: ElchiTariffEntity) {
  return {
    id: String(row.id),
    centerBase: row.centerBase,
    baseWeightGrams: row.baseWeightGrams,
    perExtraKg: row.perExtraKg,
    addressExtra: row.addressExtra,
    effectiveFrom: new Date(row.effectiveFrom).toISOString(),
  };
}

/** BE-110: kalkulyator taklifi → `catalog.order.snapshot` javobidagi shakl (holat ichki, javobga chiqmaydi). */
function repeatQuote(
  quote: RepeatPriceQuote | null,
): CatalogRepeatQuote | null {
  if (!quote) return null;
  return {
    price: quote.price,
    normalPrice: quote.normalPrice,
    share: quote.share,
    sharePercent: quote.sharePercent,
    platformService: quote.platformService,
  };
}
