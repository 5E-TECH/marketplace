import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import {
  AdminLotReturnRequestDto,
  AdminStaleLotDto,
  AdminShipmentDisputeDto,
  CATALOG_DISPLAY_LOOKUP,
  CatalogDisplayLookupResult,
  IDENTITY_USER_NAMES,
  InboundShipmentDto,
  ShipmentDisputeDto,
  StockLotDto,
  UserNameRow,
} from '@app/common';

/**
 * Nomlar — ko‘rinish ma’lumoti: katalog yoki identity javob bermasa ham ro‘yxat (nomsiz) qaytsin. Qiymat
 * checkout’dagi `CATALOG_DISPLAY_TIMEOUT_MS` bilan bir xil [taklif].
 */
export const NAMES_TIMEOUT_MS = 1_500;

const logger = new Logger('InboundNames');

async function lookup<T>(
  client: ClientProxy,
  cmd: string,
  data: unknown,
): Promise<T | null> {
  try {
    return await firstValueFrom(
      client.send<T>({ cmd }, data).pipe(timeout(NAMES_TIMEOUT_MS)),
    );
  } catch (error) {
    logger.warn(`${cmd}: nomlar olinmadi — ${(error as Error)?.message}`);
    return null;
  }
}

const unique = (ids: Array<string | null | undefined>): string[] => [
  ...new Set(ids.filter((id): id is string => !!id).map(String)),
];

/**
 * BE-25 (FE-16): postavkalarga optovik nomi, kim kiritgani va kim qabul qilgani, qatorlarga «muddat kuzatiladi» (OMB-3).
 * Faqat xodimlar panelida — optovik kabineti xodim ismlarini ko‘rmaydi.
 */
export async function withShipmentNames(
  clients: { catalog: ClientProxy; identity: ClientProxy },
  shipments: InboundShipmentDto[],
): Promise<InboundShipmentDto[]> {
  if (!shipments.length) return shipments;
  const [display, users] = await Promise.all([
    lookup<CatalogDisplayLookupResult>(
      clients.catalog,
      CATALOG_DISPLAY_LOOKUP,
      {
        shopIds: unique(shipments.map((s) => s.wholesalerId)),
        productIds: unique(
          shipments.flatMap((s) => s.items.map((item) => item.productId)),
        ),
      },
    ),
    lookup<UserNameRow[]>(clients.identity, IDENTITY_USER_NAMES, {
      ids: unique(
        shipments.flatMap((s) => [
          s.declaredBy,
          s.receivedBy,
          s.inTransitBy,
          ...disputePeople(s.dispute),
        ]),
      ),
    }),
  ]);
  const shops = new Map(display?.shops.map((s) => [String(s.id), s.name]));
  const tracked = new Map(
    display?.products.map((p) => [String(p.id), p.expiryTracked]),
  );
  const people = new Map(users?.map((u) => [String(u.id), u]));
  return shipments.map((shipment) => {
    const declared = people.get(String(shipment.declaredBy));
    return {
      ...shipment,
      wholesalerName: shops.get(String(shipment.wholesalerId)) ?? null,
      declaredByName: declared?.name ?? null,
      declaredByRole: declared?.role ?? null,
      receivedByName: shipment.receivedBy
        ? (people.get(String(shipment.receivedBy))?.name ?? null)
        : null,
      inTransitByName: shipment.inTransitBy
        ? (people.get(String(shipment.inTransitBy))?.name ?? null)
        : null,
      items: shipment.items.map((item) => ({
        ...item,
        expiryTracked: tracked.get(String(item.productId)) ?? null,
      })),
      // BE-25 13-tur (§6.5): ombor e’tirozni faqat kartada beradi — ro‘yxat va amallar javobida kalit qo‘shilmaydi
      ...(shipment.dispute !== undefined
        ? { dispute: staffDispute(shipment.dispute, people) }
        : {}),
    };
  });
}

/** E’tirozdagi odamlar: yuborgan optovik foydalanuvchisi va javob bergan xodim. */
const disputePeople = (dispute: ShipmentDisputeDto | null | undefined) =>
  dispute ? [dispute.createdBy, dispute.answer?.author?.id] : [];

/**
 * BE-25 13-tur (FE-23 §6.5): xodimlar panelidagi e’tiroz — ID lar qoladi, ismlar to‘liq (`identity.user.names`);
 * identity javob bermasa — null, e’tiroz baribir qaytadi. Optovik kabinetidagi ko‘rinish — `cabinetDispute`.
 */
