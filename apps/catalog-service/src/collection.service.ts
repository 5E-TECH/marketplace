import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import {
  CatalogOfferSnapshot,
  CollectionDto,
  CreateCollectionDto,
  DeleteCollectionResultDto,
  isLeadBigintId,
  MAX_COLLECTIONS,
  ReorderCollectionsDto,
  STOREFRONT_COLLECTION_LIMIT,
  STOREFRONT_COLLECTION_PRODUCTS,
  StorefrontCollectionDto,
  UpdateCollectionDto,
} from '@app/common';
import { CatalogOfferService } from './catalog-offer.service';
import { CollectionItem } from './entities/collection-item.entity';
import { Collection } from './entities/collection.entity';
import { isOnSite, toStorefrontProduct } from './storefront.service';

/**
 * Bosh sahifa javobi shuncha saqlanadi [taklif]. Admin o‘zgartirsa shu nusxada darhol yangilanadi; sotuvdan olingan
 * mahsulot (va boshqa nusxadagi o‘zgarish) — ko‘pi bilan shu muddatda yo‘qoladi.
 */
export const COLLECTIONS_CACHE_MS = 30_000;
/** `CatalogOfferService.list` bitta so‘rovda 500 tagacha qaytaradi — undan kichik bo‘laklar. */
const OFFER_CHUNK = 200;

/** BE-136 (SAYT-1, DZ-09 bosh-3): asosiy sayt to‘plamlari — admin (FE-55) va ochiq (SF-11) tomoni. */
@Injectable()
export class CollectionService {
  private cached?: { until: number; value: Promise<StorefrontCollectionDto[]> };

  constructor(
    @InjectRepository(Collection)
    private readonly collections: Repository<Collection>,
    private readonly offers: CatalogOfferService,
  ) {}

  adminList(): Promise<CollectionDto[]> {
    return this.adminView(this.collections.manager);
  }

