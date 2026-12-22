import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  PII_RETENTION_RPC,
  PiiHeldLeadsInput,
  PiiRetentionSetInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { LeadPiiMaskService } from './lead-pii-mask.service';
import { PiiRetentionSettingService } from './pii-retention-setting.service';

/** BE-127: saqlash muddati sozlamasi — gateway `admin/settings/pii-retention` va checkout jarayoni uchun. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class PiiRetentionController {
  constructor(
    private readonly settings: PiiRetentionSettingService,
    private readonly mask: LeadPiiMaskService,
  ) {}

  @MessagePattern({ cmd: PII_RETENTION_RPC.GET })
  get() {
    return this.settings.state();
  }

  @MessagePattern({ cmd: PII_RETENTION_RPC.SET })
  set(@Payload() data: PiiRetentionSetInput) {
    return this.settings.set(data);
  }

  @MessagePattern({ cmd: PII_RETENTION_RPC.HELD_LEADS })
  heldLeads(@Payload() data: PiiHeldLeadsInput) {
    return this.mask.heldLeads(data);
  }
}
