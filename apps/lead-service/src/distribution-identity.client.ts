import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { LEAD_WORK_ROLES, RmqClient, Role, sendRpc } from '@app/common';

/** identity `admin-get` javobidan kerakli maydonlar. */
export interface IdentityUserState {
  role: Role | string;
  isActive?: boolean;
  isBlocked?: boolean;
  isDeleted?: boolean;
}

/** Hisob faol: yoqilgan (YaTT operatorda — tasdiqlangan), bloklanmagan, o‘chirilmagan. */
const isActiveUser = (
  user: IdentityUserState | null,
): user is IdentityUserState =>
  !!user &&
  user.isActive !== false &&
  user.isBlocked !== true &&
  user.isDeleted !== true;

/** Faol va shu roldagi foydalanuvchi. */
export const isActiveWithRole = (
  user: IdentityUserState | null,
  role: Role,
): boolean => isActiveUser(user) && user.role === role;

/**
 * Bu xodimga nega lid o‘tkazib bo‘lmaydi; null — bo‘ladi. Bitta qoida: o‘tkazishning o‘zi ham
 * (`LeadSupervisorService.transfer`), tanlash ro‘yxati ham (`LeadQueueService.summary`).
 */
export const transferRefusal = (
  user: IdentityUserState | null,
): 'INACTIVE' | 'ROLE' | null => {
  if (!isActiveUser(user)) return 'INACTIVE';
  return LEAD_WORK_ROLES.includes(user.role as Role) ? null : 'ROLE';
};

/**
 * BE-82: taqsimlash uchun identity so‘rovlari — operator faolmi (sotuvchi tanlaganda, superadmin biriktirganda) va
 * tanlash ro‘yxati. Mavjud RPC lar: `identity.user.admin-get`, `identity.user.active-by-role`.
 */
@Injectable()
export class DistributionIdentityClient {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  /** Foydalanuvchi holati; topilmadi yoki o‘chirilgan (identity 409) — null. Boshqa xato tashlanadi. */
  async user(userId: string): Promise<IdentityUserState | null> {
    try {
      return await sendRpc<IdentityUserState | null>(
        this.identity,
        { cmd: 'identity.user.admin-get' },
        { userId },
      );
    } catch (err) {
      if (
        err instanceof HttpException &&
        err.getStatus() === HttpStatus.CONFLICT
      )
        return null;
      throw err;
    }
  }

  /** Faol operatorlar ID si (identity ko‘pi bilan 100 tasini qaytaradi). */
  async activeOperatorIds(): Promise<string[]> {
    const rows = await sendRpc<Array<{ id: string }>>(
      this.identity,
      { cmd: 'identity.user.active-by-role' },
      { role: Role.OPERATOR_LEAD },
    );
    return (rows ?? []).map((r) => String(r.id));
  }
}
