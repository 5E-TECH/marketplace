import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ADMIN_SELLER_RPC_LIMITS,
  ADMIN_STREAM_RPC,
  AdminSellerDto,
  AdminSellersPageDto,
  AdminSellersQueryDto,
  AdminStreamsPageDto,
  AffiliateBalanceRow,
  AffiliateSelfEmployedStatusRow,
  FINANCE_AFFILIATE_ADMIN_RPC,
  IDENTITY_AFFILIATE_RPC,
  IdentityAffiliatePage,
  IdentityAffiliateRow,
  LEAD_ADMIN_SELLER_RPC,
  LEAD_OFFER_AFFILIATES_RPC,
  RmqClient,
  SellerSanctionRow,
  SellerSummaryRow,
  sendRpc,
  STREAM_CODE_PATTERN,
  UserNamesClient,
} from '@app/common';
import {
  adminSellerItem,
  fraudActorNames,
  sellerBalance,
} from './admin-seller-item';
import {
  SellerConstraints,
  SellerPeriod,
  sanctionsQueryOf,
  sellerConstraints,
  sellerPeriod,
} from './admin-seller-status';

const FILTER_UNAVAILABLE =
  'Lid servisi vaqtincha javob bermadi — filtr qo‘llanmadi, qayta urinib ko‘ring';
const SUMMARY_INCOMPLETE =
  'Lid servisi sotuvchilar ko‘rsatkichini to‘liq bermadi — qayta urinib ko‘ring';

/** Massiv kutilgan joyda boshqa narsa keldi — manba ishlamagan deb hisoblanadi. */
function rowsOf<T>(value: unknown, source: string): T[] {
  if (!Array.isArray(value)) throw new Error(`${source}: massiv kutilgan`);
  return value as T[];
}

/**
 * BE-55 (FE-35): admin «Sotuvchilar» ro‘yxati. Tartib: (1) filtr → identity cheklovlari (jazolar, mahsulot va sahifa
 * kodi — lead-service; bu bosqichda lead xatosi 503, hech qachon filtrsiz ro‘yxat emas); (2) identity sahifasi;
 * (3) parallel: lead SUMMARY (majburiy) va finance balans/JShShIR (ixtiyoriy — null va `unavailable: ['finance']`).
 */
@Injectable()
export class AdminSellersService {
  private readonly logger = new Logger(AdminSellersService.name);
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  async list(
    query: AdminSellersQueryDto,
    now: Date = new Date(),
  ): Promise<AdminSellersPageDto> {
    const period = sellerPeriod(query, now);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const constraints = await this.constraints(query);
    // identity bir so‘rovda ko‘pi bilan 10000 ID oladi — ichki maydon nomi bilan 400 o‘rniga tushunarli xato
    const cap = ADMIN_SELLER_RPC_LIMITS.filterIds;
    if (
      (constraints.ids?.length ?? 0) > cap ||
      (constraints.excludeIds?.length ?? 0) > cap
    ) {
      const field = query.productId ? 'productId' : 'status';
      const error =
        'Filtr juda keng — qidiruv yoki boshqa filtr bilan toraytiring';
      throw new BadRequestException({
        message: error,
        details: [{ field, error }],
      });
    }
    if (constraints.ids && constraints.ids.length === 0)
      return {
        items: [],
        total: 0,
        page,
        limit,
        totalPages: 0,
        period,
        unavailable: [],
      };

    const found = await sendRpc<IdentityAffiliatePage>(
      this.identity,
      { cmd: IDENTITY_AFFILIATE_RPC.ADMIN_LIST },
      {
        search: query.search || undefined,
        searchIds: constraints.searchIds,
        ids: constraints.ids,
        excludeIds: constraints.excludeIds,
        blocked: constraints.blocked,
        page,
        limit,
      },
    );
    const rows = found?.items ?? [];
    const { items, unavailable } = rows.length
      ? await this.enrich(rows, period)
      : { items: [], unavailable: [] };
    return {
      items,
      total: found?.total ?? 0,
      page: found?.page ?? page,
      limit: found?.limit ?? limit,
      totalPages: found?.totalPages ?? 0,
      period,
      unavailable,
    };
  }

