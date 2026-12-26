import { BadRequestException, Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  LEAD_UPSELL_RPC,
  LeadPhoneViewer,
  OPERATOR_BONUS_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { OperatorBonusService } from './operator-bonus.service';
import { LeadUpsellService } from './lead-upsell.service';
import { PhoneRevealService } from './telephony/phone-reveal.service';

/** BE-45: operator ish joyida qo‘shimcha tovar (OPR-4). Operator ID gateway'da tokendan. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class LeadUpsellController {
  constructor(
    private readonly upsell: LeadUpsellService,
    private readonly bonus: OperatorBonusService,
    private readonly phones: PhoneRevealService, // BE-139
  ) {}

  /** BE-45 TC6: upsell bonusi sozlamasi (superadmin); BE-51 — sotuv bonusi ham. */
  @MessagePattern({ cmd: OPERATOR_BONUS_RPC.SETTINGS_GET })
  bonusSettings() {
    return this.bonus.settings();
  }

  /** BE-51: `upsellBonus` va `saleBonus` dan kamida bittasi; yuborilmagani o‘zgarmaydi. */
  @MessagePattern({ cmd: OPERATOR_BONUS_RPC.SETTINGS_SET })
  setBonusSettings(
    @Payload()
    input: {
      actorId: string;
      upsellBonus?: number;
      saleBonus?: number;
    },
  ) {
    const amountOf = (field: 'upsellBonus' | 'saleBonus') => {
      const value = input?.[field];
      if (value === undefined || value === null) return undefined;
      const amount = Number(value);
      if (!Number.isSafeInteger(amount) || amount < 0)
        throw new BadRequestException(`${field} — 0 yoki musbat butun son`);
      return amount;
    };
    const patch = {
      upsellBonus: amountOf('upsellBonus'),
      saleBonus: amountOf('saleBonus'),
    };
    if (patch.upsellBonus === undefined && patch.saleBonus === undefined)
      throw new BadRequestException('upsellBonus yoki saleBonus kerak');
    return this.bonus.updateSettings(String(input?.actorId ?? ''), patch);
  }

  /** BE-51: oylik bonus hisoboti (moliya, superadmin — gateway tekshiradi). */
  @MessagePattern({ cmd: OPERATOR_BONUS_RPC.REPORT })
  bonusReport(@Payload() input: { query: { month?: string } }) {
    return this.bonus.report(input?.query);
  }

  @MessagePattern({ cmd: OPERATOR_BONUS_RPC.REPORT_CSV })
  bonusReportCsv(@Payload() input: { query: { month?: string } }) {
    return this.bonus.csv(input?.query);
  }

  @MessagePattern({ cmd: LEAD_UPSELL_RPC.GET })
  get(@Payload() input: { operatorId: string; leadId: string }) {
    return this.upsell.get(String(input?.operatorId), String(input?.leadId));
  }

  @MessagePattern({ cmd: LEAD_UPSELL_RPC.ADD })
  async add(
    @Payload()
    input: {
      operatorId: string;
      leadId: string;
      productId: string;
      quantity: number;
      phoneViewer?: LeadPhoneViewer;
    },
  ) {
    const card = await this.upsell.add(
      String(input?.operatorId),
      String(input?.leadId),
      String(input?.productId),
      Number(input?.quantity),
    );
    return this.phones.withPhone(card, input?.phoneViewer);
  }

  @MessagePattern({ cmd: LEAD_UPSELL_RPC.REMOVE })
  async remove(
    @Payload()
    input: {
      operatorId: string;
      leadId: string;
      itemId: string;
      phoneViewer?: LeadPhoneViewer;
    },
  ) {
    const card = await this.upsell.remove(
      String(input?.operatorId),
      String(input?.leadId),
      String(input?.itemId),
    );
    return this.phones.withPhone(card, input?.phoneViewer);
  }

  @MessagePattern({ cmd: LEAD_UPSELL_RPC.DECLINE })
  decline(@Payload() input: { operatorId: string; leadId: string }) {
    return this.upsell.decline(
      String(input?.operatorId),
      String(input?.leadId),
    );
  }
}