  /** Soni advisory lock ostida sanaladi (bannerlardagi kabi): ikki admin birga chegaradan oshirib yubormasin. */
  async create(dto: CreateCollectionDto): Promise<CollectionDto> {
    const id = await this.collections.manager.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'catalog:collection:create',
      ]);
      if ((await m.count(Collection)) >= MAX_COLLECTIONS)
        throw new BadRequestException(
          `To‘plamlar soni ${MAX_COLLECTIONS} tadan oshmasligi kerak — keraksizlarini o‘chiring`,
        );
      const saved = await m.save(
        m.create(Collection, {
          title: dto.title,
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        }),
      );
      await this.replaceItems(m, String(saved.id), dto.productIds ?? []);
      return String(saved.id);
    });
    return this.changed(id);
  }

  /** Faqat yuborilgan maydonlar; qator qulflanadi — parallel tahrirda mahsulotlar ro‘yxati aralashmasin. */
  async update(id: string, dto: UpdateCollectionDto): Promise<CollectionDto> {
    const key = await this.collections.manager.transaction(async (m) => {
      const { id: locked } = await this.locked(m, id);
      await m.update(
        Collection,
        { id: locked },
        {
          ...(dto.title !== undefined && { title: dto.title }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
          updatedAt: new Date(),
        },
      );
      if (dto.productIds) await this.replaceItems(m, locked, dto.productIds);
      return locked;
    });
    return this.changed(key);
  }

  /** Bitta tranzaksiyada: biri topilmasa hech biri o‘zgarmaydi. */
  async reorder(dto: ReorderCollectionsDto): Promise<CollectionDto[]> {
    const ids = dto.items.map((item) => String(item.id));
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException('Bir to‘plam ikki marta berilgan');
    await this.collections.manager.transaction(async (m) => {
      const found = ids.every(isLeadBigintId)
        ? await m.find(Collection, {
            where: { id: In(ids) },
            order: { id: 'ASC' }, // parallel tartiblashda deadlock bo‘lmasin
            lock: { mode: 'pessimistic_write' },
          })
        : [];
      if (found.length !== ids.length)
        throw new NotFoundException('To‘plamlardan biri topilmadi');
      for (const item of dto.items)
        await m.update(
          Collection,
          { id: String(item.id) },
          { sortOrder: item.sortOrder },
        );
    });
    this.cached = undefined;
    return this.adminList();
  }

  async remove(id: string): Promise<DeleteCollectionResultDto> {
    const key = await this.collections.manager.transaction(async (m) => {
      const { id: locked } = await this.locked(m, id);
      await m.delete(Collection, { id: locked });
      return locked;
    });
    this.cached = undefined;
    return { id: key, deleted: true };
  }

  /** Ochiq: bosh sahifa bloklari, keshdan. Parallel so‘rovlar bitta hisobni kutadi; xato keshlanmaydi. */
  storefrontList(): Promise<StorefrontCollectionDto[]> {
    const now = Date.now();
    if (this.cached && this.cached.until > now) return this.cached.value;
    const entry = {
      until: now + COLLECTIONS_CACHE_MS,
      value: this.loadStorefront(),
    };
    this.cached = entry;
    entry.value.catch(() => {
      if (this.cached === entry) this.cached = undefined;
    });
    return entry.value;
  }

  /** Katalog filtri (`collectionId`): faol to‘plam mahsulotlari; nofaol yoki yo‘q to‘plam — bo‘sh. */
  async activeProductIds(collectionId: string): Promise<string[]> {
    if (!isLeadBigintId(collectionId)) return [];
    const rows = (await this.collections.query(
      `SELECT i.product_id::text AS id
         FROM catalog.collection_item i JOIN catalog.collection c ON c.id = i.collection_id
        WHERE c.id = $1 AND c.is_active`,
      [collectionId],
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  private async loadStorefront(): Promise<StorefrontCollectionDto[]> {
    const { collections, products } = await this.load(
      this.collections.manager,
      { isActive: true },
    );
    return collections
      .map(({ row, productIds }) => {
        const onSite = productIds
          .map((id) => products.get(id))
          .filter(isOnSite);
        return {
          id: String(row.id),
          title: row.title,
          products: onSite
            .slice(0, STOREFRONT_COLLECTION_PRODUCTS)
            .map(toStorefrontProduct),
          total: onSite.length,
        };
      })
      .filter((collection) => collection.total > 0)
      .slice(0, STOREFRONT_COLLECTION_LIMIT);
  }

  private async adminView(
    m: EntityManager,
    where: { id?: string } = {},
  ): Promise<CollectionDto[]> {
    const { collections, products } = await this.load(m, where);
    return collections.map(({ row, productIds }) => {
      const items = productIds.flatMap((id) => {
        const offer = products.get(id);
        return offer
          ? [
              {
                id,
                name: offer.name,
                imageUrl: offer.images[0] ?? null,
                onSite: isOnSite(offer),
              },
            ]
          : [];
      });
      return {
        id: String(row.id),
        title: row.title,
        sortOrder: row.sortOrder,
        isActive: row.isActive,
        products: items,
        isVisible: row.isActive && items.some((item) => item.onSite),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  /** To‘plamlar tartibda, mahsulot ID lari o‘rni bo‘yicha, offerlar bo‘laklab. */
  private async load(
    m: EntityManager,
    where: { id?: string; isActive?: boolean },
  ): Promise<{
    collections: Array<{ row: Collection; productIds: string[] }>;
    products: Map<string, CatalogOfferSnapshot>;
  }> {
    const rows = await m.find(Collection, {
      where,
      order: { sortOrder: 'ASC', id: 'ASC' },
    });
    const items = rows.length
      ? await m.find(CollectionItem, {
          where: { collectionId: In(rows.map((row) => row.id)) },
          order: { position: 'ASC' },
        })
      : [];
    const ids = [...new Set(items.map((item) => String(item.productId)))];
    const products = new Map<string, CatalogOfferSnapshot>();
    for (let i = 0; i < ids.length; i += OFFER_CHUNK)
      for (const offer of await this.offers.list({
        productIds: ids.slice(i, i + OFFER_CHUNK),
      }))
        products.set(offer.productId, offer);
    return {
      collections: rows.map((row) => ({
        row,
        productIds: items
          .filter((item) => String(item.collectionId) === String(row.id))
          .map((item) => String(item.productId)),
      })),
      products,
    };
  }

  /**
   * Ro‘yxat to‘liq almashadi. Yo‘q mahsulot — 400, hech narsa saqlanmaydi. O‘chirilgan (`is_deleted`) mahsulot qabul
   * qilinadi: to‘plamda turgan bo‘lsa, admin ro‘yxatni qayta saqlay olsin; saytda baribir chiqmaydi.
   */
  private async replaceItems(
    m: EntityManager,
    collectionId: string,
    productIds: string[],
  ): Promise<void> {
    await m.delete(CollectionItem, { collectionId });
    if (!productIds.length) return;
    const found = (await m.query(
      `SELECT id::text AS id FROM catalog.product WHERE id = ANY($1::bigint[])`,
      [productIds],
    )) as Array<{ id: string }>;
    const missing = productIds.filter(
      (id) => !found.some((row) => row.id === id),
    );
    if (missing.length)
      throw new BadRequestException(
        `Mahsulot topilmadi: ${missing.slice(0, 10).join(', ')}`,
      );
    await m.insert(
      CollectionItem,
      productIds.map((productId, position) => ({
        collectionId,
        productId,
        position,
      })),
    );
  }

  private async locked(m: EntityManager, id: string): Promise<Collection> {
    const row = isLeadBigintId(id)
      ? await m.findOne(Collection, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        })
      : null;
    if (!row) throw new NotFoundException('To‘plam topilmadi');
    return row;
  }

  /** Commitdan keyin: kesh tozalanadi va yangi holat qaytadi. */
  private async changed(id: string): Promise<CollectionDto> {
    this.cached = undefined;
    const [view] = await this.adminView(this.collections.manager, { id });
    if (!view) throw new NotFoundException('To‘plam topilmadi');
    return view;
  }
}
