import { ClientProxy } from '@nestjs/microservices';
import { JwtUser, sendRpc } from '@app/common';

/** Audit — javobni kutmaydi (identity ishlamasa ham amal bajarilgan). */
export function auditOrderAction(
  identity: ClientProxy,
  user: JwtUser,
  action: string,
  orderId: string,
  meta: Record<string, unknown>,
): void {
  void sendRpc(
    identity,
    { cmd: 'identity.audit.log' },
    {
      actorId: user.sub,
      action,
      entityType: 'SalesOrder',
      entityId: orderId,
      meta,
    },
  ).catch(() => undefined);
}
