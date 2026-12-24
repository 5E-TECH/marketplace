/**
 * BE-75: oylik mashq tekshiruvi — tiklangan baza va fayllar ustida ko'tarilgan ilovada (scripts/restore-drill.sh, yopiq
 * tarmoqda) test buyurtma va KYC fayli API orqali ochiladi: SQL emas, foydalanuvchi ko'radigan yo'l.
 *
 *   node scripts/backup/drill-check.mjs <zaxira katalogi>/minio <nusxa> <yopiq kalit fayli>   > hisobot qatorlari
 *
 * Env: DB_*, SEED_ADMIN_* (mashq uchun yaratilgan vaqtinchalik superadmin), RESTORE_ORDER_ID (bo'sh — oxirgi buyurtma).
 */
import { createHash } from 'node:crypto';
import pg from 'pg';
import { readIdentities } from './age.mjs';
import { objectId, readManifest } from './minio-store.mjs';

const api = process.env.API_URL ?? 'http://api-gateway:3000/api/v1';
const mediaBucket = process.env.MINIO_BUCKET || 'marketplace-media';

/** Bazadagi fayl kalitlari — zaxirada shu fayllar bormi (ro'yxat bucket bilan). */
const REFERENCES = [
  ['catalog.wholesaler_document', 'object_key'],
  ['catalog.creative', 'object_key'],
  ['identity.academy_lesson', 'video_key'],
  ['inventory.inbound_dispute_file', 'object_key'],
  ['inventory.wholesaler_return_act', 'signed_object_key'],
  ['inventory.return_inspection_photo', 'object_key'],
  ['checkout.return_photo', 'object_key'],
  ['finance.self_employed_application', 'document_key'],
];

async function call(path, { token, ...options } = {}) {
  const response = await fetch(`${api}${path}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(
      `${options.method ?? 'GET'} ${path}: HTTP ${response.status}`,
    );
  return response;
}
const json = async (response) => {
  const body = await response.json();
  return body?.data ?? body;
};

async function main([dir, snapshot, identityFile]) {
  const manifest = new Map(
    (await readManifest(dir, snapshot, readIdentities(identityFile))).map(
      (entry) => [objectId(entry), entry],
    ),
  );
  const db = new pg.Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  await db.connect();
  try {
    const login = await json(
      await call('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          phone: process.env.SEED_ADMIN_PHONE,
          password: process.env.SEED_ADMIN_PASSWORD,
        }),
      }),
    );
    const token = login.accessToken;
    if (!token) throw new Error('mashq superadmini tizimga kira olmadi');

    const orderId =
      process.env.RESTORE_ORDER_ID ||
      (await db.query('SELECT max(id) AS id FROM checkout.sales_order')).rows[0]
        .id;
    if (!orderId)
      throw new Error(
        'bazada buyurtma yo‘q — prodda test buyurtma yarating, mashq shuni ochib ko‘radi',
      );
    const order = await json(await call(`/admin/orders/${orderId}`, { token }));
    if (String(order.id) !== String(orderId))
      throw new Error(`buyurtma №${orderId}: javobda boshqa buyurtma`);
    console.log(`- Test buyurtma: №${orderId} ochildi (admin API)`);

    const document = (
      await db.query(
        `SELECT id, shop_id, object_key FROM catalog.wholesaler_document WHERE kind = 'KYC' ORDER BY id DESC LIMIT 1`,
      )
    ).rows[0];
    if (!document)
      throw new Error(
        'bazada KYC fayli yo‘q — prodda test optovikka KYC yuklang, mashq shuni ochib ko‘radi',
      );
    const saved = manifest.get(`${mediaBucket}/${document.object_key}`);
    if (!saved)
      throw new Error(`KYC hujjati №${document.id} fayl zaxirasida yo‘q`);
    const link = await json(
      await call(
        `/admin/wholesalers/${document.shop_id}/documents/${document.id}/link`,
        { token, method: 'POST' },
      ),
    );
    const file = Buffer.from(
      await (
        await call(link.url.slice(link.url.indexOf('/api/v1') + 7))
      ).arrayBuffer(),
    );
    if (createHash('sha256').update(file).digest('hex') !== saved.sha256)
      throw new Error(
        `KYC hujjati №${document.id}: SHA-256 yuklangan paytdagidan farq qiladi`,
      );
    console.log(
      `- KYC fayli: hujjat №${document.id} (optovik №${document.shop_id}) API orqali ochildi, ${file.length} bayt, SHA-256 mos`,
    );

    const missing = [];
    let references = 0;
    for (const [table, column] of REFERENCES) {
      const { rows } = await db.query(
        `SELECT ${column} AS key FROM ${table} WHERE ${column} IS NOT NULL`,
      );
      references += rows.length;
      const lost = rows.filter(
        ({ key }) => !manifest.has(`${mediaBucket}/${key}`),
      ).length;
      if (lost) missing.push(`${table}: ${lost}`);
    }
    // xato emas: prodda ham yo'q bo'lgan yoki ikki nusxa orasida o'chirilgan fayl — lekin ko'rinib tursin
    console.log(
      `- Bazadagi ${references} ta fayl havolasidan zaxirada yo‘g‘i: ${missing.join(', ') || '0'}`,
    );
  } finally {
    await db.end();
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`XATO: ${error.message || error.code || error}`);
  process.exitCode = 1;
});
