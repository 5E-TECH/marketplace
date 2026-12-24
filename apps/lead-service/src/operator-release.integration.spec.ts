import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  CallChannel,
  CallStatus,
  CheckoutDeliveryDestination,
  LeadSource,
  LeadStatus,
  OperatorReleaseReason,
  OperatorWorkState,
} from '@app/common';
import {
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import {
  Call,
  Lead,
  LeadHistory,
  LeadItem,
  OperatorState,
  Stream,
} from './entities';
import { OperatorReleaseController } from './operator-release.controller';
import { OperatorReleaseService } from './operator-release.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-78 (DZ-11; TC7) — haqiqiy PostgreSQL: masofaviy ruxsat olingan operatorning bronlari darhol navbatga qaytadi
 * (bron muddati kutilmaydi), mijoz aytgan qayta qo‘ng‘iroq egasida qoladi, suhbatdagi lid tegilmaydi, boshqa
 * operatorning broni o‘zgarmaydi, holat «chiqdi», lid tarixida sabab; takror chaqiruv — 0.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest operator-release.integration --runInBand
 */
describeWithPostgres(
  'BE-78 masofaviy ruxsat olindi — bronlar navbatga (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let stream: Stream;
    let seq = 0;

    const seed = (extra: Partial<Lead> = {}) =>
      db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId: stream.id,
          affiliateId: '42',
          productId: '501',
          name: 'Aziza',
          phoneE164: `+99890${String(2_000_000 + ++seq).slice(-7)}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          salePrice: '189000',
          nextAttemptAt: new Date(Date.now() - 60_000),
          expiresAt: new Date(Date.now() + 3 * 24 * 3600 * 1000),
          status: LeadStatus.BOOKED,
          operatorId: '41',
          bookedUntil: new Date(Date.now() + 8 * 60_000),
          ...extra,
        }),
      );
    const leadOf = (id: string) =>
      db.getRepository(Lead).findOneByOrFail({ id });

    beforeAll(async () => {
      testDb = await openLeadTestDb(testDatabaseUrl!);
      db = testDb.db;
    });
    afterAll(async () => {
      await testDb?.close();
    });
    beforeEach(async () => {
      await truncateLead(db);
      stream = await db.getRepository(Stream).save({
        code: 'r7Qm2x',
        affiliateId: '42',
        productId: '501',
        salePrice: '189000',
      });
      await db.getRepository(OperatorState).save([
        {
          operatorId: '41',
          state: OperatorWorkState.ONLINE,
          stateSince: new Date(),
        },
        {
          operatorId: '77',
          state: OperatorWorkState.ONLINE,
          stateSince: new Date(),
        },
      ]);
    });

    it('TC7: bronlar navbatga qaytdi — yangi lid NEW, urinishli — egasiz CALLBACK, mijoz aytgani — egasida CALLBACK', async () => {
      const fresh = await seed();
      const retried = await seed({ attempts: 1 });
      const promised = await seed({ attempts: 1, bookedFromCallback: true });
      const other = await seed({ operatorId: '77' });
      const done = await seed({ status: LeadStatus.CONFIRMED });

      const released = await new OperatorReleaseService(db).release('41', '3');
      expect(released).toEqual({ released: 3 });

      expect(await leadOf(fresh.id)).toMatchObject({
        status: LeadStatus.NEW,
        operatorId: null,
        bookedUntil: null,
      });
      expect(await leadOf(retried.id)).toMatchObject({
        status: LeadStatus.CALLBACK,
        operatorId: null,
      });
      expect(await leadOf(promised.id)).toMatchObject({
        status: LeadStatus.CALLBACK,
        operatorId: '41',
        bookedFromCallback: false,
      });
      expect(await leadOf(other.id)).toMatchObject({
        status: LeadStatus.BOOKED,
        operatorId: '77',
      });
      expect(await leadOf(done.id)).toMatchObject({
        status: LeadStatus.CONFIRMED,
      });

      const history = await db
        .getRepository(LeadHistory)
        .findOneByOrFail({ leadId: fresh.id, field: 'release' });
      expect(history).toMatchObject({
        fromStatus: LeadStatus.BOOKED,
        toStatus: LeadStatus.NEW,
        actorId: '3',
        oldValue: { operatorId: '41' },
        newValue: { operatorId: null, reason: 'REMOTE_REVOKED' },
      });

      const states = await db
        .getRepository(OperatorState)
        .find({ order: { operatorId: 'ASC' } });
      expect(states.map((s) => [s.operatorId, s.state])).toEqual([
        ['41', OperatorWorkState.OFFLINE],
        ['77', OperatorWorkState.ONLINE],
      ]);

      // takror — xavfsiz
      expect(await new OperatorReleaseService(db).release('41', '3')).toEqual({
        released: 0,
      });
    });

    it('BE-80: tasdig‘i qaytarilgan, roli almashgan, bloklangan yoki o‘chirilgan operator — tarixda sababi; noma’lum sabab — sukut', async () => {
      const rpc = new OperatorReleaseController(new OperatorReleaseService(db));
      const reasonOf = async (reason?: string) => {
        const lead = await seed();
        await rpc.release({
          operatorId: '41',
          actorId: '3',
          reason: reason as OperatorReleaseReason,
        });
        const { newValue } = await db
          .getRepository(LeadHistory)
          .findOneByOrFail({ leadId: lead.id, field: 'release' });
        return (newValue as { reason: string }).reason;
      };
      expect(await reasonOf('APPROVAL_REVOKED')).toBe('APPROVAL_REVOKED');
      expect(await reasonOf('ROLE_CHANGED')).toBe('ROLE_CHANGED');
      expect(await reasonOf('ACCOUNT_BLOCKED')).toBe('ACCOUNT_BLOCKED');
      expect(await reasonOf('ACCOUNT_DELETED')).toBe('ACCOUNT_DELETED');
      expect(await reasonOf('boshqa')).toBe('REMOTE_REVOKED');
      expect(await reasonOf()).toBe('REMOTE_REVOKED');
    });

    it('suhbat ketayotgan lid tegilmaydi; qo‘shimcha tovar qatorlari olib tashlanadi (BE-45)', async () => {
      const talking = await seed();
      const withUpsell = await seed();
      await db.getRepository(Call).save(
        db.getRepository(Call).create({
          ref: randomUUID(),
          leadId: talking.id,
          operatorId: '41',
          channel: CallChannel.APP_BRIDGE,
          customerPhoneHash: 'x'.repeat(64),
          status: CallStatus.CONNECTED,
        }),
      );
      await db.getRepository(LeadItem).save([
        {
          leadId: withUpsell.id,
          productId: '501',
          productName: 'Choynak',
          salePrice: '189000',
          quantity: 1,
          position: 0,
        },
        {
          leadId: withUpsell.id,
          productId: '502',
          productName: 'Piyola',
          salePrice: '25000',
          quantity: 1,
          position: 1,
          isUpsell: true,
        },
      ] as Partial<LeadItem>[]);

      expect(await new OperatorReleaseService(db).release('41', null)).toEqual({
        released: 1,
      });
      expect(await leadOf(talking.id)).toMatchObject({
        status: LeadStatus.BOOKED,
        operatorId: '41',
      });
      expect(await leadOf(withUpsell.id)).toMatchObject({
        status: LeadStatus.NEW,
      });
      expect(
        await db.getRepository(LeadItem).countBy({ leadId: withUpsell.id }),
      ).toBe(0);
    });
  },
);
