import { Controller, UseFilters } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import {
  CheckoutDeliveryDestination,
  LEAD_EVENTS,
  LeadPhoneViewer,
  OperatorAttemptsQueryDto,
  OperatorWorkState,
  OrderCreateFailedEvent,
  RpcHttpExceptionFilter,
  SubmitLeadResultDto,
  UpdateLeadAddressDto,
} from '@app/common';
import { LeadAddressService } from './lead-address.service';
import { LeadCardService } from './lead-card.service';
import { LeadQueueService } from './lead-queue.service';
import { OperatorWorkplaceService } from './operator-workplace.service';
import { PhoneRevealService } from './telephony/phone-reveal.service';

/** Operator ish joyi RPC lari (BE-13; manzil — BE-38). Operator ID gateway'da tokendan. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class LeadQueueController {
  constructor(
    private readonly queue: LeadQueueService,
    private readonly cards: LeadCardService,
    private readonly address: LeadAddressService,
    private readonly workplace: OperatorWorkplaceService,
    // BE-139: brauzerga ketadigan kartaga to‘liq raqam (ruxsat va audit shu yerda)
    private readonly phones: PhoneRevealService,
  ) {}

  @MessagePattern({ cmd: 'lead.queue.next' })
  async next(
    @Payload() input: { operatorId: string; phoneViewer?: LeadPhoneViewer },
  ) {
    const leadId = await this.queue.takeNext(input.operatorId);
    return this.phones.withPhone(
      await this.cards.forOperator(input.operatorId, leadId),
      input.phoneViewer,
    );
  }

  @MessagePattern({ cmd: 'lead.queue.mine' })
  mine(@Payload() input: { operatorId: string }) {
    return this.cards.listMine(input.operatorId);
  }

  @MessagePattern({ cmd: 'lead.card.get' })
  async card(
    @Payload()
    input: {
      operatorId: string;
      leadId: string;
      phoneViewer?: LeadPhoneViewer;
    },
  ) {
    return this.phones.withPhone(
      await this.cards.forOperator(input.operatorId, input.leadId),
      input.phoneViewer,
    );
  }

  @MessagePattern({ cmd: 'lead.queue.result' })
  result(
    @Payload()
    input: {
      operatorId: string;
      leadId: string;
      result: SubmitLeadResultDto;
    },
  ) {
    return this.queue.submitResult(
      input.operatorId,
      input.leadId,
      input.result,
    );
  }

  /** PATCH manzil: avval egalik (karta 404 beradi), keyin BE-38 qoidasi, javob — yangilangan karta. */
  @MessagePattern({ cmd: 'lead.queue.update-address' })
  async updateAddress(
    @Payload()
    input: {
      operatorId: string;
      leadId: string;
      address: UpdateLeadAddressDto;
      phoneViewer?: LeadPhoneViewer;
    },
  ) {
    await this.cards.forOperator(input.operatorId, input.leadId);
    await this.address.confirmByOperator(
      input.leadId,
      input.operatorId,
      input.address,
      { requireOwner: true },
    );
    return this.phones.withPhone(
      await this.cards.forOperator(input.operatorId, input.leadId),
      input.phoneViewer,
    );
  }

  @MessagePattern({ cmd: 'lead.card.quote' })
  async quote(
    @Payload()
    input: {
      operatorId: string;
      leadId: string;
      quantity: number;
      whereDeliver: CheckoutDeliveryDestination;
    },
  ) {
    const card = await this.cards.forOperator(input.operatorId, input.leadId);
    const deliveryTestMode = await this.cards.testModeOf(input.leadId);
    // BE-34: saytdan ko‘p tovarli lid — butun posilka; operator o‘zgartiradigan son — birinchi tovarniki
    if (card.items.length > 1)
      return this.cards.parcelPrice(
        card.items.map((item, index) =>
          index === 0 ? { ...item, quantity: input.quantity } : item,
        ),
        input.whereDeliver,
        { productId: card.product.id, deliveryTestMode },
      );
    return this.cards.priceFor(
      card.product.id,
      card.product.salePrice,
      input.quantity,
      input.whereDeliver,
      deliveryTestMode,
    );
  }

  @MessagePattern({ cmd: 'lead.operator.state' })
  state(@Payload() input: { operatorId: string; state: OperatorWorkState }) {
    return this.queue.setState(input.operatorId, input.state);
  }

  /** BE-25 (FE-08): joriy holat (sahifa yangilanganda). */
  @MessagePattern({ cmd: 'lead.operator.state.get' })
  getState(@Payload() input: { operatorId: string }) {
    return this.queue.getState(input.operatorId);
  }

  /** BE-25 (FE-08): «Mahsulot ma’lumoti» paneli. */
  @MessagePattern({ cmd: 'lead.card.product' })
  product(@Payload() input: { operatorId: string; leadId: string }) {
    return this.workplace.product(input.operatorId, input.leadId);
  }

  /** BE-25 (FE-08): «Bugungi urinishlarim». */
  @MessagePattern({ cmd: 'lead.operator.attempts' })
  attempts(
    @Payload()
    input: {
      operatorId: string;
      query?: OperatorAttemptsQueryDto;
    },
  ) {
    return this.workplace.attempts(input.operatorId, input.query ?? {});
  }

  /** `operatorView` — operator ish joyi: navbat hajmi, boshqa operatorlar ro‘yxatisiz (BE-25, FE-08). */
  @MessagePattern({ cmd: 'lead.queue.summary' })
  summary(@Payload() input?: { operatorView?: boolean }) {
    return this.queue.summary({ operatorView: input?.operatorView === true });
  }

  /** checkout → lead-service: tovar band qilinmadi (BE-18 → BE-13 TC8). */
  @EventPattern(LEAD_EVENTS.ORDER_CREATE_FAILED)
  orderCreateFailed(@Payload() event: OrderCreateFailedEvent) {
    return this.queue.onOrderCreateFailed(event);
  }
}
