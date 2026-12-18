import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import {
  CATALOG_DISPLAY_LOOKUP,
  CatalogDisplayLookupResult,
  IDENTITY_USER_NAMES,
  shortPersonName,
  UserNameRow,
  WholesalerReturnActDto,
  WholesalerReturnBoardDto,
} from '@app/common';
import { NAMES_TIMEOUT_MS } from '../admin/inbound-names';

/*
 * BE-57 (R11): optovikka topshirish aktlariga nomlar — bitta yordamchi (sahifa, akt tuzish, topshirish, bekor qilish).
 * Nom — ko‘rinish ma’lumoti: katalog yoki identity 1,5 s ichida javob bermasa ham akt qaytadi (optovik — inventory
 * qo‘ygan `Optovik #<id>`, xodim — null).
 */

const logger = new Logger('WholesalerReturnNames');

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

export interface WholesalerReturnNameClients {
  catalog: ClientProxy;
  identity: ClientProxy;
}

/**
 * Aktlarga `createdBy`/`handedBy` — xodimning qisqa ismi («Jasur T.», identity dan; ismsiz yoki javobsiz — null) va
 * `wholesalerName` — katalogdan. `knownWholesalers: true` — sahifa: optovik nomini inventory katalog ro‘yxatidan
 * allaqachon qo‘ygan, katalog qayta so‘ralmaydi.
 */
export async function enrichWholesalerReturnActs(
  clients: WholesalerReturnNameClients,
  acts: WholesalerReturnActDto[],
  options: { knownWholesalers?: boolean } = {},
): Promise<WholesalerReturnActDto[]> {
  if (!acts.length) return acts;
  const staffIds = unique(acts.flatMap((a) => [a.createdById, a.handedById]));
  const shopIds = options.knownWholesalers
    ? []
    : unique(acts.map((a) => a.wholesalerId));
  const [users, display] = await Promise.all([
    staffIds.length
      ? lookup<UserNameRow[]>(clients.identity, IDENTITY_USER_NAMES, {
          ids: staffIds,
        })
      : null,
    shopIds.length
      ? lookup<CatalogDisplayLookupResult>(
          clients.catalog,
          CATALOG_DISPLAY_LOOKUP,
          { shopIds },
        )
      : null,
  ]);
  const people = new Map(
    (Array.isArray(users) ? users : []).map((u) => [String(u.id), u.name]),
  );
  const shops = new Map(
    (display?.shops ?? []).map((s) => [String(s.id), s.name]),
  );
  const staff = (id: string | null) => {
    const name = id ? people.get(String(id)) : null;
    return name ? shortPersonName(name) : null;
  };
  return acts.map((act) => ({
    ...act,
    wholesalerName: shops.get(String(act.wholesalerId)) || act.wholesalerName,
    createdBy: staff(act.createdById),
    handedBy: staff(act.handedById),
  }));
}

/** Sahifadagi aktlar (imzo kutayotgan va topshirilgan) — bitta identity so‘rovi. */
export async function enrichWholesalerReturnBoard(
  clients: WholesalerReturnNameClients,
  board: WholesalerReturnBoardDto,
): Promise<WholesalerReturnBoardDto> {
  const all = await enrichWholesalerReturnActs(
    clients,
    [...board.acts, ...board.handed],
    { knownWholesalers: true },
  );
  return {
    ...board,
    acts: all.slice(0, board.acts.length),
    handed: all.slice(board.acts.length),
  };
}
