/**
 * BE-75: zaxira nusxasini shifrlash — `age` formati (X25519 + ChaCha20-Poly1305). Prod serverda faqat OCHIQ kalit
 * (`BACKUP_AGE_RECIPIENT`, `age1…`) turadi: prod ham, zaxira serveri ham nusxani o'zi ocholmaydi. Yopiq kalit
 * (`AGE-SECRET-KEY-…`) — faqat tiklash paytida, fayldan. Natijani standart `age -d -i <kalit> <fayl>` ham ochadi.
 *
 *   node scripts/backup/age.mjs encrypt <age1…[,age1…]>  < ochiq > shifrlangan
 *   node scripts/backup/age.mjs decrypt <kalit fayli>    < shifrlangan > ochiq
 */
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { Decrypter, Encrypter } from 'age-encryption';

/** Vergul yoki bo'shliq bilan ajratilgan ochiq kalitlar (bittasi yo'qolsa, ikkinchisi bilan ochiladi). */
export function parseRecipients(value) {
  const recipients = String(value ?? '')
    .split(/[\s,]+/)
    .filter(Boolean);
  // qiymat xabarga chiqarilmaydi: bu yerga adashib yopiq kalit qo'yilgan bo'lishi mumkin
  if (
    !recipients.length ||
    recipients.some((r) => !/^age1[0-9a-z]{50,}$/.test(r))
  )
    throw new Error(
      'BACKUP_AGE_RECIPIENT — `age1…` bilan boshlanadigan ochiq kalit bo‘lishi kerak (yopiq kalit emas)',
    );
  return recipients;
}

/** `age-keygen` fayli: `#` izohlar va `AGE-SECRET-KEY-…` qatorlari. */
export function readIdentities(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`Yopiq kalit fayli o‘qilmadi: ${file} (${error.code})`);
  }
  const identities = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('AGE-SECRET-KEY-'));
  if (!identities.length)
    throw new Error(`Faylda yopiq kalit (AGE-SECRET-KEY-…) yo‘q: ${file}`);
  return identities;
}

/** Node oqimi → shifrlangan Node oqimi. */
export async function encryptStream(source, recipients) {
  const encrypter = new Encrypter();
  for (const recipient of recipients) encrypter.addRecipient(recipient);
  return Readable.fromWeb(await encrypter.encrypt(Readable.toWeb(source)));
}

/** Shifrlangan Node oqimi → ochiq Node oqimi; kalit mos kelmasa yoki bayt buzilgan bo'lsa — xato. */
export async function decryptStream(source, identities) {
  const decrypter = new Decrypter();
  for (const identity of identities) decrypter.addIdentity(identity);
  try {
    return Readable.fromWeb(await decrypter.decrypt(Readable.toWeb(source)));
  } catch (error) {
    if (/no identity matched/.test(error.message))
      throw new Error('Yopiq kalit bu nusxaga mos emas');
    throw error;
  }
}

async function main([command, argument]) {
  if (command === 'encrypt')
    return pipeline(
      await encryptStream(process.stdin, parseRecipients(argument)),
      process.stdout,
    );
  if (command === 'decrypt')
    return pipeline(
      await decryptStream(process.stdin, readIdentities(argument)),
      process.stdout,
    );
  throw new Error('age.mjs encrypt <ochiq kalit> | decrypt <kalit fayli>');
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`XATO: ${error.message}`);
    process.exit(1);
  });
}
