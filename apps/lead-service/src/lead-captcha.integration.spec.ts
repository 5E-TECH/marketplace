import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource, IsNull } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  FraudSettingKey,
  LeadErrorCode,
  LeadReviewReason,
  LeadStatus,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { CaptchaGateService } from './captcha/captcha-gate.service';
import { CaptchaResult, CaptchaVerifier } from './captcha/captcha-verifier';
import { FraudIncident, Lead, LeadHistory, Stream } from './entities';
import { FraudService } from './fraud.service';
import { FraudSettingsService } from './fraud-settings.service';
import { LeadAddressService } from './lead-address.service';
import { HONEYPOT_LEAD_ID, LeadIntakeService } from './lead-intake.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const IP = '203.0.113.7';
const DEVICE = '3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8';

/** Soxta provayder: `ok…` — to‘g‘ri (bir martalik), `down` — javob yo‘q, `throw` — adapter xatosi, qolgani — soxta. */
class StubVerifier implements CaptchaVerifier {
  readonly calls: string[] = [];
  private readonly used = new Set<string>();

  async verify(token: string): Promise<CaptchaResult> {
    this.calls.push(token);
    if (token === 'throw') throw new Error('adapter');
    if (token === 'down') return CaptchaResult.UNAVAILABLE;
    if (!token.startsWith('ok') || this.used.has(token))
      return CaptchaResult.INVALID;
    this.used.add(token);
    return CaptchaResult.VALID;
  }
}

/**
 * BE-86 (LID-6) — haqiqiy PostgreSQL, soxta provayder: captcha faqat shubhali arizada.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-captcha.integration --runInBand
 */
