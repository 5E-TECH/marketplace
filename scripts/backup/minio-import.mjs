/**
 * BE-75: zaxira nusxasidan MinIO ga tiklash — oylik mashqda (scripts/restore-drill.sh) ham, haqiqiy tiklashda ham.
 *
 *   node scripts/backup/minio-import.mjs <zaxira katalogi>/minio <nusxa> <yopiq kalit fayli> [--only <bucket>/<kalit boshi>] [--overwrite]
 *
 * Har fayl ochiladi, SHA-256 i ro'yxatdagi (yuklangan paytdagi) bilan solishtiriladi va o'sha bucket/kalitga, turi va
 * metama'lumoti bilan yoziladi. MinIO da bor faylga tegilmaydi (`--overwrite` bo'lmasa). Bitta fayl ochilmasa qolganlari
 * baribir tiklanadi, lekin natija — xato.
 */
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { decryptStream, readIdentities } from './age.mjs';
import {
  blobPath,
  hashTap,
  listAll,
  minioFromEnv,
  objectId,
  readManifest,
} from './minio-store.mjs';

const args = process.argv.slice(2);
const overwrite = args.includes('--overwrite');
const onlyAt = args.indexOf('--only');
const only = onlyAt === -1 ? '' : args[onlyAt + 1];
const [dir, snapshot, identityFile] = args;

async function main() {
  if (!dir || !snapshot || !identityFile || only === undefined)
    throw new Error(
      'minio-import.mjs <katalog> <nusxa> <kalit fayli> [--only <bucket>/<kalit boshi>] [--overwrite]',
    );
  const identities = readIdentities(identityFile);
  const entries = (await readManifest(dir, snapshot, identities)).filter(
    (entry) => objectId(entry).startsWith(only),
  );
  const client = minioFromEnv();
  const present = new Set(
    overwrite ? [] : (await listAll(client)).map(objectId),
  );
  for (const bucket of new Set(entries.map((entry) => entry.bucket)))
    if (!(await client.bucketExists(bucket))) await client.makeBucket(bucket);

  let restored = 0;
  let skipped = 0;
  let bytes = 0;
  let failed = 0;
  for (const entry of entries) {
    if (present.has(objectId(entry))) {
      skipped += 1;
      continue;
    }
    try {
      const plain = hashTap();
      const reading = pipeline(
        await decryptStream(
          createReadStream(blobPath(dir, entry.blob)),
          identities,
        ),
        plain.stream,
      );
      reading.catch(() => {}); // xato pastdagi Promise.all da ushlanadi
      await Promise.all([
        client.putObject(entry.bucket, entry.key, plain.stream, entry.size, {
          'Content-Type': entry.contentType,
          ...entry.meta,
        }),
        reading,
      ]);
      const { sha256, size } = plain.result();
      if (sha256 !== entry.sha256 || size !== entry.size) {
        await client.removeObject(entry.bucket, entry.key);
        throw new Error('SHA-256 ro‘yxatdagi bilan mos emas');
      }
      restored += 1;
      bytes += size;
    } catch (error) {
      failed += 1;
      console.error(`Tiklanmadi: ${objectId(entry)} — ${error.message}`);
    }
  }
  console.log(
    `${entries.length} ta fayldan ${restored} tasi tiklandi (${Math.ceil(bytes / 1024 / 1024)} MB), oldindan bor: ${skipped}, tiklanmadi: ${failed}`,
  );
  if (failed) throw new Error(`${failed} ta fayl tiklanmadi`);
}

main().catch((error) => {
  console.error(`XATO: ${error.message || error.code || error}`);
  process.exitCode = 1;
});
