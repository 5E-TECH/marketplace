import { DataSource } from 'typeorm';
import {
  AdminStreamStopSource,
  AffiliateStreamStatus,
  LeadSource,
  CheckoutDeliveryDestination,
} from '@app/common';
import { adminStreamFixture } from '../test/admin-stream.fixture';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { Click, Lead, Stream } from './entities';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/** BE-55 — admin sahifalar ro‘yxati va bitta sahifa: filtrlar, sahifalash, to‘xtatish manbai (PostgreSQL). */
describeWithPostgres('BE-55 admin sahifalar ro‘yxati (PostgreSQL)', () => {
  let t: LeadTestDb;
  const db = (): DataSource => t.db;
  const f = adminStreamFixture(db);
  const list = (query: Record<string, unknown> = {}) => f.view().list(query);
  const get = (id: unknown) => f.view().get(id);
  let seq = 0;
  const addLead = (stream: Stream, isDeleted = false) =>
    db()
      .getRepository(Lead)
      .save(
        db()
          .getRepository(Lead)
          .create({
            source: LeadSource.LANDING,
            streamId: stream.id,
            affiliateId: stream.affiliateId,
            productId: stream.productId,
            name: 'Aziza',
            phoneE164: `+99890${String(1000000 + ++seq)}`,
            regionSoato: '1726',
            districtSoato: '1726266',
            addressLine: 'Turkiston ko‘chasi, 27-uy',
            whereDeliver: CheckoutDeliveryDestination.CENTER,
            salePrice: '189000',
            isDeleted,
          }),
      );

  beforeAll(async () => {
    t = await openLeadTestDb(testDatabaseUrl!);
  }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await truncateLead(db());
    f.reset();
  });

  it('filtrlar (sotuvchi, mahsulot, holat, aniq kod), id DESC, o‘chirilgan yo‘q; sanoq, narx, nomlar', async () => {
    const s1 = await f.mkStream('aaaaa1');
    const s2 = await f.mkStream('bbbbb2', '42', '502');
    await db().query(
      `UPDATE lead.stream SET sale_price = 300000 WHERE id = $1`,
      [s2.id],
    );
    const s3 = await f.mkStream('ccccc3');
    await db().query(`UPDATE lead.stream SET is_deleted = true WHERE id = $1`, [
      s3.id,
    ]);
    const s4 = await f.mkStream('ddddd4', '43');
    const s5 = await f.mkStream('eeeee5');
    await f.stop(s5.id);
    await db()
      .getRepository(Click)
      .save([1, 2, 3].map(() => ({ streamId: s1.id })));
    await addLead(s1);
    await addLead(s1);
    await addLead(s1, true); // o‘chirilgan lid sanalmaydi
    f.catalog.list.mockClear();
    f.names.lookup.mockClear();

    const all = await list();
    expect(all.items.map((s) => s.id)).toEqual([s5.id, s4.id, s2.id, s1.id]);
    expect(all).toMatchObject({ total: 4, page: 1, limit: 20, totalPages: 1 });
    expect(f.catalog.list).toHaveBeenCalledTimes(1); // N+1 yo‘q
    expect(f.names.lookup).toHaveBeenCalledTimes(1);
    expect(all.items.find((s) => s.id === s1.id)).toEqual({
      id: s1.id,
      code: 'aaaaa1',
      link: 'https://sahifa.test/aaaaa1',
      affiliateId: '42',
      affiliateName: 'Bobur Yusupov',
      productId: '501',
      productName: 'Simsiz quloqchinlar',
      template: 'STANDART',
      salePrice: 262000,
      status: AffiliateStreamStatus.ACTIVE,
      stop: null,
      clicks: 3,
      leads: 2,
      createdAt: expect.any(Date),
    });
    expect(all.items.find((s) => s.id === s2.id)).toMatchObject({
      productName: 'Choynak',
      salePrice: 276000, // katalog chegarasi
    });
    expect(all.items.find((s) => s.id === s4.id)!.affiliateName).toBe(
      'Sardor Karimov',
    );

    const ids = async (q: Record<string, unknown>) =>
      (await list(q)).items.map((s) => s.id);
    expect(await ids({ affiliateId: '42' })).toEqual([s5.id, s2.id, s1.id]);
    expect(await ids({ productId: '502' })).toEqual([s2.id]);
    expect(await ids({ status: 'STOPPED' })).toEqual([s5.id]);
    expect(await ids({ status: 'ACTIVE', affiliateId: '42' })).toEqual([
      s2.id,
      s1.id,
    ]);
    expect(await ids({ code: 'aaaaa1' })).toEqual([s1.id]);
    expect(await ids({ code: 'AAAAA1' })).toEqual([]); // kod aniq
    expect(await ids({ code: 'ccccc3' })).toEqual([]); // o‘chirilgan
    const page2 = await list({ page: 2, limit: 2 });
    expect(page2.items.map((s) => s.id)).toEqual([s2.id, s1.id]);
    expect(page2).toMatchObject({ total: 4, page: 2, limit: 2, totalPages: 2 });
  });

  it('to‘xtatish manbai: faol — null, ADMIN, FRAUD (qaror egasi va sababi), SELLER_BLOCKED, ADMIN > FRAUD', async () => {
    const active = await f.mkStream('act001');
    const byAdmin = await f.mkStream('adm001');
    const byFraud = await f.mkStream('frd001');
    const both = await f.mkStream('bth001');
    const blocked = await f.mkStream('blk001', '43');
    await f.stop(byAdmin.id, 'Aldovli reklama');
    await f.fraudStop(byFraud.id, 'Birinchi qaror');
    await f.resume(byFraud.id, true);
    await f.fraudStop(byFraud.id, 'Tasdiqlar soxta'); // oxirgi qaror ko‘rinadi
    await f.fraudStop(both.id, 'Birinchi qaror');
    await f.stop(both.id, 'Admin tekshiruvi');
    await f
      .streams()
      .setAffiliateStreamsStatus('43', AffiliateStreamStatus.STOPPED);

    expect((await get(active.id)).stop).toBeNull();
    expect((await get(byAdmin.id)).stop).toEqual({
      source: AdminStreamStopSource.ADMIN,
      at: (await f.row(byAdmin.id)).adminStoppedAt,
      by: '7',
      byName: 'Akmal Sobirov',
      reason: 'Aldovli reklama',
    });
    expect((await get(byFraud.id)).stop).toEqual({
      source: AdminStreamStopSource.FRAUD,
      at: (await f.row(byFraud.id)).fraudStoppedAt,
      by: '9',
      byName: 'Dilnoza Rahimova',
      reason: 'Tasdiqlar soxta',
    });
    expect((await get(blocked.id)).stop).toEqual({
      source: AdminStreamStopSource.SELLER_BLOCKED,
      at: null,
      by: null,
      byName: null,
      reason: null,
    });
    expect((await get(both.id)).stop).toMatchObject({
      source: AdminStreamStopSource.ADMIN,
      reason: 'Admin tekshiruvi',
    });
    // Ro‘yxatda ham xuddi shunday (bitta so‘rovda)
    const byId = new Map(
      (await list()).items.map((s) => [s.id, s.stop?.source ?? null]),
    );
    expect(Object.fromEntries(byId)).toEqual({
      [active.id]: null,
      [byAdmin.id]: AdminStreamStopSource.ADMIN,
      [byFraud.id]: AdminStreamStopSource.FRAUD,
      [both.id]: AdminStreamStopSource.ADMIN,
      [blocked.id]: AdminStreamStopSource.SELLER_BLOCKED,
    });
  });

  it('katalog yoki identity javob bermasa — nom null, narx saqlangani; ro‘yxat yiqilmaydi', async () => {
    const s = await f.mkStream('cat001');
    f.catalog.list.mockRejectedValueOnce(new Error('katalog ishlamayapti'));
    f.names.lookup.mockResolvedValueOnce(new Map());
    const [item] = (await list()).items;
    expect(item).toMatchObject({
      id: s.id,
      productName: null,
      affiliateName: null,
      salePrice: 262000,
    });
  });

  it('GET: yo‘q va o‘chirilgan — 404; noto‘g‘ri ID va so‘rov — 400', async () => {
    const s = await f.mkStream('del001');
    await expect(get(s.id)).resolves.toMatchObject({ code: 'del001' });
    await db().query(`UPDATE lead.stream SET is_deleted = true WHERE id = $1`, [
      s.id,
    ]);
    for (const id of [s.id, '999999'])
      await expect(get(id)).rejects.toMatchObject({
        status: 404,
        message: 'Sahifa topilmadi',
      });
    await expect(get('abc')).rejects.toMatchObject({ status: 400 });
    for (const q of [
      { status: 'DELETED' },
      { code: 'abc' },
      { limit: 101 },
      { page: 0 },
    ])
      await expect(list(q)).rejects.toMatchObject({ status: 400 });
  });
});
