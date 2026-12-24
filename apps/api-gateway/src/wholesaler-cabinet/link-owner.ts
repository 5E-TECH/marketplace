import { ClientProxy } from '@nestjs/microservices';
import {
  sendRpc,
  WHOLESALER_CABINET_RPC as RPC,
  WholesalerProfileDto,
  WholesalerRecord,
} from '@app/common';

/**
 * BE-30 dagi bog‘lash (`POST /admin/wholesalers/:id/owner` va BE-140 `POST /admin/users`): `ensureUser` optovikning
 * hozirgi egasini ko‘rib raqamga foydalanuvchi beradi (egasi boshqa bo‘lsa — 409, foydalanuvchi yaratilmaydi), catalog
 * uni optovikka bog‘laydi. Parallel ikki so‘rovni catalog ajratadi — optovik qatori qulf bilan, `owner_user_id` unikal;
 * o‘sha egani qayta bog‘lash xatosiz.
 */
export async function linkWholesalerOwner(
  catalog: ClientProxy,
  wholesalerId: string,
  ensureUser: (ownerUserId: string | null) => Promise<{ userId: string }>,
): Promise<{ userId: string; wholesaler: WholesalerRecord }> {
  const current = await sendRpc<WholesalerProfileDto>(
    catalog,
    { cmd: 'catalog.wholesaler.admin-get' },
    { id: wholesalerId },
  );
  const { userId } = await ensureUser(current.ownerUserId ?? null);
  const wholesaler = await sendRpc<WholesalerRecord>(
    catalog,
    { cmd: RPC.LINK_OWNER },
    { wholesalerId, ownerUserId: userId },
  );
  return { userId, wholesaler };
}
