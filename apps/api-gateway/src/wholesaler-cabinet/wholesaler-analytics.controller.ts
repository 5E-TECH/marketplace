import { Controller, Get, Inject, Logger, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { firstValueFrom, timeout } from 'rxjs';
import {
  CurrentUser,
  JwtUser,
  LeadRegionGroupDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WHOLESALER_ANALYTICS_RPC,
  WHOLESALER_CABINET_RPC,
  WholesalerAnalyticsCell,
  WholesalerAnalyticsDto,
  WholesalerAnalyticsOrdersResult,
  WholesalerAnalyticsQueryDto,
  wholesalerAnalyticsView,
  WholesalerRejectReasonsResult,
  wholesalerSalesPeriod,
} from '@app/common';
import { ownWholesaler } from './own-wholesaler';
import {
  WholesalerAnalyticsCache,
  WholesalerAnalyticsData,
} from './wholesaler-analytics.cache';
import { WHOLESALER_ANALYTICS_EXAMPLE } from './wholesaler-analytics.examples';

/** Viloyat nomlarini kutish [taklif] — nomsiz ham javob beriladi (sonlar asosiy). */
export const WHOLESALER_ANALYTICS_GEO_TIMEOUT_MS = 3_000;

/** Tahlil doirasi: optovik va uning mahsulotlari (egalik catalog da tekshirilgan). */
interface Scope {
  wholesalerId: string;
  productIds: string[];
}

/**
 * BE-99 (TZ 6.9 OPT-5): optovik o‘z tovari qaysi viloyatlarda sotilayotganini, nega rad etilayotganini va sotilish
 * foizini haftalik ko‘radi. Faqat WHOLESALER va faqat o‘z mahsulotlari: optovik ID si so‘rovdan olinmaydi; `productId`
 * berilsa — mahsulot kartasi bilan bir xil egalik (boshqa optovikniki 403, yo‘q 404). Buyurtma sonlari — mahsulot
 * kartasi «Sotuv» (`GET /wholesaler/products/{id}/sales`) kogortasi bilan bitta SQL, sotilish foizi o‘sha ta’rif.
 * Haftalik kesh — `WholesalerAnalyticsCache`. Mijoz ma’lumoti yo‘q.
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/analytics')
export class WholesalerAnalyticsController {
  private readonly logger = new Logger(WholesalerAnalyticsController.name);
  readonly cache = new WholesalerAnalyticsCache();

  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.INTEGRATION) private readonly integration: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Sotuv tahlili (OPT-5): viloyatlar, rad sabablari, sotilish foizi dinamikasi — faqat o‘z mahsulotlari',
    description:
      'Davr — Toshkent kunlari, ikkalasi ham kiradi (`from ≤ to`, ko‘pi bilan 366 kun). Buyurtmalar — mahsulot kartasi ' +
      '«Sotuv» (`GET /wholesaler/products/{id}/sales`) bilan bitta hisob: davrda tasdiqlangan lid buyurtmalari (optovik ' +
      'mahsuloti qatori bor, bir buyurtma bir marta), hozirgi holati bo‘yicha; `saleRate` = delivered × 100 ÷ (delivered + ' +
      'refused), maxraj 0 — null. `productId` bilan `total` — o‘sha mahsulotning `:id/sales` dagi `orders`, `delivered`, ' +
      '`refused`, `saleRate`, `inProgress`, `cancelled`; berilmasa — hamma o‘z mahsulotlari (o‘chirilganidan tashqari; ' +
      'bir buyurtmada ikki mahsulot — bir marta). `regions` — viloyat bo‘yicha (buyurtmasi borlari), `weeks` — davrdagi har ' +
      'Toshkent haftasi (dushanba–yakshanba, bo‘sh hafta ham; buyurtma yaratilgan vaqt bo‘yicha); ikkalasining yig‘indisi ' +
      '`total`. `rejectReasons` — operator rad sabablari (davrda kelgan, «Rad etildi» holatidagi asosiy lidlar, lid ' +
      'mahsuloti bo‘yicha) va `ELCHI_REFUSED` (= `total.refused`), doim 5 qator, `share` yig‘indisi 100 (rad yo‘q — null). ' +
      'Haftalik yangilanadi: bir xil so‘rov (mahsulot va davr) uchun sonlar keyingi dushanba 00:00 (Toshkent) gacha ' +
      'keshda — `generatedAt` (sonlar qaysi vaqtdagi) va `refreshAt`. Egalik har so‘rovda tekshiriladi. Mijoz ma’lumoti ' +
      '(ism, telefon, manzil, tuman) yo‘q — faqat viloyat. Qisman javob yo‘q: checkout yoki lid servisi javob bermasa — ' +
      'xato (5xx); viloyat nomi olinmasa — `regionName: null`, sonlar baribir.',
  })
  @ApiOkResponse({
    type: WholesalerAnalyticsDto,
    example: WHOLESALER_ANALYTICS_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` YYYY-MM-DD haqiqiy sana emas, `from > to` yoki 366 kundan uzun; `productId` musbat son emas — `details[field]`',
  })
  @ApiForbiddenResponse({
    description:
      'Optovik emas, optovik yozuvi yo‘q yoki boshqa optovikning mahsuloti',
  })
  @ApiNotFoundResponse({
    description: 'Mahsulot topilmadi (o‘chirilgan ham)',
  })
  async analytics(
    @Query() query: WholesalerAnalyticsQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerAnalyticsDto> {
    const period = wholesalerSalesPeriod(query.from, query.to);
    const productId = query.productId ?? null;
    const scope = await this.scope(user, productId);
    const key = [scope.wholesalerId, productId ?? '*', period.from, period.to]
      .map(String)
      .join('|');
    const snapshot = await this.cache.get(key, () => this.load(scope, period));
    return wholesalerAnalyticsView({
      period,
      productId,
      cells: snapshot.cells,
      operatorRejects: snapshot.operatorRejects,
      regionName: await this.regionNames(snapshot.cells),
      generatedAt: snapshot.generatedAt,
      refreshAt: snapshot.refreshAt,
    });
  }

  /**
   * Egalik — `productId` bilan mahsulot kartasi bilan bir xil (yo‘q yoki o‘chirilgan — 404, boshqa optovikniki — 403);
   * usiz — foydalanuvchining optovigi va uning o‘chirilmagan mahsulotlari (qoldiq paneli ro‘yxati).
   */
  private async scope(user: JwtUser, productId: string | null): Promise<Scope> {
    if (productId) {
      const product = await sendRpc<{ id: string; shopId: string }>(
        this.catalog,
        { cmd: WHOLESALER_CABINET_RPC.PRODUCT_GET },
        { ownerUserId: user.sub, productId },
      );
      return {
        wholesalerId: String(product.shopId),
        productIds: [String(product.id)],
      };
    }
    const wholesaler = await ownWholesaler(this.catalog, user);
    const variants = await sendRpc<Array<{ productId: string }>>(
      this.catalog,
      { cmd: WHOLESALER_CABINET_RPC.VARIANTS },
      { wholesalerId: String(wholesaler.id) },
    );
    return {
      wholesalerId: String(wholesaler.id),
      productIds: [
        ...new Set((variants ?? []).map((v) => String(v.productId))),
      ],
    };
  }

  /** Qisman javob yo‘q: checkout yoki lid servisi javob bermasa — xato (keshga yozilmaydi). */
  private async load(
    scope: Scope,
    period: { from: string; to: string },
  ): Promise<WholesalerAnalyticsData> {
    if (!scope.productIds.length) return { cells: [], operatorRejects: [] };
    const [orders, rejects] = await Promise.all([
      sendRpc<WholesalerAnalyticsOrdersResult>(
        this.checkout,
        { cmd: WHOLESALER_ANALYTICS_RPC.ORDERS },
        { ...scope, ...period },
      ),
      sendRpc<WholesalerRejectReasonsResult>(
        this.lead,
        { cmd: WHOLESALER_ANALYTICS_RPC.REJECT_REASONS },
        { productIds: scope.productIds, ...period },
      ),
    ]);
    return {
      cells: orders?.cells ?? [],
      operatorRejects: rejects?.reasons ?? [],
    };
  }

  /** Viloyat nomi (SOATO → nom, Elchi hududlar keshi). Olinmasa yoki kechiksa — null, javob baribir qaytadi. */
  private async regionNames(
    cells: WholesalerAnalyticsCell[],
  ): Promise<(soato: string | null) => string | null> {
    const names = new Map<string, string>();
    if (cells.some((cell) => cell.regionSoato)) {
      try {
        const tree = await firstValueFrom(
          this.integration
            .send<LeadRegionGroupDto[]>(
              { cmd: 'integration.geo.region-tree' },
              {},
            )
            .pipe(timeout(WHOLESALER_ANALYTICS_GEO_TIMEOUT_MS)),
        );
        for (const region of Array.isArray(tree) ? tree : [])
          names.set(String(region.satoCode), region.name);
      } catch (error) {
        this.logger.warn(
          `Optovik tahlili: viloyat nomlari olinmadi — ${(error as Error)?.message ?? error}`,
        );
      }
    }
    return (soato) => (soato ? (names.get(String(soato)) ?? null) : null);
  }
}
