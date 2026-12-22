// BE-130 (TC3): bazadagi shifrlangan qiymatlar hozirgi env kalitlari bilan ochiladimi — kalitlar nusxadan
// tiklangach, server ko'chirilgach yoki kalit almashtirilgach. Faqat o'qiydi; ekranga faqat soni chiqadi, qiymat emas.
//
//   docker compose --env-file .env.production -f docker-compose.prod.yml exec -T api-gateway \
//     node --input-type=module - < scripts/keys-open-check.mjs
//
// Chiqish kodi: 0 — amaldagi hamma qator ochildi; 1 — ochilmagan yoki o'qib bo'lmagani bor; 2 — shifrlangan qator
// umuman yo'q (bo'sh yoki boshqa baza — hech narsa isbotlanmadi). Servis DB rollari yoqilgan bo'lsa (BE-36) — hamma
// sxemani o'qiy oladigan foydalanuvchi bilan. docs/BE-130-SIRLAR.md
import { createDecipheriv, createHash } from 'node:crypto';
import pg from 'pg';

/**
 * `encryptSecret` (libs/common/src/security/crypto.util.ts) bilan yozilgan ustunlar: kalit, jadval, ustun, amaldagi
 * qatorlar sharti. Qolgan qatorlar — tarix: kalit almashtirilgach ular eski kalitda qoladi, bu xato emas.
 */
const COLUMNS = [
  [
    'SELF_EMPLOYED_SECRET_KEY',
    'finance.self_employed_application',
    'pinfl_cipher',
    "status IN ('PENDING', 'VERIFIED')",
  ],
  [
    'TWO_FACTOR_SECRET_KEY',
    'identity.users',
    'totp_secret_enc',
    'NOT is_deleted',
  ],
  [
    'INTEGRATION_CREDENTIAL_SECRET',
    'payment.provider_config',
    'secret_encrypted',
    'is_active',
  ],
  [
    'INTEGRATION_CREDENTIAL_SECRET',
    'lead.stream',
    'postback_secret_enc',
    'NOT is_deleted',
  ],
  [
    'INTEGRATION_CREDENTIAL_SECRET',
    'lead.stream',
    'capi_token_enc',
    'NOT is_deleted',
  ],
  [
    'INTEGRATION_CREDENTIAL_SECRET',
    'lead.stream',
    'tiktok_token_enc',
    'NOT is_deleted',
  ],
  [
    'PAYOUT_SECRET_KEY',
    'finance.payout_card',
    'token_cipher',
    "status = 'ACTIVE'",
  ],
  [
    'PAYOUT_SECRET_KEY',
    'finance.withdrawal_request',
    'card_token_cipher',
    "status = 'PAYING'",
  ],
];
/** Migratsiyasi hali `dev` da yo'q (BE-111) — ustun bo'lmasa xato emas. */
const NOT_YET = new Set(['tiktok_token_enc']);

/** Shakl: iv:tag:matn (hex), AES-256-GCM, kalit — sirning SHA-256 i. Boshqa kalit bo'lsa tag mos kelmaydi. */
function opens(payload, secret) {
  try {
    const [iv, tag, data] = payload
      .split(':')
      .map((part) => Buffer.from(part, 'hex'));
    const key = createHash('sha256').update(secret).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    decipher.update(data);
    decipher.final();
    return true;
  } catch {
    return false;
  }
}

const { DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME } = process.env;
const db = new pg.Client({
  host: DB_HOST,
  port: Number(DB_PORT ?? 5432),
  user: DB_USERNAME,
  password: DB_PASSWORD,
  database: DB_NAME,
});
await db.connect();
let failed = false;
let total = 0;
try {
  for (const [name, table, column, live] of COLUMNS) {
    let rows;
    try {
      ({ rows } = await db.query(
        `SELECT ${column} AS value, (${live}) AS live FROM ${table} WHERE ${column} IS NOT NULL`,
      ));
    } catch (error) {
      // ustun yoki jadval yo'q, ruxsat yo'q — «0 ta» deb o'tkazib yuborilmaydi
      if (error.code === '42703' && NOT_YET.has(column)) continue;
      failed = true;
      console.log(`XATO ${table}.${column}: o‘qib bo‘lmadi (${error.message})`);
      continue;
    }
    total += rows.length;
    const secret = process.env[name]?.trim();
    const count = (part) =>
      `${part.filter((row) => secret && opens(row.value, secret)).length}/${part.length}`;
    const current = count(rows.filter((row) => row.live));
    const old = count(rows.filter((row) => !row.live));
    const ok = ((n) => n[0] === n[1])(current.split('/'));
    if (!ok) failed = true;
    console.log(
      `${ok ? 'OK' : 'XATO'} ${table}.${column}: ${current} ochildi; tarix ${old} (${name}${secret ? '' : ' — env da yo‘q'})`,
    );
  }
} finally {
  await db.end();
}
console.log(
  'Tarixda ochilmagani bo‘lsa: kalit almashtirilgan bo‘lsa — kutilgan; tiklashdan keyin — eski nusxadagi kalit kerak.\n' +
    'CALL_RECORDING_ENCRYPTION_KEY: fayllar MinIO da — nizoli bitta yozuvni admin panelda tinglab tekshiring.',
);
if (failed) process.exitCode = 1;
else if (!total) {
  console.log(
    'Shifrlangan qator yo‘q: baza bo‘sh yoki boshqa baza — hech narsa isbotlanmadi.',
  );
  process.exitCode = 2;
}
