/**
 * BE-75: MinIO fayllarining zaxira nusxasi (scripts/minio-backup.sh ichida, ilova konteynerida ishlaydi).
 *
 *   node scripts/backup/minio-export.mjs <holat katalogi> <nusxa nomi> [--allow-shrink]   > tar oqimi
 *
 * Yangi yoki o'zgargan fayl MinIO dan o'qiladi, SHA-256 hisoblanadi, shifrlanadi va stdout ga tar yozuvi bo'lib chiqadi —
 * diskda bir paytda ko'pi bilan bitta (shifrlangan) fayl turadi. O'zgarmagan fayl qayta yuborilmaydi.
 *
 *   blobs/ab/<shifrlangan bayt SHA-256>.age   — fayllar; nomi o'zining checksum i (kalitsiz ham tekshiriladi)
 *   snapshots/<nusxa>.manifest.age            — ro'yxat (bucket, kalit, tur, asl SHA-256), shifrlangan
 *   snapshots/<nusxa>.sha256                  — `sha256sum -c` ro'yxati; oxirida chiqadi: u bor nusxa — to'liq
 */
import {
  appendFileSync,
  createReadStream,
  createWriteStream,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { encryptStream, parseRecipients } from './age.mjs';
import {
  hashTap,
  listAll,
  minioFromEnv,
  objectId,
  parseLines,
} from './minio-store.mjs';

/** Fayllar soni oldingi nusxadan shuncha barobar kam bo'lsa — nusxa e'lon qilinmaydi (eski nusxalar o'chib ketmasin) [taklif]. */
const SHRINK_LIMIT = 0.5;

const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const allowShrink = process.argv.includes('--allow-shrink');
const [stateDir, snapshot] = args;

const read = (name) => {
  try {
    return readFileSync(join(stateDir, name), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
};

/** ustar sarlavhasi (nom ≤ 100 belgi, hajm < 8 GiB). */
function tarHeader(name, size) {
  if (size >= 8 ** 11) throw new Error(`Fayl juda katta: ${size} bayt`);
  const header = Buffer.alloc(512);
  const octal = (value, length) =>
    `${value.toString(8).padStart(length - 1, '0')}\0`;
  header.write(name, 0);
  header.write(octal(0o600, 8), 100);
  header.write(octal(0, 8), 108);
  header.write(octal(0, 8), 116);
  header.write(octal(size, 12), 124);
  header.write(octal(Math.floor(Date.now() / 1000), 12), 136);
  header.write('        ', 148); // checksum maydoni hisobda — bo'shliq
  header.write('0', 156);
  header.write('ustar\0' + '00', 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return header;
}

async function* tarEntry(name, size, chunks) {
  yield tarHeader(name, size);
  yield* chunks;
  if (size % 512) yield Buffer.alloc(512 - (size % 512));
}

async function* exportTar() {
  if (!stateDir || !snapshot)
    throw new Error('minio-export.mjs <holat katalogi> <nusxa nomi>');
  const recipients = parseRecipients(process.env.BACKUP_AGE_RECIPIENT);
  // kalit almashsa eski fayllar yangi kalit bilan ochilmaydi — boshqa indeks, hammasi qaytadan shifrlanadi
  const recipientId = createHash('sha256')
    .update([...recipients].sort().join(','))
    .digest('hex')
    .slice(0, 12);
  const indexFile = `index-${recipientId}.jsonl`;
  const index = new Map(
    parseLines(read(indexFile)).map((entry) => [objectId(entry), entry]),
  );
  const stored = new Set(read('remote-blobs').split('\n').filter(Boolean));
  const previous = Number(
    JSON.parse(read('last-success.json') || '{}').objects,
  );

  const client = minioFromEnv();
  const listed = await listAll(client);
  if (!allowShrink && previous && listed.length < previous * SHRINK_LIMIT)
    throw new Error(
      `MinIO da ${listed.length} ta fayl, oldingi nusxada ${previous} ta edi — nusxa olinmadi, eski nusxalar joyida. ` +
        'Kamayishi to‘g‘ri bo‘lsa: sh scripts/minio-backup.sh --allow-shrink',
    );

  const spoolDir = mkdtempSync(join(tmpdir(), 'minio-export-'));
  process.on('exit', () => rmSync(spoolDir, { recursive: true, force: true }));
  const spool = join(spoolDir, 'blob.age');

  /** Oqimni shifrlab, tar yozuvi qiladi; `{ sha256, size }` — ochiq holi, `blob` — shifrlangan holining SHA-256 i. */
  async function* ship(source, nameOf) {
    const plain = hashTap();
    const cipher = hashTap();
    // manba xatosi (uzilgan ulanish) `plain` orqali shifrlash oqimiga o'tadi — yarim fayl hech qachon chiqmaydi
    const feeding = pipeline(source, plain.stream);
    feeding.catch(() => {}); // pastdagi Promise.all gacha yiqilsa ham jarayon tushunarsiz to'xtamasin
    const writing = pipeline(
      await encryptStream(plain.stream, recipients),
      cipher.stream,
      createWriteStream(spool, { mode: 0o600 }),
    );
    await Promise.all([feeding, writing]);
    const { sha256: blob, size: encryptedSize } = cipher.result();
    yield* tarEntry(nameOf(blob), encryptedSize, createReadStream(spool));
    return { ...plain.result(), blob };
  }

  const entries = [];
  let sent = 0;
  let sentBytes = 0;
  for (const object of listed) {
    const known = index.get(objectId(object));
    if (
      known &&
      known.etag === object.etag &&
      known.size === object.size &&
      stored.has(known.blob)
    ) {
      entries.push(known);
      continue;
    }
    let body;
    try {
      body = await client.getObject(object.bucket, object.key);
    } catch (error) {
      // ro'yxatdan keyin o'chirilgan (muddati tugagan yozuv, almashtirilgan rasm) — xato emas
      if (error.code === 'NoSuchKey') continue;
      throw error;
    }
    const { headers } = body;
    const { sha256, size, blob } = yield* ship(
      body,
      (id) => `blobs/${id.slice(0, 2)}/${id}.age`,
    );
    if (size !== Number(headers['content-length']))
      throw new Error(`Fayl to‘liq o‘qilmadi: ${objectId(object)}`);
    const entry = {
      bucket: object.bucket,
      key: object.key,
      size,
      etag: String(headers.etag ?? '').replaceAll('"', ''),
      sha256,
      blob,
      contentType: headers['content-type'] ?? 'application/octet-stream',
      meta: Object.fromEntries(
        Object.entries(headers).filter(([name]) =>
          name.startsWith('x-amz-meta-'),
        ),
      ),
    };
    entries.push(entry);
    // ish uzilsa keyingi safar shu joydan davom etadi (fayl zaxira serveriga yetgan bo'lsa)
    appendFileSync(join(stateDir, indexFile), `${JSON.stringify(entry)}\n`, {
      mode: 0o600,
    });
    sent += 1;
    sentBytes += size;
  }

  const lines = entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
  const manifest = yield* ship(
    Readable.from([Buffer.from(lines)]),
    () => `snapshots/${snapshot}.manifest.age`,
  );
  const checksums = Buffer.from(
    [
      `${manifest.blob}  snapshots/${snapshot}.manifest.age\n`,
      ...entries.map(
        ({ blob }) => `${blob}  blobs/${blob.slice(0, 2)}/${blob}.age\n`,
      ),
    ].join(''),
  );
  yield* tarEntry(`snapshots/${snapshot}.sha256`, checksums.length, [
    checksums,
  ]);
  yield Buffer.alloc(1024);

  const bytes = entries.reduce((total, { size }) => total + size, 0);
  // zaxira serveri nusxani qabul qilgach skript bularni asl nomga o'tkazadi
  writeFileSync(join(stateDir, `${indexFile}.next`), lines, { mode: 0o600 });
  writeFileSync(
    join(stateDir, 'last-success.json.next'),
    `${JSON.stringify({ snapshot, objects: entries.length, bytes, sent, sentBytes, finishedAt: new Date().toISOString() })}\n`,
    { mode: 0o600 },
  );
}

pipeline(Readable.from(exportTar()), process.stdout).catch((error) => {
  console.error(`XATO: ${error.message || error.code || error}`);
  process.exitCode = 1;
});
