import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ModerationCheckCode,
  ModerationCheckScope,
  ModerationRulePlace,
  ProductStatus,
} from '@app/common';
import { CATALOG_DB } from './database';
import { CategoryService } from './category.service';
import { Category } from './entities/category.entity';
import {
  BannedItem,
  ModerationCheckItem,
  ProductModerationCheck,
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
 * BE-64 haqiqiy PostgreSQL da, hamma catalog migratsiyasi bilan: taqiqlangan ro‘yxat (TC1 — catalog qismi; audit
 * gateway testida), tasdiqda tekshiruv ro‘yxati (TC2), sotuvchi qoidalari (TC3 — o‘qish), taqiqlangan toifa belgisi
 * (TC4).
 */
describeWithPostgres(
  'BE-64 taqiqlangan ro‘yxat va tekshiruv ro‘yxati (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let rules: ModerationRulesService;
    let products: ProductService;
    let categories: CategoryService;
    let wholesalerId: string;
    let seq = 0;

    const PHYS = {
      basePrice: 140_000,
      weightGrams: 450,
      lengthMm: 200,
      widthMm: 120,
      heightMm: 80,
    };

    const newProduct = async (extra: Record<string, unknown> = {}) =>
      String(
        (
          await products.adminCreate(wholesalerId, {
            wholesalerId,
            name: `Mahsulot ${++seq}`,
            imageUrl: 'https://cdn.example.com/p.jpg',
            affiliateFee: 65_000,
            mxikCode: '08517001001000000',
            packageCode: '1500012',
            ...PHYS,
            ...extra,
          } as never)
        ).id,
      );
    const notMedicineId = async () =>
      String(
        (
          await ds
            .getRepository(ModerationCheckItem)
            .findOneByOrFail({ code: ModerationCheckCode.NOT_MEDICINE })
        ).id,
      );
    const reject400 = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).getResponse() as {
        message: string;
        details?: Array<{ itemId?: string }>;
      };
    };

    beforeAll(async () => {
      if (!new URL(url!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      lock = new Client({ connectionString: url });
      await lock.connect();
      await lock.query('SELECT pg_advisory_lock($1)', [
        CATALOG_SCHEMA_TEST_LOCK,
      ]);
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
      rules = new ModerationRulesService(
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
        name: 'Shifo Savdo MChJ',
        legalType: 'LEGAL_ENTITY' as never,
        tin: '305123456',
        bankName: 'Kapitalbank',
        bankAccount: '20208000900123456001',
        bankMfo: '01158',
        contractNumber: 'K-2026/064',
        contractDate: '2026-12-18',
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

    beforeEach(async () => {
      await ds.query('TRUNCATE catalog.banned_item RESTART IDENTITY');
      await ds.query(
        `DELETE FROM catalog.moderation_check_item WHERE code IS NULL`,
      );
    });

    it('migratsiya: taqiqlangan ro‘yxat bo‘sh, tekshiruvda faqat TZ 8 tizim bandi (BAD — «Dori vositasi emas»)', async () => {
      await expect(rules.listBanned()).resolves.toEqual({ items: [] });
      const { items } = await rules.listChecklist();
      expect(items).toEqual([
        expect.objectContaining({
          code: ModerationCheckCode.NOT_MEDICINE,
          scope: ModerationCheckScope.BAD,
          title: '«Dori vositasi emas» yozuvi bor',
        }),
      ]);
    });

    it('TC1: tovar turi taqiqlanganga qo‘shiladi, tahrirlanadi, yumshoq o‘chiriladi (tarixda qoladi)', async () => {
      const parent = await categories.create({ name: 'Dori-darmon' } as never);
      const created = await rules.createBanned(
        {
          name: '  Retsept   bilan beriladigan dorilar ',
          reason: 'Faqat dorixonada',
          sourceDocument: 'EQ-10, 2-band',
          categoryId: String(parent.id),
        },
        '7',
      );
      expect(created).toMatchObject({
        name: 'Retsept bilan beriladigan dorilar',
        categoryId: String(parent.id),
        categoryName: 'Dori-darmon',
        isDeleted: false,
        deletedAt: null,
      });
      // takror nom (katta-kichik harfsiz) va shu toifa — 409
      await expect(
        rules.createBanned({
          name: 'RETSEPT BILAN BERILADIGAN DORILAR',
          reason: 'x',
          sourceDocument: 'y',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        rules.createBanned({
          name: 'Boshqa',
          reason: 'x',
          sourceDocument: 'y',
          categoryId: String(parent.id),
        }),
      ).rejects.toThrow('Bu toifa allaqachon taqiqlangan');
      // yo‘q toifa va bo‘sh manba — 400
      await expect(
        rules.createBanned({
          name: 'Qurol',
          reason: 'Qonun',
          sourceDocument: 'EQ-10',
          categoryId: '999999',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        rules.createBanned({
          name: 'Qurol',
          reason: 'Qonun',
          sourceDocument: ' ',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      const updated = await rules.updateBanned(
        created.id,
        { reason: 'Faqat dorixonada, retsept bilan', categoryId: null },
        '8',
      );
      expect(updated).toMatchObject({
        reason: 'Faqat dorixonada, retsept bilan',
        categoryId: null,
      });
      const row = await ds
        .getRepository(BannedItem)
        .findOneByOrFail({ id: created.id });
      expect(row).toMatchObject({ createdById: '7', updatedById: '8' });

      const deleted = await rules.deleteBanned(created.id, '9');
      expect(deleted.isDeleted).toBe(true);
      expect(deleted.deletedAt).toBeInstanceOf(Date);
      await expect(rules.deleteBanned(created.id)).rejects.toBeInstanceOf(
        ConflictException,
      );
      await expect(
        rules.updateBanned(created.id, { name: 'X' }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(rules.deleteBanned('424242')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect((await rules.listBanned()).items).toEqual([]);
      expect(
        (await rules.listBanned({ includeDeleted: true })).items,
      ).toMatchObject([{ id: created.id, isDeleted: true }]);
      expect(
        await ds.getRepository(BannedItem).findOneByOrFail({ id: created.id }),
      ).toMatchObject({ deletedById: '9' });
      // o‘chirilgandan keyin shu nom bilan yana qo‘shish mumkin
      await expect(
        rules.createBanned({
          name: 'Retsept bilan beriladigan dorilar',
          reason: 'Qayta',
          sourceDocument: 'EQ-10',
        }),
      ).resolves.toMatchObject({ isDeleted: false });
    });

    it('TC2: BAD mahsulot tekshiruv bandlarisiz tasdiqlanmaydi — 400; «Dori vositasi emas» bilan — ACTIVE va ro‘yxat yoziladi', async () => {
      const id = await newProduct({ isBad: true });
      const missing = await reject400(products.adminApprove(id, '7'));
      expect(missing.message).toContain('Tekshiruv ro‘yxati belgilanmagan');
      const empty = await reject400(products.adminApprove(id, '7', []));
      expect(empty.message).toContain('«Dori vositasi emas» bandi majburiy');
      expect(empty.details).toEqual([
        expect.objectContaining({ itemId: await notMedicineId() }),
      ]);
      await expect(
        reject400(products.adminApprove(id, '7', ['999'])),
      ).resolves.toMatchObject({
        message: expect.stringContaining('topilmadi'),
      });
      expect(
        (await ds.getRepository(Product).findOneByOrFail({ id })).status,
      ).toBe(ProductStatus.PENDING_REVIEW);

      const approved = await products.adminApprove(id, '7', [
        await notMedicineId(),
      ]);
      expect(approved.status).toBe(ProductStatus.ACTIVE);
      const checks = await ds
        .getRepository(ProductModerationCheck)
        .find({ where: { productId: id } });
      expect(checks).toEqual([
        expect.objectContaining({
          productId: id,
          actorId: '7',
          isBad: true,
          items: [
            {
              id: await notMedicineId(),
              code: ModerationCheckCode.NOT_MEDICINE,
              title: '«Dori vositasi emas» yozuvi bor',
              scope: ModerationCheckScope.BAD,
            },
          ],
        }),
      ]);
    });

    it('TC2: toifasi BAD mahsulot (o‘z belgisi yo‘q) ham «Dori vositasi emas» siz tasdiqlanmaydi; oddiy mahsulotga BAD bandi majburiy emas', async () => {
      const bad = await categories.create({
        name: `Vitaminlar ${seq}`,
        isBad: true,
      } as never);
      const child = await categories.create({
        name: `Bolalar vitaminlari ${seq}`,
        parentId: String(bad.id),
      } as never);
      const byCategory = await newProduct({ categoryId: String(child.id) });
      await reject400(products.adminApprove(byCategory, '7', []));
      await expect(
        products.adminApprove(byCategory, '7', [await notMedicineId()]),
      ).resolves.toMatchObject({ status: ProductStatus.ACTIVE });

      const plain = await newProduct();
      await expect(
        products.adminApprove(plain, '7', []),
      ).resolves.toMatchObject({ status: ProductStatus.ACTIVE });
    });

    it('TC2: admin qo‘shgan ALL bandi har mahsulotda majburiy; o‘chirilgandan keyin talab qilinmaydi', async () => {
      const all = await rules.createCheck(
        {
          title: 'Davolash va’dasi yo‘q',
          scope: ModerationCheckScope.ALL,
          sortOrder: 1,
        },
        '7',
      );
      const id = await newProduct();
      const error = await reject400(products.adminApprove(id, '7', []));
      expect(error.message).toBe(
        'Tekshiruv ro‘yxati to‘liq emas: «Davolash va’dasi yo‘q» belgilanmagan',
      );
      expect(error.details).toEqual([
        expect.objectContaining({ itemId: all.id }),
      ]);
      await rules.deleteCheck(all.id, '7');
      await expect(products.adminApprove(id, '7', [])).resolves.toMatchObject({
        status: ProductStatus.ACTIVE,
      });
    });

    it('BE-25 (FE-45): «Nimalar kiradi» va qoida joylari; faqat PRODUCT li band tasdiqda majburiy', async () => {
      const banned = await rules.createBanned(
        {
          name: 'Tamaki',
          reason: 'Reklama qonuni',
          sourceDocument: '18-modda',
          scope: '  Sigaret, vape  ',
        },
        '7',
      );
      expect(banned).toMatchObject({ scope: 'Sigaret, vape', createdBy: '7' });
      expect(
        (await rules.updateBanned(banned.id, { scope: null }, '7')).scope,
      ).toBeNull();

      const creativeOnly = await rules.createCheck(
        {
          title: 'Kreativda chegirma yolg‘oni yo‘q',
          scope: ModerationCheckScope.ALL,
          places: [ModerationRulePlace.CREATIVE] as never,
        },
        '7',
      );
      expect(creativeOnly).toMatchObject({
        places: [ModerationRulePlace.CREATIVE],
        createdBy: '7',
      });
      const product = await rules.createCheck(
        { title: 'Sharh to‘qilmagan', scope: ModerationCheckScope.ALL },
        '7',
      );
      expect(product.places).toEqual([ModerationRulePlace.PRODUCT]);
      await expect(
        rules.createCheck(
          {
            title: 'x',
            scope: ModerationCheckScope.ALL,
            places: ['EMAIL'] as never,
          },
          '7',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      const id = await newProduct();
      // kreativ bandi talab qilinmaydi — faqat mahsulot bandi
      const error = await reject400(products.adminApprove(id, '7', []));
      expect(error.details).toEqual([
        expect.objectContaining({ itemId: product.id }),
      ]);
      // joylar tahrirlanadi: mahsulot bandi endi faqat sahifada — tasdiq ochiladi
      await rules.updateCheck(
        product.id,
        { places: [ModerationRulePlace.LANDING] as never },
        '7',
      );
      await expect(products.adminApprove(id, '7', [])).resolves.toMatchObject({
        status: ProductStatus.ACTIVE,
      });
    });

    it('tizim bandi: o‘chirilmaydi, doirasi o‘zgarmaydi; matni tahrirlanadi', async () => {
      const id = await notMedicineId();
      await expect(rules.deleteCheck(id)).rejects.toBeInstanceOf(
        ConflictException,
      );
      await expect(
        rules.updateCheck(id, { scope: ModerationCheckScope.ALL }),
      ).rejects.toBeInstanceOf(ConflictException);
      const original = await ds
        .getRepository(ModerationCheckItem)
        .findOneByOrFail({ id });
      // PRODUCT siz band BAD tasdig‘ida majburiy bo‘lmay qolardi
      await expect(
        rules.updateCheck(id, { places: [ModerationRulePlace.CREATIVE] }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        rules.updateCheck(id, {
          places: [ModerationRulePlace.PRODUCT, ModerationRulePlace.LANDING],
        }),
      ).resolves.toMatchObject({
        places: [ModerationRulePlace.PRODUCT, ModerationRulePlace.LANDING],
      });
      await expect(
        rules.updateCheck(id, {
          title: 'Sahifada «Dori vositasi emas» yozuvi',
        }),
      ).resolves.toMatchObject({
        title: 'Sahifada «Dori vositasi emas» yozuvi',
        scope: ModerationCheckScope.BAD,
      });
      await ds.getRepository(ModerationCheckItem).save(original);
    });

    it('TC3: sotuvchi qoidalari — faol bandlar va taqiqlangan ro‘yxat (o‘chirilganlarsiz), oxirgi o‘zgarish vaqti', async () => {
      const cat = await categories.create({ name: `Qurol ${seq}` } as never);
      const kept = await rules.createBanned({
        name: 'Sovuq qurol',
        reason: 'Litsenziya talab qilinadi',
        sourceDocument: 'EQ-10, 5-band',
        categoryId: String(cat.id),
      });
      const removed = await rules.createBanned({
        name: 'Tamaki',
        reason: 'Reklama taqiqlangan',
        sourceDocument: 'EQ-10, 7-band',
      });
      await rules.deleteBanned(removed.id);
      await rules.createCheck({
        title: 'Sharhlar ishlatilmagan',
        description: 'Mijoz sharhlari\nreklamada ishlatilmaydi',
        scope: ModerationCheckScope.BAD,
      });
      const view = await rules.adRules();
      expect(view.banned).toEqual([
        {
          name: kept.name,
          reason: 'Litsenziya talab qilinadi',
          sourceDocument: 'EQ-10, 5-band',
          categoryName: `Qurol ${seq}`,
        },
      ]);
      expect(view.checklist).toEqual([
        expect.objectContaining({ title: '«Dori vositasi emas» yozuvi bor' }),
        {
          title: 'Sharhlar ishlatilmagan',
          description: 'Mijoz sharhlari\nreklamada ishlatilmaydi',
          scope: ModerationCheckScope.BAD,
        },
      ]);
      expect(Date.parse(view.updatedAt!)).toBeGreaterThan(Date.now() - 60_000);
      // javobda ichki maydonlar (ID, kim) yo‘q
      expect(JSON.stringify(view)).not.toMatch(/"id"|createdBy|deleted/);
    });

    it('TC4: toifa taqiqlandi → yangi mahsulot (ichki toifada ham) moderatsiyada belgi bilan; yozuv o‘chirilsa belgi yo‘qoladi', async () => {
      const parent = await categories.create({
        name: `Pirotexnika ${seq}`,
      } as never);
      const child = await categories.create({
        name: `Mushaklar ${seq}`,
        parentId: String(parent.id),
      } as never);
      const before = await newProduct({ categoryId: String(child.id) });
      expect((await products.adminGet(before)).banned).toBeNull();

      const ban = await rules.createBanned({
        name: 'Pirotexnika vositalari',
        reason: 'Maxsus ruxsatnoma',
        sourceDocument: 'EQ-10, 3-band',
        categoryId: String(parent.id),
      });
      const fresh = await newProduct({ categoryId: String(child.id) });
      const other = await newProduct();
      const page = await products.adminList({
        status: ProductStatus.PENDING_REVIEW,
        limit: 100,
      } as never);
      const byId = new Map(page.items.map((p) => [String(p.id), p]));
      const mark = {
        id: ban.id,
        name: 'Pirotexnika vositalari',
        reason: 'Maxsus ruxsatnoma',
        categoryId: String(parent.id),
      };
      expect(byId.get(fresh)?.banned).toEqual(mark);
      expect(byId.get(before)?.banned).toEqual(mark);
      expect(byId.get(other)?.banned).toBeNull();
      expect((await products.adminGet(fresh)).banned).toEqual(mark);

      await rules.deleteBanned(ban.id);
      expect((await products.adminGet(fresh)).banned).toBeNull();
    });
  },
);
