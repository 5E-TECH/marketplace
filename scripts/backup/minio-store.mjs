/** BE-75: MinIO zaxirasining umumiy qismi — ulanish, manifest qatorlari, oqim xeshi. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { Client } from 'minio';
import { decryptStream } from './age.mjs';

/**
 * Tasdiqlanmagan yuklamalar papkalari: MinIO ularni 1 kunda o'zi o'chiradi (file-service lifecycle), yakuniy fayl boshqa
 * joyga ko'chiriladi — zaxiraga olinmaydi [taklif]. Ro'yxat kod bilan bir xilligini minio-backup.test.mjs tekshiradi.
 */
export const TEMPORARY_FOLDERS = [
  'creative-uploads',
  'academy-uploads',
  'private-uploads',
];

export function minioFromEnv(env = process.env) {
  for (const name of ['MINIO_ENDPOINT', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY'])
    if (!env[name]) throw new Error(`${name} berilmagan`);
  return new Client({
    endPoint: env.MINIO_ENDPOINT,
    port: Number(env.MINIO_PORT || 9000),
    useSSL: env.MINIO_USE_SSL === 'true',
    region: env.MINIO_REGION || 'us-east-1',
    accessKey: env.MINIO_ACCESS_KEY,
    secretKey: env.MINIO_SECRET_KEY,
  });
}

/** Zaxiralanadigan hamma fayl: `{ bucket, key, etag, size }`. Bucketlar sozlanmaydi — bori hammasi. */
export async function listAll(client) {
  const objects = [];
  for (const { name: bucket } of await client.listBuckets())
    for await (const item of client.listObjectsV2(bucket, '', true)) {
      if (!item.name || TEMPORARY_FOLDERS.includes(item.name.split('/')[0]))
        continue;
      objects.push({
        bucket,
        key: item.name,
        etag: item.etag,
        size: item.size,
      });
    }
  return objects;
}

export const objectId = ({ bucket, key }) => `${bucket}/${key}`;

/** Manifest va indeks — JSON qatorlar. Uzilib qolgan yozuvning yarim qatori (indeksda) tashlab yuboriladi. */
export function parseLines(text) {
  const entries = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  return entries;
}

/** Oqimdan o'tgan baytlar soni va SHA-256 (`result()` — oqim tugagach). */
export function hashTap() {
  const hash = createHash('sha256');
  let size = 0;
  const stream = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  return { stream, result: () => ({ sha256: hash.digest('hex'), size }) };
}

/** Zaxira serveridagi nusxa ro'yxati (`<katalog>/snapshots/<nusxa>.manifest.age`) — faqat yopiq kalit bilan o'qiladi. */
export async function readManifest(dir, snapshot, identities) {
  const file = createReadStream(
    join(dir, 'snapshots', `${snapshot}.manifest.age`),
  );
  const chunks = [];
  for await (const chunk of await decryptStream(file, identities))
    chunks.push(chunk);
  return Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export const blobPath = (dir, blob) =>
  join(dir, 'blobs', blob.slice(0, 2), `${blob}.age`);
