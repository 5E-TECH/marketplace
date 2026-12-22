import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { RmqClient, Role, sendRpc } from '@app/common';

/** identity `admin-get` javobidan kerakli maydonlar. */
export interface IdentityUserState {
  role: Role | string;
  isActive?: boolean;
  isBlocked?: boolean;
  isDeleted?: boolean;
}

/** Faol (yoqilgan, bloklanmagan, o‘chirilmagan) va shu roldagi foydalanuvchi. */
export const isActiveWithRole = (
  user: IdentityUserState | null,
  role: Role,
): boolean =>
  !!user &&
  user.role === role &&
  user.isActive !== false &&
  user.isBlocked !== true &&
  user.isDeleted !== true;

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
