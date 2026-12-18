import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  LEAD_RULE_SETTINGS_RPC,
  LeadRuleSettingCancelInput,
  LeadRuleSettingSetInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { LeadRuleSettingsService } from './lead-rule-settings.service';

/** BE-48 (ADM-2): lid qoidalari va qo‘ng‘iroq vaqti sozlamalari — gateway `admin/settings/leads`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class LeadRuleSettingsController {
  constructor(private readonly settings: LeadRuleSettingsService) {}

  @MessagePattern({ cmd: LEAD_RULE_SETTINGS_RPC.LIST })
  list() {
    return this.settings.list();
  }

  @MessagePattern({ cmd: LEAD_RULE_SETTINGS_RPC.SET })
  set(@Payload() data: LeadRuleSettingSetInput) {
    return this.settings.set(data);
  }

  @MessagePattern({ cmd: LEAD_RULE_SETTINGS_RPC.CANCEL })
  cancel(@Payload() data: LeadRuleSettingCancelInput) {
    return this.settings.cancel(data);
  }
}