export function staffDispute<T extends ShipmentDisputeDto>(
  dispute: T,
  people: Map<string, UserNameRow>,
): T;
export function staffDispute<T extends ShipmentDisputeDto>(
  dispute: T | null,
  people: Map<string, UserNameRow>,
): T | null;
export function staffDispute<T extends ShipmentDisputeDto>(
  dispute: T | null,
  people: Map<string, UserNameRow>,
): T | null {
  if (!dispute) return null;
  const name = (id: string | null | undefined) =>
    id ? (people.get(String(id))?.name ?? null) : null;
  const answer = dispute.answer;
  return {
    ...dispute,
    createdByName: name(dispute.createdBy),
    answer: answer
      ? {
          ...answer,
          author: answer.author
            ? { ...answer.author, name: name(answer.author.id) }
            : null,
        }
      : null,
  };
}

/**
 * BE-25 13-tur (FE-23 §6.5): admin e’tirozlar ro‘yxati va javob natijasi — optovik nomi (katalog), yuborgan va javob
 * bergan to‘liq ismi (identity), sahifaga bittadan so‘rov. Javob bermasa — null, ro‘yxat baribir qaytadi.
 */
export async function withDisputeNames(
  clients: { catalog: ClientProxy; identity: ClientProxy },
  items: AdminShipmentDisputeDto[],
): Promise<AdminShipmentDisputeDto[]> {
  if (!items.length) return items;
  const [display, users] = await Promise.all([
    lookup<CatalogDisplayLookupResult>(
      clients.catalog,
      CATALOG_DISPLAY_LOOKUP,
      { shopIds: unique(items.map((item) => item.wholesalerId)) },
    ),
    lookup<UserNameRow[]>(clients.identity, IDENTITY_USER_NAMES, {
      ids: unique(items.flatMap(disputePeople)),
    }),
  ]);
  const shops = new Map(display?.shops.map((s) => [String(s.id), s.name]));
  const people = new Map(users?.map((u) => [String(u.id), u]));
  return items.map((item) => ({
    ...staffDispute(item, people),
    wholesalerName: shops.get(String(item.wholesalerId)) ?? null,
  }));
}

/** BE-25 (FE-16): partiyalarga optovik nomi. */
export async function withLotNames(
  catalog: ClientProxy,
  lots: StockLotDto[],
): Promise<StockLotDto[]> {
  if (!lots.length) return lots;
  const display = await lookup<CatalogDisplayLookupResult>(
    catalog,
    CATALOG_DISPLAY_LOOKUP,
    { shopIds: unique(lots.map((lot) => lot.wholesalerId)) },
  );
  const shops = new Map(display?.shops.map((s) => [String(s.id), s.name]));
  return lots.map((lot) => ({
    ...lot,
    wholesalerName: shops.get(String(lot.wholesalerId)) ?? null,
  }));
}

/**
 * BE-25 (FE-23 §9): qaytarib olish so‘rovlariga optovik nomi va so‘ragan foydalanuvchi ismi (xodimlar paneli). Katalog
 * yoki identity javob bermasa — null, ro‘yxat baribir qaytadi.
 */
export async function withReturnRequestNames(
  clients: { catalog: ClientProxy; identity: ClientProxy },
  items: AdminLotReturnRequestDto[],
): Promise<AdminLotReturnRequestDto[]> {
  if (!items.length) return items;
  const [display, users] = await Promise.all([
    lookup<CatalogDisplayLookupResult>(
      clients.catalog,
      CATALOG_DISPLAY_LOOKUP,
      { shopIds: unique(items.map((item) => item.wholesalerId)) },
    ),
    lookup<UserNameRow[]>(clients.identity, IDENTITY_USER_NAMES, {
      ids: unique(items.map((item) => item.requestedBy)),
    }),
  ]);
  const shops = new Map(display?.shops.map((s) => [String(s.id), s.name]));
  const people = new Map(users?.map((u) => [String(u.id), u.name]));
  return items.map((item) => ({
    ...item,
    wholesalerName: shops.get(String(item.wholesalerId)) ?? null,
    requestedByName: people.get(String(item.requestedBy)) ?? null,
  }));
}

/** BE-98 (OMB-8): sotilmagan partiyalarga optovik nomi (katalog javob bermasa — null, ro‘yxat baribir qaytadi). */
export async function withStaleLotNames(
  catalog: ClientProxy,
  items: AdminStaleLotDto[],
): Promise<AdminStaleLotDto[]> {
  if (!items.length) return items;
  const display = await lookup<CatalogDisplayLookupResult>(
    catalog,
    CATALOG_DISPLAY_LOOKUP,
    { shopIds: unique(items.map((item) => item.wholesalerId)) },
  );
  const shops = new Map(display?.shops.map((s) => [String(s.id), s.name]));
  return items.map((item) => ({
    ...item,
    wholesalerName: shops.get(String(item.wholesalerId)) ?? null,
  }));
}
