import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  LEAD_WORK_ROLES,
  OperatorReleaseReason,
  OperatorReleaseResult,
  REMOTE_ACCESS_RPC,
  Role,
  sendRpc,
} from '@app/common';

const logger = new Logger('RoleChangeRelease');

/**
 * Yangi rol lid bilan ishlamaydi: ochiq bronlari navbatga qaytadi, holati «chiqdi» (BE-78 va BE-80 dagi o‘tish).
 * Oldingi rol tekshirilmaydi — bron ham, holat ham bo‘lmasa hech narsa o‘zgarmaydi. Rol allaqachon saqlangan:
 * lead-service javob bermasa ham so‘rov yiqilmaydi, bron muddati bilan qaytadi, takror so‘rov qayta urinadi.
 */
export async function releaseRoleChanged(
  lead: ClientProxy,
  input: { userId: string; role: Role; actorId: string },
): Promise<void> {
  if (LEAD_WORK_ROLES.includes(input.role)) return;
  await sendRpc<OperatorReleaseResult>(
    lead,
    { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
    {
      operatorId: input.userId,
      actorId: input.actorId,
      reason: OperatorReleaseReason.ROLE_CHANGED,
    },
  ).catch((error: Error) =>
    logger.warn(
      `Foydalanuvchi ${input.userId}: rol almashdi, bronlar qaytarilmadi — ${error.message}`,
    ),
  );
}
