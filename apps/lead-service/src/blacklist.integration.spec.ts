import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  FraudActionType,
  LeadRejectReason,
  LeadSource,
  LeadStatus,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { BlacklistService } from './blacklist.service';
import {
  BlacklistRelease,
  Lead,
  LeadAttempt,
  LeadHistory,
  OfferContent,
  Stream,
} from './entities';
import { FraudService } from './fraud.service';
import { LeadAddressService } from './lead-address.service';
import { LeadCardService } from './lead-card.service';
import { LeadIntakeService } from './lead-intake.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const PHONE = '+998977654321';

/**
 * BE-64 (TC5): qora ro‘yxat yozuvlari va qo‘lda chiqarish — haqiqiy lid qabuli (BE-12), firibgarlik choralari (BE-35)
 * va lid kartasi bilan. Qoida o‘zgarmaydi: 2 marta rad etgan raqam — qora ro‘yxatda.
 */
describeWithPostgres('BE-64 qora ro‘yxat (PostgreSQL)', () => {
  let testDb: LeadTestDb;
  let db: DataSource;
  /** Oldingi (rad etilgan) lidlar sahifasi: LANDING lidi sahifasiz yozilmaydi. */
  let baseStreamId: string;
  const geo = {
    ok: true,
    regionSoato: '1726',
    regionName: 'Toshkent shahri',
    districtSoato: '1726266',
    districtName: 'Yunusobod tumani',
    elchiRegionId: '1',
    elchiDistrictId: '10',
  };
  const catalog = {
    get: jest.fn(async (productId: string) => offerSnapshot(productId)),
    list: jest.fn(async () => []),
  };
  const fraud = () => new FraudService(db);
  const blacklist = () => new BlacklistService(db);
  const intake = () =>
    new LeadIntakeService(
      db,
      db.getRepository(Stream),
      catalog as never,
      new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never),
      new ConfigService({
        LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
      }),
      undefined,
      undefined,
      fraud(),
    );
  const card = (lead: Lead) =>
    new LeadCardService(
      db.getRepository(Lead),
      db.getRepository(LeadAttempt),
      db.getRepository(LeadHistory),
      db.getRepository(OfferContent),
      catalog as never,
      { send: jest.fn(() => throwError(() => new Error('yo‘q'))) } as never,
      { send: jest.fn(() => throwError(() => new Error('yo‘q'))) } as never,
    ).build(lead);
  const stream = (code: string, productId: string) =>
    db.getRepository(Stream).save({
      code,
      affiliateId: '77',
      productId,
      salePrice: '262000',
    });
  const submit = (code: string, ip: string) =>
    intake().create({
      lead: {
        code,
        name: 'Gulchehra',
        phone: PHONE,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
        consentVersion: '2026-11-16',
      } as never,
      ip,
      userAgent: 'Mozilla/5.0',
    });
  const rejected = (productId: string, phoneE164 = PHONE) =>
    db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: baseStreamId,
        affiliateId: '77',
        productId,
        name: 'Gulchehra',
        phoneE164,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '262000',
        status: LeadStatus.REJECTED,
        rejectReason: LeadRejectReason.OTHER,
      }),
    );
  const reload = (id: string) => db.getRepository(Lead).findOneByOrFail({ id });
  const blacklistNote = (leadId: string) =>
    db.getRepository(LeadHistory).findOneBy({ leadId, field: 'blacklist' });
  const blacklistActions = async () =>
    (await fraud().actions({})).items.filter(
      (a) => a.action === FraudActionType.BLACKLIST,
    );

  beforeAll(async () => {
    testDb = await openLeadTestDb(testDatabaseUrl!);
    db = testDb.db;
  });

  afterAll(() => testDb?.close());

  beforeEach(async () => {
    await truncateLead(db);
    baseStreamId = (await stream('bl6400', '600')).id;
  });

  it('TC5: raqam chiqarildi → yangi lid odatdagidek navbatda (belgisiz), chiqarish yozuvi va lid tarixida izoh', async () => {
    const s1 = await stream('bl6401', '501');
    const s2 = await stream('bl6402', '502');
    const first = await rejected('601');
    const second = await rejected('602');
    await rejected('603', '+998901112233'); // boshqa raqam — bir marta, ro‘yxatda emas

    // qora ro‘yxatdagi raqamdan lid — BE-12/BE-35 belgisi (qoida o‘zgarmagan)
    const marked = await submit(s1.code, '198.51.100.1');
    expect(await blacklistNote(marked.leadId)).toMatchObject({
      newValue: { rejections: 2 },
    });
    expect((await card(await reload(marked.leadId))).blacklistRejections).toBe(
      2,
    );
    expect(await blacklistActions()).toHaveLength(1);

    const page = await blacklist().list({});
    expect(page).toMatchObject({ total: 1, page: 1, limit: 20, totalPages: 1 });
    expect(page.items).toEqual([
      {
        leadId: second.id,
        phoneMasked: '****4321',
        customerName: 'Gulchehra',
        rejections: 2,
        rejectedLeadIds: [first.id, second.id],
        lastRejectedAt: expect.any(String),
      },
    ]);
    expect(JSON.stringify(page)).not.toContain(PHONE);
    // aniq raqam bo‘yicha qidirish
    expect((await blacklist().list({ phone: PHONE })).total).toBe(1);
    expect((await blacklist().list({ phone: '+998901112233' })).total).toBe(0);

    const released = await blacklist().release(
      second.id,
      '7',
      '  Mijoz qo‘ng‘iroq qildi: rad etishlar xato kiritilgan ',
    );
    expect(released).toMatchObject({
      leadId: second.id,
      phoneMasked: '****4321',
      rejections: 2,
      releasedLeadIds: [first.id, second.id],
      reason: 'Mijoz qo‘ng‘iroq qildi: rad etishlar xato kiritilgan',
    });
    expect(await db.getRepository(BlacklistRelease).find()).toEqual([
      expect.objectContaining({
        phoneE164: PHONE,
        leadId: second.id,
        leadIds: [first.id, second.id],
        actorId: '7',
      }),
    ]);
    expect(
      await db
        .getRepository(LeadHistory)
        .findOneByOrFail({ leadId: second.id, field: 'blacklist_release' }),
    ).toMatchObject({
      actorId: '7',
      fromStatus: LeadStatus.REJECTED,
      toStatus: LeadStatus.REJECTED,
    });
    expect((await blacklist().list({})).total).toBe(0);
    expect(await intake().rejectionsOf(db.manager, PHONE)).toBe(0);
    // oldingi lid kartasida ham belgi yo‘q (hisob bitta)
    expect(
      (await card(await reload(marked.leadId))).blacklistRejections,
    ).toBeNull();

    // chiqarilgan raqamdan yangi lid — odatdagidek navbatda: belgisiz, yangi chora yozuvisiz
    const fresh = await submit(s2.code, '198.51.100.2');
    const lead = await reload(fresh.leadId);
    expect(lead).toMatchObject({
      status: LeadStatus.NEW,
      reviewReason: null,
      operatorId: null,
      mergedIntoId: null,
    });
    expect(lead.nextAttemptAt!.getTime()).toBeLessThanOrEqual(
      Date.now() + 1_000,
    );
    expect(await blacklistNote(fresh.leadId)).toBeNull();
    expect((await card(lead)).blacklistRejections).toBeNull();
    expect(await blacklistActions()).toHaveLength(1);
  });

  it('chiqarilgandan keyin yana 2 marta rad etsa — qayta qora ro‘yxatda, chora yana yoziladi (qoida o‘zgarmaydi)', async () => {
    const s1 = await stream('bl6411', '501');
    const s2 = await stream('bl6412', '502');
    await rejected('601');
    const second = await rejected('602');
    await submit(s1.code, '198.51.100.1');
    await blacklist().release(second.id, '7', 'Xato kiritilgan');

    const a = await rejected('604');
    expect(await intake().rejectionsOf(db.manager, PHONE)).toBe(1);
    expect((await blacklist().list({})).total).toBe(0);
    const b = await rejected('605');
    const again = await submit(s2.code, '198.51.100.3');
    expect(await blacklistNote(again.leadId)).toMatchObject({
      newValue: { rejections: 2 },
    });
    expect(await blacklistActions()).toHaveLength(2);
    expect((await blacklist().list({})).items).toEqual([
      expect.objectContaining({
        leadId: b.id,
        rejections: 2,
        rejectedLeadIds: [a.id, b.id],
      }),
    ]);
  });

  it('xatolar: ro‘yxatda bo‘lmagan raqam — 409, yo‘q lid — 404, sababsiz — 400', async () => {
    const once = await rejected('601');
    await expect(
      blacklist().release(once.id, '7', 'Sabab'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      blacklist().release('999999', '7', 'Sabab'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await rejected('602');
    await expect(
      blacklist().release(once.id, '7', '   '),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      blacklist().list({ phone: '998977654321' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await db.getRepository(BlacklistRelease).count()).toBe(0);
  });

  it('ro‘yxat sahifalanadi: oxirgi rad etilgani oldin', async () => {
    const phones = ['+998931000001', '+998931000002', '+998931000003'];
    for (const phone of phones) {
      await rejected('601', phone);
      await rejected('602', phone);
    }
    const first = await blacklist().list({ page: 1, limit: 2 });
    expect(first).toMatchObject({ total: 3, totalPages: 2 });
    expect(first.items.map((i) => i.phoneMasked)).toEqual([
      '****0003',
      '****0002',
    ]);
    const second = await blacklist().list({ page: 2, limit: 2 });
    expect(second.items.map((i) => i.phoneMasked)).toEqual(['****0001']);
  });
});
