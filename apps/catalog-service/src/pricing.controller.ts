import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  DeliveryDisplayMode,
  ElchiTariffUpdateValues,
  ElchiTariffValues,
  GlobalPricePolicyValues,
  LEAD_CATALOG_RPC,
  MarketCheckDto,
  PolicyPreviewSample,
  PolicyScheduleCancelInput,
  PriceDecisionDto,
  PricePolicyValues,
  PRICING_SETTINGS_RPC,
  PricingQueryDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { PricePolicyScope } from './entities/pricing.entity';
import { PricingService } from './pricing.service';

/** BE-09: narx kalkulyatori — admin API (gateway) va lead-service uchun yetkazish narxi. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  @MessagePattern({ cmd: 'catalog.pricing.calculate' })
  calculate(@Payload() data: { productId: string; query?: PricingQueryDto }) {
    return this.pricing.calculate(String(data.productId), data.query ?? {});
  }

  @MessagePattern({ cmd: 'catalog.pricing.decide' })
  decide(
    @Payload()
    data: {
      productId: string;
      actorId: string;
      dto: PriceDecisionDto;
    },
  ) {
    return this.pricing.decide(
      String(data.productId),
      String(data.actorId),
      data.dto,
    );
  }

  @MessagePattern({ cmd: 'catalog.pricing.history' })
  history(@Payload() data: { productId: string }) {
    return this.pricing.history(String(data.productId));
  }

  @MessagePattern({ cmd: 'catalog.pricing.market-check' })
  market(@Payload() data: { productId: string; dto: MarketCheckDto }) {
    return this.pricing.marketCheck(String(data.productId), {
      ...data.dto,
      competitorTotal: Number(data.dto.competitorTotal),
    });
  }

  @MessagePattern({ cmd: 'catalog.pricing.policy-get' })
  getPolicy(
    @Payload() data: { scope: PricePolicyScope; scopeId?: string | null },
  ) {
    return this.pricing.getPolicy(data.scope, data.scopeId ?? null);
  }

  @MessagePattern({ cmd: 'catalog.pricing.policy-set' })
  setPolicy(
    @Payload()
    data: {
      scope: PricePolicyScope;
      scopeId?: string | null;
      dto: GlobalPricePolicyValues;
      actorId: string;
      /** BE-25 (FE-14 §1): rejalashtirilgan qatorda saqlanadi (darhol o‘zgarishda — faqat auditda). */
      comment?: string | null;
    },
  ) {
    return this.pricing.setPolicy(
      data.scope,
      data.scopeId ?? null,
      data.dto,
      String(data.actorId),
      data.comment ?? null,
    );
  }

  /** BE-25 (FE-14 §1): rejalashtirilgan global sozlamani bekor qilish. */
  @MessagePattern({ cmd: PRICING_SETTINGS_RPC.POLICY_CANCEL })
  cancelSchedule(@Payload() data: PolicyScheduleCancelInput) {
    return this.pricing.cancelSchedule(data);
  }

  /** BE-25 (FE-14 §2): ta’sir hisobi (saqlanmaydi). */
  @MessagePattern({ cmd: PRICING_SETTINGS_RPC.POLICY_PREVIEW })
  previewPolicy(
    @Payload()
    data: {
      params?: PricePolicyValues | null;
      samples: PolicyPreviewSample[];
    },
  ) {
    return this.pricing.previewPolicy(data);
  }

  @MessagePattern({ cmd: 'catalog.pricing.tariff-list' })
  listTariffs() {
    return this.pricing.listTariffs();
  }

  @MessagePattern({ cmd: 'catalog.pricing.tariff-add' })
  addTariff(@Payload() data: { dto: ElchiTariffValues; actorId: string }) {
    return this.pricing.addTariff(data.dto, String(data.actorId));
  }

  /** BE-25 (FE-14 §3): kelgusi tarifni tuzatish. */
  @MessagePattern({ cmd: PRICING_SETTINGS_RPC.TARIFF_UPDATE })
  updateTariff(
    @Payload()
    data: {
      id: string;
      dto: ElchiTariffUpdateValues;
      actorId: string;
    },
  ) {
    return this.pricing.updateTariff(
      String(data.id),
      data.dto,
      String(data.actorId),
    );
  }

  /** BE-25 (FE-14 §3): kelgusi tarifni bekor qilish. */
  @MessagePattern({ cmd: PRICING_SETTINGS_RPC.TARIFF_CANCEL })
  cancelTariff(
    @Payload()
    data: {
      id: string;
      actorId: string;
      comment?: string | null;
    },
  ) {
    return this.pricing.cancelTariff(
      String(data.id),
      String(data.actorId),
      data.comment ?? null,
    );
  }

  /**
   * BE-11 shartnomasi: { productId, quantity, whereDeliver } → { deliveryFee } (FE-09 TC3); BE-102: `deliveryMode` —
   * sinovdagi lid rejimi.
   */
  @MessagePattern({ cmd: LEAD_CATALOG_RPC.OFFER_QUOTE })
  quote(
    @Payload()
    data: {
      productId: string;
      quantity: number;
      whereDeliver: string;
      deliveryMode?: DeliveryDisplayMode;
    },
  ) {
    return this.pricing.quote(
      String(data.productId),
      Number(data.quantity),
      String(data.whereDeliver),
      data.deliveryMode,
    );
  }
}
