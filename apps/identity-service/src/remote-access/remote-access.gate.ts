import { ForbiddenException } from '@nestjs/common';
import { RemoteAccessErrorCode, REMOTE_GATED_ROLES } from '@app/common';
import type { User } from '../entities/user.entity';

/**
 * BE-78 (DZ-11): ruxsatsiz operator telefon yoki planshetdan ishlay olmaydi — 403 `REMOTE_ACCESS_DENIED` (TC1, TC5).
 * Kirishda (sessiya ochilmaydi) va har so‘rovda (`identity.user.authorize-token`) tekshiriladi. Boshqa rollar —
 * cheklovsiz.
 */
export function assertRemoteAllowed(
  user: Pick<User, 'role' | 'remoteAllowed'>,
  remote: unknown,
): void {
  if (remote !== true) return;
  if (!REMOTE_GATED_ROLES.includes(user.role) || user.remoteAllowed) return;
  throw new ForbiddenException({
    message:
      'Telefon yoki planshetdan ishlashga ruxsat yo‘q. Kompyuterdan kiring yoki adminga murojaat qiling',
    errorCode: RemoteAccessErrorCode.REMOTE_ACCESS_DENIED,
  });
}
