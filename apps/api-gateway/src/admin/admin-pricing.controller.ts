import {
  Body,
  Controller,
  Get,
  Inject,
  Ip,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  ElchiTariffDto,
  ElchiTariffValues,
  JwtUser,
  MarketCheckDto,
  PriceDecisionDto,
  PriceDecisionViewDto,
  PricePolicyDto,
  PricingQueryDto,
  ProductPricePolicyDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import {
  CATEGORY_POLICY_EXAMPLE,
  ELCHI_TARIFF_EXAMPLE,
  GLOBAL_POLICY_EXAMPLE,
  MARKET_CHECK_EXAMPLE,
  PRICE_DECISION_EXAMPLE,
  PRICING_VIEW_EXAMPLE,
  PRODUCT_POLICY_EXAMPLE,
} from './admin-pricing.examples';
import { writeAudit } from './audit-write';

/** Katalogdagi Elchi tarifi qatori (`catalog.pricing.tariff-list` / `tariff-add` javobi). */
interface ElchiTariffRow extends ElchiTariffValues {
  id: string;
  effectiveFrom: string;
}

/** Auditdagi tarif ko‘rinishi — faqat pul qiymatlari va kuchga kirish vaqti. */
const tariffSnapshot = (row: ElchiTariffRow) => ({
  id: String(row.id),
  centerBase: row.centerBase,
  baseWeightGrams: row.baseWeightGrams,
  perExtraKg: row.perExtraKg,
  addressExtra: row.addressExtra,
  effectiveFrom: new Date(row.effectiveFrom).toISOString(),
});

const COMMENT_400 =
  'Qiymat noto‘g‘ri yoki izoh yo‘q (izoh majburiy, kamida 3 belgi)';

/**
 * BE-09: narx kalkulyatori (TZ 2-bo‘lim, 6.13). Mahsulot narxini tasdiqlash — admin (TZ 3: «Mahsulot, narx va
 * kreativni tasdiqlash»); kalkulyator sozlamalari va Elchi tarifi — faqat superadmin yozadi (TZ 3: «Narx
 * kalkulyatori … sozlamalari»). Elchi tariflari tarixini ADMIN va FINANCE ham o‘qiydi (FE-19 §7: sverkada «Nima farq
 * qildi» — Elchi tarifi bilan solishtirish). Har o‘zgarish audit jurnalida (TZ 2.6, ADM-6): BE-27 (QA 2026-12-16) —
 * sozlama va tarifda izoh majburiy, audit kutib yoziladi (bir marta qayta urinish, xato logda).
 */
@ApiTags('admin-pricing')
@ApiBearerAuth()
@Controller('admin')
export class AdminPricingController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('products/:id/pricing')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Narx hisobi: tavsiya, zararsizlik, qat’iy chegara, taqsimot, holat (NRX-2)',
    description:
      '`price` va `affiliateFee` berilsa — shu qiymatlar bilan qayta hisoblanadi (tasdiqlashdan oldin).',
  })
  @ApiOkResponse({ schema: { example: PRICING_VIEW_EXAMPLE } })
  calculate(
    @Param('id', ParseLeadIdPipe) id: string,
    @Query() query: PricingQueryDto,
  ) {
    return sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.calculate' },
      { productId: id, query },
    );
  }

  @Post('products/:id/price-decision')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Narxni tasdiqlash (NRX-6): qizil — 400; to‘q sariq — sabab majburiy, superadminga xabar',
  })
  @ApiCreatedResponse({
    description:
      '`decision` — saqlangan qaror; qolgan maydonlar — qarordan KEYINGI narx hisobi (`GET …/pricing` javobi bilan bir xil): `approvedPrice`, `priceStatus`, `approvalCurrent`, `maxSalePrice` — shu qaror bo‘yicha',
    schema: { example: PRICE_DECISION_EXAMPLE },
  })
  async decide(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: PriceDecisionDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc<{ decision: { id: string; status: string } }>(
      this.catalog,
      { cmd: 'catalog.pricing.decide' },
      { productId: id, actorId: admin.sub, dto },
    );
    await this.audit(admin.sub, 'price.decision', 'Product', id, ip, {
      ...dto,
      status: result.decision.status,
      decisionId: result.decision.id,
    });
    return result;
  }

  @Get('products/:id/price-decisions')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Narx qarorlari tarixi: kim, qachon, holat, sabab' })
  @ApiOkResponse({ type: [PriceDecisionViewDto] })
  history(@Param('id', ParseLeadIdPipe) id: string) {
    return sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.history' },
      { productId: id },
    );
  }

  @Post('products/:id/market-check')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Bozor narxi tekshiruvi (NRX-5): «mos»/«qimmat» va optovik uchun eng yuqori bazaviy narx',
    description:
      'Summa va manba mahsulotda saqlanadi. `preview: true` — faqat natija, saqlanmaydi va auditga yozilmaydi (`checkedAt: null`).',
  })
  @ApiCreatedResponse({ schema: { example: MARKET_CHECK_EXAMPLE } })
  async market(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: MarketCheckDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.market-check' },
      { productId: id, dto },
    );
    // BE-25: oldindan ko‘rish hech narsa o‘zgartirmaydi — auditga yozilmaydi
    if (!dto.preview)
      await this.audit(admin.sub, 'price.market-check', 'Product', id, ip, {
        ...dto,
      });
    return result;
  }

  @Put('products/:id/price-policy')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Mahsulot darajasidagi sozlama: faqat yetkazish rejimi va ko‘rinadigan summa (TZ 2.4, NRX-8); null — yuqori darajadan. Pul parametrlari — superadmin',
    description:
      'Izoh (`comment`) majburiy. Audit: `pricing.policy.update`, `entityType=Product` — eski, yangi, izoh.',
  })
  @ApiOkResponse({ schema: { example: PRODUCT_POLICY_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  setProductPolicy(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ProductPricePolicyDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    return this.setPolicy('PRODUCT', id, dto, admin, ip);
  }

  @Get('pricing/policy')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Global narx sozlamasi (K, M, foizlar, sotuvchi haqi koeffitsienti, yetkazish)',
  })
  @ApiOkResponse({ schema: { example: GLOBAL_POLICY_EXAMPLE } })
  getGlobal() {
    return sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.policy-get' },
      { scope: 'GLOBAL' },
    );
  }

  @Put('pricing/policy')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Global narx sozlamasini o‘zgartirish (ADM-2)',
    description:
      'Izoh (`comment`) majburiy. Audit: `pricing.policy.update`, `entityType=PricePolicy`, `entityId=GLOBAL` — eski, yangi, izoh.',
  })
  @ApiOkResponse({ schema: { example: GLOBAL_POLICY_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  setGlobal(
    @Body() dto: PricePolicyDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    return this.setPolicy('GLOBAL', null, dto, admin, ip);
  }

  @Get('pricing/policy/categories/:id')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Kategoriya darajasidagi narx sozlamasi' })
  @ApiOkResponse({
    description: 'Daraja hali saqlanmagan bo‘lsa — hamma maydon `null`',
    schema: { example: CATEGORY_POLICY_EXAMPLE },
  })
  getCategory(@Param('id', ParseLeadIdPipe) id: string) {
    return sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.policy-get' },
      { scope: 'CATEGORY', scopeId: id },
    );
  }

  @Put('pricing/policy/categories/:id')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Kategoriya darajasidagi narx sozlamasi (null — globaldan)',
    description:
      'Izoh (`comment`) majburiy. Audit: `pricing.policy.update`, `entityType=PricePolicy`, `entityId=<kategoriya ID>` — eski, yangi, izoh.',
  })
  @ApiOkResponse({ schema: { example: CATEGORY_POLICY_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  setCategory(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: PricePolicyDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    return this.setPolicy('CATEGORY', id, dto, admin, ip);
  }

  @Get('pricing/elchi-tariffs')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Elchi tariflari tarixi (NRX-7)',
    description:
      'O‘qish — ADMIN, FINANCE (FE-19 §7: Elchi sverkasida tarif bilan solishtirish), SUPERADMIN; yangi tarif — faqat SUPERADMIN.',
  })
  @ApiOkResponse({
    description: 'Yangisi birinchi (`effectiveFrom` kamayish tartibida)',
    schema: { example: [ELCHI_TARIFF_EXAMPLE] },
  })
  tariffs() {
    return sendRpc(this.catalog, { cmd: 'catalog.pricing.tariff-list' }, {});
  }

  @Post('pricing/elchi-tariffs')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Yangi Elchi tarifi kuchga kirish vaqti bilan (NRX-7); yaratilgan buyurtmalarga ta’sir qilmaydi',
    description:
      'Izoh (`comment`) majburiy. Audit: `pricing.elchi-tariff.add`, `entityType=ElchiTariff` — `before` (yangi tarif kuchga kirgan paytda amalda bo‘lgan tarif; yo‘q bo‘lsa null), `after` (yangi tarif), izoh.',
  })
  @ApiCreatedResponse({ schema: { example: ELCHI_TARIFF_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  async addTariff(
    @Body() dto: ElchiTariffDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    // BE-27: izoh faqat auditga — katalogga ketmaydi
    const { comment, ...tariff } = dto;
    // BE-27 (QA): eski tarif — yangisi kuchga kirgan paytda amalda bo‘lgani (katalogdagi `currentTariff` tartibi:
    // effectiveFrom, keyin ID kamayish bo‘yicha birinchisi)
    const from = tariff.effectiveFrom
      ? new Date(tariff.effectiveFrom)
      : new Date();
    const history = await sendRpc<ElchiTariffRow[]>(
      this.catalog,
      { cmd: 'catalog.pricing.tariff-list' },
      {},
    );
    const previous =
      (history ?? []).find(
        (row) => new Date(row.effectiveFrom).getTime() <= from.getTime(),
      ) ?? null;
    const row = await sendRpc<ElchiTariffRow>(
      this.catalog,
      { cmd: 'catalog.pricing.tariff-add' },
      { dto: tariff, actorId: admin.sub },
    );
    await this.audit(
      admin.sub,
      'pricing.elchi-tariff.add',
      'ElchiTariff',
      String(row.id),
      ip,
      {
        before: previous ? tariffSnapshot(previous) : null,
        after: tariffSnapshot(row),
        comment,
      },
    );
    return row;
  }

  private async setPolicy(
    scope: 'GLOBAL' | 'CATEGORY' | 'PRODUCT',
    scopeId: string | null,
    dto: PricePolicyDto,
    admin: JwtUser,
    ip: string,
  ) {
    // BE-27: izoh faqat auditga — katalogga ketmaydi
    const { comment, ...policy } = dto;
    const result = await sendRpc<{ before: unknown; after: unknown }>(
      this.catalog,
      { cmd: 'catalog.pricing.policy-set' },
      { scope, scopeId, dto: policy, actorId: admin.sub },
    );
    await this.audit(
      admin.sub,
      'pricing.policy.update',
      // mahsulot darajasidagi o‘zgarish «shu mahsulot auditi» da ko‘rinsin (FE-12, entityType=Product)
      scope === 'PRODUCT' ? 'Product' : 'PricePolicy',
      scopeId ?? 'GLOBAL',
      ip,
      {
        scope,
        before: result.before,
        after: result.after,
        comment,
      },
    );
    return result.after;
  }

  /** BE-27 (QA 2026-12-16): kutib yoziladi, bir marta qayta urinish va xato logi bilan (`writeAudit`). */
  private audit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId,
      action,
      entityType,
      entityId,
      meta,
      ip,
    });
  }
}
