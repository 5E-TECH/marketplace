import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import {
  IDENTITY_USER_NAMES,
  UserNameRow,
  WHOLESALER_CABINET_INFO_LIMIT,
  WHOLESALER_CABINET_RPC,
  WholesalerCabinetDto,
  WholesalerCabinetInfo,
  WholesalerDto,
  WholesalerRecord,
} from '@app/common';

/**
 * Kabinet ma’lumoti va xodim ismi — ko‘rinish ma’lumoti: identity javob bermasa (xato yoki vaqt tugadi) profil va
 * ro‘yxat baribir ochiladi, `cabinet` / `statusChangedBy` — null. Qiymat `inbound-names.ts` dagi bilan bir xil [taklif].
 */
export const WHOLESALER_VIEW_TIMEOUT_MS = 1_500;

const logger = new Logger('WholesalerViews');

async function lookup<T>(
  identity: ClientProxy,
  cmd: string,
  data: unknown,
): Promise<T | null> {
  try {
    return await firstValueFrom(
      identity.send<T>({ cmd }, data).pipe(timeout(WHOLESALER_VIEW_TIMEOUT_MS)),
    );
  } catch (error) {
    logger.warn(`${cmd}: olinmadi — ${(error as Error)?.message}`);
    return null;
  }
}

/**
 * BE-25 (FE-23 §1, FE-25 §4): kabinet egasi bor optoviklarga — raqam, taklif, birinchi va oxirgi kirish. Bir sahifa —
 * bitta so‘rov (100 tadan bo‘lak). Biror bo‘lak olinmasa — hammasi null (yarim ma’lumot ko‘rsatilmaydi).
 */
async function cabinetsOf(
  identity: ClientProxy,
  items: Array<Pick<WholesalerDto, 'id' | 'ownerUserId'>>,
): Promise<Map<string, WholesalerCabinetDto> | null> {
  const owned = items
    .filter((item) => !!item.ownerUserId)
    .map((item) => ({
      wholesalerId: String(item.id),
      userId: String(item.ownerUserId),
    }));
  const cabinets = new Map<string, WholesalerCabinetDto>();
  if (!owned.length) return cabinets;
  const chunks: (typeof owned)[] = [];
  for (let i = 0; i < owned.length; i += WHOLESALER_CABINET_INFO_LIMIT)
    chunks.push(owned.slice(i, i + WHOLESALER_CABINET_INFO_LIMIT));
  const parts = await Promise.all(
    chunks.map((chunk) =>
      lookup<WholesalerCabinetInfo[]>(
        identity,
        WHOLESALER_CABINET_RPC.CABINET_INFO,
        { items: chunk },
      ),
    ),
  );
  if (parts.some((part) => !Array.isArray(part))) return null;
  for (const row of parts.flat() as WholesalerCabinetInfo[])
    cabinets.set(String(row.wholesalerId), {
      phone: row.phone,
      invitedAt: row.invitedAt,
      openedAt: row.openedAt,
      lastActiveAt: row.lastActiveAt,
    });
  return cabinets;
}

const cabinetOf = (
  cabinets: Map<string, WholesalerCabinetDto> | null,
  item: Pick<WholesalerDto, 'id' | 'ownerUserId'>,
): WholesalerCabinetDto | null =>
  item.ownerUserId ? (cabinets?.get(String(item.id)) ?? null) : null;

/**
 * Optovik kabineti javobi (`GET/POST /wholesaler/profile`, `POST /wholesaler/contract/accept`): kabinet bilan; holatni
 * kim o‘zgartirgani — doim null (optovik xodim ismini ham, ID sini ham ko‘rmaydi).
 */
export async function cabinetProfile(
  identity: ClientProxy,
  profile: WholesalerRecord,
): Promise<WholesalerDto> {
  const { statusChangedById: _id, ...rest } = profile;
  const cabinets = await cabinetsOf(identity, [rest]);
  return { ...rest, statusChangedBy: null, cabinet: cabinetOf(cabinets, rest) };
}

/**
 * Admin javobi: `statusChangedBy` — holatni o‘zgartirgan foydalanuvchi ismi (identity, ID javobga chiqmaydi);
 * `cabinet: true` — kabinet ma’lumoti ham (ro‘yxat va karta: bitta sahifaga bitta so‘rov).
 */
export async function adminWholesalers(
  identity: ClientProxy,
  items: WholesalerRecord[],
  options: { cabinet?: boolean } = {},
): Promise<WholesalerDto[]> {
  const ids = [
    ...new Set(
      items
        .map((item) => item.statusChangedById)
        .filter((id): id is string => !!id)
        .map(String),
    ),
  ];
  const [names, cabinets] = await Promise.all([
    ids.length
      ? lookup<UserNameRow[]>(identity, IDENTITY_USER_NAMES, { ids })
      : Promise.resolve([] as UserNameRow[]),
    options.cabinet ? cabinetsOf(identity, items) : Promise.resolve(null),
  ]);
  const people = new Map(
    (names ?? []).map((row) => [String(row.id), row.name]),
  );
  return items.map(({ statusChangedById, ...item }) => ({
    ...item,
    statusChangedBy: statusChangedById
      ? (people.get(String(statusChangedById)) ?? null)
      : null,
    ...(options.cabinet ? { cabinet: cabinetOf(cabinets, item) } : {}),
  }));
}

export async function adminWholesaler(
  identity: ClientProxy,
  item: WholesalerRecord,
  options: { cabinet?: boolean } = {},
): Promise<WholesalerDto> {
  const [view] = await adminWholesalers(identity, [item], options);
  return view;
}
