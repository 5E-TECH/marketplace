import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { CATALOG_DB } from './database';
import { CategoryService } from './category.service';
import { Category } from './entities/category.entity';
import {
  BannedItem,
  ModerationCheckItem,
} from './entities/moderation-rules.entity';
import { Product } from './entities/product.entity';
import { ProductVariant } from './entities/product-variant.entity';
import { Shop } from './entities/shop.entity';
import { ModerationRulesService } from './moderation-rules.service';
import { ProductService } from './product.service';
import { WholesalerService } from './wholesaler.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Boshqa catalog spec’lari bilan bir xil: catalog sxemasiga tegadigan spec’lar ketma-ket. */
const CATALOG_SCHEMA_TEST_LOCK = 2_304_004;

/**
 * BE-87 (ADM-7) haqiqiy PostgreSQL da: ommaviy xabar segmenti «kategoriya» — kategoriya va uning ichki (har
 * chuqurlikdagi) kategoriyalari mahsulotlari; o‘chirilgan mahsulot va o‘chirilgan ichki kategoriya kirmaydi.
 */
describeWithPostgres('BE-87 kategoriya mahsulotlari (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let products: ProductService;
  let categories: CategoryService;
  let wholesalerId: string;
  let seq = 0;

  const newProduct = async (categoryId: string | null) =>
    String(
      (
        await products.adminCreate(wholesalerId, {
          wholesalerId,
          name: `Segment mahsulot ${++seq}`,
          imageUrl: 'https://cdn.example.com/p.jpg',
          affiliateFee: 65_000,
          mxikCode: '08517001001000000',
          packageCode: '1500012',
          basePrice: 140_000,
          weightGrams: 450,
          lengthMm: 200,
          widthMm: 120,
          heightMm: 80,
          categoryId,
        } as never)
      ).id,
    );

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [CATALOG_SCHEMA_TEST_LOCK]);
    await lock.query('DROP SCHEMA IF EXISTS catalog CASCADE');
    await lock.query('CREATE SCHEMA catalog');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'catalog',
      entities: CATALOG_DB.entities as never,
      migrations: CATALOG_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    const quiet = { emit: () => of(undefined) } as never;
    const rules = new ModerationRulesService(
      ds.getRepository(BannedItem),
      ds.getRepository(ModerationCheckItem),
      ds.getRepository(Category),
    );
    products = new ProductService(
      ds.getRepository(Product),
      ds.getRepository(Shop),
      ds.getRepository(Category),
      ds.getRepository(ProductVariant),
      quiet,
      rules,
    );
    categories = new CategoryService(ds.getRepository(Category));
    const w = await new WholesalerService(ds.getRepository(Shop)).create({
      name: 'Segment Savdo MChJ',
      legalType: 'LEGAL_ENTITY' as never,
      tin: '305123457',
      bankName: 'Kapitalbank',
      bankAccount: '20208000900123456002',
      bankMfo: '01158',
      contractNumber: 'K-2026/087',
      contractDate: '2026-12-19',
    });
    wholesalerId = String(w.id);
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS catalog CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('kategoriya va ichki kategoriyalari (har chuqurlik) — o‘chirilmagan mahsulotlar, id tartibida', async () => {
    const root = await categories.create({ name: 'Elektronika' } as never);
    const child = await categories.create({
      name: 'Quloqchinlar',
      parentId: String(root.id),
    } as never);
    const grandChild = await categories.create({
      name: 'Simsiz quloqchinlar',
      parentId: String(child.id),
    } as never);
    const removedChild = await categories.create({
      name: 'Eski bo‘lim',
      parentId: String(root.id),
    } as never);
    const other = await categories.create({ name: 'Kiyim' } as never);

    const inRoot = await newProduct(String(root.id));
    const inChild = await newProduct(String(child.id));
    const inGrandChild = await newProduct(String(grandChild.id));
    const deleted = await newProduct(String(child.id));
    const inRemovedChild = await newProduct(String(removedChild.id));
    const inOther = await newProduct(String(other.id));
    await newProduct(null);
    await ds.query(
      `UPDATE catalog.product SET is_deleted = true WHERE id = $1`,
      [deleted],
    );
    await ds.query(
      `UPDATE catalog.category SET is_deleted = true WHERE id = $1`,
      [removedChild.id],
    );

    const sorted = (ids: string[]) =>
      [...ids].sort((a, b) => Number(a) - Number(b));
    await expect(
      categories.segmentProductIds({ categoryId: String(root.id) }),
    ).resolves.toEqual({
      productIds: sorted([inRoot, inChild, inGrandChild]),
    });
    await expect(
      categories.segmentProductIds({ categoryId: String(child.id) }),
    ).resolves.toEqual({ productIds: sorted([inChild, inGrandChild]) });
    // BE-109: mijozning eski xaridi — o‘chirilgan mahsulot ham kategoriyasida qoladi
    await expect(
      categories.segmentProductIds({
        categoryId: String(child.id),
        includeDeleted: true,
      }),
    ).resolves.toEqual({
      productIds: sorted([inChild, inGrandChild, deleted]),
    });
    await expect(
      categories.segmentProductIds({ categoryId: String(other.id) }),
    ).resolves.toEqual({ productIds: [inOther] });
    expect(inRemovedChild).toBeDefined();
  });

  it('yo‘q yoki o‘chirilgan kategoriya — 404; noto‘g‘ri id — 400', async () => {
    const gone = await categories.create({ name: 'O‘chiriladigan' } as never);
    await categories.remove(String(gone.id));
    await expect(
      categories.segmentProductIds({ categoryId: String(gone.id) }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      categories.segmentProductIds({ categoryId: '999999' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      categories.segmentProductIds({ categoryId: 'abc' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
