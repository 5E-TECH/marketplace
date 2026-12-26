import { readFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { Client } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { ActivityLog, Role } from '@app/common';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { AdminSeeder } from './admin.seeder';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** team/new-roles.integration.spec.ts dagi bilan bir xil: identity sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const SEED_PHONE = '+998900004101';
const SEED_PASSWORD = 'Seed!Parol-4101';
const OTHER_PHONE = '+998900004102';

/**
 * 2026-12-24: SEED_ADMIN_* env da qolib ketsa, har ishga tushish eski raqamda yangi SUPERADMIN ochardi yoki shu raqamdagi
 * odamni SUPERADMIN ga ko‘tarardi. Endi seed faqat birinchi superadminni yaratadi (docs/BE-40-ISHGA-TUSHIRISH.md, 7).
 */
describeWithPostgres(
  'AdminSeeder: faqat birinchi superadmin (PostgreSQL)',
  () => {
    let ds: DataSource;
    let users: Repository<User>;
    let schemaLock: Client | undefined;
    const logs: Record<'log' | 'warn' | 'error', string[]> = {
      log: [],
      warn: [],
      error: [],
    };

    /** identity bir marta ishga tushdi. */
    const start = (env: Record<string, string> = {}) => {
      const values: Record<string, string> = {
        SEED_ADMIN_PHONE: SEED_PHONE,
        SEED_ADMIN_PASSWORD: SEED_PASSWORD,
        ...env,
      };
      const config = { get: (key: string) => values[key] };
      return new AdminSeeder(
        users,
        config as unknown as ConfigService,
      ).onApplicationBootstrap();
    };
    const addUser = (over: Partial<User>) =>
      users.save(
        users.create({
          name: 'Test',
          phone: OTHER_PHONE,
          passwordHash: 'x',
          role: Role.SUPERADMIN,
          isActive: true,
          ...over,
        }),
      );
    /** Hamma foydalanuvchi, hamma ustuni bilan: seed bittasini ham o‘zgartirmaganini solishtirish uchun. */
    const snapshot = () => users.find({ order: { id: 'ASC' } });

    beforeAll(async () => {
      if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      schemaLock = new Client({ connectionString: testDatabaseUrl });
      await schemaLock.connect();
      await schemaLock.query('SELECT pg_advisory_lock($1)', [
        IDENTITY_SCHEMA_TEST_LOCK,
      ]);
      await schemaLock.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await schemaLock.query('CREATE SCHEMA identity');
      ds = await new DataSource({
        type: 'postgres',
        url: testDatabaseUrl,
        schema: 'identity',
        entities: [User, AuthSession, ActivityLog],
        migrations: IDENTITY_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      users = ds.getRepository(User);
    }, 120_000);

    beforeEach(async () => {
      await users.createQueryBuilder().delete().execute();
      for (const level of ['log', 'warn', 'error'] as const) {
        logs[level] = [];
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((message: unknown) => {
            logs[level].push(String(message));
          });
      }
    });

    afterEach(() => {
      jest.restoreAllMocks();
      // BE-73: qaysi holat bo‘lmasin, raqam ham, parol ham logga chiqmaydi
      const text = Object.values(logs).flat().join('\n');
      expect(text).not.toContain(SEED_PHONE.slice(-9));
      expect(text).not.toContain(SEED_PASSWORD);
    });

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
        await ds.destroy();
      }
      if (schemaLock) {
        await schemaLock.query('SELECT pg_advisory_unlock($1)', [
          IDENTITY_SCHEMA_TEST_LOCK,
        ]);
        await schemaLock.end();
      }
    });

    it('superadmin raqamini almashtirgan: qayta ishga tushganda eski raqamda yangi SUPERADMIN ochilmaydi', async () => {
      await start();
      await users.update({ phone: SEED_PHONE }, { phone: OTHER_PHONE });
      const before = await snapshot();
      await start();
      expect(await snapshot()).toEqual(before);
      expect(before).toHaveLength(1);
    });

    it('eski raqamni boshqa odam olgan: u SUPERADMIN ga ko‘tarilmaydi va yoqilmaydi', async () => {
      await start();
      await users.update({ phone: SEED_PHONE }, { phone: OTHER_PHONE });
      await addUser({
        phone: SEED_PHONE,
        role: Role.AFFILIATE,
        isActive: false,
      });
      const before = await snapshot();
      await start();
      expect(await snapshot()).toEqual(before);
    });

    it('roli ataylab tushirilgan yoki o‘chirilgan birinchi superadmin qayta ko‘tarilmaydi', async () => {
      await addUser({});
      for (const over of [
        { role: Role.ADMIN },
        { role: Role.OPERATOR_LEAD, isActive: false },
        { isActive: false, isBlocked: true, isDeleted: true },
      ]) {
        const first = await addUser({ phone: SEED_PHONE, ...over });
        const before = await snapshot();
        await start();
        expect(await snapshot()).toEqual(before);
        await users.delete({ id: first.id });
      }
    });

    it.each([
      ['bloklangan', { isBlocked: true }],
      ['nofaol', { isActive: false }],
      ['o‘chirilgan', { isActive: false, isBlocked: true, isDeleted: true }],
    ])(
      'yagona superadmin %s: seed yangisini ochmaydi va uni qayta yoqmaydi',
      async (_state, over) => {
        for (const phone of [OTHER_PHONE, SEED_PHONE]) {
          const only = await addUser({ phone, ...over });
          const before = await snapshot();
          await start();
          expect(await snapshot()).toEqual(before);
          await users.delete({ id: only.id });
        }
      },
    );

    it('superadmin yo‘q, raqam band: ko‘tarmaydi, sababini logga yozadi; bo‘sh raqam bilan yaratadi', async () => {
      await addUser({ phone: SEED_PHONE, role: Role.ADMIN, isActive: false });
      const before = await snapshot();
      await start();
      expect(await snapshot()).toEqual(before);
      expect(logs.error).toEqual([expect.stringMatching(/raqami band/)]);

      await start({ SEED_ADMIN_PHONE: OTHER_PHONE });
      const created = await users.findOneByOrFail({ phone: OTHER_PHONE });
      expect(created).toMatchObject({ role: Role.SUPERADMIN, isActive: true });
      expect(await bcrypt.compare(SEED_PASSWORD, created.passwordHash)).toBe(
        true,
      );
    });

    it('bir vaqtda ishga tushgan nusxalar: bitta superadmin, hech biri yiqilmaydi (raqamlari har xil bo‘lsa ham)', async () => {
      for (const phones of [
        [SEED_PHONE, SEED_PHONE, SEED_PHONE],
        [SEED_PHONE, OTHER_PHONE, '+998900004103'],
      ]) {
        await users.createQueryBuilder().delete().execute();
        await Promise.all(
          phones.map((phone) => start({ SEED_ADMIN_PHONE: phone })),
        );
        expect(await users.countBy({ role: Role.SUPERADMIN })).toBe(1);
        expect(await users.count()).toBe(1);
      }
    });

    it('qatorlar env da qolgan, superadmin bor: «o‘chiring» ogohlantirishi; stagingda (u yerda qatorlar kerak) — yo‘q', async () => {
      await start();
      expect(logs.warn).toEqual([]);
      await start();
      expect(logs.warn).toEqual([
        expect.stringMatching(
          /SEED_ADMIN_PHONE va SEED_ADMIN_PASSWORD.*o‘chiring/,
        ),
      ]);
      await start({ APP_ENV: 'staging' });
      expect(logs.warn).toHaveLength(1);
    });

    // Skript va hujjatdagi SQL ning o‘zi: tiklash mashqi (nusxada superadmin bor) va hech bir superadmin kira olmay qolgan prod
    it.each(['scripts/restore-drill.sh', 'docs/BE-40-ISHGA-TUSHIRISH.md'])(
      '%s dagi SQL dan keyin seed yangi superadmin ochadi',
      async (file) => {
        const sql = /UPDATE identity\.users SET [^"]+/.exec(
          readFileSync(file, 'utf8'),
        )?.[0];
        await addUser({ isBlocked: true });
        await start();
        expect(await users.count()).toBe(1);

        await ds.query(sql!);
        await start();
        expect(await users.findBy({ role: Role.SUPERADMIN })).toEqual([
          expect.objectContaining({
            phone: SEED_PHONE,
            isActive: true,
            isBlocked: false,
          }),
        ]);
      },
    );
  },
);
