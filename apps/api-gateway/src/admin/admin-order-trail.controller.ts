import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Logger,
  Param,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  ORDER_NUMBER_INVALID_MESSAGE,
  ORDER_TRAIL_RPC,
  OrderTrailDto,
  OrderTrailFacts,
  OrderTrailLedger,
  parseOrderNumber,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UserNamesClient,
} from '@app/common';
import { onReconciliationTimeout } from '../withdrawals/reconciliation-timeout';

/** Pul izi o‘qishi moliyada 8 s dan oshdi. */
export const TRAIL_TIMEOUT_MESSAGE =
  'Pul izi so‘rovi juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring';

/** Ismlar (identity, katalog) shu vaqtda kelmasa null — sahifa ochilaveradi. */
export const TRAIL_NAMES_TIMEOUT_MS = 2_000;

/** Texnik mijoz puli kliringi: ekranga chiqmaydi, faqat yig‘indiga kiradi (FE-42 §5). */
const TECHNICAL_ACCOUNT = 'COD_CLEARING';

/** Hisob egasi foydalanuvchi bo‘lgan turlar (ism identity dan). */
const USER_ACCOUNTS = new Set(['AFFILIATE', 'OPERATOR']);

/**
 * BE-142 (FE-42 §5, karta 1 va 2-mezon, TC1, TC4): bitta buyurtmaning pul izi — buyurtma faktlari (checkout),
 * ledger yozuvlari, egali hisoblar qoldig‘i va Elchi o‘tkazmasi (finance), ismlar (identity, katalog). Faqat o‘qish.
 *
 * Rollar: FINANCE, ADMIN va SUPERADMIN — karta ADMIN ni ham so‘raydi (boshqa hisoblar yo‘llari FINANCE va
 * SUPERADMIN da qoladi). OPERATOR, AFFILIATE va qolganlar — 403.
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.ADMIN, Role.SUPERADMIN)
@ApiForbiddenResponse({
  description:
    'FINANCE, ADMIN va SUPERADMIN dan boshqa rol — «Bu amal uchun ruxsat yetarli emas»',
})
@Controller('admin/finance/orders')
export class AdminOrderTrailController {
  private readonly logger = new Logger(AdminOrderTrailController.name);
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  @Get(':number/trail')
  @ApiOperation({
    summary:
      'Buyurtma pul izi: buyurtma, Elchi puli, ledger yozuvlari va hisoblar qoldig‘i',
    description:
      'Raqam `L-1071` yoki `1071`. `entries` — vaqt tartibida, texnik COD_CLEARING hisobisiz; asl yozuv qaytarishda ' +
      'REVERSED bo‘ladi va ko‘zgu yozuv `reversesEntryId` bilan keladi. `entriesTotal` — hamma yozuvlar yig‘indisi ' +
      'COD_CLEARING bilan (to‘g‘ri buyurtmada doim 0, TC4) [taklif]. `cash` — Elchi o‘tkazmasi kelgandagina (yig‘ishda, ' +
      'yo‘lda — null). `balances` — shu buyurtma yozuvi bor sotuvchi, optovik va operator hisoblari, hozirgi mavjud qoldiq. ' +
      'Yozuvi hali yo‘q buyurtma — 200, `entries` bo‘sh. `duplicates` — takroriy Elchi webhooklari (holatga va pulga ' +
      'ta’siri yo‘q), `receipt` — null (chek backendda saqlanmaydi). Ismlar kelmasa — null.',
  })
  @ApiParam({
    name: 'number',
    example: 'L-1071',
    description: '`L-1071` yoki `1071`',
  })
  @ApiOkResponse({ type: OrderTrailDto })
  @ApiBadRequestResponse({ description: ORDER_NUMBER_INVALID_MESSAGE })
  @ApiNotFoundResponse({
    description: 'errorCode ORDER_NOT_FOUND — bunday buyurtma yo‘q',
  })
  @ApiServiceUnavailableResponse({
    description:
      'errorCode RECONCILIATION_TIMEOUT — moliya o‘qishi muddatdan (8 s) oshdi',
  })
  async trail(@Param('number') raw: string): Promise<OrderTrailDto> {
    const orderId = parseOrderNumber(raw);
    if (!orderId) throw new BadRequestException(ORDER_NUMBER_INVALID_MESSAGE);
    const [facts, ledger] = await Promise.all([
      sendRpc<OrderTrailFacts>(
        this.checkout,
        { cmd: ORDER_TRAIL_RPC.ORDER },
        { orderId },
      ),
      sendRpc<OrderTrailLedger>(
        this.finance,
        { cmd: ORDER_TRAIL_RPC.LEDGER },
        { orderId },
      ).catch(onReconciliationTimeout(TRAIL_TIMEOUT_MESSAGE)),
    ]);
    return this.compose(facts, ledger, await this.ownerNames(facts, ledger));
  }

  /** Javobni yig‘ish (testlar to‘g‘ridan chaqiradi). */
  compose(
    facts: OrderTrailFacts,
    ledger: OrderTrailLedger,
    owners: { users: Map<string, string>; wholesalerName: string | null },
  ): OrderTrailDto {
    const nameOf = (account: string, ownerId: string | null): string | null => {
      if (!ownerId) return null;
      if (account === 'WHOLESALER')
        return ownerId === facts.wholesalerId ? owners.wholesalerName : null;
      if (
        account === 'AFFILIATE' &&
        ownerId === facts.affiliateId &&
        facts.order.sellerName
      )
        return facts.order.sellerName;
      return USER_ACCOUNTS.has(account)
        ? (owners.users.get(ownerId) ?? null)
        : null;
    };
    const entries = ledger.entries ?? [];
    const total = entries.reduce((sum, e) => sum + Number(e.amount), 0);
    const r = ledger.remittance;
    return {
      order: {
        ...facts.order,
        wholesalerName: owners.wholesalerName,
        remittedAt: r?.receivedAt ?? null,
      },
      cash: r
        ? {
            collected: r.collected ?? 0,
            elchiFee: r.elchiFee ?? 0,
            visibleDelivery: facts.visibleDelivery,
            hiddenDelivery: facts.hiddenDelivery,
            refusalFee: r.refusalFee ?? 0,
            remittance: r.paid ?? 0,
          }
        : null,
      entries: entries
        .filter((e) => e.account !== TECHNICAL_ACCOUNT)
        .map(({ streamId, ...e }) => ({
          ...e,
          ownerName: nameOf(e.account, e.ownerId),
          streamCode:
            streamId && streamId === facts.streamId
              ? facts.order.streamCode
              : null,
        })),
      entriesTotal: total,
      duplicates: facts.duplicates ?? [],
      balances: (ledger.balances ?? []).map((b) => ({
        ...b,
        ownerName: nameOf(b.account, b.ownerId),
      })),
      receipt: null,
    };
  }

  private async ownerNames(
    facts: OrderTrailFacts,
    ledger: OrderTrailLedger,
  ): Promise<{ users: Map<string, string>; wholesalerName: string | null }> {
    const ids = [
      ...(ledger.entries ?? []).map((e) =>
        USER_ACCOUNTS.has(e.account) ? e.ownerId : null,
      ),
      ...(ledger.balances ?? []).map((b) =>
        USER_ACCOUNTS.has(b.account) ? b.ownerId : null,
      ),
    ].filter((id): id is string => !!id);
    const [users, wholesalerName] = await Promise.all([
      ids.length
        ? this.names
            .lookup(ids)
            .then(
              (rows) =>
                new Map(
                  [...rows]
                    .map(([id, row]) => [id, row.name])
                    .filter(([, n]) => !!n) as Array<[string, string]>,
                ),
            )
            .catch(() => new Map<string, string>())
        : Promise.resolve(new Map<string, string>()),
      facts.wholesalerId
        ? sendRpc<{ name?: string | null }>(
            this.catalog,
            { cmd: 'catalog.wholesaler.admin-get' },
            { id: facts.wholesalerId },
            TRAIL_NAMES_TIMEOUT_MS,
          )
            .then((w) => w?.name ?? null)
            .catch((error: Error) => {
              this.logger.warn(
                `Pul izi: optovik nomi olinmadi — ${error.message}`,
              );
              return null;
            })
        : Promise.resolve(null),
    ]);
    return { users, wholesalerName };
  }
}
