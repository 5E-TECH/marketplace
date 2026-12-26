import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  OPERATOR_FEE_RPC,
  RpcHttpExceptionFilter,
  type OperatorEmploymentQuery,
} from '@app/common';
import { OperatorPayeeService } from './operator-payee.service';

/** BE-81: operator ish turi (finance, lead) va pul oluvchi ma’lumoti (gateway). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OperatorPayeeController {
  constructor(private readonly payees: OperatorPayeeService) {}

  @MessagePattern({ cmd: OPERATOR_FEE_RPC.EMPLOYMENT_AT })
  employmentAt(@Payload() data: { items: OperatorEmploymentQuery[] }) {
    return this.payees.employmentAt(data?.items);
  }

  @MessagePattern({ cmd: OPERATOR_FEE_RPC.PAYEE })
  payee(@Payload() data: { operatorId: string }) {
    return this.payees.payee(data?.operatorId);
  }
}
