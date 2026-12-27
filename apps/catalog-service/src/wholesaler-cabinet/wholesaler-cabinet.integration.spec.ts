import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AdminProductsQueryDto,
  DeliveryDisplayMode,
  ProductStatus,
  Role,
  ShopStatus,
  tashkentDate,
  WholesalerDocumentKind,
  WholesalerLegalType,
  WholesalerProductTab,
} from '@app/common';
import { CATALOG_DB } from '../database';
import { Category } from '../entities/category.entity';
import { Product } from '../entities/product.entity';
import { ProductVariant } from '../entities/product-variant.entity';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
  PricePolicyScope,
} from '../entities/pricing.entity';
import { Shop } from '../entities/shop.entity';
import { PricingService } from '../pricing.service';
import { ProductService } from '../product.service';
import { ModerationRulesService } from '../moderation-rules.service';
import {
  BannedItem,
  ModerationCheckItem,
} from '../entities/moderation-rules.entity';
import { WholesalerService } from '../wholesaler.service';
import { WholesalerCabinetService } from './wholesaler-cabinet.service';
import { ProductCertificateService } from '../product-certificate/product-certificate.service';
import { wholesalerContractPdf } from './wholesaler-contract-pdf';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** catalog sxemasiga tegadigan spec’lar bilan bir xil qulf. */
const CATALOG_SCHEMA_TEST_LOCK = 2_304_004;

const PROFILE = {
  name: 'Termos Savdo MChJ',
  legalType: WholesalerLegalType.LEGAL_ENTITY,
  tin: '305999001',
  bankName: 'Ipotekabank',
  bankAccount: '20208000900999000001',
  bankMfo: '00873',
  address: 'Toshkent, Yunusobod 4',
};
const PRODUCT = {
  name: 'Termos 1 l',
  imageUrl: 'https://cdn.example.com/t.jpg',
  basePrice: 140_000,
  affiliateFee: 65_000,
  weightGrams: 450,
  lengthMm: 200,
  widthMm: 120,
  heightMm: 80,
};

/**
 * BE-30 haqiqiy PostgreSQL da: optovik o‘zi ro‘yxatdan o‘tadi (PENDING, elektron shartnoma), admin tasdiqlaydi,
 * admin kiritgan optovikka kabinet egasi bog‘lanadi; shartnomasiz mahsulot — 403 (TC1); narx hisobi o‘z mahsulotiga
 * 2.3 jadvali qiymatlari, boshqa optovikniki — 403 (TC6); hujjat yozuvi faqat o‘z yopiq papkasidan.
 */
