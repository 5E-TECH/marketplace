import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { CatalogOfferSnapshot } from '@app/common';
import { LEAD_DB } from '../src/database';
import { LEAD_ENTITIES } from '../src/entities';

// BE-55 integratsiya testlari uchun umumiy tayyorgarlik (servis build’iga kirmaydi — `src` dan tashqarida).

/** lead.integration.spec.ts dagi bilan bir xil: lead sxemasini DROP/CREATE qiladigan spec’lar ketma-ket (BE-31). */
export const LEAD_SCHEMA_TEST_LOCK = 2_304_002;

export interface LeadTestDb {
  db: DataSource;
  close(): Promise<void>;
}

/** Toza `lead` sxemasi: qulf, DROP/CREATE, hamma migratsiya. Faqat nomida "test" bor bazada. */
export async function openLeadTestDb(url: string): Promise<LeadTestDb> {
  if (!new URL(url).pathname.toLowerCase().includes('test'))
    throw new Error(
      'TEST_DATABASE_URL faqat nomida "test" bor alohida bazaga ishora qilishi kerak',
    );
  const lock = new Client({ connectionString: url });
  await lock.connect();
  await lock.query('SELECT pg_advisory_lock($1)', [LEAD_SCHEMA_TEST_LOCK]);
  const db = new DataSource({
    type: 'postgres',
    url,
    schema: 'lead',
    entities: LEAD_ENTITIES,
    migrations: LEAD_DB.migrations,
    synchronize: false,
    logging: false,
  });
  await db.initialize();
  await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
  await db.query('CREATE SCHEMA lead');
  await db.runMigrations();
  return {
    db,
    async close() {
      if (db.isInitialized) {
        await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
        await db.destroy();
      }
      await lock.end(); // sessiya yopilsa qulf bo‘shaydi
    },
  };
}

/** Har test oldidan: hamma lead jadvali bo‘sh, ID lar 1 dan. */
export function truncateLead(db: DataSource): Promise<unknown> {
  return db.query(
    `TRUNCATE ${LEAD_ENTITIES.map((e) => `lead.${db.getMetadata(e).tableName}`).join(', ')} RESTART IDENTITY CASCADE`,
  );
}

/** Ochiq offer (qoldiq bor, narx tasdiqlangan). */
export function offerSnapshot(
  productId = '501',
  extra: Partial<CatalogOfferSnapshot> = {},
): CatalogOfferSnapshot {
  return {
    productId,
    name: 'Simsiz quloqchinlar',
    subtitle: null,
    description: null,
    images: [],
    videoUrl: null,
    categoryId: null,
    categoryName: null,
    attributes: [],
    weightGrams: 300,
    isBad: false,
    cpaAvailable: true,
    withdrawn: false,
    approvedPrice: 251000,
    maxSalePrice: 276000,
    affiliateFee: 65000,
    centerDeliveryFee: 30000,
    addressDeliveryFee: 50000,
    stock: 10,
    creatives: [],
    createdAt: '2026-11-10T09:00:00.000Z',
    ...extra,
  } as CatalogOfferSnapshot;
}
