import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { sendRpc } from '@app/common';

const logger = new Logger('AdminAudit');

export interface AuditEntry {
  actorId: string;
  action: string;
  entityType: string;
  entityId: string | null;
  meta: Record<string, unknown>;
  /** So‘rov IP si — `meta.ip` ga yoziladi (bo‘sh bo‘lsa null). */
  ip?: string | null;
}

/**
 * BE-27 (ADM-6, QA 2026-12-16): sozlama va pul amallari auditi. Amal saqlangandan keyin kutib yoziladi, bir marta qayta
 * uriniladi; baribir yozilmasa amal javobi qaytadi (o‘zgarish allaqachon saqlangan, uni qaytarib bo‘lmaydi), xato
 * logda. «Yuborib unut» (`void sendRpc(...).catch(() => undefined)`) o‘rniga — moliya sozlamalaridagi qoida bilan bir.
 * Natija: yozildi — true, ikki urinish ham o‘tmadi — false.
 */
export async function writeAudit(
  identity: ClientProxy,
  entry: AuditEntry,
): Promise<boolean> {
  const { ip, ...rest } = entry;
  const payload = { ...rest, meta: { ...entry.meta, ip: ip || null } };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await sendRpc(identity, { cmd: 'identity.audit.log' }, payload);
      return true;
    } catch (error) {
      if (attempt === 2)
        logger.error(
          `Audit yozilmadi (${entry.action} ${entry.entityType}#${entry.entityId ?? '-'}): ${(error as Error)?.message ?? String(error)}`,
        );
    }
  }
  return false;
}
