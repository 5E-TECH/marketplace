import { Role } from '../enums';

// BE-139 (ega qarori 2026-12-23): telefoniya ulanmagan MVP rejimida operatorga mijozning to‘liq raqami. Vaqtincha —
// provayder (EQ-02) ulangach raqam yana yashirin. docs/BE-15-TELEFONIYA.md, «Vaqtincha rejim».

/** Env (lead-service): `on` | `off`, sukut — o‘chiq. `TELEPHONY_API_URL` berilgan bo‘lsa e’tiborsiz. */
export const OPERATOR_PHONE_REVEAL_ENV = 'OPERATOR_PHONE_REVEAL';

/** Auditdagi yozuv: har to‘liq raqam berilishi. Raqamning o‘zi yozilmaydi. */
export const LEAD_PHONE_REVEAL_AUDIT = {
  ACTION: 'lead.phone.reveal',
  ENTITY: 'Lead',
} as const;

/**
 * Kartani kim so‘radi — gateway tokendan va so‘rovdan to‘ldiradi (`phoneViewer`). RPC da bo‘lmasa raqam berilmaydi:
 * kartani o‘z ishi uchun o‘qiydigan joylar (buyurtma kartasi va hokazo) uni yubormaydi.
 */
export interface LeadPhoneViewer {
  userId: string;
  role: Role;
  ip: string | null;
}
