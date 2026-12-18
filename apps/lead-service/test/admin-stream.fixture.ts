import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CatalogOfferSnapshot,
  CheckoutDeliveryDestination,
  FraudActionType,
  FraudRule,
  UserNameRow,
} from '@app/common';
import { AdminStreamListService } from '../src/admin-stream-list.service';
import { AdminStreamService } from '../src/admin-stream.service';
import {
  Click,
  FraudAction,
  Lead,
  OfferContent,
  Stream,
} from '../src/entities';
import { FraudService } from '../src/fraud.service';
import { LandingService } from '../src/landing.service';
import { LeadAddressService } from '../src/lead-address.service';
import { LeadIntakeService } from '../src/lead-intake.service';
import { StreamService } from '../src/stream.service';
import { offerSnapshot } from './lead-test-db';

/**
 * BE-55 admin sahifalari testlari uchun servislar va soxta mijozlar: katalog (offerlar), ismlar (identity) va
 * sotuvchi bloki. `db()` — har testda joriy ulanish.
 */
export function adminStreamFixture(db: () => DataSource) {
  const offers = new Map<string, CatalogOfferSnapshot>();
  const resetOffers = () => {
    offers.clear();
    offers.set('501', offerSnapshot('501'));
    offers.set('502', offerSnapshot('502', { name: 'Choynak' }));
  };
  resetOffers();
  const catalog = {
    get: jest.fn(async (id: string) => offers.get(String(id)) ?? null),
    list: jest.fn(async (q: { productIds?: string[] }) =>
      [...offers.values()].filter(
        (o) => !q.productIds || q.productIds.includes(o.productId),
      ),
    ),
  };
  const people: Record<string, string> = {
    '7': 'Akmal Sobirov',
    '9': 'Dilnoza Rahimova',
    '42': 'Bobur Yusupov',
    '43': 'Sardor Karimov',
  };
  const names = {
    lookup: jest.fn(
      async (ids: Array<string | null | undefined>) =>
        new Map(
          ids
            .filter((id): id is string => !!id && !!people[String(id)])
            .map((id): [string, UserNameRow] => [
              String(id),
              {
                id: String(id),
                name: people[String(id)],
                role: 'ADMIN' as never,
              },
            ]),
        ),
    ),
  };
  const identity = { isBlocked: jest.fn(async (_id: string) => false) };
  const config = new ConfigService({
    INTEGRATION_CREDENTIAL_SECRET: 'isolated-test-encryption-key-0001',
    LEAD_LANDING_BASE_URL: 'https://sahifa.test/',
  });
  const streams = () =>
    new StreamService(
      db().getRepository(Stream),
      db().getRepository(Click),
      db().getRepository(Lead),
      catalog as never,
      config,
    );
  const view = () =>
    new AdminStreamListService(
      db(),
      streams(),
      catalog as never,
      names as never,
    );
  const admin = () => new AdminStreamService(db(), identity as never, view());
  const geo = {
    ok: true,
    regionSoato: '1726',
    regionName: 'Toshkent shahri',
    districtSoato: '1726266',
    districtName: 'Yunusobod tumani',
    elchiRegionId: '1',
    elchiDistrictId: '10',
  };
  let phone = 0;

  return {
    offers,
    catalog,
    names,
    identity,
    streams,
    view,
    admin,
    /** Ochiq sahifa (BE-11): holat `landingState` dan. */
    landing: () =>
      new LandingService(
        db().getRepository(Stream),
        db().getRepository(Click),
        db().getRepository(OfferContent),
        catalog as never,
      ),
    /** Sahifadan lid (BE-12): har safar yangi raqam. */
    submit: (code: string) =>
      new LeadIntakeService(
        db(),
        db().getRepository(Stream),
        catalog as never,
        new LeadAddressService(db(), { send: jest.fn(() => of(geo)) } as never),
        new ConfigService({ LEAD_PHONE_OPERATOR_CODES: '90' }),
      ).create({
        lead: {
          code,
          name: 'Aziza',
          phone: `+99890${String(1234567 + phone++)}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          consentVersion: '2026-11-16',
        } as never,
        ip: null,
        userAgent: 'Mozilla/5.0',
      }),
    /** Har test oldidan: offerlar va soxta mijozlar boshlang‘ich holatda. */
    reset() {
      resetOffers();
      catalog.get.mockClear();
      catalog.list.mockClear();
      names.lookup.mockClear();
      identity.isBlocked.mockReset().mockResolvedValue(false);
    },
    mkStream: (code: string, affiliateId = '42', productId = '501') =>
      db().getRepository(Stream).save({
        code,
        affiliateId,
        productId,
        salePrice: '262000',
      }),
    row: (id: string) => db().getRepository(Stream).findOneByOrFail({ id }),
    actions: () =>
      db()
        .getRepository(FraudAction)
        .find({ order: { id: 'ASC' } }),
    stop: (streamId: string, reason = 'Aldovli reklama') =>
      admin().stop({ actorId: '7', streamId, reason }),
    resume: (streamId: string, overrideFraud?: boolean) =>
      admin().resume({
        actorId: '7',
        streamId,
        reason: 'Tuzatildi',
        overrideFraud,
      }),
    /** Firibgarlik markazi qarori bilan to‘xtatish (BE-35): admin 9, hodisa ID si qaytadi. */
    async fraudStop(streamId: string, reason = 'Tasdiqlar soxta') {
      const f = new FraudService(db());
      const incident = await f.create('9', {
        rule: FraudRule.FAKE_CONFIRM,
        streamId,
        reason: 'Soxta tasdiqlar',
      });
      await f.decide('9', incident.id, {
        action: FraudActionType.STOP_STREAM,
        reason,
      });
      return incident.id;
    },
  };
}
