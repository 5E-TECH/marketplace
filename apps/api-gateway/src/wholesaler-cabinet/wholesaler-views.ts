import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import {
  IDENTITY_USER_NAMES,
  InboundDisputeAttachmentDto,
  InboundShipmentDto,
  Role,
  ShipmentDisputeDto,
  shortPersonName,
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
 *
 * `cabinet` faqat admin taklif qilgan optovikka (`invitedAt` bor) qaytadi: frontend `dev` (AccessSection) `invitedAt`
 * ni doim sana deb o‘qiydi — o‘zi ro‘yxatdan o‘tganda null kelsa sahifa yiqiladi. Frontend `cabinet?.invitedAt` ni
 * tekshirgach bu shart olib tashlanadi. Admin ko‘rinishida `cabinet` to‘liq (u null ni ko‘taradi).
 */
export async function cabinetProfile(
  identity: ClientProxy,
  profile: WholesalerRecord,
): Promise<WholesalerDto> {
  const { statusChangedById: _id, ...rest } = profile;
  const cabinets = await cabinetsOf(identity, [rest]);
  const cabinet = cabinetOf(cabinets, rest);
  return {
    ...rest,
    statusChangedBy: null,
    cabinet: cabinet?.invitedAt ? cabinet : null,
  };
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

/** Xodimning qisqa ismi («Nodira K.»); identity bermagan yoki foydalanuvchi optovik — null. */
function staffShortName(
  people: Map<string, UserNameRow>,
  id: string | null | undefined,
): string | null {
  const row = id ? people.get(String(id)) : undefined;
  return row?.name && row.role !== Role.WHOLESALER
    ? shortPersonName(row.name)
    : null;
}

const attachmentView = (
  file: InboundDisputeAttachmentDto,
): InboundDisputeAttachmentDto => ({
  id: file.id,
  name: file.name,
  contentType: file.contentType,
  size: file.size,
});

/**
 * BE-25 13-tur (FE-23 §6.5): optovik kabinetidagi qabul aktiga e’tiroz (karta va `POST …/disputes` javobi). Xodim ID si
 * hech qayerda yo‘q: `createdBy`, `createdByName` — null (o‘zi yuborgan), javob muallifi — `{id: null, name: «Nodira
 * K.», role}` [taklif]; identity ism bermasa `name` ham null (rol qoladi). Maydonlar aniq ro‘yxat bilan ko‘chiriladi —
 * ombor javobiga yangi ichki maydon qo‘shilsa kabinetga o‘tib ketmaydi. `people` — `identity.user.names` natijasi
 * (javob yo‘q bo‘lsa — bo‘sh).
 */
export function cabinetDispute(
  dispute: ShipmentDisputeDto | null | undefined,
  people: Map<string, UserNameRow>,
): ShipmentDisputeDto | null {
  if (!dispute) return null;
  const answer = dispute.answer;
  const author = answer?.author;
  return {
    id: dispute.id,
    number: dispute.number,
    status: dispute.status,
    text: dispute.text,
    createdAt: dispute.createdAt,
    createdBy: null,
    createdByName: null,
    attachments: (dispute.attachments ?? []).map(attachmentView),
    answer: answer
      ? {
          text: answer.text,
          at: answer.at,
          author: author
            ? {
                id: null,
                name: staffShortName(people, author.id),
                role: author.role ?? null,
              }
            : null,
          attachments: (answer.attachments ?? []).map(attachmentView),
          // akt tuzatish oqimi yo‘q [taklif]
          actChanged: answer.actChanged === true,
        }
      : null,
  };
}

/**
 * BE-25 (FE-23 §6.6): optovik kabinetidagi postavka (ro‘yxat va karta). `declaredByRole` — kim kiritgan (optovikning
 * o‘zi — `WHOLESALER`; aks holda kabinet o‘z arizasini «admin kiritgan» deb ko‘rsatadi). Xodim qabul qilgan yoki
 * «Yo‘lda» belgilagan bo‘lsa — faqat qisqa ism («Jasur T.», qabul aktidagi kabi) [taklif]; to‘liq ism va kiritgan xodim
 * ismi berilmaydi. Identity javob bermasa — ismlar null, o‘z arizasi baribir `WHOLESALER`.
 *
 * BE-25 13-tur (§6.5): kartadagi `dispute` — `cabinetDispute` ko‘rinishida (javob muallifi ham shu bitta ism so‘rovida);
 * ro‘yxatda ombor `dispute` bermaydi — kalit qo‘shilmaydi.
 */
export async function cabinetShipments(
  identity: ClientProxy,
  ownerUserId: string,
  shipments: InboundShipmentDto[],
): Promise<InboundShipmentDto[]> {
  const own = String(ownerUserId);
  const ids = [
    ...new Set(
      shipments
        .flatMap((s) => [
          s.declaredBy,
          s.receivedBy,
          s.inTransitBy,
          s.dispute?.answer?.author?.id,
        ])
        .filter((id): id is string => !!id && String(id) !== own)
        .map(String),
    ),
  ];
  const rows = ids.length
    ? await lookup<UserNameRow[]>(identity, IDENTITY_USER_NAMES, { ids })
    : [];
  const people = new Map((rows ?? []).map((row) => [String(row.id), row]));
  const role = (id: string | null | undefined): Role | null =>
    !id
      ? null
      : String(id) === own
        ? Role.WHOLESALER
        : (people.get(String(id))?.role ?? null);
  return shipments.map((shipment) => ({
    ...shipment,
    declaredByName: null,
    declaredByRole: role(shipment.declaredBy),
    receivedByName:
      shipment.receivedBy && String(shipment.receivedBy) !== own
        ? staffShortName(people, shipment.receivedBy)
        : null,
    inTransitByName:
      shipment.inTransitBy &&
      shipment.inTransitByRole !== Role.WHOLESALER &&
      String(shipment.inTransitBy) !== own
        ? staffShortName(people, shipment.inTransitBy)
        : null,
    ...(shipment.dispute !== undefined
      ? { dispute: cabinetDispute(shipment.dispute, people) }
      : {}),
  }));
}
