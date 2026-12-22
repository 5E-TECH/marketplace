import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  MARKETING_CONSENT_CURRENT_VERSION,
  MarketingConsentSource,
  MarketingConsentStatus,
  SiteConfirmMode,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import {
  Lead,
  MarketingConsent,
  MarketingConsentEvent,
  Stream,
} from './entities';
import { LeadAddressService } from './lead-address.service';
import { LeadIntakeService } from './lead-intake.service';
import { LEAD_RULES } from './lead-rules';
import { unsubscribeToken } from './marketing-consent';
import { MarketingConsentService } from './marketing-consent.service';
import { SiteOrderService } from './site-order.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const SECRET = 'be108-test-secret-0123456789abcdef0123';
const UNSUBSCRIBE_URL = 'https://elchimarket.uz/obuna/chiqish';
const AGREED = '+998901110001';
const SILENT = '+998901110002';

/**
 * BE-108 (SAYT-4): reklama roziligi — haqiqiy lid qabuli (BE-12 sahifa, BE-34 sayt) bilan, haqiqiy PostgreSQL.
 * Qabul mezoni: roziliksiz raqam reklama filtridan o‘tmaydi (server darajasida).
 */
describeWithPostgres('BE-108 mijoz reklama roziligi (PostgreSQL)', () => {
  let testDb: LeadTestDb;
  let db: DataSource;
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
    list: jest.fn(async ({ productIds }: { productIds: string[] }) =>
      productIds.map((id) => offerSnapshot(id)),
    ),
  };
  const config = new ConfigService({
    LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
    MARKETING_UNSUBSCRIBE_SECRET: SECRET,
    MARKETING_UNSUBSCRIBE_URL: `${UNSUBSCRIBE_URL}/`,
  });
  const address = () =>
    new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never);
  const intake = () =>
    new LeadIntakeService(
      db,
      db.getRepository(Stream),
      catalog as never,
      address(),
      config,
    );
  const site = () =>
    new SiteOrderService(db, catalog as never, address(), intake(), config);
  const consents = (cfg: ConfigService = config) =>
    new MarketingConsentService(db, cfg);

  let code: string;
  const submit = (
    phone: string,
    extra: Record<string, unknown> = {},
    ip = '198.51.100.7',
  ) =>
    intake().create({
      lead: {
        code,
        name: 'Gulchehra',
        phone,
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
  const siteOrder = (phone: string, extra: Record<string, unknown> = {}) =>
    site().create({
      order: {
        name: 'Aziza',
        phone,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
        confirmMode: SiteConfirmMode.CALL,
        consentVersion: '2026-11-16',
        ...extra,
      } as never,
      lines: [{ productId: '501', quantity: 1 }],
      ip: '203.0.113.9',
      userAgent: 'Mozilla/5.0',
    });
  const consent = (phone: string) =>
    db.getRepository(MarketingConsent).findOneBy({ phoneE164: phone });
  const history = (phone: string) =>
    db
      .getRepository(MarketingConsentEvent)
      .find({ where: { phoneE164: phone }, order: { id: 'ASC' } });
  const recipients = async (phones: string[]) =>
    (await consents().recipients({ phones })).recipients.map((r) => r.phone);
  const tokenOf = async (phone: string) =>
    unsubscribeToken((await consent(phone))!.id, SECRET);

  beforeAll(async () => {
    testDb = await openLeadTestDb(testDatabaseUrl!);
    db = testDb.db;
  });

  afterAll(() => testDb?.close());

  beforeEach(async () => {
    await truncateLead(db);
    code = (
      await db.getRepository(Stream).save({
        code: 'mc10801',
        affiliateId: '77',
        productId: '501',
        salePrice: '262000',
      })
    ).code;
  });

  it('TC4: sahifa formasidan rozilik — versiya, vaqt (lid vaqti) va lid tarixda saqlanadi', async () => {
    const { leadId } = await submit(AGREED, {
      marketingConsent: true,
      marketingConsentVersion: MARKETING_CONSENT_CURRENT_VERSION,
    });
    const lead = await db.getRepository(Lead).findOneByOrFail({ id: leadId });
    const row = await consent(AGREED);
    expect(row).toMatchObject({
      status: MarketingConsentStatus.GRANTED,
      source: MarketingConsentSource.LANDING,
      textVersion: MARKETING_CONSENT_CURRENT_VERSION,
      revokedAt: null,
    });
    // rozilik vaqti — lid qabul qilingan lahza (bitta `now`)
    expect(row!.grantedAt.toISOString()).toBe(lead.consentAt!.toISOString());
    expect(await history(AGREED)).toEqual([
      expect.objectContaining({
        status: MarketingConsentStatus.GRANTED,
        source: MarketingConsentSource.LANDING,
        textVersion: MARKETING_CONSENT_CURRENT_VERSION,
        leadId,
      }),
    ]);
    // admin ko‘rinishi ham shuni beradi
    const view = await consents().adminGet({ phone: AGREED });
    expect(view).toMatchObject({
      status: 'GRANTED',
      textVersion: MARKETING_CONSENT_CURRENT_VERSION,
      grantedAt: row!.grantedAt.toISOString(),
    });
    expect(view.history).toHaveLength(1);
  });

  it('versiya berilmasa — joriy versiya; sayt buyurtmasidan manba SITE', async () => {
    const { leadId } = await siteOrder(AGREED, { marketingConsent: true });
    expect(await consent(AGREED)).toMatchObject({
      status: MarketingConsentStatus.GRANTED,
      source: MarketingConsentSource.SITE,
      textVersion: MARKETING_CONSENT_CURRENT_VERSION,
    });
    expect((await history(AGREED))[0].leadId).toBe(leadId);
  });

  it('maydon yuborilmasa yoki false — ariza avvalgidek qabul qilinadi, rozilik yozilmaydi', async () => {
    const a = await submit(SILENT);
    const b = await siteOrder('+998901110003', { marketingConsent: false });
    expect(a.leadId).not.toBe('0');
    expect(b.leadId).not.toBe('0');
    expect(await db.getRepository(MarketingConsent).count()).toBe(0);
    expect(await db.getRepository(MarketingConsentEvent).count()).toBe(0);
  });

  it('yashirin maydon (bot) to‘ldirilgan — lid ham, rozilik ham yozilmaydi', async () => {
    expect(
      await submit(AGREED, { marketingConsent: true, website: 'spam' }),
    ).toMatchObject({ leadId: '0' });
    expect(
      await siteOrder(AGREED, { marketingConsent: true, website: 'spam' }),
    ).toMatchObject({ leadId: '0' });
    expect(await consent(AGREED)).toBeNull();
  });

  it('noma’lum matn versiyasi — 400, lid ham yozilmaydi', async () => {
    await expect(
      submit(AGREED, {
        marketingConsent: true,
        marketingConsentVersion: 'v-soxta',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      siteOrder(AGREED, {
        marketingConsent: true,
        marketingConsentVersion: 'v-soxta',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await db.getRepository(Lead).count()).toBe(0);
    expect(await consent(AGREED)).toBeNull();
  });

  it('TC1 / qabul mezoni: roziligi yo‘q raqam kampaniya qabul qiluvchilarida yo‘q', async () => {
    await submit(AGREED, { marketingConsent: true });
    await submit(SILENT);
    const result = await consents().recipients({
      phones: [AGREED, SILENT, '+998901119999', 'soxta', AGREED],
    });
    expect(result.recipients).toEqual([
      {
        phone: AGREED,
        unsubscribeUrl: `${UNSUBSCRIBE_URL}/${await tokenOf(AGREED)}`,
      },
    ]);
    // ro‘yxatdagi noyob raqamlardan 3 tasi chiqarildi (raqamlarning o‘zi qaytmaydi)
    expect(result.excluded).toBe(3);
  });

  it('TC2: obunadan chiqish havolasi — keyingi kampaniyada yo‘q; takror bosish xavfsiz', async () => {
    await submit(AGREED, { marketingConsent: true });
    const token = await tokenOf(AGREED);
    expect(await consents().unsubscribeInfo(token)).toEqual({
      phoneMasked: '****0001',
      subscribed: true,
    });
    expect(await consents().unsubscribe(token)).toEqual({
      phoneMasked: '****0001',
      subscribed: false,
      alreadyUnsubscribed: false,
    });
    expect(await recipients([AGREED])).toEqual([]);
    expect(await consent(AGREED)).toMatchObject({
      status: MarketingConsentStatus.REVOKED,
      revokeSource: MarketingConsentSource.UNSUBSCRIBE_LINK,
    });
    expect((await consents().unsubscribe(token)).alreadyUnsubscribed).toBe(
      true,
    );
    expect(await history(AGREED)).toHaveLength(2);
  });

  it('noto‘g‘ri, soxtalashtirilgan yoki kalitsiz token — 404 (raqam oshkor bo‘lmaydi)', async () => {
    await submit(AGREED, { marketingConsent: true });
    const token = await tokenOf(AGREED);
    const [id, sig] = token.split('.');
    const forged = `${id}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
    for (const bad of ['', 'abc', forged, `${Number(id) + 1}.${sig}`])
      await expect(consents().unsubscribe(bad)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    // kalit sozlanmagan (yoki qisqa) — havola ishlamaydi va berilmaydi
    const noSecret = consents(
      new ConfigService({ MARKETING_UNSUBSCRIBE_SECRET: 'qisqa' }),
    );
    await expect(noSecret.unsubscribeInfo(token)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await noSecret.recipients({ phones: [AGREED] })).toEqual({
      recipients: [{ phone: AGREED, unsubscribeUrl: null }],
      excluded: 0,
    });
    expect(await recipients([AGREED])).toEqual([AGREED]);
  });

  it('STOP javobi — obunadan chiqaradi; boshqa matn e’tiborsiz', async () => {
    await submit(AGREED, { marketingConsent: true });
    expect(
      await consents().smsInbound({ from: '998901110001', text: 'Narxi?' }),
    ).toEqual({ unsubscribed: false });
    expect(await recipients([AGREED])).toEqual([AGREED]);
    expect(
      await consents().smsInbound({ from: '+998901110001', text: ' stop.' }),
    ).toEqual({ unsubscribed: true });
    expect(await recipients([AGREED])).toEqual([]);
    expect(await consent(AGREED)).toMatchObject({
      revokeSource: MarketingConsentSource.SMS_STOP,
    });
    // roziligi yo‘q raqamdan STOP — o‘zgarish yo‘q
    expect(await consents().smsInbound({ from: SILENT, text: 'СТОП' })).toEqual(
      { unsubscribed: false },
    );
    expect(await consent(SILENT)).toBeNull();
  });

  it('chiqqan mijoz formada yana belgilasa — rozilik qayta beriladi, tarix saqlanadi', async () => {
    await submit(AGREED, { marketingConsent: true });
    await consents().adminRevoke({
      phone: AGREED,
      actorId: '5',
      note: 'Mijoz qo‘ng‘iroq qildi',
    });
    expect(await recipients([AGREED])).toEqual([]);
    // belgilamasdan yangi ariza — bekor qilingan holat o‘zgarmaydi
    await siteOrder(AGREED);
    expect(await recipients([AGREED])).toEqual([]);
    await siteOrder(AGREED, { marketingConsent: true });
    expect(await recipients([AGREED])).toEqual([AGREED]);
    expect(
      (await history(AGREED)).map((e) => [e.status, e.source, e.actorId]),
    ).toEqual([
      ['GRANTED', 'LANDING', null],
      ['REVOKED', 'ADMIN', '5'],
      ['GRANTED', 'SITE', null],
    ]);
    // havola tokeni qayta rozilikdan keyin ham shu raqamniki
    expect(
      (await consents().unsubscribeInfo(await tokenOf(AGREED))).subscribed,
    ).toBe(true);
  });

  it('kabinet [taklif]: berish va bekor qilish', async () => {
    await consents().set({ phone: SILENT, granted: true });
    expect(await recipients([SILENT])).toEqual([SILENT]);
    const view = await consents().set({ phone: SILENT, granted: false });
    expect(view).toMatchObject({ status: 'REVOKED', source: 'CABINET' });
    expect(await recipients([SILENT])).toEqual([]);
    await expect(
      consents().set({ phone: SILENT, granted: 'ha' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('bir IP dan ko‘p ariza (tekshiruvga tushgan) — rozilik yozilmaydi [taklif]', async () => {
    for (let i = 0; i < LEAD_RULES.ipMaxLeads; i++)
      await submit(`+99890222000${i}`, {}, '192.0.2.50');
    const held = await submit(AGREED, { marketingConsent: true }, '192.0.2.50');
    expect(
      (await db.getRepository(Lead).findOneByOrFail({ id: held.leadId }))
        .reviewReason,
    ).toBe('IP_RATE');
    expect(await consent(AGREED)).toBeNull();
  });

  it('filtr chegarasi — 5000 dan ortiq raqam 400', async () => {
    await expect(
      consents().recipients({ phones: Array(5001).fill(AGREED) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(consents().recipients({ phones: 'x' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
