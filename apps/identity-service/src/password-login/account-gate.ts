import type { DataSource } from 'typeorm';
import { AccountGate, LegalDocumentType, Role } from '@app/common';
import type { User } from '../entities/user.entity';
import { passwordChangeRequired } from './sms-login';
import { awaitingApproval } from '../operator-application/freelance-operator';

/** Sotuvchi ishlashi uchun qabul qilishi shart hujjatlar (BE-06 ro‘yxati bilan bir xil). */
export const AFFILIATE_DOCUMENTS = [
  LegalDocumentType.AFFILIATE_OFFER,
  LegalDocumentType.PERSONAL_DATA_CONSENT,
] as const;

type Queryable = Pick<DataSource, 'query'>;

/** Hozir amal qiladigan versiyasining matni bor (e’lon qilingan) hujjat turlari. */
export async function publishedAffiliateDocuments(
  db: Queryable,
): Promise<LegalDocumentType[]> {
  const rows = (await db.query(
    `SELECT type FROM (
       SELECT DISTINCT ON (type) type, sections FROM identity.legal_document
        WHERE type = ANY($1) AND (effective_at IS NULL OR effective_at <= now())
        ORDER BY type, COALESCE(effective_at, created_at) DESC, id DESC) AS current
      WHERE jsonb_array_length(sections) > 0`,
    [AFFILIATE_DOCUMENTS],
  )) as Array<{ type: LegalDocumentType }>;
  return rows.map((row) => row.type);
}

/**
 * BE-140: hisob to‘liq ochilmaguncha qaysi qadam qolgan — gateway `authorize-token` javobidan ko‘radi va shu qadam
 * yo‘llaridan boshqasini 403 qiladi. Avval parol (uni admin ham biladi), keyin oferta.
 *
 * Oferta — faqat sotuvchi: SMS o‘chiq rejimda yoki hisobini admin ochgan bo‘lsa (rejim qayta yoqilgach ham). SMS bilan
 * o‘zi ro‘yxatdan o‘tgan sotuvchi ofertani ro‘yxatda qabul qilgan. Bir marta qabul qilgan sotuvchini yangi versiya
 * to‘xtatmaydi — BE-06 dagi `pendingAgreements` banneri.
 *
 * BE-80: YaTT operator — arizasi tasdiqlanmaguncha faqat ariza sahifasi (rejimdan qat’i nazar).
 */
export async function pendingAccountGate(
  db: Queryable,
  user: Pick<
    User,
    | 'id'
    | 'role'
    | 'mustChangePassword'
    | 'accountOpenedAt'
    | 'employment'
    | 'isActive'
  >,
  smsLogin: boolean,
): Promise<AccountGate | null> {
  if (passwordChangeRequired(user, smsLogin))
    return AccountGate.PASSWORD_CHANGE_REQUIRED;
  if (awaitingApproval(user)) return AccountGate.OPERATOR_NOT_APPROVED;
  if (user.role !== Role.AFFILIATE || (smsLogin && !user.accountOpenedAt))
    return null;
  const accepted = (await db.query(
    `SELECT DISTINCT type FROM identity.user_agreement WHERE user_id = $1 AND type = ANY($2)`,
    [String(user.id), AFFILIATE_DOCUMENTS],
  )) as Array<{ type: LegalDocumentType }>;
  if (accepted.length === AFFILIATE_DOCUMENTS.length) return null;
  // e’lon qilinmagan hujjatni qabul qilib bo‘lmaydi — u hisobni to‘xtatmaydi
  const published = await publishedAffiliateDocuments(db);
  return published.some((type) => !accepted.some((row) => row.type === type))
    ? AccountGate.OFFER_NOT_ACCEPTED
    : null;
}