describeWithPostgres('BE-86 shubhali arizaga captcha (PostgreSQL)', () => {
  let testDb: LeadTestDb;
  let db: DataSource;
  let settings: FraudSettingsService;
  let stream: Stream;
  let verifier: StubVerifier;
  let postbacks: string[];
  let seq = 0;

  const geo = {
    ok: true,
    regionSoato: '1726',
    regionName: 'Toshkent shahri',
    districtSoato: '1726266',
    districtName: 'Yunusobod tumani',
    elchiRegionId: '1',
    elchiDistrictId: '10',
  };
  const intake = (captcha: CaptchaVerifier | null) =>
    new LeadIntakeService(
      db,
      db.getRepository(Stream),
      { get: async () => offerSnapshot('501') } as never,
      new LeadAddressService(db, { send: () => of(geo) } as never),
      new ConfigService({}),
      {
        enqueue: async (_m: unknown, lead: Lead) => {
          postbacks.push(lead.id);
        },
      } as never,
      undefined,
      new FraudService(db, undefined, settings),
      undefined,
      settings,
      undefined,
      new CaptchaGateService(db.getRepository(Lead), captcha),
    );
  const submit = (
    extra: Record<string, unknown> = {},
    ip: string | null = IP,
    captcha: CaptchaVerifier | null = verifier,
  ) =>
    intake(captcha).create({
      lead: {
        code: stream.code,
        name: 'Gulchehra',
        phone: `+99890${2000000 + ++seq}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
        consentVersion: '2026-11-16',
        ...extra,
      } as never,
      ip,
      userAgent: 'Mozilla/5.0',
    });
  const fillLimit = async (extra: Record<string, unknown> = {}, ip = IP) => {
    for (let i = 0; i < 5; i++) await submit(extra, ip);
  };
  const required = {
    status: 428,
    response: { errorCode: LeadErrorCode.CAPTCHA_REQUIRED },
  };
  const invalid = {
    status: 400,
    response: { errorCode: LeadErrorCode.CAPTCHA_INVALID },
  };
  const count = () => db.getRepository(Lead).count();
  const lead = (id: string) => db.getRepository(Lead).findOneByOrFail({ id });
  const note = async (leadId: string) =>
    (await db.getRepository(LeadHistory).findBy({ leadId }))[0].note;

  beforeAll(async () => {
    testDb = await openLeadTestDb(testDatabaseUrl!);
    db = testDb.db;
  });
  afterAll(async () => {
    await testDb?.close();
  });
  beforeEach(async () => {
    await truncateLead(db);
    await db.query(
      `DELETE FROM lead.fraud_setting WHERE changed_by IS NOT NULL`,
    );
    settings = new FraudSettingsService(db, {
      resolve: async () => (id: string) => `#${id}`,
    } as never);
    verifier = new StubVerifier();
    postbacks = [];
    stream = await db.getRepository(Stream).save({
      code: 'k7Qm2x',
      affiliateId: '42',
      productId: '501',
      salePrice: '189000',
    });
  });

  it('TC1: birinchi (va chegaragacha hamma) arizada captcha so‘ralmaydi; keraksiz token provayderga bormaydi', async () => {
    await fillLimit({ captchaToken: 'soxta', deviceId: DEVICE });
    expect(await count()).toBe(5);
    expect(
      await db.getRepository(Lead).countBy({ reviewReason: IsNull() }),
    ).toBe(5);
    expect(verifier.calls).toEqual([]);
  });

  it('TC2: bir IP dan 6-ariza → 428 CAPTCHA_REQUIRED; lid yozilmaydi, takror so‘rov ham 428', async () => {
    await fillLimit();
    await expect(submit()).rejects.toMatchObject(required);
    await expect(submit({ captchaUnavailable: false })).rejects.toMatchObject(
      required,
    );
    expect(await count()).toBe(5);
    // boshqa IP — oddiy ariza
    await expect(submit({}, '203.0.113.8')).resolves.toBeDefined();
  });

  it('TC2: bir qurilmadan 6-ariza (har xil IP) → 428', async () => {
    for (let i = 1; i <= 5; i++)
      await submit({ deviceId: DEVICE }, `198.51.100.${i}`);
    await expect(
      submit({ deviceId: DEVICE }, '198.51.100.6'),
    ).rejects.toMatchObject(required);
  });

  it('TC3: to‘g‘ri token → lid navbatda, «lid» hodisasi yoziladi, firibgarlik hodisasi yo‘q', async () => {
    await fillLimit({ deviceId: DEVICE });
    const { leadId } = await submit({
      deviceId: DEVICE,
      captchaToken: 'ok-1',
    });
    expect(await lead(leadId)).toMatchObject({
      status: LeadStatus.NEW,
      reviewReason: null,
    });
    expect((await lead(leadId)).nextAttemptAt).not.toBeNull();
    expect(await note(leadId)).toBe(
      'Sotuvchi sahifasidan ariza — captcha’dan o‘tdi: bir IP dan ko‘p ariza va bir qurilmadan ko‘p ariza',
    );
    expect(postbacks).toContain(leadId);
    expect(await db.getRepository(FraudIncident).count()).toBe(0);
    // har keyingi shubhali arizaga yangi token kerak
    await expect(submit()).rejects.toMatchObject(required);
  });

  it('TC4: soxta yoki ishlatilgan token → 400 CAPTCHA_INVALID, lid yozilmaydi', async () => {
    await fillLimit();
    await expect(submit({ captchaToken: 'soxta' })).rejects.toMatchObject(
      invalid,
    );
    // token bor bo‘lsa `captchaUnavailable` uni chetlab o‘tmaydi
    await expect(
      submit({ captchaToken: 'soxta', captchaUnavailable: true }),
    ).rejects.toMatchObject(invalid);
    expect(await count()).toBe(5);
    await submit({ captchaToken: 'ok-1' });
    await expect(submit({ captchaToken: 'ok-1' })).rejects.toMatchObject(
      invalid,
    );
    expect(await count()).toBe(6);
  });

  it('mijozda captcha ishlamasa yoki provayder javob bermasa → 201, lid tekshiruvda (yo‘qolmaydi)', async () => {
    await fillLimit();
    for (const extra of [
      { captchaUnavailable: true },
      { captchaToken: 'down' },
      { captchaToken: 'throw' },
    ]) {
      const { leadId } = await submit(extra);
      expect(await lead(leadId)).toMatchObject({
        status: LeadStatus.NEW,
        reviewReason: LeadReviewReason.IP_RATE,
      });
      expect(await note(leadId)).toBe(
        'Sotuvchi sahifasidan ariza — tekshiruvga: bir IP dan ko‘p ariza',
      );
      expect(postbacks).not.toContain(leadId);
    }
    expect(await db.getRepository(FraudIncident).count()).toBe(1);
  });

  it('provayder sozlanmagan → avvalgi xatti-harakat: 6-ariza 201 va tekshiruvda, token e’tiborsiz', async () => {
    for (let i = 0; i < 5; i++) await submit({}, IP, null);
    for (const extra of [{}, { captchaToken: 'ok-1' }]) {
      const { leadId } = await submit(extra, IP, null);
      expect((await lead(leadId)).reviewReason).toBe(LeadReviewReason.IP_RATE);
    }
  });

  it('chegara sozlamadan (BE-65); boshqa xato (sahifa, honeypot) tokenni sarflamaydi', async () => {
    await settings.set({
      key: FraudSettingKey.SPAM_IP_MAX_LEADS,
      value: 1,
      actorId: '1',
      comment: 'Sinov: IP chegarasi',
    });
    await submit();
    await expect(submit()).rejects.toMatchObject(required);
    await expect(
      submit({ code: 'yoq', captchaToken: 'ok-1' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await submit({ website: 'x', captchaToken: 'ok-1' })).toEqual({
      leadId: HONEYPOT_LEAD_ID,
      duplicate: false,
    });
    expect(verifier.calls).toEqual([]);
  });

  it('parallel arizalar: hech biri xato olmaydi, chegaradan oshgani tekshiruvga tushadi', async () => {
    const created = await Promise.all(
      Array.from({ length: 8 }, () =>
        submit().catch((e: { status?: number }) => e.status),
      ),
    );
    const written = created.filter((r) => typeof r === 'object');
    expect(created.filter((r) => typeof r !== 'object')).toEqual(
      Array(8 - written.length).fill(428),
    );
    const queued = await db
      .getRepository(Lead)
      .createQueryBuilder('l')
      .where('l.review_reason IS NULL')
      .getCount();
    expect(queued).toBe(5);
    expect(await count()).toBe(written.length);
  });
});
