import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  AddPhoneNumberDto,
  CallReportQueryDto,
  PHONE_NUMBER_RPC,
  RpcHttpExceptionFilter,
  UpdatePhoneNumberDto,
  UpdatePhoneNumberSettingDto,
} from '@app/common';
import { CallReportService } from './call-report.service';
import { PhoneNumberService } from './phone-number.service';

/** BE-93 (TEL-15) RPC lari: raqamlar to‘plami, tekshiruv sozlamasi, telefoniya hisoboti. Rol — gateway da. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class PhoneNumberController {
  constructor(
    private readonly numbers: PhoneNumberService,
    private readonly reports: CallReportService,
  ) {}

  @MessagePattern({ cmd: PHONE_NUMBER_RPC.LIST })
  list(@Payload() input: { replaced?: boolean }) {
    return this.numbers.list(input?.replaced === true);
  }

  @MessagePattern({ cmd: PHONE_NUMBER_RPC.ADD })
  add(@Payload() input: { dto: AddPhoneNumberDto; actorId: string }) {
    return this.numbers.add(input?.dto, input?.actorId);
  }

  @MessagePattern({ cmd: PHONE_NUMBER_RPC.UPDATE })
  update(@Payload() input: { id: string; dto: UpdatePhoneNumberDto }) {
    return this.numbers.update(input?.id, input?.dto);
  }

  @MessagePattern({ cmd: PHONE_NUMBER_RPC.DELETE })
  remove(@Payload() input: { id: string }) {
    return this.numbers.remove(input?.id);
  }

  @MessagePattern({ cmd: PHONE_NUMBER_RPC.SETTING_GET })
  setting() {
    return this.numbers.setting();
  }

  @MessagePattern({ cmd: PHONE_NUMBER_RPC.SETTING_SET })
  setSetting(
    @Payload() input: { dto: UpdatePhoneNumberSettingDto; actorId: string },
  ) {
    return this.numbers.setSetting(input?.dto, input?.actorId);
  }

  @MessagePattern({ cmd: PHONE_NUMBER_RPC.REPORT })
  report(@Payload() input: { query?: CallReportQueryDto }) {
    return this.reports.report(input?.query ?? {});
  }
}
