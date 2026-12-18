import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ADMIN_STREAM_RPC,
  AdminSellerBlockEventDto,
  AdminSellerCardDto,
  AdminSellerPeriodQueryDto,
  AdminStreamsPageDto,
  AffiliateBalanceDto,
  FINANCE_WITHDRAWAL_RPC,
  FraudActionPageDto,
  IDENTITY_AFFILIATE_RPC,
  IdentityAffiliatePage,
  LEAD_ADMIN_SELLER_RPC,
  RmqClient,
  SELF_EMPLOYED_RPC,
  SelfEmployedInfoDto,
  SellerSummaryRow,
  sendRpc,
  UserNamesClient,
  WithdrawalPageDto,
} from '@app/common';
import {
  adminSellerItem,
  fraudActorNames,
  sellerBalance,
} from './admin-seller-item';
import { sellerPeriod, toDate } from './admin-seller-status';

/** Kartadagi bloklar: sahifalar 100 tagacha, pul yechish 10, choralar va blok tarixi 20 ta. */
const CARD_LIMITS = { streams: 100, withdrawals: 10, measures: 20, blocks: 20 };

interface AuditEntry {
  id: string;
  actorId: string | null;
  actorName?: string | null;
  createdAt: string;
  meta?: unknown;
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(promise: Promise<T>): Promise<Settled<T>> =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

const time = (value: string) => {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? -Infinity : t;
};

/**
 * BE-55 (FE-35): sotuvchi kartasi. Identity (sotuvchi bormi) va lead SUMMARY (holat, ko‘rsatkichlar) — majburiy;
 * qolgan bloklar alohida manbadan, ishlamay qolgani null (sahifalar — bo‘sh ro‘yxat) va nomi `unavailable` da.
 * Balans — sotuvchi kabinetidagi `finance.withdrawal.balance` ning o‘zi (TC7); `seller.balance` shundan.
 */
@Injectable()
export class AdminSellerCardService {
  private readonly logger = new Logger(AdminSellerCardService.name);
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  async card(
    id: string,
    query: AdminSellerPeriodQueryDto,
    now: Date = new Date(),
  ): Promise<AdminSellerCardDto> {
    const period = sellerPeriod(query, now);
    // ro‘yxat RPC si: faqat sotuvchi (AFFILIATE), o‘chirilmagan; yo‘q bo‘lsa bo‘sh sahifa — 404 (409 emas)
    const found = await sendRpc<IdentityAffiliatePage>(
      this.identity,
      { cmd: IDENTITY_AFFILIATE_RPC.ADMIN_LIST },
      { ids: [id], page: 1, limit: 1 },
    );
    const row = (found?.items ?? []).find((item) => String(item.id) === id);
    if (!row) throw new NotFoundException('Sotuvchi topilmadi');

    const [summaries, balance, streams, withdrawals, measures, blocks, self] =
      await Promise.all([
        sendRpc<SellerSummaryRow[]>(
          this.lead,
          { cmd: LEAD_ADMIN_SELLER_RPC.SUMMARY },
          { affiliateIds: [id], from: period.from, to: period.to },
        ),
        settle(
          sendRpc<AffiliateBalanceDto>(
            this.finance,
            { cmd: FINANCE_WITHDRAWAL_RPC.BALANCE },
            { affiliateId: id },
          ),
        ),
        settle(
          sendRpc<AdminStreamsPageDto>(
            this.lead,
            { cmd: ADMIN_STREAM_RPC.LIST },
            { query: { affiliateId: id, limit: CARD_LIMITS.streams } },
          ),
        ),
        settle(
          sendRpc<WithdrawalPageDto>(
            this.finance,
            { cmd: FINANCE_WITHDRAWAL_RPC.ADMIN_LIST },
            {
              query: {
                affiliateId: id,
                page: 1,
                limit: CARD_LIMITS.withdrawals,
              },
            },
          ),
        ),
        settle(
          sendRpc<FraudActionPageDto>(
            this.lead,
            { cmd: 'lead.fraud.actions' },
            { query: { affiliateId: id, limit: CARD_LIMITS.measures } },
          ),
        ),
        settle(this.blockHistory(id)),
        settle(
          sendRpc<SelfEmployedInfoDto>(
            this.finance,
            { cmd: SELF_EMPLOYED_RPC.CURRENT },
            { affiliateId: id },
          ),
        ),
      ]);
    const summary = (Array.isArray(summaries) ? summaries : []).find(
      (item) => String(item.affiliateId) === id,
    );
    if (!summary) {
      this.logger.error(
        `${LEAD_ADMIN_SELLER_RPC.SUMMARY}: sotuvchi ${id} uchun qator kelmadi`,
      );
      throw new ServiceUnavailableException(
        'Lid servisi sotuvchi ko‘rsatkichini bermadi — qayta urinib ko‘ring',
      );
    }

    const unavailable: string[] = [];
    const value = <T>(name: string, result: Settled<T>): T | null => {
      if (result.ok && result.value != null) return result.value;
      const reason = result.ok
        ? 'bo‘sh javob'
        : (result.error as Error)?.message;
      this.logger.warn(`Sotuvchi ${id} kartasi — ${name} olinmadi: ${reason}`);
      unavailable.push(name);
      return null;
    };
    const ledger = value('balance', balance);
    const pages = value('streams', streams);
    const payouts = value('withdrawals', withdrawals);
    const actions = value('measures', measures);
    const history = value('blocks', blocks);
    const selfEmployed = value('selfEmployed', self);

    const summaryById = new Map([[id, summary]]);
    const seller = adminSellerItem(
      row,
      summary,
      {
        balance: sellerBalance(ledger),
        selfEmployedStatus: selfEmployed?.status ?? null,
      },
      await fraudActorNames(this.names, [row], summaryById),
    );
    return {
      seller,
      period,
      balance: ledger,
      streams: pages?.items ?? [],
      streamsTotal: pages?.total ?? 0,
      withdrawals: payouts,
      measures: actions,
      blocks: history,
      selfEmployed,
      unavailable,
    };
  }

  /** Bloklash va blokdan chiqarish tarixi (BE-27 auditi): ikki ro‘yxat yangisi oldin birlashtiriladi, 20 ta. */
  private async blockHistory(id: string): Promise<AdminSellerBlockEventDto[]> {
    const list = (action: string) =>
      sendRpc<{ items: AuditEntry[] }>(
        this.identity,
        { cmd: 'identity.audit.list' },
        {
          query: {
            action,
            entityType: 'User',
            entityId: id,
            limit: CARD_LIMITS.blocks,
          },
        },
      );
    const [blocked, unblocked] = await Promise.all([
      list('user.block'),
      list('user.unblock'),
    ]);
    const entries = [
      ...(blocked?.items ?? []).map((entry) => ({
        action: 'BLOCK' as const,
        entry,
      })),
      ...(unblocked?.items ?? []).map((entry) => ({
        action: 'UNBLOCK' as const,
        entry,
      })),
    ];
    entries.sort(
      (a, b) =>
        time(b.entry.createdAt) - time(a.entry.createdAt) ||
        Number(b.entry.id) - Number(a.entry.id),
    );
    return entries.slice(0, CARD_LIMITS.blocks).map(({ action, entry }) => {
      const meta = (entry.meta ?? {}) as { reason?: unknown };
      return {
        action,
        at: toDate(entry.createdAt)!,
        by: entry.actorName ?? null,
        byId: entry.actorId != null ? String(entry.actorId) : null,
        reason: typeof meta.reason === 'string' ? meta.reason : null,
      };
    });
  }
}
