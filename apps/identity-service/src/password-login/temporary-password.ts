import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';

const BCRYPT_ROUNDS = 10;
/** bcrypt parolning birinchi 72 baytini oladi — uzuni jim kesilib qolmasin. */
export const PASSWORD_MAX_BYTES = 72;

/** Vaqtinchalik parol: 96 bit kriptografik tasodif, 16 belgi. Faqat javobda bir marta, bazada — xeshi. */
export const temporaryPassword = (): string =>
  randomBytes(12).toString('base64url');

export const hashPassword = (password: string): Promise<string> =>
  bcrypt.hash(password, BCRYPT_ROUNDS);

let decoy: Promise<string> | undefined;

/**
 * Parol tekshiruvi. Hisob yo‘q bo‘lsa ham tasodifiy xesh bilan solishtiriladi: javob vaqtidan raqam ro‘yxatda
 * bor-yo‘qligi bilinmasin.
 */
export async function passwordMatches(
  password: string,
  passwordHash: string | undefined,
): Promise<boolean> {
  if (passwordHash !== undefined) return bcrypt.compare(password, passwordHash);
  decoy ??= hashPassword(randomBytes(32).toString('hex'));
  await bcrypt.compare(password, await decoy);
  return false;
}
