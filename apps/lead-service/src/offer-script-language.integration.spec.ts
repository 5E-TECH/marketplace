import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CatalogOfferSnapshot,
  CheckoutDeliveryDestination,
  IDENTITY_USER_NAMES,
  LeadSource,
  LeadStatus,
  Role,
  UpdateOfferContentDto,
  UserLanguage,
  UserNameRow,
} from '@app/common';
import { LEAD_DB } from './database';
import {
  Lead,
  LeadAttempt,
  LeadHistory,
  OfferContent,
  Stream,
} from './entities';
import { LeadCardService } from './lead-card.service';
import { OfferService } from './offer.service';
import { UserNamesClient } from './user-names.client';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** lead sxemasini qayta yaratadigan integratsiya testlari ketma-ket (BE-31). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;

const UZ_501 = 'Assalomu alaykum! Simsiz quloqchin buyurtmangiz bo‘yicha…';
const RU_501 = 'Здравствуйте! Звоню по вашему заказу беспроводных наушников…';
const UZ_502 = 'Assalomu alaykum! Choynak buyurtmangiz bo‘yicha…';

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    return (error as HttpException).getStatus();
  }
  throw new Error('xato kutilgan edi');
}

/**
 * BE-90 (OPR-10) haqiqiy PostgreSQL da: offerda ikki skript (uz `call_script`, ru `call_script_ru`), lid kartasi lid
 * operatorining profil tilida (identity ism RPC si — fake), ru bo‘sh — uz; OPR-10 bayrog‘i bilan faol offerda
 * skriptni bo‘shatib saqlash — 400.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test jest offer-script-language.integration --runInBand
 */