describeWithPostgres('BE-30 optovik kabineti — catalog (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let cabinet: WholesalerCabinetService;
  let wholesalers: WholesalerService;
  let products: ProductService;
  let pricing: PricingService;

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
    const emitter = { emit: () => of(undefined) } as never;
    wholesalers = new WholesalerService(ds.getRepository(Shop));
    products = new ProductService(
      ds.getRepository(Product),
      ds.getRepository(Shop),
      ds.getRepository(Category),
      ds.getRepository(ProductVariant),
      emitter,
      new ModerationRulesService(
        ds.getRepository(BannedItem),
        ds.getRepository(ModerationCheckItem),
        ds.getRepository(Category),
      ),
    );
    pricing = new PricingService(
      ds.getRepository(Product),
      ds.getRepository(PricePolicy),
      ds.getRepository(ElchiTariffEntity),
      ds.getRepository(PriceDecision),
    );
    cabinet = new WholesalerCabinetService(
      ds.getRepository(Shop),
      ds.getRepository(Product),
      ds,
      products,
      pricing,
    );
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS catalog CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('o‘zi ro‘yxatdan o‘tish: PENDING, elektron shartnoma OPT-E-<id>, takror — o‘sha yozuv; STIR band — 409', async () => {
    await expect(cabinet.tinFree(PROFILE.tin)).resolves.toEqual({
      free: true,
    });
    const created = await cabinet.selfRegister({
      ...PROFILE,
      ownerUserId: '7001',
      phone: '+998901117001',
      contractVersion: '1.0',
    });
    expect(created).toMatchObject({
      status: ShopStatus.PENDING,
      ownerUserId: '7001',
      tin: PROFILE.tin,
      contractNumber: `OPT-E-${created.id}`,
      contractVersion: '1.0',
      phone: '+998901117001',
    });
    expect(created.contractDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(created.contractAcceptedAt).toBeTruthy();
    const again = await cabinet.selfRegister({
      ...PROFILE,
      ownerUserId: '7001',
      phone: '+998901117001',
      contractVersion: '1.0',
    });
    expect(again.id).toBe(created.id);
    await expect(cabinet.tinFree(PROFILE.tin)).resolves.toEqual({
      free: false,
    });
    await expect(
      cabinet.selfRegister({
        ...PROFILE,
        ownerUserId: '7002',
        phone: '+998901117002',
        contractVersion: '1.0',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('admin ko‘rib chiqadi: rad — sabab majburiy; tasdiq — ACTIVE; ikkinchi marta — 409', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999002',
      ownerUserId: '7003',
      phone: '+998901117003',
      contractVersion: '1.0',
    });
    await expect(
      cabinet.review({ wholesalerId: own.id, decision: 'REJECT' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      cabinet.review({ wholesalerId: own.id, decision: 'APPROVE' }),
    ).resolves.toMatchObject({
      status: ShopStatus.ACTIVE,
      moderationNote: null,
    });
    await expect(
      cabinet.review({ wholesalerId: own.id, decision: 'REJECT', note: 'x' }),
    ).rejects.toMatchObject({ status: 409 });
    // eski marketplace do‘koni (PENDING, elektron shartnomasiz) bu yo‘l bilan faollashmaydi
    const [legacy] = (await ds.query(
      `INSERT INTO catalog.shop (owner_user_id, name, slug, status) VALUES (8001, 'Eski', 'eski-8001', 'PENDING') RETURNING id::text`,
    )) as Array<{ id: string }>;
    await expect(
      cabinet.review({ wholesalerId: legacy.id, decision: 'APPROVE' }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rad etilgan ariza STIR ni band qilmaydi: boshqa ariza va admin kiritishi o‘tadi; rad etilgan qayta yuboradi (yana PENDING)', async () => {
    const squatter = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999010',
      ownerUserId: '7060',
      phone: '+998901117060',
      contractVersion: '1.0',
    });
    await cabinet.review({
      wholesalerId: squatter.id,
      decision: 'REJECT',
      note: 'STIR boshqa kompaniyaniki',
    });
    await expect(cabinet.tinFree('305999010')).resolves.toEqual({ free: true });
    const real = await wholesalers.create({
      ...PROFILE,
      tin: '305999010',
      contractNumber: 'K-2026/040',
      contractDate: '2026-11-22',
    });
    expect(real.status).toBe(ShopStatus.ACTIVE);
    // rad etilgan foydalanuvchi o‘z STIR i bilan qayta yuboradi
    const again = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999011',
      ownerUserId: '7060',
      phone: '+998901117060',
      contractVersion: '1.1',
    });
    expect(again).toMatchObject({
      id: squatter.id,
      status: ShopStatus.PENDING,
      tin: '305999011',
      contractVersion: '1.1',
      moderationNote: null,
    });
    // band STIR bilan qayta yuborish — 409
    await cabinet.review({
      wholesalerId: again.id,
      decision: 'REJECT',
      note: 'x',
    });
    await expect(
      cabinet.selfRegister({
        ...PROFILE,
        tin: '305999010',
        ownerUserId: '7060',
        phone: '+998901117060',
        contractVersion: '1.1',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('admin kiritgan optovikka kabinet egasi: egasiz mahsulotlari ham bog‘lanadi; boshqa egaga — 409', async () => {
    const admin = await wholesalers.create({
      ...PROFILE,
      tin: '305999003',
      contractNumber: 'K-2026/030',
      contractDate: '2026-11-20',
    });
    const product = await products.adminCreate(admin.id, {
      ...PRODUCT,
      wholesalerId: admin.id,
    });
    expect(product.ownerUserId).toBeNull();
    const linked = await cabinet.linkOwner({
      wholesalerId: admin.id,
      ownerUserId: '7010',
    });
    expect(linked).toMatchObject({
      ownerUserId: '7010',
      contractVersion: null,
    });
    await expect(
      cabinet.linkOwner({ wholesalerId: admin.id, ownerUserId: '7010' }),
    ).resolves.toMatchObject({ ownerUserId: '7010' });
    await expect(
      cabinet.linkOwner({ wholesalerId: admin.id, ownerUserId: '7011' }),
    ).rejects.toMatchObject({ status: 409 });
    const [row] = (await ds.query(
      'SELECT owner_user_id::text AS owner FROM catalog.product WHERE id = $1',
      [product.id],
    )) as Array<{ owner: string }>;
    expect(row.owner).toBe('7010');
    expect((await cabinet.listProducts('7010')).total).toBe(1);
  });

  it('TC1: shartnomasiz optovik mahsulot taklif qila olmaydi — 403; shartnoma bilan — PENDING_REVIEW, CPA/BAD sukut', async () => {
    const noContract = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999004',
      ownerUserId: '7020',
      phone: '+998901117020',
      contractVersion: '1.0',
    });
    await ds.query(
      `UPDATE catalog.shop SET contract_number = NULL WHERE id = $1`,
      [noContract.id],
    );
    await expect(cabinet.createProduct('7020', PRODUCT)).rejects.toMatchObject({
      status: 403,
    });
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999005',
      ownerUserId: '7021',
      phone: '+998901117021',
      contractVersion: '1.0',
    });
    const created = await cabinet.createProduct('7021', {
      ...PRODUCT,
      isBad: true,
      cpaEnabled: false,
    } as never);
    expect(created).toMatchObject({
      status: ProductStatus.PENDING_REVIEW,
      shopId: own.id,
      ownerUserId: '7021',
      isBad: false,
      cpaEnabled: true,
      affiliateFee: null, // sotuvchi haqini platforma belgilaydi
    });
    await cabinet.review({
      wholesalerId: own.id,
      decision: 'REJECT',
      note: 'STIR mos emas',
    });
    await expect(cabinet.createProduct('7021', PRODUCT)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('TC6: o‘z mahsulotining narx hisobi — tavsiya 251 000, zararsizlik 240 561, chegara 225 206; boshqa optovikniki — 403', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999006',
      ownerUserId: '7030',
      phone: '+998901117030',
      contractVersion: '1.0',
    });
    const product = await cabinet.createProduct('7030', PRODUCT);
    // sotuvchi haqini admin belgilaydi (BE-07 tahriri)
    await products.adminUpdate(String(product.id), { affiliateFee: 65_000 });
    const view = await cabinet.pricingView('7030', String(product.id));
    expect(view.calculation).toMatchObject({
      recommendedBase: 251_000,
      breakevenBase: 240_561,
      hardFloorBase: 225_206,
    });
    expect(view.evaluation.split).toEqual(
      expect.objectContaining({
        wholesaler: expect.any(Number),
        affiliate: expect.any(Number),
        callCenter: expect.any(Number),
        platformService: expect.any(Number),
      }),
    );
    for (const key of ['params', 'tariff', 'modes', 'market', 'marketTotal'])
      expect(view).not.toHaveProperty(key);
    // BE-25: yaxlitlanmagan tavsiya va eng katta haq ham yo‘q (ulardan ichki M va K chiqariladi)
    expect(view.calculation).not.toHaveProperty('recommendedBaseExact');
    expect(view.evaluation).not.toHaveProperty('maxAffiliateFee');
    // bozor narxi (summa, manba, vaqt) optovik mahsulotida ham yo‘q
    await ds.query(
      `UPDATE catalog.product SET market_total = 285000, market_source = 'Uzum Market', market_checked_at = now()
        WHERE id = $1`,
      [product.id],
    );
    const card = await cabinet.getProduct('7030', String(product.id));
    const listed = (await cabinet.listProducts('7030')).items[0];
    for (const key of ['marketTotal', 'marketSource', 'marketCheckedAt']) {
      expect(card).not.toHaveProperty(key);
      expect(listed).not.toHaveProperty(key);
    }
    expect(card).toMatchObject({ basePrice: 140_000 });
    await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999007',
      ownerUserId: '7031',
      phone: '+998901117031',
      contractVersion: '1.0',
    });
    await expect(
      cabinet.pricingView('7031', String(product.id)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      cabinet.getProduct('7031', String(product.id)),
    ).rejects.toMatchObject({ status: 403 });
    expect((await cabinet.variants(own.id)).map((v) => v.productId)).toEqual([
      String(product.id),
    ]);
  });

  it('BE-25 (FE-23 §5): taklif formasida narx hisobi — mahsulotsiz, o‘z mahsuloti hisobi bilan bir xil; kategoriya siyosati qatlami; yo‘q kategoriya — 400', async () => {
    await cabinet.selfRegister({
      ...PROFILE,
      tin: '305998801',
      ownerUserId: '7140',
      phone: '+998901117140',
      contractVersion: '1.0',
    });
    // sotuvchi haqi kiritilmagan mahsulot — hisob tavsiya haq bilan, preview ham shunday
    const product = await cabinet.createProduct('7140', PRODUCT);
    const own = await cabinet.pricingView('7140', String(product.id));
    const preview = await cabinet.pricingPreview('7140', {
      basePrice: PRODUCT.basePrice,
      weightGrams: PRODUCT.weightGrams,
    });
    expect(preview).toEqual({ ...own, productId: null });
    expect(preview.calculation).toMatchObject({
      deliveryMode: DeliveryDisplayMode.PARTIAL,
    });
    expect(preview).not.toHaveProperty('params');
    expect(preview.calculation).not.toHaveProperty('recommendedBaseExact');
    expect(preview.evaluation).not.toHaveProperty('maxAffiliateFee');

    const category = await ds
      .getRepository(Category)
      .save({ name: 'Termoslar', slug: 'termoslar-be25' });
    await pricing.setPolicy(
      PricePolicyScope.CATEGORY,
      String(category.id),
      { deliveryMode: DeliveryDisplayMode.FREE },
      '1',
    );
    const free = await cabinet.pricingPreview('7140', {
      basePrice: PRODUCT.basePrice,
      weightGrams: PRODUCT.weightGrams,
      categoryId: String(category.id),
    });
    expect(free.calculation.deliveryMode).toBe(DeliveryDisplayMode.FREE);
    await expect(
      cabinet.pricingPreview('7140', {
        basePrice: PRODUCT.basePrice,
        weightGrams: PRODUCT.weightGrams,
        categoryId: '999999',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        details: [{ field: 'categoryId', error: expect.any(String) }],
      },
    });
    // optovik yozuvi yo‘q — 404
    await expect(
      cabinet.pricingPreview('7149', { basePrice: 1, weightGrams: 1 }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('BE-25 (FE-23 §3): kabinetda elektron shartnoma — qog‘oz raqami va sanasi saqlanadi; qog‘ozsizga OPT-E-<id> va bugun, keyin mahsulot taklifi ochiladi; to‘xtatilgan — 403', async () => {
    const paper = await wholesalers.create({
      ...PROFILE,
      tin: '305998802',
      contractNumber: 'K-2026/040',
      contractDate: '2026-11-20',
    });
    await cabinet.linkOwner({ wholesalerId: paper.id, ownerUserId: '7150' });
    await expect(
      cabinet.acceptContract({ ownerUserId: '7150', contractVersion: '1.0' }),
    ).resolves.toMatchObject({
      contractNumber: 'K-2026/040',
      contractDate: '2026-11-20',
      contractVersion: '1.0',
      contractAcceptedAt: expect.anything(),
    });

    const bare = await wholesalers.create({
      ...PROFILE,
      tin: '305998803',
      contractNumber: 'K-tmp',
      contractDate: '2026-11-21',
    });
    await ds.query(
      'UPDATE catalog.shop SET contract_number = NULL, contract_date = NULL WHERE id = $1',
      [bare.id],
    );
    await cabinet.linkOwner({ wholesalerId: bare.id, ownerUserId: '7151' });
    await expect(cabinet.createProduct('7151', PRODUCT)).rejects.toMatchObject({
      status: 403,
    });
    const signed = await cabinet.acceptContract({
      ownerUserId: '7151',
      contractVersion: '1.0',
    });
    expect(signed).toMatchObject({
      contractNumber: `OPT-E-${bare.id}`,
      contractDate: tashkentDate(new Date()),
      contractVersion: '1.0',
    });
    await expect(cabinet.createProduct('7151', PRODUCT)).resolves.toMatchObject(
      {
        status: ProductStatus.PENDING_REVIEW,
      },
    );
    // yangi versiya — qayta imzo: raqam va sana o‘zgarmaydi
    await expect(
      cabinet.acceptContract({ ownerUserId: '7151', contractVersion: '1.1' }),
    ).resolves.toMatchObject({
      contractNumber: `OPT-E-${bare.id}`,
      contractVersion: '1.1',
    });

    await ds.query(
      `UPDATE catalog.shop SET status = 'SUSPENDED' WHERE id = $1`,
      [bare.id],
    );
    await expect(
      cabinet.acceptContract({ ownerUserId: '7151', contractVersion: '1.1' }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('hujjat: faqat o‘z yopiq papkasidan; sertifikat — o‘z mahsulotiga; ro‘yxat va kalit', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999008',
      ownerUserId: '7040',
      phone: '+998901117040',
      contractVersion: '1.0',
    });
    const product = await cabinet.createProduct('7040', PRODUCT);
    const base = {
      ownerUserId: '7040',
      fileName: 'guvohnoma.pdf',
      contentType: 'application/pdf',
      size: 1024,
    };
    await expect(
      cabinet.addDocument({
        ...base,
        kind: WholesalerDocumentKind.KYC,
        objectKey: `private/wholesaler/999/00000000-0000-0000-0000-000000000000.pdf`,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      cabinet.addDocument({
        ...base,
        kind: WholesalerDocumentKind.CERTIFICATE,
        objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-000000000001.pdf`,
      }),
    ).rejects.toMatchObject({ status: 400 });
    const kyc = await cabinet.addDocument({
      ...base,
      kind: WholesalerDocumentKind.KYC,
      objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-000000000002.pdf`,
    });
    const cert = await cabinet.addDocument({
      ...base,
      kind: WholesalerDocumentKind.CERTIFICATE,
      productId: String(product.id),
      objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-000000000003.pdf`,
    });
    expect(cert).toMatchObject({
      wholesalerId: own.id,
      productId: String(product.id),
    });
    // qayta tasdiq (javob yetib kelmagan) — o‘sha yozuv, 500 emas
    await expect(
      cabinet.addDocument({
        ...base,
        kind: WholesalerDocumentKind.KYC,
        objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-000000000002.pdf`,
      }),
    ).resolves.toMatchObject({ id: kyc.id });
    expect((await cabinet.listDocuments(own.id)).map((d) => d.id)).toEqual([
      cert.id,
      kyc.id,
    ]);
    await expect(cabinet.getDocument(kyc.id)).resolves.toMatchObject({
      objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-000000000002.pdf`,
    });
  });

  it('BE-144: admin sertifikati — optovik papkasidan; yangisi eskisining o‘rniga; olib tashlash; optovik ro‘yxatida faqat joriysi', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999044',
      ownerUserId: '7044',
      phone: '+998901117044',
      contractVersion: '1.0',
    });
    const product = await cabinet.createProduct('7044', PRODUCT);
    const certs = new ProductCertificateService(ds);
    const productId = String(product.id);
    const file = (n: number) => ({
      productId,
      actorId: '1',
      objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-00000000044${n}.pdf`,
      fileName: `sertifikat-${n}.pdf`,
      contentType: 'application/pdf',
      size: 2048,
    });
    await expect(certs.owner({ productId })).resolves.toEqual({
      productId,
      wholesalerId: own.id,
    });
    await expect(certs.owner({ productId: '999999' })).rejects.toMatchObject({
      status: 404,
    });
    await expect(certs.owner({ productId: 'x' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(certs.current({ productId })).resolves.toBeNull();
    // boshqa optovik papkasidagi fayl — 403
    await expect(
      certs.set({
        ...file(1),
        objectKey: `private/wholesaler/999/00000000-0000-0000-0000-000000000441.pdf`,
      }),
    ).rejects.toMatchObject({ status: 403 });

    const first = await certs.set(file(1));
    expect(first).toMatchObject({
      replaced: 0,
      certificate: {
        productId,
        wholesalerId: own.id,
        fileName: 'sertifikat-1.pdf',
        size: 2048,
      },
    });
    // optovik ham ko‘radi (BE-30 hujjatlar ro‘yxati)
    expect(
      (await cabinet.listDocuments(own.id)).map((d) => d.fileName),
    ).toEqual(['sertifikat-1.pdf']);

    const second = await certs.set(file(2));
    expect(second.replaced).toBe(1);
    await expect(certs.current({ productId })).resolves.toMatchObject({
      documentId: second.certificate.documentId,
      fileName: 'sertifikat-2.pdf',
    });
    expect(
      (await cabinet.listDocuments(own.id)).map((d) => d.fileName),
    ).toEqual(['sertifikat-2.pdf']);
    // eski yozuv tarix uchun qoladi (o‘chirilmaydi)
    await expect(
      cabinet.getDocument(first.certificate.documentId),
    ).resolves.toMatchObject({ fileName: 'sertifikat-1.pdf' });

    await expect(certs.remove({ productId, actorId: '1' })).resolves.toEqual({
      removed: 1,
      fileName: 'sertifikat-2.pdf',
    });
    await expect(certs.current({ productId })).resolves.toBeNull();
    expect(await cabinet.listDocuments(own.id)).toEqual([]);
    // yo‘q bo‘lsa — xato emas
    await expect(certs.remove({ productId, actorId: '1' })).resolves.toEqual({
      removed: 0,
      fileName: null,
    });
    const [audit] = (await ds.query(
      `SELECT count(*)::int AS n FROM catalog.wholesaler_document
        WHERE product_id = $1 AND removed_by = 1`,
      [productId],
    )) as Array<{ n: number }>;
    expect(audit.n).toBe(2);
  });

  /** Servis bergan 400 javobi: `details` maydonlari (RPC orqali gateway javobigacha yetadi). */
  const detailsOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      const e = error as { getStatus(): number; getResponse(): unknown };
      const body = e.getResponse() as { details?: Array<{ field: string }> };
      return {
        status: e.getStatus(),
        fields: (body.details ?? []).map((d) => d.field),
      };
    }
    throw new Error('xato kutilgan edi');
  };

  it('BE-25 (FE-23 §1): rahbar F.I.Sh. — admin kiritish, PATCH (bo‘sh satr — o‘chiradi), ro‘yxat va qayta yuborish; ochiq so‘rovga chiqmaydi', async () => {
    const admin = await wholesalers.create({
      ...PROFILE,
      tin: '305999201',
      contractNumber: 'K-2026/201',
      contractDate: '2026-11-20',
      directorName: '  Karimov Akmal Botirovich ',
    });
    expect(admin).toMatchObject({
      directorName: 'Karimov Akmal Botirovich',
      statusChangedBy: null,
      statusChangedById: null,
      suspendReason: null,
      documentRequest: null,
    });
    expect(admin.statusChangedAt).toEqual(expect.any(String));
    await expect(
      wholesalers.update(admin.id, { directorName: '' }),
    ).resolves.toMatchObject({ directorName: null });
    await expect(
      wholesalers.update(admin.id, { directorName: ' Rahimova Gulnora ' }),
    ).resolves.toMatchObject({ directorName: 'Rahimova Gulnora' });
    // rekvizit (`select: false`) — oddiy o‘qishda (ochiq storefront, mahsulot bog‘lanishi) yo‘q
    const plain = await ds
      .getRepository(Shop)
      .findOne({ where: { id: admin.id } });
    expect(plain).not.toHaveProperty('directorName');
    expect(plain).not.toHaveProperty('suspendReason');
    expect(plain).not.toHaveProperty('statusChangedBy');

    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999202',
      directorName: 'Nazarov Botir',
      ownerUserId: '7201',
      phone: '+998901117201',
      contractVersion: '1.0',
    });
    expect(own).toMatchObject({
      directorName: 'Nazarov Botir',
      statusChangedBy: null,
    });
    // kabinet javobida xodim (holatni o‘zgartirgan) ID si umuman yo‘q
    expect(own).not.toHaveProperty('statusChangedById');
    expect(await cabinet.me('7201')).not.toHaveProperty('statusChangedById');
    await cabinet.review({
      wholesalerId: own.id,
      decision: 'REJECT',
      note: 'STIR mos emas',
      actorId: '901',
    });
    const resubmitted = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999203',
      ownerUserId: '7201',
      phone: '+998901117201',
      contractVersion: '1.0',
    });
    expect(resubmitted).toMatchObject({
      status: ShopStatus.PENDING,
      directorName: null,
    });
    // qayta yuborish — holatni optovikning o‘zi o‘zgartirdi
    await expect(wholesalers.get(own.id)).resolves.toMatchObject({
      statusChangedById: '7201',
    });
  });

  it('BE-25 (FE-25 §8): to‘xtatish — sabab majburiy (400 details[reason]); kim va qachon; o‘sha holat — tarix o‘zgarmaydi; sabab holatsiz — e’tiborsiz; qayta faollashtirish sababni tozalaydi', async () => {
    const created = await wholesalers.create({
      ...PROFILE,
      tin: '305999211',
      contractNumber: 'K-2026/211',
      contractDate: '2026-11-20',
    });
    await expect(
      detailsOf(
        wholesalers.update(created.id, { status: ShopStatus.SUSPENDED }, '901'),
      ),
    ).resolves.toEqual({ status: 400, fields: ['reason'] });
    await expect(
      detailsOf(
        wholesalers.update(
          created.id,
          { status: ShopStatus.SUSPENDED, reason: '   ' },
          '901',
        ),
      ),
    ).resolves.toEqual({ status: 400, fields: ['reason'] });
    // DTO ni chetlab kelgan uzun sabab ustun chegarasiga (500) yetmay to‘xtaydi
    await expect(
      detailsOf(
        wholesalers.update(
          created.id,
          { status: ShopStatus.SUSPENDED, reason: 'x'.repeat(501) },
          '901',
        ),
      ),
    ).resolves.toEqual({ status: 400, fields: ['reason'] });
    await expect(wholesalers.get(created.id)).resolves.toMatchObject({
      status: ShopStatus.ACTIVE,
      statusChangedAt: created.statusChangedAt,
    });
    const suspended = await wholesalers.update(
      created.id,
      { status: ShopStatus.SUSPENDED, reason: ' Sertifikat muddati o‘tgan ' },
      '901',
    );
    expect(suspended).toMatchObject({
      status: ShopStatus.SUSPENDED,
      suspendReason: 'Sertifikat muddati o‘tgan',
      statusChangedById: '901',
    });
    expect(Date.parse(suspended.statusChangedAt!)).toBeGreaterThanOrEqual(
      Date.parse(created.statusChangedAt!),
    );
    // takror o‘sha holat va holatsiz sabab — tarix va sabab o‘zgarmaydi
    for (const dto of [
      { status: ShopStatus.SUSPENDED, reason: 'boshqa sabab' },
      { reason: 'holatsiz sabab' },
    ] as const)
      await expect(
        wholesalers.update(created.id, { ...dto }, '902'),
      ).resolves.toMatchObject({
        suspendReason: 'Sertifikat muddati o‘tgan',
        statusChangedById: '901',
        statusChangedAt: suspended.statusChangedAt,
      });
    const resumed = await wholesalers.update(
      created.id,
      { status: ShopStatus.ACTIVE },
      '903',
    );
    expect(resumed).toMatchObject({
      status: ShopStatus.ACTIVE,
      suspendReason: null,
      statusChangedById: '903',
    });
    // PENDING ariza bu yo‘l bilan faollashmaydi — 409, sabab tekshiruvidan oldin
    const pending = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999212',
      ownerUserId: '7211',
      phone: '+998901117211',
      contractVersion: '1.0',
    });
    await expect(
      wholesalers.update(pending.id, { status: ShopStatus.SUSPENDED }, '901'),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('BE-25 (FE-23 §2): hujjat so‘rash — izoh majburiy, holat PENDING qoladi, takror yangilaydi; yangi KYC hujjat yopadi; tasdiq tozalaydi va holat tarixini yozadi; PENDING bo‘lmasa — 409', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999221',
      ownerUserId: '7221',
      phone: '+998901117221',
      contractVersion: '1.0',
    });
    for (const note of [undefined, '   '])
      await expect(
        detailsOf(
          cabinet.review({
            wholesalerId: own.id,
            decision: 'REQUEST_DOCUMENTS',
            note,
            actorId: '901',
          }),
        ),
      ).resolves.toEqual({ status: 400, fields: ['note'] });
    await expect(
      detailsOf(cabinet.review({ wholesalerId: own.id, decision: 'REJECT' })),
    ).resolves.toEqual({ status: 400, fields: ['note'] });
    const requested = await cabinet.review({
      wholesalerId: own.id,
      decision: 'REQUEST_DOCUMENTS',
      note: ' Guvohnomaning 2-beti ',
      actorId: '901',
    });
    expect(requested).toMatchObject({
      status: ShopStatus.PENDING,
      documentRequest: { note: 'Guvohnomaning 2-beti' },
      statusChangedAt: own.statusChangedAt,
    });
    const mine = await cabinet.me('7221');
    expect(mine.documentRequest).toEqual(requested.documentRequest);
    const again = await cabinet.review({
      wholesalerId: own.id,
      decision: 'REQUEST_DOCUMENTS',
      note: 'Litsenziya ham kerak',
      actorId: '902',
    });
    expect(again.documentRequest!.note).toBe('Litsenziya ham kerak');
    expect(Date.parse(again.documentRequest!.at)).toBeGreaterThanOrEqual(
      Date.parse(requested.documentRequest!.at),
    );
    const [by] = (await ds.query(
      'SELECT document_request_by::text AS by FROM catalog.shop WHERE id = $1',
      [own.id],
    )) as Array<{ by: string }>;
    expect(by.by).toBe('902');
    // optovik yangi KYC hujjat yukladi — so‘rov yopildi
    await cabinet.addDocument({
      ownerUserId: '7221',
      kind: WholesalerDocumentKind.KYC,
      objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-000000000221.pdf`,
      fileName: 'guvohnoma-2.pdf',
      contentType: 'application/pdf',
      size: 2048,
    });
    await expect(cabinet.me('7221')).resolves.toMatchObject({
      status: ShopStatus.PENDING,
      documentRequest: null,
    });
    // yana so‘raldi, keyin tasdiq — so‘rov tozalanadi, kim va qachon yoziladi
    await cabinet.review({
      wholesalerId: own.id,
      decision: 'REQUEST_DOCUMENTS',
      note: 'Yana bitta',
      actorId: '901',
    });
    const approved = await cabinet.review({
      wholesalerId: own.id,
      decision: 'APPROVE',
      actorId: '903',
    });
    expect(approved).toMatchObject({
      status: ShopStatus.ACTIVE,
      documentRequest: null,
      statusChangedById: '903',
    });
    expect(Date.parse(approved.statusChangedAt!)).toBeGreaterThanOrEqual(
      Date.parse(own.statusChangedAt!),
    );
    // tasdiqlangan va admin kiritgan (elektron shartnomasiz) — 409
    const legacy = await wholesalers.create({
      ...PROFILE,
      tin: '305999222',
      contractNumber: 'K-2026/222',
      contractDate: '2026-11-20',
    });
    for (const id of [own.id, legacy.id])
      await expect(
        cabinet.review({
          wholesalerId: id,
          decision: 'REQUEST_DOCUMENTS',
          note: 'x',
        }),
      ).rejects.toMatchObject({ status: 409 });
    await expect(
      cabinet.review({
        wholesalerId: '999999',
        decision: 'REQUEST_DOCUMENTS',
        note: 'x',
      }),
    ).rejects.toMatchObject({ status: 404 });
    // rad etish ham kim va qachonni yozadi
    const other = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999223',
      ownerUserId: '7222',
      phone: '+998901117222',
      contractVersion: '1.0',
    });
    await expect(
      cabinet.review({
        wholesalerId: other.id,
        decision: 'REJECT',
        note: 'STIR topilmadi',
        actorId: '904',
      }),
    ).resolves.toMatchObject({
      status: ShopStatus.REJECTED,
      statusChangedById: '904',
    });
  });

  it('BE-25 (FE-23 §2): «Admin ko‘rgan» — birinchi ochish yoziladi, keyingisi o‘zgartirmaydi; boshqa optovik hujjati — 404', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999231',
      ownerUserId: '7231',
      phone: '+998901117231',
      contractVersion: '1.0',
    });
    const other = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999232',
      ownerUserId: '7232',
      phone: '+998901117232',
      contractVersion: '1.0',
    });
    const doc = await cabinet.addDocument({
      ownerUserId: '7231',
      kind: WholesalerDocumentKind.KYC,
      objectKey: `private/wholesaler/${own.id}/00000000-0000-0000-0000-000000000231.pdf`,
      fileName: 'guvohnoma.pdf',
      contentType: 'application/pdf',
      size: 1024,
    });
    expect(doc.reviewedAt).toBeNull();
    await expect(
      cabinet.markDocumentReviewed({
        wholesalerId: other.id,
        documentId: doc.id,
        reviewerId: '901',
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await cabinet.getDocument(doc.id)).reviewedAt).toBeNull();
    const first = await cabinet.markDocumentReviewed({
      wholesalerId: own.id,
      documentId: doc.id,
      reviewerId: '901',
    });
    expect(first.reviewedAt).toEqual(expect.any(String));
    await expect(
      cabinet.markDocumentReviewed({
        wholesalerId: own.id,
        documentId: doc.id,
        reviewerId: '902',
      }),
    ).resolves.toMatchObject({ reviewedAt: first.reviewedAt });
    const [row] = (await ds.query(
      'SELECT reviewed_by::text AS by FROM catalog.wholesaler_document WHERE id = $1',
      [doc.id],
    )) as Array<{ by: string }>;
    expect(row.by).toBe('901');
    await expect(cabinet.listDocuments(own.id)).resolves.toEqual([
      expect.objectContaining({ id: doc.id, reviewedAt: first.reviewedAt }),
    ]);
    // ko‘rib chiqish belgisi ichki: javobda kim ochgani yo‘q
    expect(first).not.toHaveProperty('reviewedBy');
    await expect(
      cabinet.markDocumentReviewed({
        wholesalerId: own.id,
        documentId: 'abc',
        reviewerId: '901',
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('BE-25 (FE-23 §4): ro‘yxat filtrlari — yorliq, qidiruv (nom, shtrix-kod, SKU), kategoriya; sonlar yorliqsiz, arxiv «Hammasi» da yo‘q; boshqa optovik mahsuloti chiqmaydi', async () => {
    await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999301',
      ownerUserId: '7301',
      phone: '+998901117301',
      contractVersion: '1.0',
    });
    const categories = ds.getRepository(Category);
    const catA = String(
      (await categories.save({ name: 'Idishlar', slug: 'be25-filter-a' })).id,
    );
    const catB = String(
      (await categories.save({ name: 'Termoslar', slug: 'be25-filter-b' })).id,
    );
    const make = async (
      ownerUserId: string,
      name: string,
      status: ProductStatus,
      extra: {
        blocked?: boolean;
        categoryId?: string;
        deleted?: boolean;
      } = {},
    ) => {
      const product = await cabinet.createProduct(ownerUserId, {
        ...PRODUCT,
        name,
      });
      await ds.query(
        `UPDATE catalog.product SET status = $2, is_blocked = $3, category_id = $4, is_deleted = $5 WHERE id = $1`,
        [
          product.id,
          status,
          extra.blocked ?? false,
          extra.categoryId ?? null,
          extra.deleted ?? false,
        ],
      );
      return String(product.id);
    };
    const pending = await make(
      '7301',
      'Termos 500 ml',
      ProductStatus.PENDING_REVIEW,
      { categoryId: catA },
    );
    const active = await make('7301', 'Choynak elektr', ProductStatus.ACTIVE, {
      categoryId: catA,
    });
    const outOfStock = await make(
      '7301',
      'Termos 1 l',
      ProductStatus.OUT_OF_STOCK,
      { categoryId: catB },
    );
    const rejected = await make('7301', 'Krujka', ProductStatus.REJECTED);
    const draft = await make('7301', 'Qoralama termos', ProductStatus.DRAFT);
    const blockedActive = await make('7301', 'Blender', ProductStatus.ACTIVE, {
      blocked: true,
      categoryId: catA,
    });
    const blockedPending = await make(
      '7301',
      'Mikser s_5',
      ProductStatus.PENDING_REVIEW,
      { blocked: true },
    );
    // arxivdagi — to‘xtatilgan bo‘lsa ham «Arxiv»
    const archived = await make('7301', 'Eski termos', ProductStatus.ARCHIVED, {
      blocked: true,
    });
    const percent = await make(
      '7301',
      '50% chegirma idish',
      ProductStatus.PENDING_REVIEW,
    );
    await make('7301', 'O‘chirilgan termos', ProductStatus.PENDING_REVIEW, {
      deleted: true,
    });
    await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999302',
      ownerUserId: '7302',
      phone: '+998901117302',
      contractVersion: '1.0',
    });
    await make('7302', 'Begona termos', ProductStatus.ACTIVE);
    await ds.query(
      `UPDATE catalog.product_variant SET sku = 'trm-500-XL' WHERE product_id = $1`,
      [active],
    );
    await ds.query(
      `UPDATE catalog.product_variant SET barcode = '4780000000017' WHERE product_id = $1`,
      [rejected],
    );
    const ids = async (query: Record<string, unknown>, owner = '7301') =>
      (await cabinet.listProducts(owner, query)).items.map((p) => String(p.id));

    // yorliqsiz — avvalgidek hammasi, arxiv ham (frontend shu ro‘yxatdan nom oladi), yangisi tepada;
    // «Hammasi» soni (counts.ALL) — arxivsiz; sonlar har kalit bilan
    const all = await cabinet.listProducts('7301');
    expect(all.items.map((p) => String(p.id))).toEqual([
      percent,
      archived,
      blockedPending,
      blockedActive,
      draft,
      rejected,
      outOfStock,
      active,
      pending,
    ]);
    expect(all).toMatchObject({ total: 9, page: 1, limit: 20, totalPages: 1 });
    expect(all.counts).toEqual({
      ALL: 8,
      PENDING_REVIEW: 2,
      ACTIVE: 2,
      REJECTED: 1,
      BLOCKED: 2,
      DRAFT: 1,
      ARCHIVED: 1,
    });

    // yorliqlar: ACTIVE — qoldig‘i tugagan ham; BLOCKED — holatdan ustun; har birida to‘xtatilgan yo‘q
    expect(await ids({ status: WholesalerProductTab.ACTIVE })).toEqual([
      outOfStock,
      active,
    ]);
    expect(await ids({ status: WholesalerProductTab.PENDING_REVIEW })).toEqual([
      percent,
      pending,
    ]);
    expect(await ids({ status: WholesalerProductTab.BLOCKED })).toEqual([
      blockedPending,
      blockedActive,
    ]);
    expect(await ids({ status: WholesalerProductTab.REJECTED })).toEqual([
      rejected,
    ]);
    expect(await ids({ status: WholesalerProductTab.DRAFT })).toEqual([draft]);
    expect(await ids({ status: WholesalerProductTab.ARCHIVED })).toEqual([
      archived,
    ]);
    // yorliq sonlarni o‘zgartirmaydi
    const tabbed = await cabinet.listProducts('7301', {
      status: WholesalerProductTab.BLOCKED,
    });
    expect(tabbed.total).toBe(2);
    expect(tabbed.counts).toEqual(all.counts);

    // qidiruv: nom (qismi, katta-kichik harf), sonlar ham shu bo‘yicha
    const termos = await cabinet.listProducts('7301', { q: '  TERMOS ' });
    expect(termos.items.map((p) => String(p.id))).toEqual([
      archived,
      draft,
      outOfStock,
      pending,
    ]);
    expect(termos.counts).toEqual({
      ALL: 3,
      PENDING_REVIEW: 1,
      ACTIVE: 1,
      REJECTED: 0,
      BLOCKED: 0,
      DRAFT: 1,
      ARCHIVED: 1,
    });
    expect(
      await ids({ q: 'termos', status: WholesalerProductTab.ARCHIVED }),
    ).toEqual([archived]);
    // `%` va `_` — oddiy belgi (joker emas): aks holda «Termos 500 ml» ham chiqardi
    expect(await ids({ q: '50%' })).toEqual([percent]);
    expect(await ids({ q: 's_5' })).toEqual([blockedPending]);
    // SKU (qismi) va shtrix-kod (faqat aniq)
    expect(await ids({ q: 'TRM-500' })).toEqual([active]);
    expect(await ids({ q: '4780000000017' })).toEqual([rejected]);
    expect(await ids({ q: '478000' })).toEqual([]);
    // bo‘sh qidiruv — filtrsiz
    expect((await cabinet.listProducts('7301', { q: '   ' })).total).toBe(9);

    // kategoriya — aynan; yorliq bilan birga
    const inA = await cabinet.listProducts('7301', { categoryId: catA });
    expect(inA.items.map((p) => String(p.id))).toEqual([
      blockedActive,
      active,
      pending,
    ]);
    expect(inA.counts).toMatchObject({
      ALL: 3,
      PENDING_REVIEW: 1,
      ACTIVE: 1,
      BLOCKED: 1,
      ARCHIVED: 0,
    });
    expect(
      await ids({ categoryId: catA, status: WholesalerProductTab.ACTIVE }),
    ).toEqual([active]);
    expect(await ids({ categoryId: catB, q: 'choynak' })).toEqual([]);

    // sahifalash
    const second = await cabinet.listProducts('7301', { page: 2, limit: 3 });
    expect(second).toMatchObject({
      total: 9,
      page: 2,
      limit: 3,
      totalPages: 3,
    });
    expect(second.items.map((p) => String(p.id))).toEqual([
      blockedActive,
      draft,
      rejected,
    ]);

    // boshqa optovik: o‘z mahsuloti, sonlari alohida
    expect(await ids({ q: 'begona' })).toEqual([]);
    const other = await cabinet.listProducts('7302');
    expect(other.total).toBe(1);
    expect(other.counts).toMatchObject({
      ALL: 1,
      ACTIVE: 1,
      PENDING_REVIEW: 0,
    });

    // noto‘g‘ri filtr (gateway DTO dan tashqari chaqiruv) — 400 `details`
    for (const [query, field] of [
      [{ status: 'SOLD' }, 'status'],
      [{ q: 'x'.repeat(256) }, 'q'],
      [{ categoryId: 'abc' }, 'categoryId'],
      [{ categoryId: '0' }, 'categoryId'],
    ] as const)
      await expect(
        cabinet.listProducts('7301', query as never),
      ).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field, error: expect.any(String) }] },
      });
    // optovik yozuvi yo‘q — 404 (avvalgidek)
    await expect(cabinet.listProducts('7309')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('BE-25 (FE-23 §4, §7): listPrice — admin ro‘yxatidagi hisob; maxSalePrice — sotuvchi offeridagi (tasdiqsiz null); narx sozlamasi o‘qilmasa — null, ro‘yxat yiqilmaydi', async () => {
    await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999311',
      ownerUserId: '7311',
      phone: '+998901117311',
      contractVersion: '1.0',
    });
    const created = await cabinet.createProduct('7311', PRODUCT);
    const id = String(created.id);
    // tasdiqlanmagan — tavsiya narx, eng yuqori narx yo‘q
    expect(created).toMatchObject({
      listPrice: {
        customer: expect.any(Number),
        recommended: true,
        delivery: expect.any(Number),
        deliveryMode: DeliveryDisplayMode.PARTIAL,
      },
      maxSalePrice: null,
    });
    await products.adminUpdate(id, { affiliateFee: 65_000 });
    const repo = ds.getRepository(Product);
    const before = await cabinet.getProduct('7311', id);
    expect(before.listPrice).toEqual(
      pricing.listPrice(
        await repo.findOneByOrFail({ id }),
        await pricing.context(),
      ),
    );
    expect(before.maxSalePrice).toBeNull();

    // admin narxni tasdiqladi — mijoz narxi tasdiqlangan, eng yuqori narx sotuvchi offeridagi bilan bir xil
    await pricing.decide(id, '1', { price: before.listPrice!.customer });
    const approved = await repo.findOneByOrFail({ id });
    const ctx = await pricing.context();
    const card = await cabinet.getProduct('7311', id);
    expect(card.listPrice).toEqual(pricing.listPrice(approved, ctx));
    expect(card.listPrice).toMatchObject({
      customer: before.listPrice!.customer,
      recommended: false,
    });
    expect(card.maxSalePrice).toBe(
      pricing.offerPricing(approved, ctx).maxSalePrice,
    );
    expect(card.maxSalePrice).toBeGreaterThanOrEqual(
      before.listPrice!.customer,
    );
    const listed = (await cabinet.listProducts('7311')).items[0];
    expect(listed.listPrice).toEqual(card.listPrice);
    expect(listed.maxSalePrice).toBe(card.maxSalePrice);
    // ichki sozlama, tarif, bozor narxi va xodim ID lari yo‘q
    for (const key of [
      'params',
      'tariff',
      'marketTotal',
      'marketSource',
      'marketCheckedAt',
      'statusChangedById',
      'createdById',
    ]) {
      expect(card).not.toHaveProperty(key);
      expect(listed).not.toHaveProperty(key);
    }
    expect(Object.keys(card.listPrice!).sort()).toEqual(
      ['customer', 'deliveryMode', 'delivery', 'recommended'].sort(),
    );

    // sozlama bir so‘rovga bir marta o‘qiladi
    await cabinet.createProduct('7311', { ...PRODUCT, name: 'Termos 2 l' });
    const contextSpy = jest.spyOn(pricing, 'context');
    expect((await cabinet.listProducts('7311')).items).toHaveLength(2);
    expect(contextSpy).toHaveBeenCalledTimes(1);
    contextSpy.mockRestore();

    // sozlama o‘qilmadi — narx maydonlari null, ro‘yxat va karta baribir
    const failing = jest
      .spyOn(pricing, 'context')
      .mockRejectedValue(new Error('sozlama yo‘q'));
    const soft = await cabinet.listProducts('7311');
    expect(soft.total).toBe(2);
    for (const item of soft.items)
      expect(item).toMatchObject({ listPrice: null, maxSalePrice: null });
    await expect(cabinet.getProduct('7311', id)).resolves.toMatchObject({
      listPrice: null,
      maxSalePrice: null,
    });
    failing.mockRestore();
    // bitta mahsulotning eng yuqori narxi hisoblanmadi — faqat u null, mijoz narxi va boshqa qatorlar joyida
    const offerPricing = pricing.offerPricing.bind(pricing);
    const broken = jest
      .spyOn(pricing, 'offerPricing')
      .mockImplementation((product, context) => {
        if (String(product.id) === id) throw new Error('hisoblanmadi');
        return offerPricing(product, context);
      });
    const partial = (await cabinet.listProducts('7311')).items;
    expect(partial).toHaveLength(2);
    expect(partial[1]).toMatchObject({
      id: approved.id,
      maxSalePrice: null,
      listPrice: card.listPrice,
    });
    expect(partial[0].listPrice).not.toBeNull();
    expect(broken).toHaveBeenCalledTimes(2);
    broken.mockRestore();
  });

  it('BE-25 (FE-23 §4, FE-12 §1): holat tarixi — yaratishda yuborilgan vaqt va rol; tasdiq, to‘xtatish, yashirish, qayta yoqish, rad — vaqt va kim; oddiy tahrir yozmaydi; kabinetda xodim ID si yo‘q', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999321',
      ownerUserId: '7321',
      phone: '+998901117321',
      contractVersion: '1.0',
    });
    await cabinet.review({
      wholesalerId: own.id,
      decision: 'APPROVE',
      actorId: '1',
    });
    const created = await cabinet.createProduct('7321', PRODUCT);
    const id = String(created.id);
    expect(created).toMatchObject({
      createdByRole: Role.WHOLESALER,
      submittedAt: expect.any(Date),
      statusChangedAt: expect.any(Date),
    });
    expect(created).not.toHaveProperty('createdById');
    expect(created).not.toHaveProperty('statusChangedById');
    const history = async () =>
      (
        (await ds.query(
          `SELECT created_by::text AS "createdBy", created_by_role AS "createdByRole",
                  status_changed_by::text AS "changedBy", status_changed_at AS "changedAt",
                  submitted_at AS "submittedAt"
             FROM catalog.product WHERE id = $1`,
          [id],
        )) as Array<{
          createdBy: string | null;
          createdByRole: string | null;
          changedBy: string | null;
          changedAt: Date;
          submittedAt: Date | null;
        }>
      )[0];
    const initial = await history();
    expect(initial).toMatchObject({
      createdBy: '7321',
      createdByRole: Role.WHOLESALER,
      changedBy: null,
    });
    expect(initial.submittedAt).toEqual(initial.changedAt);

    // oddiy tahrir — holat vaqti o‘zgarmaydi
    await products.adminUpdate(id, {
      affiliateFee: 65_000,
      mxikCode: '08517001001000000',
      packageCode: '1500012',
    });
    expect(await history()).toEqual(initial);

    const stamps: Array<[string, () => Promise<unknown>, string | null]> = [
      ['tasdiq', () => products.adminApprove(id, '901', []), '901'],
      ['to‘xtatish', () => products.adminSuspend(id, '902'), '902'],
      // ID siz (tizim) — kim null
      ['qayta yoqish', () => products.adminReactivate(id), null],
      [
        'yashirish',
        () => products.adminHide(id, 'Sertifikat muddati tugagan', '903'),
        '903',
      ],
      ['qayta yoqish', () => products.adminReactivate(id, '904'), '904'],
      ['rad', () => products.adminReject(id, 'Rasm sifatsiz', '905'), '905'],
    ];
    let previous = initial.changedAt;
    for (const [step, act, by] of stamps) {
      await act();
      const row = await history();
      expect({ step, by: row.changedBy }).toEqual({ step, by });
      expect(row.changedAt.getTime()).toBeGreaterThan(previous.getTime());
      // yuborilgan vaqt va kiritgan — o‘zgarmaydi
      expect(row.submittedAt).toEqual(initial.submittedAt);
      expect(row.createdBy).toBe('7321');
      previous = row.changedAt;
      if (step === 'yashirish')
        await expect(cabinet.getProduct('7321', id)).resolves.toMatchObject({
          isBlocked: true,
          blockReason: 'Sertifikat muddati tugagan',
          statusChangedAt: row.changedAt,
        });
    }
    // 409 — tarix yozilmaydi
    await expect(products.adminReject(id, 'Yana', '906')).rejects.toMatchObject(
      {
        status: 409,
      },
    );
    expect((await history()).changedBy).toBe('905');

    // kabinet: vaqtlar va rol bor, xodim ID si yo‘q; admin kartasi va ro‘yxatida — ID lar
    const card = await cabinet.getProduct('7321', id);
    expect(card).toMatchObject({
      status: ProductStatus.REJECTED,
      statusChangedAt: previous,
      submittedAt: initial.submittedAt,
      createdByRole: Role.WHOLESALER,
    });
    expect(card).not.toHaveProperty('statusChangedById');
    expect(card).not.toHaveProperty('createdById');
    await expect(products.adminGet(id)).resolves.toMatchObject({
      statusChangedById: '905',
      createdById: '7321',
      createdByRole: Role.WHOLESALER,
    });

    // admin kiritgani — rol JWT dan
    const byAdmin = await products.adminCreate(
      own.id,
      { ...PRODUCT, name: 'Admin termosi', wholesalerId: own.id },
      { id: '900', role: Role.ADMIN },
    );
    const adminPage = await products.adminList(
      Object.assign(new AdminProductsQueryDto(), { shopId: own.id }),
    );
    expect(
      adminPage.items.find((p) => String(p.id) === String(byAdmin.id)),
    ).toMatchObject({
      createdById: '900',
      createdByRole: Role.ADMIN,
      statusChangedById: null,
    });
    const listed = await cabinet.listProducts('7321');
    const mine = listed.items.find((p) => String(p.id) === String(byAdmin.id));
    expect(mine).toMatchObject({ createdByRole: Role.ADMIN });
    for (const item of listed.items) {
      expect(item).not.toHaveProperty('createdById');
      expect(item).not.toHaveProperty('statusChangedById');
    }
  });

  it('shartnoma PDF: rekvizitlar va qabul qilingan versiya matni (kirill ham)', async () => {
    const own = await cabinet.selfRegister({
      ...PROFILE,
      tin: '305999009',
      ownerUserId: '7050',
      phone: '+998901117050',
      contractVersion: '1.0',
    });
    const pdf = await wholesalerContractPdf(await cabinet.me('7050'), {
      type: 'wholesaler-contract' as never,
      version: '1.0',
      effectiveAt: null,
      summary: [],
      sections: [
        { id: '1', title: '1. Предмет', body: 'Komitent tovarni topshiradi.' },
      ],
    });
    expect(pdf.fileName).toBe(`shartnoma-OPT-E-${own.id}.pdf`);
    expect(Buffer.from(pdf.base64, 'base64').subarray(0, 5).toString()).toBe(
      '%PDF-',
    );
  });
});
