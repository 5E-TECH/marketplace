#!/usr/bin/env node
/**
 * BE-129: test (staging) bazasining boshlang'ich ma'lumoti — faqat o'ylab topilgan (sintetik). Takror ishga tushirish
 * xavfsiz: bor narsa qayta yaratilmaydi. Har deployda yuradi (`scripts/staging/deploy.sh`).
 *
 *   sh scripts/staging/compose.sh run --rm --no-deps tools node scripts/staging/seed.mjs
 *
 * Mavjud yo'llar ishlatiladi: SUPERADMIN — identity `AdminSeeder` (SEED_ADMIN_*), kategoriyalar — `CategorySeeder`,
 * HQ ombor — inventory migratsiyasi (bu yerda bori tekshiriladi). Qolgani admin API orqali: test yuridik matnlar,
 * test optovik, video va qoldiqli offer.
 *
 * TC4: seed izi yo'q, lekin foydalanuvchi, lid yoki buyurtma bor baza — begona (masalan, prod nusxasi) deb
 * hisoblanadi: hech narsa yozilmaydi, chiqish kodi 3. Deploy buni servislardan oldin tekshiradi (`--check`).
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  assertStaging,
  connectDatabase,
  ForeignDataError,
  openSession,
  runMain,
  SEED_CONTRACT,
  SEED_PRODUCT,
  SEED_TIN,
  StagingError,
  waitFor,
} from './client.mjs';

const LEGAL_VERSION = '1.0.1';
const STOCK = 1_000;

const fixture = async (name, type) =>
  new Blob([await readFile(new URL(`./fixtures/${name}`, import.meta.url))], {
    type,
  });

/** Begona ma'lumot belgisi bo'ladigan jadvallar. */
const DATA_TABLES = [
  'identity.users',
  'catalog.shop',
  'lead.lead',
  'checkout.sales_order',
];

/**
 * Baza begona emasligini tekshiradi; test optovik ID si yoki null (hali seed bo'lmagan bo'sh baza). Servislardan oldin
 * ham yuradi (`--check`), shuning uchun jadval hali yo'q bo'lishi mumkin.
 */
export async function checkDatabase(db, adminPhone) {
  const { rows: columns } = await db.query(
    `SELECT table_schema || '.' || table_name AS "table", array_agg(column_name::text) AS names
       FROM information_schema.columns
      WHERE table_schema || '.' || table_name = ANY($1) GROUP BY 1`,
    [DATA_TABLES],
  );
  const tables = new Map(columns.map(({ table, names }) => [table, names]));
  // eski nusxada optovik ustunlari bo'lmasligi mumkin — unda seed izi ham yo'q
  if (tables.get('catalog.shop')?.includes('contract_number')) {
    const { rows } = await db.query(
      'SELECT id FROM catalog.shop WHERE (contract_number = $1 OR tin = $2) AND NOT is_deleted ORDER BY id LIMIT 1',
      [SEED_CONTRACT, SEED_TIN],
    );
    if (rows[0]) return String(rows[0].id);
  }
  const found = [];
  for (const table of tables.keys()) {
    const { rows } =
      table === 'identity.users'
        ? await db.query(
            'SELECT count(*)::int AS n FROM identity.users WHERE phone IS DISTINCT FROM $1',
            [adminPhone],
          )
        : await db.query(`SELECT count(*)::int AS n FROM ${table}`);
    if (rows[0].n > 0) found.push(`${table}: ${rows[0].n}`);
  }
  if (found.length)
    throw new ForeignDataError(
      `Bazada seed izi yo‘q, lekin ma’lumot bor (${found.join(', ')}). ` +
        'Prod nusxasi bo‘lishi mumkin — test bazasiga prod ma’lumoti ko‘chirilmaydi. Bazani tozalang (docs/BE-129-STAGING.md)',
    );
  return null;
}

async function seedLegalDocuments(admin) {
  for (const type of [
    'affiliate-offer',
    'personal-data-consent',
    'wholesaler-contract',
  ]) {
    const current = await admin('GET', `/legal/documents/${type}`);
    if (current.effectiveAt) continue;
    await admin('PUT', `/admin/legal/documents/${type}`, {
      version: LEGAL_VERSION,
      summary: [
        { term: 'Test', text: 'Test muhiti matni, yuridik kuchi yo‘q.' },
      ],
      sections: [
        {
          id: 's1',
          title: '1. Test muhiti',
          body: 'Bu matn faqat sinov uchun. Haqiqiy shartnoma emas.',
        },
      ],
    });
  }
}

function seedWholesaler(admin) {
  // STIR, hisob raqami va MFO — o'ylab topilgan
  return admin('POST', '/admin/wholesalers', {
    name: 'TEST optovik (staging)',
    legalType: 'LEGAL_ENTITY',
    tin: SEED_TIN,
    bankName: 'TEST bank',
    bankAccount: '20208000900000000001',
    bankMfo: '00000',
    contractNumber: SEED_CONTRACT,
    contractDate: '2026-01-01',
  }).then((wholesaler) => String(wholesaler.id));
}

