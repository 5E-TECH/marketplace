import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  ActivityLog,
  ActivityLogFilter,
  ActivityLogService,
} from '@app/common';
import { IDENTITY_DB } from '../database';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** activity-log-immutable.integration.spec.ts dagi bilan bir xil: identity sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-79 (ADM-6, TC1) haqiqiy PostgreSQL da: audit CSV qatorlari soni va tartibi ekrandagi filtr bilan bir xil —
 * `list` (ekran) `total` = `exportCount` = bo‘laklardagi yozuvlar; bir xil vaqtli yozuvlar kursor bilan yo‘qolmaydi.
 */
describeWithPostgres(
  'BE-79: audit eksporti = ekran filtri (PostgreSQL)',
  () => {
    let dataSource: DataSource;
    let schemaLock: Client | undefined;
    let service: ActivityLogService;
    let until: Date;

    beforeAll(async () => {
      if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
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
      dataSource = await new DataSource({
        type: 'postgres',
        url: testDatabaseUrl,
        schema: 'identity',
        entities: [ActivityLog],
        migrations: IDENTITY_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      service = new ActivityLogService(dataSource.getRepository(ActivityLog));

      // 30 yozuv: 3 aktor, 2 amal, kunlar bo‘yicha; har 3 tasi bir xil vaqtda (kursor tenglikda ID bo‘yicha)
      for (let i = 0; i < 30; i++)
        await dataSource.query(
          `INSERT INTO identity.activity_log (actor_id, action, entity_type, entity_id, meta, created_at)
         VALUES ($1, $2, 'User', $3, $4, $5)`,
          [
            String(7 + (i % 3)),
            i % 2 ? 'user.block' : 'shop.suspend',
            String(100 + (i % 4)),
            JSON.stringify({ phone: '+998901112233' }),
            new Date(Date.UTC(2026, 11, 1 + Math.floor(i / 3), 5, 0, 0)),
          ],
        );
      // o‘chirilgan deb belgilangan yozuv ekranda ham, faylda ham yo‘q
      await dataSource.query(
        `INSERT INTO identity.activity_log (actor_id, action, is_deleted, created_at)
       VALUES (7, 'user.block', TRUE, '2026-12-05T05:00:00Z')`,
      );
      until = new Date();
    }, 120_000);

    afterAll(async () => {
      if (dataSource?.isInitialized) {
        await dataSource.query('DROP SCHEMA IF EXISTS identity CASCADE');
        await dataSource.destroy();
      }
      if (schemaLock) {
        await schemaLock.query('SELECT pg_advisory_unlock($1)', [
          IDENTITY_SCHEMA_TEST_LOCK,
        ]);
        await schemaLock.end();
      }
    });

    /** Fayldagi yozuvlar: bo‘laklab (kichik bo‘lak — kursor ko‘p marta ishlaydi). */
    async function exported(filter: ActivityLogFilter, size: number) {
      const ids: string[] = [];
      let after: string | null = null;
      for (;;) {
        const part = await service.exportChunk(filter, until, after, size);
        ids.push(...part.map((r) => String(r.id)));
        if (part.length < size) return ids;
        after = String(part[part.length - 1].id);
      }
    }

    it.each<[string, ActivityLogFilter]>([
      ['filtrsiz', {}],
      ['aktor', { actorId: '8' }],
      ['amal', { action: 'user.block' }],
      ['ob’ekt', { entityType: 'User', entityId: '101' }],
      ['kunlar', { dateFrom: '2026-12-03', dateTo: '2026-12-06' }],
      [
        'hammasi birga',
        { actorId: '7', action: 'shop.suspend', dateFrom: '2026-12-02' },
      ],
    ])(
      'TC1 (%s): soni va tartibi ekrandagi bilan bir xil',
      async (_, filter) => {
        const screen = await service.list({ ...filter, page: 1, limit: 100 });
        await expect(service.exportCount(filter, until)).resolves.toBe(
          screen.total,
        );
        const ids = await exported(filter, 4);
        expect(ids).toEqual(screen.items.map((r) => String(r.id)));
        expect(ids.length).toBe(screen.total);
      },
    );

    it('so‘ralgan vaqtdan keyingi yozuv faylda yo‘q, ekranda bor', async () => {
      // eksport so‘ralgandan keyingi yozuv (masalan, eksportning o‘z audit yozuvi) faylga kirmaydi
      await dataSource.query(
        `INSERT INTO identity.activity_log (actor_id, action, created_at)
       VALUES (7, 'audit.export', $1)`,
        [new Date(until.getTime() + 60_000)],
      );
      const screen = await service.list({ action: 'audit.export' });
      expect(screen.total).toBe(1);
      await expect(
        service.exportCount({ action: 'audit.export' }, until),
      ).resolves.toBe(0);
    });
  },
);
