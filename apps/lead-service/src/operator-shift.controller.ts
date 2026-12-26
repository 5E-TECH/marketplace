import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  OPERATOR_SHIFT_RPC,
  OperatorShiftCreateRpc,
  OperatorShiftDeleteRpc,
  OperatorShiftListRpc,
  OperatorShiftUpdateRpc,
  RpcHttpExceptionFilter,
} from '@app/common';
import { OperatorShiftService, ShiftScope } from './operator-shift.service';

/** Doira: massiv bo‘lmasa — hammasi (gateway ADMIN/SUPERADMIN uchun `null` yuboradi). */
const scopeOf = (input: { scope?: unknown } | undefined): ShiftScope =>
  Array.isArray(input?.scope) ? input.scope.map(String) : null;

/** BE-88 (OPR-9): smena jadvali va ish vaqti hisoboti — gateway `supervisor/shifts`, `operator/shifts`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OperatorShiftController {
  constructor(private readonly shifts: OperatorShiftService) {}

  @MessagePattern({ cmd: OPERATOR_SHIFT_RPC.LIST })
  list(@Payload() input: OperatorShiftListRpc) {
    return this.shifts.list(input?.query, scopeOf(input));
  }

  @MessagePattern({ cmd: OPERATOR_SHIFT_RPC.CREATE })
  create(@Payload() input: OperatorShiftCreateRpc) {
    return this.shifts.create(
      String(input?.actorId ?? ''),
      input?.shift,
      scopeOf(input),
    );
  }

  @MessagePattern({ cmd: OPERATOR_SHIFT_RPC.UPDATE })
  update(@Payload() input: OperatorShiftUpdateRpc) {
    return this.shifts.update(
      String(input?.actorId ?? ''),
      String(input?.id ?? ''),
      input?.shift ?? {},
      scopeOf(input),
    );
  }

  @MessagePattern({ cmd: OPERATOR_SHIFT_RPC.DELETE })
  remove(@Payload() input: OperatorShiftDeleteRpc) {
    return this.shifts.remove(String(input?.id ?? ''), scopeOf(input));
  }

  @MessagePattern({ cmd: OPERATOR_SHIFT_RPC.REPORT })
  report(@Payload() input: OperatorShiftListRpc) {
    return this.shifts.report(input?.query, scopeOf(input));
  }

  @MessagePattern({ cmd: OPERATOR_SHIFT_RPC.REPORT_CSV })
  csv(@Payload() input: OperatorShiftListRpc) {
    return this.shifts.csv(input?.query, scopeOf(input));
  }
}
