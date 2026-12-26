import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';

/**
 * BE-52 (T6 «Yozuv»): qo‘ng‘iroq yozuvining o‘z nusxasi AES-256-GCM bilan shifrlanadi [taklif]. Kalit — env
 * `CALL_RECORDING_ENCRYPTION_KEY` (32 bayt, base64; qiymati hech qayerga yozilmaydi). Fayl shakli:
 * `ELCR` | versiya (1 bayt) | kalit versiyasi (1 bayt) | iv (12) | shifrlangan matn | tag (16). Qo‘shimcha
 * autentifikatsiya ma’lumoti — qo‘ng‘iroq ID si: bir qo‘ng‘iroq fayli boshqasining o‘rniga qo‘yilsa ochilmaydi.
 */
const MAGIC = Buffer.from('ELCR', 'ascii');
const FORMAT_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 2 + IV_BYTES;
const ALGO = 'aes-256-gcm';

export interface RecordingKey {
  version: number;
  key: Buffer;
}

/** Env qiymatidan kalit; noto‘g‘ri yoki yo‘q — null (nusxa olish o‘chiq). */
export function parseRecordingKey(
  value: string | undefined | null,
  version = 1,
): RecordingKey | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const key = /^[0-9a-f]{64}$/i.test(raw)
    ? Buffer.from(raw, 'hex')
    : Buffer.from(raw, 'base64');
  if (key.length !== 32) return null;
  return { version, key };
}

export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function aad(callId: string): Buffer {
  return Buffer.from(`elchi:call-recording:${callId}`, 'utf8');
}

export function encryptRecording(
  plain: Buffer,
  key: RecordingKey,
  callId: string,
): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key.key, iv);
  cipher.setAAD(aad(callId));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([
    MAGIC,
    Buffer.from([FORMAT_VERSION, key.version]),
    iv,
    body,
    cipher.getAuthTag(),
  ]);
}

/** Fayl qaysi kalit versiyasi bilan shifrlangan (kalit almashtirish uchun). */
export function recordingKeyVersion(payload: Buffer): number | null {
  if (
    payload.length < HEADER_BYTES + TAG_BYTES ||
    !payload.subarray(0, MAGIC.length).equals(MAGIC) ||
    payload[MAGIC.length] !== FORMAT_VERSION
  )
    return null;
  return payload[MAGIC.length + 1];
}

/** Ochish; kalit, qo‘ng‘iroq yoki fayl mos kelmasa — xato (GCM tag). */
export function decryptRecording(
  payload: Buffer,
  key: RecordingKey,
  callId: string,
): Buffer {
  const version = recordingKeyVersion(payload);
  if (version === null) throw new Error('Yozuv fayli shakli noto‘g‘ri');
  if (version !== key.version)
    throw new Error(`Yozuv boshqa kalit bilan shifrlangan (v${version})`);
  const iv = payload.subarray(MAGIC.length + 2, HEADER_BYTES);
  const tag = payload.subarray(payload.length - TAG_BYTES);
  const decipher = createDecipheriv(ALGO, key.key, iv);
  decipher.setAAD(aad(callId));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(payload.subarray(HEADER_BYTES, payload.length - TAG_BYTES)),
    decipher.final(),
  ]);
}
