import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  PII_RETENTION_RPC,
  PiiRetentionSetInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { PiiRetentionSettingService } from './pii-retention-setting.service';

/** BE-127: saqlash muddati sozlamasi — gateway `admin/settings/pii-retention` va checkout jarayoni uchun. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class PiiRetentionController {
  constructor(private readonly settings: PiiRetentionSettingService) {}

  @MessagePattern({ cmd: PII_RETENTION_RPC.GET })
  get() {
    return this.settings.state();
  }

  @MessagePattern({ cmd: PII_RETENTION_RPC.SET })
  set(@Payload() data: PiiRetentionSetInput) {
    return this.settings.set(data);
  }
}
