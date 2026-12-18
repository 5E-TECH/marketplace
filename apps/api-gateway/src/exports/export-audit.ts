import { ServiceUnavailableException } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { JwtUser, sendRpc } from '@app/common';

export const EXPORT_AUDIT_FAILED =
  'Audit yozilmadi — eksport hozir ochilmaydi, qayta urinib ko‘ring';

/**
 * BE-79 (TC3): eksport audit jurnaliga yoziladi — kim (impersonatsiyada kim nomidan), qaysi hisobot, filtr, qatorlar
 * soni, IP. Audit yozilmasa fayl berilmaydi (503) — lidlar, buyurtmalar va sverka eksporti bilan bir qoida.
 */
export async function auditExport(
  identity: ClientProxy,
  user: JwtUser,
  entry: {
    action: string;
    entityType: string;
    entityId?: string | null;
    meta: Record<string, unknown>;
  },
  ip: string | undefined,
): Promise<void> {
  try {
    await sendRpc(
      identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: user.sub,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        meta: {
          ...entry.meta,
          ...(user.impersonatedBy
            ? { impersonatedBy: user.impersonatedBy }
            : {}),
          ip: ip || null,
        },
      },
    );
  } catch {
    throw new ServiceUnavailableException(EXPORT_AUDIT_FAILED);
  }
}