async function seedProduct(admin, wholesalerId) {
  const image = new FormData();
  image.append(
    'file',
    await fixture('test-image.png', 'image/png'),
    'test-image.png',
  );
  const media = await admin('POST', '/admin/products/media', image);
  const product = await admin('POST', '/admin/products', {
    wholesalerId,
    name: SEED_PRODUCT,
    // load-test-seed.mjs dagi bilan bir xil: shu narxda tavsiya GREEN chiqadi
    basePrice: 100_000,
    affiliateFee: 65_000,
    weightGrams: 500,
    lengthMm: 200,
    widthMm: 150,
    heightMm: 100,
    imageUrl: media.url,
    mxikCode: '99999999999999999',
    packageCode: '9999999',
  });
  return String(product.id);
}

async function uploadVideo(env, admin, productId) {
  const video = await fixture('test-video.mp4', 'video/mp4');
  const policy = await admin(
    'POST',
    `/admin/products/${productId}/creatives/upload`,
    { type: 'VIDEO', contentType: 'video/mp4', size: video.size },
  );
  const form = new FormData();
  for (const [key, value] of Object.entries(policy.fields))
    form.append(key, value);
  form.append('file', video, 'test-video.mp4');
  // Tashqi manzil parol ostida — faylni ichki tarmoqdan, o'sha bucket'ga
  const bucket = new URL(policy.url).pathname.split('/').filter(Boolean).pop();
  const target = `${env.STAGING_MEDIA_URL.replace(/\/+$/, '')}/${bucket}`;
  const response = await fetch(target, { method: 'POST', body: form });
  if (!response.ok)
    throw new StagingError(`Video yuklanmadi: MinIO HTTP ${response.status}`);
  await admin('POST', `/admin/products/${productId}/creatives`, {
    objectKey: policy.objectKey,
  });
}

/** Offer sotuvga tayyor bo'lguncha yetishmagan qadamlar: tasdiq, narx, video, qoldiq. */
async function completeOffer(env, admin, db, productId) {
  const product = await admin('GET', `/admin/products/${productId}`);
  if (product.status === 'PENDING_REVIEW') {
    const checklist = await admin('GET', '/admin/moderation/checklist');
    await admin('POST', `/admin/products/${productId}/approve`, {
      checklist: checklist.items.map((item) => item.id),
    });
  }
  const pricing = await admin('GET', `/admin/products/${productId}/pricing`);
  const decisions = await admin(
    'GET',
    `/admin/products/${productId}/price-decisions`,
  );
  if (!(decisions.items ?? decisions).length)
    await admin('POST', `/admin/products/${productId}/price-decision`, {
      price: pricing.calculation.recommended,
    });
  const creatives = await admin(
    'GET',
    `/admin/products/${productId}/creatives`,
  );
  if (!creatives.some((creative) => creative.type === 'VIDEO'))
    await uploadVideo(env, admin, productId);

  const { rows } = await db.query(
    'SELECT id FROM catalog.product_variant WHERE product_id = $1 AND is_active AND NOT is_deleted ORDER BY id LIMIT 1',
    [productId],
  );
  if (!rows[0]) throw new StagingError('Test offerda faol variant yo‘q');
  const variantId = String(rows[0].id);
  const { rows: movements } = await db.query(
    'SELECT 1 FROM inventory.stock_movement WHERE variant_id = $1 LIMIT 1',
    [variantId],
  );
  if (!movements[0])
    await admin('POST', '/admin/inventory/inbound', {
      variantId,
      quantity: STOCK,
      reason: 'Staging seed (BE-129)',
    });
}

export async function main(env, { checkOnly = false } = {}) {
  assertStaging(env);
  const db = await connectDatabase(env);
  try {
    const existing = await checkDatabase(db, env.SEED_ADMIN_PHONE);
    if (checkOnly) {
      console.log('Baza tekshirildi: begona ma’lumot yo‘q');
      return;
    }
    const { rows: hq } = await db.query(
      "SELECT 1 FROM inventory.warehouse WHERE owner_type = 'HQ' AND is_active AND NOT is_deleted",
    );
    if (!hq[0]) throw new StagingError('HQ ombor yo‘q — migratsiya yurganmi?');

    // SUPERADMIN ni identity ishga tushganda yaratadi (AdminSeeder)
    await waitFor('SUPERADMIN (SEED_ADMIN_PHONE)', async () => {
      const { rowCount } = await db.query(
        "SELECT 1 FROM identity.users WHERE phone = $1 AND role = 'SUPERADMIN' AND NOT is_deleted",
        [env.SEED_ADMIN_PHONE],
      );
      return rowCount > 0;
    });
    const admin = await openSession(env, '/auth/login', {
      phone: env.SEED_ADMIN_PHONE,
      password: env.SEED_ADMIN_PASSWORD,
    });
    // Optovik (seed izi) birinchi yoziladi: keyingi qadam uzilsa, qayta yurganda begona baza deb hisoblanmaydi
    const wholesalerId = existing ?? (await seedWholesaler(admin));
    await seedLegalDocuments(admin);
    const { rows: products } = await db.query(
      'SELECT id FROM catalog.product WHERE shop_id = $1 AND name = $2 AND NOT is_deleted ORDER BY id LIMIT 1',
      [wholesalerId, SEED_PRODUCT],
    );
    const productId = products[0]
      ? String(products[0].id)
      : await seedProduct(admin, wholesalerId);
    await completeOffer(env, admin, db, productId);
    console.log(
      `Staging seed tayyor: test optovik ${wholesalerId}, test offer ${productId}`,
    );
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await runMain((env) =>
    main(env, { checkOnly: process.argv.includes('--check') }),
  );
