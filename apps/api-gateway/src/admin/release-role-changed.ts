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

const logger = new Logger('OperatorRelease');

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
  await release(lead, input, OperatorReleaseReason.ROLE_CHANGED);
}

/**
 * Hisob yopildi (blok yoki jamoadan o‘chirish): lid bilan ishlaydigan xodimning ochiq bronlari shu zahoti navbatga
 * qaytadi, holati «chiqdi». `role` — hisobning identity qaytargan roli; boshqa rolda lead-service ga murojaat yo‘q.
 * Rol noma’lum bo‘lsa (deploy paytida eski identity o‘chirishda uni qaytarmaydi) ham chaqiriladi: bronsiz foydalanuvchida
 * hech narsa o‘zgarmaydi, o‘chirishni esa takrorlab bo‘lmaydi. Hisob allaqachon yopilgan: lead-service xatosi so‘rovni
 * yiqitmaydi (rol almashgandagi kabi).
 */
export async function releaseClosedAccount(
  lead: ClientProxy,
  input: { userId: string; role?: Role; actorId: string },
  reason:
    | OperatorReleaseReason.ACCOUNT_BLOCKED
    | OperatorReleaseReason.ACCOUNT_DELETED,
): Promise<void> {
  if (input.role && !LEAD_WORK_ROLES.includes(input.role)) return;
  await release(lead, input, reason);
}

async function release(
  lead: ClientProxy,
  { userId, actorId }: { userId: string; actorId: string },
  reason: OperatorReleaseReason,
): Promise<void> {
  await sendRpc<OperatorReleaseResult>(
    lead,
    { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
    { operatorId: userId, actorId, reason },
  ).catch((error: Error) =>
    logger.warn(
      `Foydalanuvchi ${userId}: ${reason}, bronlar qaytarilmadi — ${error.message}`,
    ),
  );
}
