import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import {
  DataSource,
  QueryFailedError,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import {
  CreateProductDto,
  ReviewWholesalerInput,
  Role,
  SELF_CONTRACT_PREFIX,
  SelfRegisterWholesalerInput,
  ShopStatus,
  AttentionVariant,
  ProductStatus,
  CatalogAttentionVariantsResult,
  tashkentDate,
  WholesalerDocumentKind,
  WholesalerDocumentRecord,
  WholesalerPricingQueryDto,
  WholesalerProductCounts,
  WholesalerProductsQueryDto,
  WholesalerProductTab,
  WholesalerProfileDto,
} from '@app/common';
import { Product } from '../entities/product.entity';
import { Shop, WHOLESALER_PRIVATE_COLUMNS } from '../entities/shop.entity';
import { PricingContext, PricingService } from '../pricing.service';
import { ProductService } from '../product.service';
import { hasContract, slugify, toWholesalerDto } from '../wholesaler.service';
import {
  loadShopChanges,
  NO_WHOLESALER_CHANGES,
} from './wholesaler-change-request.views';

/** Kabinetda mahsulot taklif qilib bo‘lmaydigan optovik holatlari (OPT-2). */
const BLOCKED: ReadonlySet<ShopStatus> = new Set([
  ShopStatus.REJECTED,
  ShopStatus.SUSPENDED,
]);

export type WholesalerProductView = Omit<
  Product,
  | 'marketTotal'
  | 'marketSource'
  | 'marketCheckedAt'
  | 'statusChangedById'
  | 'createdById'
>;

/**
 * Bozor narxi (raqobatchi summasi, manbasi, vaqti) optovikka berilmaydi — narx hisobidagi kabi. BE-25: holatni kim
 * o‘zgartirgani va kim kiritgani (xodim ID si) ham — faqat rol (`createdByRole`) va vaqtlar.
 */
function withoutMarket(product: Product): WholesalerProductView {
  const {
    marketTotal: _total,
    marketSource: _source,
    marketCheckedAt: _at,
    statusChangedById: _changedBy,
    createdById: _createdBy,
    ...view
  } = product;
  return view as WholesalerProductView;
}

/** BE-25 (FE-23 §4, §7): kabinet mahsuloti — mijoz narxi va sotuvchi qo‘ya oladigan eng yuqori narx bilan. */
export type WholesalerCabinetProduct = WholesalerProductView & {
  listPrice: ReturnType<PricingService['listPrice']>;
  maxSalePrice: number | null;
};

/**
 * BE-25 (FE-23 §4): mahsulot qaysi yorliqda — kabinet tablari bilan bir qoida. Arxiv — har doim «Arxiv»; to‘xtatilgan
 * (`is_blocked`) holatdan ustun; qoldig‘i tugagan — «Sotuvda». Filtr va sonlar shu bitta ifodadan.
 */
const PRODUCT_TAB_SQL = `CASE
  WHEN product.status = '${ProductStatus.ARCHIVED}' THEN '${WholesalerProductTab.ARCHIVED}'
  WHEN product.is_blocked THEN '${WholesalerProductTab.BLOCKED}'
  WHEN product.status IN ('${ProductStatus.ACTIVE}', '${ProductStatus.OUT_OF_STOCK}') THEN '${WholesalerProductTab.ACTIVE}'
  ELSE product.status END`;

const PRODUCT_TABS = Object.values(WholesalerProductTab);
const CATEGORY_ID = /^[1-9]\d{0,18}$/;

/**
 * BE-30 (TZ 6.9 OPT-1–4, NRX-2): optovik kabineti — catalog tomoni. Optovik JWT foydalanuvchisi bo‘yicha
 * (`catalog.shop.owner_user_id`) aniqlanadi; boshqa optovikning mahsuloti va hujjati — 403.
 */
@Injectable()
export class WholesalerCabinetService {
  private readonly logger = new Logger(WholesalerCabinetService.name);

  constructor(
    @InjectRepository(Shop) private readonly shops: Repository<Shop>,
    @InjectRepository(Product) private readonly products: Repository<Product>,
    private readonly dataSource: DataSource,
    private readonly productService: ProductService,
    private readonly pricing: PricingService,
  ) {}

  // ------------------------------------------------------------------ ro‘yxat (OPT-1)

  /** Ro‘yxatdan oldin: STIR bandmi (foydalanuvchi yaratilmasidan oldin 409). */
  async tinFree(tin: string): Promise<{ free: boolean }> {
    const rows = (await this.dataSource.query(
      `SELECT 1 FROM catalog.shop WHERE tin = $1 AND is_deleted = FALSE AND status <> 'REJECTED' LIMIT 1`,
      [String(tin ?? '')],
    )) as unknown[];
    return { free: rows.length === 0 };
  }

  /**
   * O‘zi ro‘yxatdan o‘tgan optovik: holat PENDING (admin tasdig‘igacha), elektron shartnoma — raqam `OPT-E-<id>`,
   * sana — Toshkent bo‘yicha bugun [taklif, egaga savol 3]. Bir foydalanuvchiga bitta yozuv: takror — o‘sha.
   */
  async selfRegister(
    input: SelfRegisterWholesalerInput,
  ): Promise<WholesalerProfileDto> {
    const ownerUserId = String(input?.ownerUserId ?? '');
    if (!/^\d+$/.test(ownerUserId))
      throw new BadRequestException('ownerUserId noto‘g‘ri');
    const existing = await this.ownShop(ownerUserId, false);
    // rad etilgan ariza — yangi rekvizitlar bilan qayta yuboriladi (yana PENDING); boshqa holatda — o‘sha yozuv
    if (existing && existing.status !== ShopStatus.REJECTED)
      return this.profileView(existing);
    if (existing) {
      Object.assign(existing, {
        name: input.name.trim(),
        directorName: input.directorName?.trim() || null,
        description: input.description ?? null,
        status: ShopStatus.PENDING,
        // qayta yuborish — holat optovikning o‘zi tomonidan o‘zgardi (REJECTED → PENDING)
        statusChangedAt: new Date(),
        statusChangedBy: ownerUserId,
        suspendReason: null,
        documentRequestNote: null,
        documentRequestAt: null,
        documentRequestBy: null,
        phone: input.phone,
        address: input.address ?? null,
        legalType: input.legalType,
        tin: input.tin,
        bankName: input.bankName,
        bankAccount: input.bankAccount,
        bankMfo: input.bankMfo,
        contractVersion: input.contractVersion,
        // shartnoma sanasi — qayta qabul kuni (PDF dagi sana qabul vaqti bilan mos)
        contractDate: tashkentDate(new Date()),
        contractAcceptedAt: new Date(),
        moderationNote: null,
      });
      return this.profileView(await this.save(existing));
    }
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Shop);
      const shop = repo.create({
        ownerUserId,
        name: input.name.trim(),
        directorName: input.directorName?.trim() || null,
        slug: `optovik-${randomUUID()}`,
        description: input.description ?? null,
        status: ShopStatus.PENDING,
        statusChangedAt: new Date(),
        phone: input.phone,
        address: input.address ?? null,
        legalType: input.legalType,
        tin: input.tin,
        bankName: input.bankName,
        bankAccount: input.bankAccount,
        bankMfo: input.bankMfo,
        contractNumber: null,
        contractDate: tashkentDate(new Date()),
        contractVersion: input.contractVersion,
        contractAcceptedAt: new Date(),
        moderationNote: null,
      });
      const saved = await this.save(shop, repo);
      saved.slug = `${slugify(saved.name)}-${saved.id}`;
      saved.contractNumber = `${SELF_CONTRACT_PREFIX}${saved.id}`;
      // yangi optovikda o‘zgarish so‘rovi bo‘lmaydi
      return toWholesalerDto(
        await this.save(saved, repo),
        'cabinet',
        NO_WHOLESALER_CHANGES,
      );
    });
  }

  /**
   * BE-25 (FE-23 §3): admin kiritgan (qog‘oz shartnomali) optovik kabinetda joriy elektron shartnomani imzolaydi yoki
   * yangi versiya e’lon qilingach qayta imzolaydi (versiyani identity tekshiradi). Qog‘oz shartnomasi (raqam va sana)
   * bo‘lmasa — imzo shartnoma bo‘ladi: `OPT-E-<id>` va bugungi sana (o‘zi ro‘yxatdan o‘tgandagi kabi), aks holda raqam
   * va sana o‘zgarmaydi. Rad etilgan yoki to‘xtatilgan — 403.
   */
  async acceptContract(input: {
    ownerUserId: string;
    contractVersion: string;
  }): Promise<WholesalerProfileDto> {
    const ownerUserId = String(input?.ownerUserId ?? '');
    const shop = await this.requireOwnShop(ownerUserId);
    if (BLOCKED.has(shop.status))
      throw new ForbiddenException(
        `Optovik holati ${shop.status} — shartnoma imzolanmaydi`,
      );
    const version = String(input?.contractVersion ?? '').trim();
    if (!version || version.length > 20)
      throw new BadRequestException('contractVersion noto‘g‘ri');
    // SET ifodalari eski qatorni ko‘radi: raqam yoki sana yo‘q bo‘lsa ikkalasi ham elektron shartnomaniki bo‘ladi
    await this.dataSource.query(
      `UPDATE catalog.shop
          SET contract_version = $2,
              contract_accepted_at = now(),
              contract_number = CASE WHEN contract_number IS NULL OR contract_date IS NULL
                                     THEN $3 ELSE contract_number END,
              contract_date = CASE WHEN contract_number IS NULL OR contract_date IS NULL
                                   THEN $4::date ELSE contract_date END,
              updated_at = now()
        WHERE id = $1`,
      [
        shop.id,
        version,
        `${SELF_CONTRACT_PREFIX}${shop.id}`,
        tashkentDate(new Date()),
      ],
    );
    return this.profileView(await this.requireOwnShop(ownerUserId));
  }

  /**
   * Admin: o‘zi ro‘yxatdan o‘tgan optovik — tasdiq (ACTIVE), rad (REJECTED, izoh majburiy) yoki qo‘shimcha hujjat
   * so‘rash (BE-25, FE-23 §2: holat PENDING qoladi, takror — matn va vaqt yangilanadi). Faqat elektron shartnomali
   * PENDING ariza (eski marketplace do‘konlari bu yo‘l bilan faollashmaydi); qator qulfi bilan — ikki admin bir vaqtda
   * qaror qilsa, ikkinchisi 409. Tasdiq va radda holat tarixi yoziladi, hujjat so‘rovi yopiladi.
   */
  async review(input: ReviewWholesalerInput): Promise<WholesalerProfileDto> {
    const note = input?.note?.trim() || null;
    const decision = input?.decision;
    if (!['APPROVE', 'REJECT', 'REQUEST_DOCUMENTS'].includes(decision))
      throw new BadRequestException({
        message: 'decision noto‘g‘ri',
        details: [{ field: 'decision', error: 'decision noto‘g‘ri' }],
      });
    if (decision !== 'APPROVE' && !note) {
      const error =
        decision === 'REJECT'
          ? 'Rad etish sababi majburiy'
          : 'Qaysi hujjat kerakligini yozing';
      throw new BadRequestException({
        message: error,
        details: [{ field: 'note', error }],
      });
    }
    if (note && note.length > 1000)
      throw new BadRequestException({
        message: 'Izoh 1000 belgidan oshmasin',
        details: [{ field: 'note', error: 'Izoh 1000 belgidan oshmasin' }],
      });
    const actorId = /^\d+$/.test(String(input?.actorId ?? ''))
      ? String(input.actorId)
      : null;
    const id = (await this.byId(input?.wholesalerId)).id;
    await this.dataSource.transaction(async (manager) => {
      const [row] = (await manager.query(
        `SELECT status, contract_version AS "contractVersion" FROM catalog.shop
          WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`,
        [id],
      )) as Array<{ status: ShopStatus; contractVersion: string | null }>;
      if (row?.status !== ShopStatus.PENDING || !row.contractVersion)
        throw new ConflictException(
          `${row?.status ?? '—'} holatidagi yozuvni ko‘rib bo‘lmaydi — faqat o‘zi ro‘yxatdan o‘tgan PENDING optovik`,
        );
      if (decision === 'REQUEST_DOCUMENTS') {
        await manager.query(
          `UPDATE catalog.shop
              SET document_request_note = $2, document_request_at = now(), document_request_by = $3,
                  updated_at = now()
            WHERE id = $1`,
          [id, note, actorId],
        );
        return;
      }
      await manager.query(
        `UPDATE catalog.shop
            SET status = $2, moderation_note = $3, status_changed_at = now(), status_changed_by = $4,
                suspend_reason = NULL, document_request_note = NULL, document_request_at = NULL,
                document_request_by = NULL, updated_at = now()
          WHERE id = $1`,
        [
          id,
          decision === 'APPROVE' ? ShopStatus.ACTIVE : ShopStatus.REJECTED,
          decision === 'REJECT' ? note : null,
          actorId,
        ],
      );
    });
    return this.adminView(await this.byId(id));
  }

  /**
   * Admin kiritgan optovikka kabinet egasi (identity foydalanuvchisi gateway da yaratiladi). Egasi bor bo‘lsa — faqat
   * o‘sha foydalanuvchi (takror); bitta foydalanuvchi — bitta optovik. Egasiz qo‘shilgan mahsulotlar ham bog‘lanadi.
   */
  async linkOwner(input: {
    wholesalerId: string;
    ownerUserId: string;
  }): Promise<WholesalerProfileDto> {
    const ownerUserId = String(input?.ownerUserId ?? '');
    if (!/^\d+$/.test(ownerUserId))
      throw new BadRequestException('ownerUserId noto‘g‘ri');
    const id = (await this.byId(input?.wholesalerId)).id;
    try {
      await this.dataSource.transaction(async (manager) => {
        const [row] = (await manager.query(
          `SELECT owner_user_id::text AS owner FROM catalog.shop WHERE id = $1 FOR UPDATE`,
          [id],
        )) as Array<{ owner: string | null }>;
        if (row?.owner && row.owner !== ownerUserId)
          throw new ConflictException(
            'Optovikning kabinet egasi allaqachon bor',
          );
        await manager.query(
          `UPDATE catalog.shop SET owner_user_id = $1, updated_at = now() WHERE id = $2`,
          [ownerUserId, id],
        );
        await manager.query(
          `UPDATE catalog.product SET owner_user_id = $1
            WHERE shop_id = $2 AND owner_user_id IS NULL`,
          [ownerUserId, id],
        );
      });
    } catch (error) {
      const driver = (error as QueryFailedError).driverError as
        { code?: string } | undefined;
      if (error instanceof QueryFailedError && driver?.code === '23505')
        throw new ConflictException(
          'Bu foydalanuvchi boshqa optovikka bog‘langan',
        );
      throw error;
    }
    return this.adminView(await this.byId(id));
  }

  /**
   * `withChanges` — BE-25 13-tur (FE-23 §10): rekvizit va bank so‘rovlari bilan (`GET/POST /wholesaler/profile`).
   * Har kabinet so‘rovidagi `ownWholesaler` bayroqsiz chaqiradi — ortiqcha so‘rov yo‘q, kalitlar javobda bo‘lmaydi.
   */
  async me(
    ownerUserId: string,
    withChanges = false,
  ): Promise<WholesalerProfileDto> {
    const shop = await this.requireOwnShop(ownerUserId);
    return withChanges
      ? this.profileView(shop)
      : toWholesalerDto(shop, 'cabinet');
  }

  // ------------------------------------------------------------------ mahsulot taklifi (OPT-2)

  /**
   * Shartnomasiz — 403 (TC1); rad etilgan yoki to‘xtatilgan optovik — 403. Mahsulot admin tasdig‘igacha sotilmaydi.
   * BE-25: kiritgan — optovikning o‘zi (`createdByRole: WHOLESALER`).
   */
  async createProduct(
    ownerUserId: string,
    dto: CreateProductDto,
  ): Promise<WholesalerCabinetProduct> {
    const shop = await this.requireOwnShop(ownerUserId);
    if (BLOCKED.has(shop.status))
      throw new ForbiddenException(
        `Optovik holati ${shop.status} — mahsulot taklif qilib bo‘lmaydi`,
      );
    if (!hasContract(shop))
      throw new ForbiddenException(
        'Komissiya shartnomasi yo‘q — mahsulot taklif qilib bo‘lmaydi (OPT-1)',
      );
    // admin belgilari (CPA, BAD) va sotuvchi haqi optovikdan olinmaydi — sukut; admin tasdiqda belgilaydi
    const proposal: CreateProductDto = {
      name: dto.name,
      categoryId: dto.categoryId,
      description: dto.description,
      basePrice: dto.basePrice,
      // sotuvchi haqi (A) — platforma belgilaydi (TZ 2-bo‘lim), optovik faqat bazaviy narx (B) beradi
      affiliateFee: null,
      weightGrams: dto.weightGrams,
      lengthMm: dto.lengthMm,
      widthMm: dto.widthMm,
      heightMm: dto.heightMm,
      imageUrl: dto.imageUrl,
      images: dto.images,
      attributes: dto.attributes,
    };
    const product = await this.productService.adminCreate(
      String(shop.id),
      proposal as never,
      { id: ownerUserId, role: Role.WHOLESALER },
    );
    return this.cabinetProduct(product, await this.pricingContext());
  }

  /**
   * BE-25 (FE-23 §4): filtrlar — yorliq (`status`), qidiruv (`q`: nom, shtrix-kod, SKU), kategoriya (aynan). Yorliq
   * berilmasa — avvalgidek hammasi, arxiv ham (frontend nom manbasi). `counts` — `q` va kategoriya bo‘yicha, yorliqsiz
   * (postavkalar ro‘yxati kabi); har kalit doim bor. Qatorda mijoz narxi va eng yuqori narx: sozlama bitta so‘rovda
   * o‘qiladi, hisoblab bo‘lmasa — null (ro‘yxat yiqilmaydi).
   */
  async listProducts(
    ownerUserId: string,
    query: WholesalerProductsQueryDto = {},
  ) {
    const shop = await this.requireOwnShop(ownerUserId);
    const filter = productFilter(query);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const listed = this.productQuery(shop, filter);
    // `status` siz — avvalgidek hamma mahsulot, arxiv ham: frontend `dev` shu ro‘yxatdan nom va rasm oladi
    // (sertifikatlar, qoldiq sahifasi); «Hammasi» yorlig‘i soni (`counts.ALL`) arxivsiz.
    if (filter.tab)
      listed.andWhere(`(${PRODUCT_TAB_SQL}) = :tab`, { tab: filter.tab });
    const [[items, total], counts] = await Promise.all([
      listed
        .orderBy('product.id', 'DESC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
      this.productCounts(this.productQuery(shop, filter)),
    ]);
    const ctx = items.length ? await this.pricingContext() : null;
    return {
      items: items.map((item) => this.cabinetProduct(item, ctx)),
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      counts,
    };
  }

  async getProduct(
    ownerUserId: string,
    productId: string,
  ): Promise<WholesalerCabinetProduct> {
    const shop = await this.requireOwnShop(ownerUserId);
    const product = await this.ownProduct(shop, productId);
    return this.cabinetProduct(product, await this.pricingContext());
  }

  /** O‘z mahsulotlari (o‘chirilmagan) va umumiy filtrlar — ro‘yxat va sonlar uchun bir xil. */
  private productQuery(
    shop: Shop,
    filter: ProductFilter,
  ): SelectQueryBuilder<Product> {
    const qb = this.products
      .createQueryBuilder('product')
      .where('product.shop_id = :shopId AND product.is_deleted = FALSE', {
        shopId: shop.id,
      });
    if (filter.categoryId)
      qb.andWhere('product.category_id = :categoryId', {
        categoryId: filter.categoryId,
      });
    if (filter.q)
      // nom (qismi) yoki variant: shtrix-kod (aniq), SKU (qismi); `%`, `_`, `\` foydalanuvchi matnida joker emas
      qb.andWhere(
        `(product.name ILIKE :like OR EXISTS (
           SELECT 1 FROM catalog.product_variant v
            WHERE v.product_id = product.id AND v.is_deleted = FALSE
              AND (v.barcode = :exact OR v.sku ILIKE :like)))`,
        {
          like: `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
          exact: filter.q,
        },
      );
    return qb;
  }

  /** Yorliqlar soni: hamma kalit 0 bilan; `ALL` — arxivsiz (kabinetning «Hammasi» yorlig‘i). */
  private async productCounts(
    qb: SelectQueryBuilder<Product>,
  ): Promise<WholesalerProductCounts> {
    const rows = await qb
      .select(PRODUCT_TAB_SQL, 'tab')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('tab')
      .getRawMany<{ tab: string; count: number }>();
    const counts = { ALL: 0 } as WholesalerProductCounts;
    for (const tab of PRODUCT_TABS) counts[tab] = 0;
    for (const row of rows) {
      if (!(PRODUCT_TABS as string[]).includes(row.tab)) continue;
      counts[row.tab as WholesalerProductTab] = Number(row.count);
      if (row.tab !== WholesalerProductTab.ARCHIVED)
        counts.ALL += Number(row.count);
    }
    return counts;
  }

  /** Narx sozlamasi bir so‘rovga bir marta; o‘qilmasa — narx maydonlari null (ro‘yxat va karta baribir ochiladi). */
  private async pricingContext(): Promise<PricingContext | null> {
    try {
      return await this.pricing.context();
    } catch (error) {
      this.logger.warn(
        `Kabinet narxi: sozlama o‘qilmadi — ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /**
   * BE-25 (FE-23 §4, §7): `listPrice` — admin ro‘yxatidagi bilan bir xil (tasdiqlangan yoki tavsiya, ko‘rinadigan
   * yetkazish, rejim); `maxSalePrice` — sotuvchi offerda qo‘ya oladigan eng yuqori narx (offer qoidasi: joriy tasdiq
   * bo‘lmasa — null). Ichki sozlama, tarif va bozor narxi berilmaydi.
   */
  private cabinetProduct(
    product: Product,
    ctx: PricingContext | null,
  ): WholesalerCabinetProduct {
    let maxSalePrice: number | null = null;
    if (ctx)
      try {
        maxSalePrice = this.pricing.offerPricing(product, ctx).maxSalePrice;
      } catch (error) {
        this.logger.warn(
          `Kabinet narxi: ${product.id} eng yuqori narxi hisoblanmadi — ${(error as Error)?.message}`,
        );
      }
    return {
      ...withoutMarket(product),
      listPrice: ctx ? this.pricing.listPrice(product, ctx) : null,
      maxSalePrice,
    };
  }

  // ------------------------------------------------------------------ narx hisobi (NRX-2)

  /**
   * Admin ko‘radigan hisob (BE-09) — tavsiya narx, zararsizlik, qat’iy pastki chegara, taqsimot, platforma natijasi.
   * Ichki siyosat parametrlari va Elchi tarifi berilmaydi.
   */
  async pricingView(
    ownerUserId: string,
    productId: string,
    query: WholesalerPricingQueryDto = {},
  ) {
    const shop = await this.requireOwnShop(ownerUserId);
    const product = await this.ownProduct(shop, productId);
    const view = await this.pricing.calculate(String(product.id), {
      price: query.price,
    });
    return {
      productId: view.productId,
      basePrice: product.basePrice,
      affiliateFee: product.affiliateFee,
      ...this.wholesalerPricing(view),
      approvedPrice: view.approvedPrice,
      priceStatus: view.priceStatus,
    };
  }

  /**
   * BE-25 (FE-23 §5): taklif formasida yuborishdan oldingi narx hisobi — mahsulot yaratilmagan; javob `/pricing` bilan
   * bir xil shaklda (`productId: null`). Kategoriya berilsa — o‘sha qatlam siyosati (o‘chirilgan yoki yo‘q — 400).
   */
  async pricingPreview(
    ownerUserId: string,
    query: { basePrice: number; weightGrams: number; categoryId?: string },
  ) {
    await this.requireOwnShop(ownerUserId);
    const categoryId = query?.categoryId ? String(query.categoryId) : null;
    if (categoryId) {
      const found = (await this.dataSource.query(
        'SELECT 1 FROM catalog.category WHERE id = $1 AND is_deleted = FALSE',
        [categoryId],
      )) as unknown[];
      if (!found.length)
        throw new BadRequestException({
          message: 'Kategoriya topilmadi',
          details: [{ field: 'categoryId', error: 'Kategoriya topilmadi' }],
        });
    }
    const view = await this.pricing.preview({
      basePrice: Number(query.basePrice),
      weightGrams: Number(query.weightGrams),
      categoryId,
    });
    return {
      productId: null,
      basePrice: Number(query.basePrice),
      affiliateFee: null,
      ...this.wholesalerPricing(view),
      approvedPrice: null,
      priceStatus: null,
    };
  }

  /**
   * Optovikka ko‘rinadigan hisob: yaxlitlanmagan tavsiya va eng katta haq — faqat admin ekrani uchun (ulardan ichki M
   * va K chiqariladi); yetkazish rejimi (FE-23 §5) — ichki `params` siz.
   */
  private wholesalerPricing(
    view: Awaited<ReturnType<PricingService['preview']>>,
  ) {
    const { recommendedBaseExact: _exact, ...calculation } = view.calculation;
    const { maxAffiliateFee: _max, ...evaluation } = view.evaluation;
    return {
      calculation: { ...calculation, deliveryMode: view.params.deliveryMode },
      evaluation,
    };
  }

  // ------------------------------------------------------------------ panel uchun

  /** Optovik variantlari (panel qoldig‘i inventory dan shu ro‘yxat bo‘yicha). */
  async variants(wholesalerId: string) {
    return (await this.dataSource.query(
      `SELECT p.id::text AS "productId", p.name AS "productName", v.id::text AS "variantId", v.sku
         FROM catalog.product_variant v
         JOIN catalog.product p ON p.id = v.product_id
        WHERE p.shop_id = $1 AND p.is_deleted = FALSE AND v.is_deleted = FALSE
        ORDER BY p.id, v.id`,
      [String(wholesalerId)],
    )) as Array<{
      productId: string;
      productName: string;
      variantId: string;
      sku: string;
    }>;
  }

  /**
   * BE-25 (FE-25): «Diqqat talab qiladi» va aktlar ro‘yxati uchun — optoviklar (o‘chirilmagan) va ularning variantlari.
   * O‘chirilgan mahsulot va variantlar ham (tarix: brak va qabul aktlari); `onSale` — offer qoidasi (`isCpaAvailable`)
   * va faol variant. `wholesalerId` berilsa — faqat shu optovik.
   */
  async attentionVariants(input: {
    wholesalerId?: string | null;
  }): Promise<CatalogAttentionVariantsResult> {
    const id = input?.wholesalerId == null ? null : String(input.wholesalerId);
    if (id !== null && !/^[1-9]\d{0,18}$/.test(id))
      return { wholesalers: [], variants: [] };
    const wholesalers = (await this.dataSource.query(
      `SELECT s.id::text AS id, s.name
         FROM catalog.shop s
        WHERE s.is_deleted = FALSE AND ($1::bigint IS NULL OR s.id = $1::bigint)
        ORDER BY s.id`,
      [id],
    )) as Array<{ id: string; name: string }>;
    const variants = (await this.dataSource.query(
      `SELECT s.id::text AS "wholesalerId", p.id::text AS "productId", p.name AS "productName",
              v.id::text AS "variantId", v.sku,
              (p.cpa_enabled AND p.status = $2 AND NOT p.is_blocked AND NOT p.is_deleted
                AND s.status = $3 AND v.is_active AND NOT v.is_deleted) AS "onSale"
         FROM catalog.product_variant v
         JOIN catalog.product p ON p.id = v.product_id
         JOIN catalog.shop s ON s.id = p.shop_id AND s.is_deleted = FALSE
        WHERE ($1::bigint IS NULL OR s.id = $1::bigint)
        ORDER BY s.id, p.id, v.id`,
      [id, ProductStatus.ACTIVE, ShopStatus.ACTIVE],
    )) as AttentionVariant[];
    return { wholesalers, variants };
  }

  // ------------------------------------------------------------------ yopiq hujjatlar

  /** Fayl file-service da tekshirilib yopiq joyga ko‘chirilgandan keyin (gateway) — yozuv. */
  async addDocument(input: {
    ownerUserId: string;
    kind: WholesalerDocumentKind;
    productId?: string | null;
    objectKey: string;
    fileName: string;
    contentType: string;
    size: number;
  }): Promise<WholesalerDocumentRecord> {
    const shop = await this.requireOwnShop(input.ownerUserId);
    if (!input.objectKey?.startsWith(`private/wholesaler/${shop.id}/`))
      throw new ForbiddenException('Fayl boshqa optovikka tegishli');
    let productId: string | null = null;
    if (input.kind === WholesalerDocumentKind.CERTIFICATE) {
      if (!input.productId)
        throw new BadRequestException('Sertifikat uchun productId majburiy');
      productId = String((await this.ownProduct(shop, input.productId)).id);
    }
    const row = await this.dataSource.transaction(async (manager) => {
      const [inserted] = (await manager.query(
        `INSERT INTO catalog.wholesaler_document
           (shop_id, kind, product_id, object_key, file_name, content_type, size_bytes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (object_key) DO NOTHING
         RETURNING ${DOCUMENT_COLUMNS}`,
        [
          shop.id,
          input.kind,
          productId,
          input.objectKey,
          input.fileName,
          input.contentType,
          input.size,
          input.ownerUserId,
        ],
      )) as DocumentRow[];
      // BE-25 (FE-23 §2): ariza ko‘rilayotganda yangi KYC hujjat — admin so‘rovi bajarildi, «Hujjat so‘raldi» yopiladi
      if (inserted && input.kind === WholesalerDocumentKind.KYC)
        await manager.query(
          `UPDATE catalog.shop
              SET document_request_note = NULL, document_request_at = NULL, document_request_by = NULL,
                  updated_at = now()
            WHERE id = $1 AND status = $2 AND document_request_at IS NOT NULL`,
          [shop.id, ShopStatus.PENDING],
        );
      return inserted;
    });
    if (row) return documentRecord(row);
    // qayta tasdiq (javob yetib kelmagan) — o‘sha yozuv; kalit optovik papkasida, shuning uchun boshqa optovikniki emas
    const [existing] = (await this.dataSource.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM catalog.wholesaler_document WHERE object_key = $1 AND shop_id = $2`,
      [input.objectKey, shop.id],
    )) as DocumentRow[];
    if (!existing) throw new ConflictException('Hujjat allaqachon yozilgan');
    return documentRecord(existing);
  }

  async listDocuments(
    wholesalerId: string,
  ): Promise<WholesalerDocumentRecord[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM catalog.wholesaler_document
        WHERE shop_id = $1 AND removed_at IS NULL ORDER BY id DESC`,
      [String(wholesalerId)],
    )) as DocumentRow[];
    return rows.map(documentRecord);
  }

  async getDocument(id: string): Promise<WholesalerDocumentRecord> {
    const rows = /^\d+$/.test(String(id ?? ''))
      ? ((await this.dataSource.query(
          `SELECT ${DOCUMENT_COLUMNS} FROM catalog.wholesaler_document WHERE id = $1`,
          [String(id)],
        )) as DocumentRow[])
      : [];
    if (!rows.length) throw new NotFoundException('Hujjat topilmadi');
    return documentRecord(rows[0]);
  }

  /**
   * BE-25 (FE-23 §2): admin hujjat havolasini ochdi — «Admin ko‘rgan». Faqat birinchi marta yoziladi (keyingi ochish
   * vaqtni o‘zgartirmaydi); hujjat shu optovikniki bo‘lmasa — 404 (yozilmaydi).
   */
  async markDocumentReviewed(input: {
    wholesalerId: string;
    documentId: string;
    reviewerId: string;
  }): Promise<WholesalerDocumentRecord> {
    const valid = (v: unknown) => /^[1-9]\d{0,18}$/.test(String(v ?? ''));
    if (!valid(input?.wholesalerId) || !valid(input?.documentId))
      throw new NotFoundException('Hujjat topilmadi');
    await this.dataSource.query(
      `UPDATE catalog.wholesaler_document
          SET reviewed_at = now(), reviewed_by = $3
        WHERE id = $1 AND shop_id = $2 AND reviewed_at IS NULL`,
      [
        String(input.documentId),
        String(input.wholesalerId),
        valid(input.reviewerId) ? String(input.reviewerId) : null,
      ],
    );
    const [row] = (await this.dataSource.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM catalog.wholesaler_document WHERE id = $1 AND shop_id = $2`,
      [String(input.documentId), String(input.wholesalerId)],
    )) as DocumentRow[];
    if (!row) throw new NotFoundException('Hujjat topilmadi');
    return documentRecord(row);
  }

  // ------------------------------------------------------------------ yordamchilar

  /** Optovik yozuvi (rekvizit va shartnoma bilan) — admin uchun. */
  async byId(id: unknown): Promise<Shop> {
    const shop = /^\d+$/.test(String(id ?? ''))
      ? await this.withPrivate()
          .where('shop.id = :id AND shop.is_deleted = FALSE', {
            id: String(id),
          })
          .getOne()
      : null;
    if (!shop) throw new NotFoundException('Optovik topilmadi');
    return shop;
  }

  private async requireOwnShop(ownerUserId: string): Promise<Shop> {
    const shop = await this.ownShop(ownerUserId, true);
    if (!shop)
      throw new NotFoundException(
        'Optovik yozuvi yo‘q — ro‘yxatni yakunlang (rekvizitlar)',
      );
    return shop;
  }

  private async ownShop(ownerUserId: string, strict: boolean) {
    if (!/^\d+$/.test(String(ownerUserId ?? ''))) {
      if (strict) throw new ForbiddenException('Optovik aniqlanmadi');
      return null;
    }
    return this.withPrivate()
      .where('shop.owner_user_id = :owner AND shop.is_deleted = FALSE', {
        owner: String(ownerUserId),
      })
      .getOne();
  }

  private async ownProduct(shop: Shop, productId: string): Promise<Product> {
    const product = /^\d+$/.test(String(productId ?? ''))
      ? await this.products.findOne({
          where: { id: String(productId), isDeleted: false },
        })
      : null;
    if (!product) throw new NotFoundException('Mahsulot topilmadi');
    if (String(product.shopId) !== String(shop.id))
      throw new ForbiddenException('Boshqa optovikning mahsuloti');
    return product;
  }

  private withPrivate() {
    return this.shops
      .createQueryBuilder('shop')
      .addSelect(WHOLESALER_PRIVATE_COLUMNS.map((c) => `shop.${c}`));
  }

  private async save(shop: Shop, repo = this.shops): Promise<Shop> {
    try {
      return await repo.save(shop);
    } catch (error) {
      const driver = (error as QueryFailedError).driverError as
        { code?: string; constraint?: string } | undefined;
      if (error instanceof QueryFailedError && driver?.code === '23505')
        throw new ConflictException(
          driver.constraint === 'uq_catalog_shop_tin'
            ? 'Bu STIR bilan optovik allaqachon bor'
            : driver.constraint === 'uq_catalog_shop_owner_user_id'
              ? 'Bu foydalanuvchi boshqa optovikka bog‘langan'
              : 'Bunday optovik allaqachon bor',
        );
      throw error;
    }
  }

  /** Optovik profili (rekvizitlar va shartnoma bilan) — shartnoma PDF uchun (o‘zgarish so‘rovlarisiz). */
  async profile(shop: Shop): Promise<WholesalerProfileDto> {
    return toWholesalerDto(shop, 'admin');
  }

  /**
   * Optovik kabineti javobi: holatni kim o‘zgartirgani (xodim ID si ham) berilmaydi. BE-25 13-tur: rekvizit va bank
   * so‘rovi — `PENDING` yoki rad etilgani (kalitlar doim, yo‘q — null).
   */
  private async profileView(shop: Shop): Promise<WholesalerProfileDto> {
    return toWholesalerDto(
      shop,
      'cabinet',
      await loadShopChanges(this.dataSource.manager, shop.id, 'cabinet'),
    );
  }

  /**
   * Admin javobi (review, kabinet egasi): ichki `statusChangedById` bilan — gateway ismga almashtiradi. Ochiq
   * (`PENDING`) rekvizit va bank so‘rovlari bilan.
   */
  private async adminView(shop: Shop): Promise<WholesalerProfileDto> {
    return toWholesalerDto(
      shop,
      'admin',
      await loadShopChanges(this.dataSource.manager, shop.id, 'admin'),
    );
  }
}

interface ProductFilter {
  tab: WholesalerProductTab | null;
  q: string | null;
  categoryId: string | null;
}

/**
 * Gateway DTO tekshiradi; bu yerda — boshqa chaqiruvchidan himoya (xom SQL ga noto‘g‘ri qiymat yetmasin): xato — 400
 * `details` bilan.
 */
function productFilter(query: WholesalerProductsQueryDto): ProductFilter {
  const fail = (field: string, error: string) =>
    new BadRequestException({ message: error, details: [{ field, error }] });
  const status = query?.status ?? null;
  if (status !== null && !PRODUCT_TABS.includes(status))
    throw fail('status', `status — ${PRODUCT_TABS.join(', ')} dan biri`);
  const rawQ = query?.q;
  if (rawQ != null && typeof rawQ !== 'string')
    throw fail('q', 'q matn bo‘lishi kerak');
  const q = rawQ?.trim() || null;
  if (q && q.length > 255) throw fail('q', 'q 255 belgidan oshmasin');
  const categoryId =
    query?.categoryId == null ? null : String(query.categoryId);
  if (categoryId !== null && !CATEGORY_ID.test(categoryId))
    throw fail('categoryId', 'categoryId musbat son bo‘lishi kerak');
  return { tab: status, q, categoryId };
}

const DOCUMENT_COLUMNS = `id::text AS id, shop_id::text AS "wholesalerId", kind, product_id::text AS "productId",
  object_key AS "objectKey", file_name AS "fileName", content_type AS "contentType", size_bytes AS size,
  created_at AS "createdAt", reviewed_at AS "reviewedAt"`;

type DocumentRow = Omit<
  WholesalerDocumentRecord,
  'createdAt' | 'reviewedAt'
> & {
  createdAt: Date;
  reviewedAt: Date | null;
};

function documentRecord(row: DocumentRow): WholesalerDocumentRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt).toISOString(),
    reviewedAt: row.reviewedAt ? new Date(row.reviewedAt).toISOString() : null,
  };
}
