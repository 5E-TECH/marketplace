import { DataSource } from 'typeorm';
import { LandingBlockType, LandingVersionStatus } from '@app/common';
import {
  LeadTestDb,
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
} from '../test/lead-test-db';
import { Click, OfferContent, Stream } from './entities';
import { LandingBuilderService } from './landing-builder.service';
import { LandingService } from './landing.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const OWNER = '42';
const OTHER = '43';
const ADMIN = '9';
const IMAGE =
  'http://localhost:9000/marketplace-media/landings/1700000000000-0b6f.jpg';

/**
 * BE-116 (TZ LID-7) haqiqiy PostgreSQL da: sotuvchi faqat o‘z sahifasiga qoralama saqlaydi va yuboradi, moderatsiyadagi
 * versiya o‘zgarmaydi, ochiq sahifa faqat admin tasdiqlagan oxirgi versiyani ko‘rsatadi, rad sababi sotuvchiga, admin
 * navbati va BAD belgisi.
 */
describeWithPostgres('BE-116 landing konstruktori (PostgreSQL)', () => {
  let t: LeadTestDb;
  const db = (): DataSource => t.db;
  let bad = false;
  const catalog = {
    get: jest.fn(async (productId: string) =>
      offerSnapshot(productId, { isBad: bad }),
    ),
  };
  const service = () => new LandingBuilderService(db(), catalog as never);
  const landing = () =>
    new LandingService(
      db().getRepository(Stream),
      db().getRepository(Click),
      db().getRepository(OfferContent),
      catalog as never,
    );

  const newStream = (code = 'k7Qm2x', affiliateId = OWNER) =>
    db().getRepository(Stream).save({
      code,
      affiliateId,
      productId: '501',
      salePrice: '251000',
    });

  const text = (value: string) => ({
    type: LandingBlockType.TEXT,
    text: value,
  });

  async function failure(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (e) {
      const err = e as { getStatus(): number; getResponse(): unknown };
      return { status: err.getStatus(), body: err.getResponse() };
    }
    throw new Error('xato kutilgan edi');
  }

  beforeAll(async () => {
    t = await openLeadTestDb(testDatabaseUrl!);
  }, 300_000);

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await truncateLead(db());
    bad = false;
  });

  it('qoralama → moderatsiya → tasdiq: ochiq sahifa faqat tasdiqlangandan keyin bloklarni ko‘rsatadi', async () => {
    const stream = await newStream();
    const id = String(stream.id);
    expect(await service().affiliateGet(OWNER, id)).toEqual({
      streamId: id,
      live: null,
      working: null,
    });
    // boshqa sotuvchining sahifasi — 404
    expect(
      (await failure(service().saveDraft(OTHER, id, [text('Salom')]))).status,
    ).toBe(404);

    const draft = await service().saveDraft(OWNER, id, [
      text('  Nega aynan shu quloqchin?  '),
      { type: LandingBlockType.IMAGE, imageUrl: IMAGE, caption: ' Qutisi ' },
    ]);
    expect(draft.working).toMatchObject({
      version: 1,
      status: LandingVersionStatus.DRAFT,
      blocks: [
        { type: 'TEXT', text: 'Nega aynan shu quloqchin?' },
        { type: 'IMAGE', imageUrl: IMAGE, caption: 'Qutisi' },
      ],
    });
    // qoralamani qayta saqlash — o‘sha versiya yangilanadi
    const again = await service().saveDraft(OWNER, id, [text('Yangi matn')]);
    expect(again.working).toMatchObject({
      version: 1,
      blocks: [text('Yangi matn')],
    });
    expect((await landing().getLanding('k7Qm2x')).blocks).toBeNull();

    const pending = await service().submit(OWNER, id);
    expect(pending.working).toMatchObject({
      status: LandingVersionStatus.PENDING,
      submittedAt: expect.any(String),
    });
    // moderatsiyadagi versiya o‘zgarmaydi, qayta yuborish yo‘q
    expect(
      (await failure(service().saveDraft(OWNER, id, [text('Boshqa')]))).status,
    ).toBe(409);
    expect((await failure(service().submit(OWNER, id))).status).toBe(409);
    expect((await landing().getLanding('k7Qm2x')).blocks).toBeNull();

    const approved = await service().approve(pending.working!.id, ADMIN);
    expect(approved).toMatchObject({
      status: LandingVersionStatus.APPROVED,
      streamCode: 'k7Qm2x',
      affiliateId: OWNER,
      productId: '501',
      reviewedBy: ADMIN,
      productIsBad: false,
    });
    expect((await landing().getLanding('k7Qm2x')).blocks).toEqual([
      text('Yangi matn'),
    ]);
    expect(await service().affiliateGet(OWNER, id)).toMatchObject({
      live: { version: 1, status: LandingVersionStatus.APPROVED },
      working: null,
    });
    // ikkinchi marta tasdiqlash — 409
    expect(
      (await failure(service().approve(pending.working!.id, ADMIN))).status,
    ).toBe(409);
  });

  it('rad etilsa ochiq sahifada oldingi tasdiqlangan versiya qoladi, sabab sotuvchiga; tuzatish — yangi versiya', async () => {
    const stream = await newStream();
    const id = String(stream.id);
    await service().saveDraft(OWNER, id, [text('Birinchi')]);
    const first = await service().submit(OWNER, id);
    await service().approve(first.working!.id, ADMIN);

    await service().saveDraft(OWNER, id, [text('100% shifo beradi')]);
    const second = await service().submit(OWNER, id);
    expect(second.working!.version).toBe(2);
    expect(
      (await failure(service().reject(second.working!.id, 'ok', ADMIN))).status,
    ).toBe(400);
    await service().reject(
      second.working!.id,
      'Davolash va’dasi taqiqlangan',
      ADMIN,
    );
    const state = await service().affiliateGet(OWNER, id);
    expect(state).toMatchObject({
      live: { version: 1, blocks: [text('Birinchi')] },
      working: {
        version: 2,
        status: LandingVersionStatus.REJECTED,
        rejectReason: 'Davolash va’dasi taqiqlangan',
      },
    });
    expect((await landing().getLanding('k7Qm2x')).blocks).toEqual([
      text('Birinchi'),
    ]);
    const fixed = await service().saveDraft(OWNER, id, [text('Tuzatildi')]);
    expect(fixed.working).toMatchObject({
      version: 3,
      status: LandingVersionStatus.DRAFT,
    });
  });

  it('bloklar tekshiruvi: tashqi rasm, bo‘sh matn, noma’lum tur va 20 tadan ko‘p blok — 400', async () => {
    const id = String((await newStream()).id);
    const cases: unknown[] = [
      [],
      [text('   ')],
      [{ type: 'VIDEO', url: 'x' }],
      [
        {
          type: LandingBlockType.IMAGE,
          imageUrl: 'https://tracker.example/p.gif',
        },
      ],
      [{ type: LandingBlockType.IMAGE, imageUrl: `${IMAGE}?track=1` }],
      Array.from({ length: 21 }, (_, i) => text(`Blok ${i}`)),
    ];
    for (const blocks of cases)
      expect(
        (await failure(service().saveDraft(OWNER, id, blocks))).status,
      ).toBe(400);
    expect(await service().affiliateGet(OWNER, id)).toMatchObject({
      working: null,
    });
  });

  it('admin navbati: sukut — moderatsiyadagilar, eng oldin yuborilgani tepada; BAD belgisi katalogdan', async () => {
    bad = true;
    const a = String((await newStream('aaaaaa')).id);
    const b = String((await newStream('bbbbbb', OTHER)).id);
    await service().saveDraft(OWNER, a, [text('A')]);
    await service().saveDraft(OTHER, b, [text('B')]);
    await service().submit(OTHER, b);
    await service().submit(OWNER, a);
    await db().query(
      `UPDATE lead.landing_version SET submitted_at = now() - interval '1 hour' WHERE stream_id = $1`,
      [b],
    );
    const page = await service().adminList({});
    expect(page).toMatchObject({ total: 2, page: 1, limit: 20, totalPages: 1 });
    expect(
      page.items.map((item) => [item.streamCode, item.productIsBad]),
    ).toEqual([
      ['bbbbbb', true],
      ['aaaaaa', true],
    ]);
    expect(
      (await service().adminList({ status: LandingVersionStatus.APPROVED }))
        .total,
    ).toBe(0);
    // katalog javob bermasa — belgi null, ro‘yxat baribir
    catalog.get.mockRejectedValueOnce(new Error('katalog yo‘q'));
    expect(
      (await service().adminGet(page.items[0].id)).productIsBad,
    ).toBeNull();
    expect((await failure(service().adminGet('999'))).status).toBe(404);
  });
});
