import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  FRAUD_SETTINGS_RPC,
  FraudSettingCancelInput,
  FraudSettingSetInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { FraudSettingsService } from './fraud-settings.service';

/** BE-65 (TZ 7-bo‘lim, ADM-4): firibgarlik qoidalari sozlamalari — gateway `admin/settings/fraud`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class FraudSettingsController {
  constructor(private readonly settings: FraudSettingsService) {}

  @MessagePattern({ cmd: FRAUD_SETTINGS_RPC.LIST })
  list() {
    return this.settings.list();
  }

  @MessagePattern({ cmd: FRAUD_SETTINGS_RPC.SET })
  set(@Payload() data: FraudSettingSetInput) {
    return this.settings.set(data);
  }

  @MessagePattern({ cmd: FRAUD_SETTINGS_RPC.CANCEL })
  cancel(@Payload() data: FraudSettingCancelInput) {
    return this.settings.cancel(data);
  }
}