  /** Sahifadagi sotuvchilar: lead davr ko‘rsatkichlari (majburiy) va finance (ixtiyoriy). */
  private async enrich(
    rows: IdentityAffiliateRow[],
    period: SellerPeriod,
  ): Promise<{ items: AdminSellerDto[]; unavailable: string[] }> {
    const ids = rows.map((row) => String(row.id));
    const [summaries, balances, statuses] = await Promise.all([
      sendRpc<SellerSummaryRow[]>(
        this.lead,
        { cmd: LEAD_ADMIN_SELLER_RPC.SUMMARY },
        { affiliateIds: ids, from: period.from, to: period.to },
      ),
      this.optional<AffiliateBalanceRow>(
        FINANCE_AFFILIATE_ADMIN_RPC.BALANCES,
        ids,
      ),
      this.optional<AffiliateSelfEmployedStatusRow>(
        FINANCE_AFFILIATE_ADMIN_RPC.SELF_EMPLOYED_STATUSES,
        ids,
      ),
    ]);
    const summary = new Map(
      (Array.isArray(summaries) ? summaries : []).map((row) => [
        String(row.affiliateId),
        row,
      ]),
    );
    if (ids.some((id) => !summary.has(id))) {
      this.logger.error(
        `${LEAD_ADMIN_SELLER_RPC.SUMMARY}: ${ids.length} ta sotuvchidan ${summary.size} tasiga qator keldi`,
      );
      throw new ServiceUnavailableException(SUMMARY_INCOMPLETE);
    }
    const balance = new Map(
      (balances ?? []).map((row) => [String(row.affiliateId), row]),
    );
    const status = new Map(
      (statuses ?? []).map((row) => [String(row.affiliateId), row.status]),
    );
    const fraudName = await fraudActorNames(this.names, rows, summary);
    return {
      items: rows.map((row) =>
        adminSellerItem(
          row,
          summary.get(String(row.id))!,
          {
            balance: sellerBalance(balance.get(String(row.id))),
            selfEmployedStatus: status.get(String(row.id)) ?? null,
          },
          fraudName,
        ),
      ),
      unavailable: balances && statuses ? [] : ['finance'],
    };
  }

  /** Finance — ixtiyoriy: xato yoki noto‘g‘ri javob — null (balans va JShShIR ustunlari bo‘sh). */
  private async optional<T>(cmd: string, ids: string[]): Promise<T[] | null> {
    try {
      return rowsOf<T>(
        await sendRpc(this.finance, { cmd }, { affiliateIds: ids }),
        cmd,
      );
    } catch (error) {
      this.logger.warn(`${cmd} olinmadi: ${(error as Error)?.message}`);
      return null;
    }
  }

  /** (1) Filtr → identity cheklovlari. Lead javob bermasa — 503 (filtrsiz ro‘yxat qaytarilmaydi). */
  private async constraints(
    query: AdminSellersQueryDto,
  ): Promise<SellerConstraints> {
    const sanctions = sanctionsQueryOf(query.status);
    const code =
      query.search && STREAM_CODE_PATTERN.test(query.search)
        ? query.search
        : null;
    try {
      const [sanctioned, productAffiliates, searchIds] = await Promise.all([
        sanctions
          ? sendRpc<SellerSanctionRow[]>(
              this.lead,
              { cmd: LEAD_ADMIN_SELLER_RPC.SANCTIONS },
              sanctions,
            ).then((rows) =>
              rowsOf<SellerSanctionRow>(rows, 'sanctions').map((row) =>
                String(row.affiliateId),
              ),
            )
          : null,
        query.productId
          ? sendRpc<string[]>(
              this.lead,
              { cmd: LEAD_OFFER_AFFILIATES_RPC },
              { productId: query.productId },
            ).then((ids) => rowsOf<string>(ids, 'offer.affiliates').map(String))
          : null,
        code
          ? sendRpc<AdminStreamsPageDto>(
              this.lead,
              { cmd: ADMIN_STREAM_RPC.LIST },
              { query: { code, limit: 1 } },
            ).then((found) =>
              rowsOf<{ affiliateId: string }>(found?.items, 'streams').map(
                (stream) => String(stream.affiliateId),
              ),
            )
          : null,
      ]);
      return sellerConstraints({
        status: query.status,
        sanctioned,
        productAffiliates,
        searchIds,
      });
    } catch (error) {
      this.logger.warn(
        `Sotuvchilar filtri qo‘llanmadi: ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(FILTER_UNAVAILABLE);
    }
  }
}
