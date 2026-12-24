import { ConflictException } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  sendRpc,
  WHOLESALER_CABINET_RPC as RPC,
  WholesalerProfileDto,
  WholesalerRecord,
} from '@app/common';

/**
 * BE-30 dagi bog‘lash (`POST /admin/wholesalers/:id/owner` va BE-140 `POST /admin/users`): egasi bor optovikka
 * foydalanuvchi yaratilmaydi (409), keyin `ensureUser` raqamga foydalanuvchi beradi va catalog uni optovikka
 * bog‘laydi. Parallel ikki so‘rovni catalog ajratadi — optovik qatori qulf bilan, `owner_user_id` unikal.
 */
export async function linkWholesalerOwner(
  catalog: ClientProxy,
  wholesalerId: string,
  ensureUser: () => Promise<{ userId: string }>,
): Promise<{ userId: string; wholesaler: WholesalerRecord }> {
  const current = await sendRpc<WholesalerProfileDto>(
    catalog,
    { cmd: 'catalog.wholesaler.admin-get' },
    { id: wholesalerId },
  );
  if (current.ownerUserId)
    throw new ConflictException('Optovikning kabinet egasi allaqachon bor');
  const { userId } = await ensureUser();
  const wholesaler = await sendRpc<WholesalerRecord>(
    catalog,
    { cmd: RPC.LINK_OWNER },
    { wholesalerId, ownerUserId: userId },
  );
  return { userId, wholesaler };
}
