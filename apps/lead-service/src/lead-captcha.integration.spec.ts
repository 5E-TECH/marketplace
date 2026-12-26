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
import {
  FraudIncident,
  Lead,
  LeadHistory,
  MarketingConsentEvent,
  Stream,
} from './entities';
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
  let geoReply: typeof geo;
  const intake = (
    captcha: CaptchaVerifier | null,
    gateLeads = db.getRepository(Lead),
  ) =>
    new LeadIntakeService(
      db,
      db.getRepository(Stream),
      { get: async () => offerSnapshot('501') } as never,
      new LeadAddressService(db, { send: () => of(geoReply) } as never),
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
      new CaptchaGateService(gateLeads, captcha),
    );
  const submit = (
    extra: Record<string, unknown> = {},
    ip: string | null = IP,
    captcha: CaptchaVerifier | null = verifier,
    gateLeads = db.getRepository(Lead),
  ) =>
    intake(captcha, gateLeads).create({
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
    geoReply = geo;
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

  it('TC2, TC3: bir qurilmadan 6-ariza (har xil IP) → 428; token bilan — navbatda, captcha’siz — tekshiruvda', async () => {
    for (let i = 1; i <= 5; i++)
      await submit({ deviceId: DEVICE }, `198.51.100.${i}`);
    await expect(
      submit({ deviceId: DEVICE }, '198.51.100.6'),
    ).rejects.toMatchObject(required);
    const solved = await submit(
      { deviceId: DEVICE, captchaToken: 'ok-1' },
      '198.51.100.7',
    );
    expect((await lead(solved.leadId)).reviewReason).toBeNull();
    const held = await submit(
      { deviceId: DEVICE, captchaUnavailable: true },
      '198.51.100.8',
    );
    expect((await lead(held.leadId)).reviewReason).toBe(
      LeadReviewReason.DEVICE_RATE,
    );
  });

  it('oraliq o‘tgach captcha so‘ralmaydi: IP o‘z oralig‘i bilan (qurilmanikidan alohida sozlama)', async () => {
    await settings.set({
      key: FraudSettingKey.SPAM_IP_WINDOW_MINUTES,
      value: 30,
      actorId: '1',
      comment: 'Sinov: IP oralig‘i',
    });
    await fillLimit();
    const age = (minutes: number) =>
      db.query(
        `UPDATE lead.lead SET created_at = now() - make_interval(mins => $1)`,
        [minutes],
      );
    await age(20); // qurilma oralig‘idan (10) katta, IP nikidan kichik
    await expect(submit()).rejects.toMatchObject(required);
    await age(31);
    const { leadId } = await submit();
    expect((await lead(leadId)).reviewReason).toBeNull();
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
    // dublikat izohi ham avvalgidek
    const phone = '+998901112233';
    const root = await submit({ phone }, IP, null);
    const merged = await submit({ phone }, IP, null);
    expect(await note(merged.leadId)).toBe(
      `Dublikat: ${root.leadId} lidiga qo‘shildi (9-qoida)`,
    );
  });

  it('chegara sozlamadan (BE-65); boshqa xato (sahifa, manzil, honeypot) tokenni sarflamaydi', async () => {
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
    geoReply = { ...geo, ok: false };
    await expect(submit({ captchaToken: 'ok-1' })).rejects.toMatchObject({
      status: 400,
    });
    expect(await submit({ website: 'x', captchaToken: 'ok-1' })).toEqual({
      leadId: HONEYPOT_LEAD_ID,
      duplicate: false,
    });
    expect(verifier.calls).toEqual([]);
  });

  it('BE-108 bilan birga: reklama roziligi captcha’dan o‘tgan arizadan yoziladi, tekshiruvdagidan — yo‘q; noma’lum versiya tokenni sarflamaydi', async () => {
    await fillLimit();
    const consent = { marketingConsent: true };
    await expect(
      submit({
        ...consent,
        marketingConsentVersion: 'yoq',
        captchaToken: 'ok-1',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(verifier.calls).toEqual([]);
    await submit({ ...consent, captchaUnavailable: true });
    const { leadId } = await submit({ ...consent, captchaToken: 'ok-1' });
    const events = await db.getRepository(MarketingConsentEvent).find();
    expect(events.map((event) => event.leadId)).toEqual([leadId]);
  });

  it('dublikat: captcha’dan o‘tgan ariza avvalgi lidga qo‘shiladi, izohda sabab; tekshiruvdagi lidni bo‘shatmaydi', async () => {
    const phone = '+998901112233';
    await fillLimit();
    const held = await submit({ phone, captchaUnavailable: true });
    const merged = await submit({ phone, captchaToken: 'ok-1' });
    expect(merged.duplicate).toBe(true);
    expect(await lead(merged.leadId)).toMatchObject({
      status: LeadStatus.MERGED,
      mergedIntoId: held.leadId,
      reviewReason: null,
    });
    expect(await note(merged.leadId)).toBe(
      `Dublikat: ${held.leadId} lidiga qo‘shildi (9-qoida) — captcha’dan o‘tdi: bir IP dan ko‘p ariza`,
    );
    // qaror adminda (oddiy ariza qo‘shilgandagi bilan bir xil)
    expect((await lead(held.leadId)).reviewReason).toBe(
      LeadReviewReason.IP_RATE,
    );
  });

  it('qayta ochish (10-qoida): captcha’dan o‘tgan ariza spam deb yopilgan lidni navbatga qaytaradi', async () => {
    const phone = '+998901112233';
    const { leadId } = await submit({ phone });
    await db.getRepository(Lead).update(leadId, {
      status: LeadStatus.INVALID,
      reviewReason: LeadReviewReason.IP_RATE,
    });
    for (let i = 0; i < 4; i++) await submit();
    await submit({ phone, captchaToken: 'ok-1' });
    expect(await lead(leadId)).toMatchObject({
      status: LeadStatus.NEW,
      reviewReason: null,
    });
  });

  it('poyga: oldindan olingan sanoq kechiksa, tranzaksiyadagi aniq sanoq arizani tekshiruvga qo‘yadi', async () => {
    await fillLimit();
    const stale = { count: async () => 0 } as never;
    for (const extra of [{}, { captchaToken: 'ok-1' }]) {
      const { leadId } = await submit(extra, IP, verifier, stale);
      expect((await lead(leadId)).reviewReason).toBe(LeadReviewReason.IP_RATE);
    }
    expect(verifier.calls).toEqual([]);
  });

  it('parallel 8 ariza: navbatga aniq 5 tasi, qolgani 428 yoki tekshiruvda', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        submit().catch((e: { status?: number }) => e.status),
      ),
    );
    const refused = results.filter((r) => typeof r === 'number');
    expect(refused).toEqual(refused.map(() => 428));
    const rows = await db.getRepository(Lead).find();
    expect(rows).toHaveLength(8 - refused.length);
    expect(rows.filter((l) => l.reviewReason === null)).toHaveLength(5);
  });
});