describeWithPostgres('BE-90 offer skripti operator tilida (PostgreSQL)', () => {
  let db: DataSource;
  let lock: Client | undefined;
  let catalog: Record<string, CatalogOfferSnapshot>;
  /** identity dagi profil tillari (operator ID → til); fake ism RPC si shundan javob beradi. */
  const languages: Record<string, UserLanguage> = {};
  let identityDown = false;
  const identity = {
    send: jest.fn((pattern: { cmd: string }, data: { ids: string[] }) => {
      if (identityDown) return throwError(() => new Error('identity yo‘q'));
      expect(pattern).toEqual({ cmd: IDENTITY_USER_NAMES });
      return of(
        data.ids.map((id): UserNameRow => ({
          id,
          name: `Operator ${id}`,
          role: Role.OPERATOR_LEAD,
          language: languages[id] ?? UserLanguage.UZ,
        })),
      );
    }),
  };
  const offer = (
    productId: string,
    over: Partial<CatalogOfferSnapshot> = {},
  ): CatalogOfferSnapshot => ({
    productId,
    name: `Tovar ${productId}`,
    subtitle: null,
    description: null,
    images: [],
    videoUrl: null,
    categoryId: null,
    categoryName: null,
    attributes: [],
    weightGrams: 300,
    isBad: false,
    cpaAvailable: true,
    withdrawn: false,
    approvedPrice: 100_000,
    maxSalePrice: null,
    affiliateFee: 25_000,
    centerDeliveryFee: 30_000,
    addressDeliveryFee: 50_000,
    stock: 10,
    creatives: [],
    upsellProductId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...over,
  });
  let catalogDown = false;
  const catalogFake = {
    get: jest.fn(async (id: string) => {
      if (catalogDown) throw new Error('katalog yo‘q');
      return catalog[String(id)] ?? null;
    }),
    list: jest.fn(async () => []),
  };
  /** `null` — ismlar mijozi umuman yo‘q (modulda ixtiyoriy). */
  const cards = (
    names: UserNamesClient | null = new UserNamesClient(identity as never),
  ) =>
    new LeadCardService(
      db.getRepository(Lead),
      db.getRepository(LeadAttempt),
      db.getRepository(LeadHistory),
      db.getRepository(OfferContent),
      catalogFake as never,
      {
        send: () => of({ deliveryFee: 30_000, deliveryMode: 'PARTIAL' }),
      } as never,
      { send: () => of([]) } as never,
      names ?? undefined,
    );
  const offers = (flag?: string) =>
    new OfferService(
      db.getRepository(Lead),
      db.getRepository(OfferContent),
      catalogFake as never,
      {} as never, // statistika bu yerda kerak emas
      new ConfigService(
        flag === undefined ? {} : { OFFER_SCRIPTS_REQUIRED: flag },
      ),
    );
  const content = (
    over: Partial<UpdateOfferContentDto> = {},
  ): UpdateOfferContentDto => ({
    highlights: [],
    boxContents: [],
    ...over,
  });
  let phone = 0;
  const streams: Record<string, string> = {};
  const mkLead = (operatorId: string | null, productId = '501') =>
    db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: streams[productId],
        affiliateId: '77',
        productId,
        name: 'Aziza',
        phoneE164: `+99891${String(9000000 + phone++).padStart(7, '0')}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status: operatorId ? LeadStatus.BOOKED : LeadStatus.NEW,
        operatorId,
        bookedUntil: operatorId ? new Date(Date.now() + 10 * 60_000) : null,
      }),
    );
  const scriptRow = (productId: string) =>
    db.getRepository(OfferContent).findOneByOrFail({ productId });

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [LEAD_SCHEMA_TEST_LOCK]);
    db = new DataSource({
      type: 'postgres',
      url,
      schema: 'lead',
      entities: LEAD_DB.entities,
      migrations: LEAD_DB.migrations,
      synchronize: false,
      logging: false,
    });
    await db.initialize();
    await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
    await db.query('CREATE SCHEMA lead');
    await db.runMigrations();
    for (const productId of ['501', '502', '503'])
      streams[productId] = (
        await db.getRepository(Stream).save({
          code: `s${productId}`,
          affiliateId: '77',
          productId,
          salePrice: '189000',
        })
      ).id;
  }, 300_000);

  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (lock) {
      await lock
        .query('SELECT pg_advisory_unlock($1)', [LEAD_SCHEMA_TEST_LOCK])
        .catch(() => undefined);
      await lock.end();
    }
  });

  beforeEach(() => {
    catalog = {
      '501': offer('501'),
      '502': offer('502'),
      '503': offer('503'),
      '504': offer('504', { cpaAvailable: false }),
    };
    catalogDown = false;
    identityDown = false;
    languages['41'] = UserLanguage.RU;
    languages['42'] = UserLanguage.UZ;
  });

  it('har offerda ikki skript saqlanadi: callScriptRu alohida, berilmasa o‘zgarmaydi, bo‘sh — o‘chiriladi', async () => {
    const saved = await offers().updateContent(
      '501',
      '1',
      content({ callScript: ` ${UZ_501} `, callScriptRu: RU_501 }),
    );
    expect(saved).toMatchObject({
      productId: '501',
      callScript: UZ_501,
      callScriptRu: RU_501,
      bothScriptsRequired: false,
    });
    // ru berilmasa — o‘zgarmaydi (eski FE faqat callScript yuboradi)
    await offers().updateContent(
      '501',
      '1',
      content({ callScript: UZ_501, highlights: ['Bluetooth'] }),
    );
    expect(await scriptRow('501')).toMatchObject({
      callScript: UZ_501,
      callScriptRu: RU_501,
    });
    await expect(offers().getContent('501')).resolves.toMatchObject({
      callScriptRu: RU_501,
      highlights: ['Bluetooth'],
    });
    // faqat o‘zbekcha (ru — probel: bo‘sh)
    await offers().updateContent(
      '502',
      '1',
      content({ callScript: UZ_502, callScriptRu: '   ' }),
    );
    expect(await scriptRow('502')).toMatchObject({
      callScript: UZ_502,
      callScriptRu: null,
    });
    await expect(offers().getContent('599')).resolves.toMatchObject({
      callScript: null,
      callScriptRu: null,
    });
  });

  it('TC1: admin rus skriptini yozdi → ru operator kartasida rus matni', async () => {
    const lead = await mkLead('41', '501');
    await expect(cards().forOperator('41', lead.id)).resolves.toMatchObject({
      callScript: RU_501,
      callScriptLanguage: UserLanguage.RU,
      operatorLanguage: UserLanguage.RU,
    });
  });

  it('uz operator — o‘zbekcha (rus skripti bo‘lsa ham)', async () => {
    const lead = await mkLead('42', '501');
    await expect(cards().forOperator('42', lead.id)).resolves.toMatchObject({
      callScript: UZ_501,
      callScriptLanguage: UserLanguage.UZ,
      operatorLanguage: UserLanguage.UZ,
    });
  });

  it('TC2: ru bo‘sh → uz matni (operator tili ru qoladi — FE farqni ko‘radi); skript umuman yo‘q — null', async () => {
    const lead = await mkLead('41', '502');
    await expect(cards().forOperator('41', lead.id)).resolves.toMatchObject({
      callScript: UZ_502,
      callScriptLanguage: UserLanguage.UZ,
      operatorLanguage: UserLanguage.RU,
    });
    const bare = await mkLead('41', '503');
    await expect(cards().forOperator('41', bare.id)).resolves.toMatchObject({
      callScript: null,
      callScriptLanguage: null,
      operatorLanguage: UserLanguage.RU,
    });
  });

  it('TC3: til o‘zgartirildi → keyingi lid kartasi yangi tilda (kesh yo‘q)', async () => {
    languages['43'] = UserLanguage.UZ;
    const first = await mkLead('43', '501');
    await expect(cards().forOperator('43', first.id)).resolves.toMatchObject({
      callScript: UZ_501,
      operatorLanguage: UserLanguage.UZ,
    });
    languages['43'] = UserLanguage.RU; // operator profilda ru tanladi
    const next = await mkLead('43', '501');
    const service = cards();
    await expect(service.forOperator('43', next.id)).resolves.toMatchObject({
      callScript: RU_501,
      callScriptLanguage: UserLanguage.RU,
      operatorLanguage: UserLanguage.RU,
    });
    languages['43'] = UserLanguage.UZ; // admin qaytardi — shu servis nusxasida ham darhol
    await expect(service.forOperator('43', next.id)).resolves.toMatchObject({
      callScript: UZ_501,
      operatorLanguage: UserLanguage.UZ,
    });
  });

  it('identity javob bermasa yoki ismlar mijozi yo‘q — uz (karta baribir ochiladi)', async () => {
    const lead = await mkLead('41', '501');
    identityDown = true;
    await expect(cards().forOperator('41', lead.id)).resolves.toMatchObject({
      callScript: UZ_501,
      callScriptLanguage: UserLanguage.UZ,
      operatorLanguage: UserLanguage.UZ,
    });
    identityDown = false;
    await expect(cards(null).forOperator('41', lead.id)).resolves.toMatchObject(
      {
        callScript: UZ_501,
        operatorLanguage: UserLanguage.UZ,
      },
    );
  });

  it('admin lid kartasi (build) — lid operatorining tilida; operatorsiz lid — uz', async () => {
    const held = await mkLead('41', '501');
    await expect(cards().build(held)).resolves.toMatchObject({
      callScript: RU_501,
      operatorLanguage: UserLanguage.RU,
    });
    const fresh = await mkLead(null, '501');
    await expect(cards().build(fresh)).resolves.toMatchObject({
      callScript: UZ_501,
      operatorLanguage: UserLanguage.UZ,
    });
  });

  describe('OPR-10 bayrog‘i (OFFER_SCRIPTS_REQUIRED)', () => {
    it('yoqilganda faol offerda ru bo‘sh — 400, saqlanmaydi; uz bo‘shatish ham 400', async () => {
      expect(
        await statusOf(
          offers('on').updateContent(
            '502',
            '1',
            content({ callScript: 'Yangi matn', highlights: ['x'] }),
          ),
        ),
      ).toBe(400);
      expect(await scriptRow('502')).toMatchObject({
        callScript: UZ_502,
        callScriptRu: null,
        highlights: [],
      });
      expect(
        await statusOf(
          offers('true').updateContent(
            '501',
            '1',
            content({ callScript: '', callScriptRu: RU_501 }),
          ),
        ),
      ).toBe(400);
      expect(await scriptRow('501')).toMatchObject({ callScript: UZ_501 });
    });

    it('yoqilganda ikkala skript bilan — saqlanadi; javobda bothScriptsRequired', async () => {
      await expect(
        offers('on').updateContent(
          '502',
          '1',
          content({
            callScript: UZ_502,
            callScriptRu: 'Здравствуйте! Чайник…',
          }),
        ),
      ).resolves.toMatchObject({
        callScriptRu: 'Здравствуйте! Чайник…',
        bothScriptsRequired: true,
      });
      await expect(offers('on').getContent('502')).resolves.toMatchObject({
        bothScriptsRequired: true,
      });
      // keyingi testlar uchun 502 — yana faqat o‘zbekcha
      await offers().updateContent(
        '502',
        '1',
        content({ callScript: UZ_502, callScriptRu: null }),
      );
    });

    it('faol bo‘lmagan offerga skriptlar bosqichma-bosqich yoziladi; katalog javob bermasa ham saqlanadi', async () => {
      await expect(
        offers('on').updateContent(
          '504',
          '1',
          content({ callScript: 'Faqat uz' }),
        ),
      ).resolves.toMatchObject({ callScript: 'Faqat uz', callScriptRu: null });
      catalogDown = true;
      await expect(
        offers('on').updateContent(
          '503',
          '1',
          content({ callScript: 'Faqat uz' }),
        ),
      ).resolves.toMatchObject({ callScript: 'Faqat uz' });
    });

    it('o‘chiq (sukut yoki off) — faol offerda ham ru siz saqlanadi', async () => {
      for (const flag of [undefined, 'off', 'false', ''])
        await expect(
          offers(flag).updateContent(
            '502',
            '1',
            content({ callScript: UZ_502 }),
          ),
        ).resolves.toMatchObject({
          callScript: UZ_502,
          callScriptRu: null,
          bothScriptsRequired: false,
        });
    });
  });
});
