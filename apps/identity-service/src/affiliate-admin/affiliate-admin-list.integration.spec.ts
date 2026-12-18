import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { IdentityAffiliatePage, LegalDocumentType, Role } from '@app/common';
import { AffiliateAuthService } from '../affiliate-auth/affiliate-auth.service';
import { OtpGuardService } from '../affiliate-auth/otp-guard.service';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { AffiliateAdminListController } from './affiliate-admin-list.controller';
import { AffiliateAdminListService } from './affiliate-admin-list.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (new-roles bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

/**
 * BE-55 (§3.4) haqiqiy PostgreSQL da: `identity.affiliate.admin-list` — filtrlar, qidiruv (ism, telefon raqamlari,
 * ID, sahifa kodi), tartib va sahifa, niqoblangan telefon (`phone` kaliti yo‘q), oferta joriyligi, oxirgi kirish, blok.
 */
describeWithPostgres('BE-55 sotuvchilar ro‘yxati identity (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let affiliateAuth: AffiliateAuthService;
  let service: AffiliateAdminListService;
  let rpc: AffiliateAdminListController;
  const ids: Record<string, string> = {};
  const config = new ConfigService({
    JWT_SECRET: 'be55-affiliates',
    JWT_REFRESH_SECRET: 'be55-affiliates-refresh',
  });

  async function user(
    key: string,
    role: Role,
    phone: string,
    createdAt: string,
    extra: Partial<User> = {},
  ): Promise<string> {
    const repo = ds.getRepository(User);
    const saved = await repo.save(
      repo.create({
        name: key,
        phone,
        passwordHash: 'x',
        role,
        isActive: true,
        ...extra,
      }),
    );
    await ds.query(`UPDATE identity.users SET created_at = $2 WHERE id = $1`, [
      saved.id,
      createdAt,
    ]);
    ids[key] = String(saved.id);
    return ids[key];
  }
  const list = (query: Record<string, unknown> = {}) =>
    rpc.adminList(query) as Promise<IdentityAffiliatePage>;
  const names = (page: IdentityAffiliatePage) => page.items.map((i) => i.name);

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    schemaLock = new Client({ connectionString: url });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      IDENTITY_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.query('DROP SCHEMA IF EXISTS identity CASCADE');
    await schemaLock.query('CREATE SCHEMA identity');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'identity',
      entities: IDENTITY_DB.entities as never,
      migrations: IDENTITY_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    const jwt = new JwtService({ secret: 'be55-affiliates' });
    const notifications = { emit: () => of(undefined) };
    const auth = new AuthService(
      ds.getRepository(User),
      ds.getRepository(AuthSession),
      jwt,
      config,
      ds,
      notifications as never,
    );
    affiliateAuth = new AffiliateAuthService(
      ds.getRepository(User),
      auth,
      new OtpGuardService(config),
      jwt,
      config,
      ds,
      notifications as never,
    );
    service = new AffiliateAdminListService(ds, affiliateAuth);
    rpc = new AffiliateAdminListController(service);

    await user('Admin', Role.ADMIN, '+998900000001', '2026-01-01T00:00:00Z');
    await user(
      'Ali Operator',
      Role.OPERATOR_LEAD,
      '+998900000002',
      '2026-01-01T00:00:00Z',
    );
    await user(
      'Ali Valiyev',
      Role.AFFILIATE,
      '+998901112233',
      '2026-12-01T00:00:00Z',
    );
    await user(
      'Bobur 50%_chegirma',
      Role.AFFILIATE,
      '+998935556677',
      '2026-12-02T00:00:00Z',
    );
    await user(
      'Dilnoza',
      Role.AFFILIATE,
      '+998947778899',
      '2026-12-03T00:00:00Z',
      { isBlocked: true },
    );
    await user(
      'Erkin',
      Role.AFFILIATE,
      '+998971234560',
      '2026-12-04T00:00:00Z',
      { isBlocked: true },
    );
    await user(
      'Farrux',
      Role.AFFILIATE,
      '+998881234561',
      '2026-12-01T00:00:00Z',
      { isActive: false },
    );
    await user(
      'O‘chirilgan Ali',
      Role.AFFILIATE,
      '+998881234562',
      '2026-12-05T00:00:00Z',
      { isDeleted: true },
    );

    await ds.query(
      `INSERT INTO identity.auth_session (id, user_id, token_hash, expires_at, created_at)
       VALUES (gen_random_uuid(), $1, 'h1', now() + interval '1 day', '2026-12-10T07:00:00Z'),
              (gen_random_uuid(), $1, 'h2', now() + interval '1 day', '2026-12-11T08:00:00Z')`,
      [ids['Ali Valiyev']],
    );
    await ds.query(
      `INSERT INTO identity.activity_log (actor_id, action, entity_type, entity_id, meta, created_at)
       VALUES ($1, 'user.block', 'User', $2, '{"reason":"eski"}', '2026-12-05T00:00:00Z'),
              ($1, 'user.unblock', 'User', $2, '{}', '2026-12-06T00:00:00Z'),
              ($1, 'user.block', 'User', $2, '{"reason":"Firibgarlik","ip":"1.2.3.4"}', '2026-12-07T00:00:00Z'),
              ($1, 'user.block', 'User', $3, '{"reason":"eski"}', '2026-12-05T00:00:00Z'),
              ($1, 'user.unblock', 'User', $3, '{}', '2026-12-06T00:00:00Z'),
              ($1, 'user.block', 'User', $4, '{}', '2026-12-08T00:00:00Z')`,
      [ids['Admin'], ids['Dilnoza'], ids['Erkin'], ids['Ali Valiyev']],
    );
    await ds.query(
      `INSERT INTO identity.user_agreement (user_id, type, version, accepted_at)
       VALUES ($1, 'affiliate-offer', '1.0', '2026-12-01T10:00:00Z'),
              ($2, 'affiliate-offer', '1.0', '2026-12-02T10:00:00Z'),
              ($2, 'affiliate-offer', '1.1', '2026-12-09T10:00:00Z'),
              ($2, 'personal-data-consent', '9.9', '2026-12-10T10:00:00Z')`,
      [ids['Ali Valiyev'], ids['Bobur 50%_chegirma']],
    );
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await ds.destroy();
    }
    await schemaLock?.end();
  });

  it('faqat o‘chirilmagan AFFILIATE; tartib created_at DESC, id DESC; sahifa va totalPages', async () => {
    const all = await list();
    expect(names(all)).toEqual([
      'Erkin',
      'Dilnoza',
      'Bobur 50%_chegirma',
      'Farrux',
      'Ali Valiyev',
    ]);
    expect(all).toMatchObject({ total: 5, page: 1, limit: 20, totalPages: 1 });
    const second = await list({ page: 2, limit: 2 });
    expect(names(second)).toEqual(['Bobur 50%_chegirma', 'Farrux']);
    expect(second).toMatchObject({
      total: 5,
      page: 2,
      limit: 2,
      totalPages: 3,
    });
  });

  it('telefon faqat niqoblangan: JSON da phone kaliti va to‘liq raqam yo‘q; oxirgi kirish', async () => {
    const page = await list();
    const json = JSON.stringify(page);
    expect(json).not.toContain('"phone"');
    expect(json).not.toContain('901112233');
    const ali = page.items.find((i) => i.name === 'Ali Valiyev')!;
    expect(ali).toMatchObject({
      id: ids['Ali Valiyev'],
      phoneMasked: '****2233',
      isActive: true,
      isBlocked: false,
      firstName: null,
      lastName: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      lastLoginAt: '2026-12-11T08:00:00.000Z',
      block: null,
    });
    expect(page.items.find((i) => i.name === 'Farrux')).toMatchObject({
      isActive: false,
      lastLoginAt: null,
    });
  });

  it('blok: oxirgi user.block yozuvi (kim, sabab); undan keyin unblock bo‘lsa — null', async () => {
    const page = await list({ blocked: true });
    expect(names(page)).toEqual(['Erkin', 'Dilnoza']);
    const [erkin, dilnoza] = page.items;
    expect(dilnoza.block).toEqual({
      at: '2026-12-07T00:00:00.000Z',
      byId: ids['Admin'],
      byName: 'Admin',
      reason: 'Firibgarlik',
    });
    expect(erkin.block).toBeNull();
    expect(names(await list({ blocked: false }))).toEqual([
      'Bobur 50%_chegirma',
      'Farrux',
      'Ali Valiyev',
    ]);
  });

  it('ids / excludeIds: faqat shular yoki shulardan tashqari; ids [] — SQL siz bo‘sh sahifa', async () => {
    expect(
      names(
        await list({ ids: [ids['Ali Valiyev'], ids['Dilnoza'], ids['Admin']] }),
      ),
    ).toEqual(['Dilnoza', 'Ali Valiyev']);
    expect(
      names(await list({ excludeIds: [ids['Erkin'], ids['Farrux']] })),
    ).toEqual(['Dilnoza', 'Bobur 50%_chegirma', 'Ali Valiyev']);
    const spy = jest.spyOn(ds, 'query');
    const legal = jest.spyOn(affiliateAuth, 'legalDocument');
    try {
      expect(await list({ ids: [], page: 3, limit: 10 })).toEqual({
        items: [],
        total: 0,
        page: 3,
        limit: 10,
        totalPages: 0,
      });
      expect(spy).not.toHaveBeenCalled();
      expect(legal).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      legal.mockRestore();
    }
  });

  it('qidiruv: ism (LIKE belgilari ekranlangan), telefon raqamlari ≥4, ID (U-123 / 123), searchIds', async () => {
    expect(names(await list({ search: '  ali ' }))).toEqual(['Ali Valiyev']);
    expect(names(await list({ search: '_' }))).toEqual(['Bobur 50%_chegirma']);
    expect(names(await list({ search: '%' }))).toEqual(['Bobur 50%_chegirma']);
    expect(names(await list({ search: '2233' }))).toEqual(['Ali Valiyev']);
    expect(names(await list({ search: '+998 93 555' }))).toEqual([
      'Bobur 50%_chegirma',
    ]);
    expect((await list({ search: '233' })).total).toBe(0);
    expect(names(await list({ search: `U-${ids['Dilnoza']}` }))).toEqual([
      'Dilnoza',
    ]);
    expect(names(await list({ search: ids['Erkin'] }))).toEqual(['Erkin']);
    expect(
      names(await list({ search: 'AbCd12', searchIds: [ids['Farrux']] })),
    ).toEqual(['Farrux']);
    expect(
      names(await list({ search: 'erkin', searchIds: [ids['Farrux']] })),
    ).toEqual(['Erkin', 'Farrux']);
    expect((await list({ search: 'Ali Operator' })).total).toBe(0);
  });

  it('oferta: hujjat matnsiz — qabul qilingani joriy; 1.1 matn bilan e’lon qilinsa 1.0 joriy emas', async () => {
    const legal = jest.spyOn(affiliateAuth, 'legalDocument');
    const before = await list();
    expect(legal).toHaveBeenCalledTimes(1);
    legal.mockRestore();
    const offerOf = (page: IdentityAffiliatePage, name: string) =>
      page.items.find((i) => i.name === name)!.offer;
    expect(offerOf(before, 'Ali Valiyev')).toEqual({
      version: '1.0',
      acceptedAt: '2026-12-01T10:00:00.000Z',
      current: true,
    });
    expect(offerOf(before, 'Bobur 50%_chegirma')).toMatchObject({
      version: '1.1',
      current: true,
    });
    expect(offerOf(before, 'Dilnoza')).toBeNull();

    await affiliateAuth.publishLegalDocument(
      LegalDocumentType.AFFILIATE_OFFER,
      {
        version: '1.1',
        summary: [{ term: 'Haq', text: 'so‘mda' }],
        sections: [{ id: 's1', title: '1. Atamalar', body: 'Matn' }],
      },
      ids['Admin'],
    );
    const after = await list();
    expect(offerOf(after, 'Ali Valiyev')).toMatchObject({
      version: '1.0',
      current: false,
    });
    expect(offerOf(after, 'Bobur 50%_chegirma')).toMatchObject({
      version: '1.1',
      current: true,
    });
  });

  it('oferta hujjati yo‘q (404) — null deb olinadi; boshqa xato yashirilmaydi', async () => {
    const missing = new AffiliateAdminListService(ds, {
      legalDocument: async () => {
        throw new NotFoundException('Hujjat topilmadi');
      },
    } as never);
    const page = await missing.list({
      searchIds: [],
      excludeIds: [],
      ids: [ids['Ali Valiyev']],
      page: 1,
      limit: 20,
    });
    expect(page.items[0].offer).toMatchObject({
      version: '1.0',
      current: true,
    });
    const broken = new AffiliateAdminListService(ds, {
      legalDocument: async () => {
        throw new Error('baza uzildi');
      },
    } as never);
    await expect(
      broken.list({
        searchIds: [],
        excludeIds: [],
        ids: [ids['Ali Valiyev']],
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow('baza uzildi');
  });
});
