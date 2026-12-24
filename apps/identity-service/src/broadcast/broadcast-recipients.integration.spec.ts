import { BadRequestException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { User } from '../entities/user.entity';
import { IDENTITY_DB } from '../database';
import { BroadcastRecipientsService } from './broadcast-recipients.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** team/new-roles.integration.spec.ts dagi bilan bir xil: identity sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * C6.8 → BE-87 (ADM-7) — ommaviy xabar qabul qiluvchilari HAQIQIY Postgres'da: faqat faol, bloklanmagan,
 * o'chirilmagan sotuvchi (AFFILIATE), ro'yxatdan o'tgan sana (Toshkent kuni), lid tomonidan kelgan ids/excludeIds,
 * bigint id tartibi va yuborish paytidagi aloqa.
 */
describeWithPostgres(
  'BroadcastRecipientsService PostgreSQL (C6.8, BE-87)',
  () => {
    let dataSource: DataSource;
    let service: BroadcastRecipientsService;
    let schemaLock: Client | undefined;

    beforeAll(async () => {
      const databaseUrl = new URL(testDatabaseUrl!);
      if (!databaseUrl.pathname.toLowerCase().includes('test')) {
        throw new Error(
          'TEST_DATABASE_URL faqat nomida "test" bor alohida bazaga ishora qilishi kerak',
        );
      }
      // BE-05: identity sxemasini tashlaydigan boshqa spec bilan bir qulf
      schemaLock = new Client({ connectionString: testDatabaseUrl });
      await schemaLock.connect();
      await schemaLock.query('SELECT pg_advisory_lock($1)', [
        IDENTITY_SCHEMA_TEST_LOCK,
      ]);
      const admin = new Client({ connectionString: testDatabaseUrl });
      await admin.connect();
      await admin.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await admin.query('CREATE SCHEMA identity');
      await admin.end();

      dataSource = new DataSource({
        type: 'postgres',
        url: testDatabaseUrl,
        schema: 'identity',
        entities: [User],
        // BE-05: hamma identity migratsiyasi — yangi rollar CHECK i bilan
        migrations: IDENTITY_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      });
      await dataSource.initialize();
      service = new BroadcastRecipientsService(dataSource.getRepository(User));

      // 9 va 10 — id tartibi satr emas, son bo'yicha bo'lishini tekshiradi. Sana — Toshkent (UTC+5) chegarasi:
      // 2 — 30-noyabr 23:30 Toshkent (UTC da 18:30), 9 — 1-dekabr 00:00 Toshkent.
      await dataSource.query(`
      INSERT INTO identity.users
        (id,role,name,phone,email,password_hash,is_active,is_blocked,is_deleted,created_at) VALUES
        (1,'AFFILIATE','S1','+998900000001','s1@x.uz','h',true,false,false,'2026-11-10T05:00:00Z'),
        (2,'AFFILIATE','S2','+998900000002',NULL,'h',true,false,false,'2026-11-30T18:30:00Z'),
        (9,'AFFILIATE','S9','+998900000009',NULL,'h',true,false,false,'2026-11-30T19:00:00Z'),
        (10,'AFFILIATE','S10','+998900000010',NULL,'h',true,false,false,'2026-12-15T05:00:00Z'),
        (11,'WHOLESALER','W1','+998900000011',NULL,'h',true,false,false,'2026-12-01T05:00:00Z'),
        (12,'OPERATOR_LEAD','O1','+998900000012',NULL,'h',true,false,false,'2026-12-01T05:00:00Z'),
        (13,'ADMIN','A1','+998900000013',NULL,'h',true,false,false,'2026-12-01T05:00:00Z'),
        (14,'SUPERADMIN','SA','+998900000014',NULL,'h',true,false,false,'2026-12-01T05:00:00Z'),
        (15,'AFFILIATE','Blok','+998900000015',NULL,'h',true,true,false,'2026-12-01T05:00:00Z'),
        (16,'AFFILIATE','Nofaol','+998900000016',NULL,'h',false,false,false,'2026-12-01T05:00:00Z'),
        (17,'AFFILIATE','Ochirilgan','+998900000017',NULL,'h',true,false,true,'2026-12-01T05:00:00Z')`);
    });

    afterAll(async () => {
      if (dataSource?.isInitialized) await dataSource.destroy();
      await schemaLock?.end(); // sessiya yopilsa qulf bo‘shaydi
    });

    it('segment: faqat faol sotuvchilar — optovik, xodimlar, bloklangan, nofaol, o‘chirilgan kirmaydi; son tartibida', async () => {
      await expect(service.segment({})).resolves.toEqual({
        ids: ['1', '2', '9', '10'],
      });
    });

    it('ro‘yxatdan o‘tgan sana — Toshkent kuni, ikki chegarasi ham kiradi', async () => {
      await expect(
        service.segment({ registeredFrom: '2026-12-01' }),
      ).resolves.toEqual({ ids: ['9', '10'] });
      await expect(
        service.segment({ registeredTo: '2026-11-30' }),
      ).resolves.toEqual({ ids: ['1', '2'] });
      await expect(
        service.segment({
          registeredFrom: '2026-11-30',
          registeredTo: '2026-12-01',
        }),
      ).resolves.toEqual({ ids: ['2', '9'] });
    });

    it('lid tomoni: ids — faqat shular (bloklangan baribir chiqadi), [] — hech kim; excludeIds — shulardan tashqari', async () => {
      await expect(
        service.segment({ ids: ['10', '2', '15', '11', '999'] }),
      ).resolves.toEqual({ ids: ['2', '10'] });
      await expect(service.segment({ ids: [] })).resolves.toEqual({ ids: [] });
      await expect(
        service.segment({ excludeIds: ['1', '10'] }),
      ).resolves.toEqual({ ids: ['2', '9'] });
      await expect(
        service.segment({
          ids: ['1', '2', '9'],
          excludeIds: ['9'],
          registeredFrom: '2026-11-30',
        }),
      ).resolves.toEqual({ ids: ['2'] });
    });

    it.each([
      [{ registeredFrom: '01.12.2026' }],
      [{ registeredFrom: '2026-12-02', registeredTo: '2026-12-01' }],
      [{ ids: 'hammasi' }],
      [{ ids: ['1', 'x'] }],
      [{ excludeIds: [-1] }],
    ])('noto‘g‘ri yuklama %j — 400', async (input) => {
      await expect(service.segment(input)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('aloqa: yuborish paytida hali faol sotuvchilar — telefon va e-pochta', async () => {
      await expect(
        service.contacts({ ids: ['10', '1', '15', '16', '17', '11'] }),
      ).resolves.toEqual([
        { id: '1', phone: '+998900000001', email: 's1@x.uz' },
        { id: '10', phone: '+998900000010', email: null },
      ]);
      await expect(service.contacts({ ids: [] })).resolves.toEqual([]);
      await expect(
        service.contacts({
          ids: Array.from({ length: 501 }, (_, i) => String(i + 1)),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.contacts({})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('BE-05: bazadagi rol CHECK i eski SELLER/BUYER ni qabul qilmaydi', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO identity.users (role,name,phone,password_hash) VALUES ('BUYER','X','+998900000099','h')`,
        ),
      ).rejects.toThrow(/chk_identity_users_role/);
      const columns = (await dataSource.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='identity' AND table_name='users' AND column_name='shop_id'`,
      )) as unknown[];
      expect(columns).toEqual([]);
    });
  },
);
