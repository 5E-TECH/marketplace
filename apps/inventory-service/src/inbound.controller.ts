import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  INBOUND_DISPUTE_RPC,
  INBOUND_RPC,
  INVENTORY_VARIANT_CELLS,
  LOT_RETURN_REQUEST_RPC,
  RpcHttpExceptionFilter,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_RETURNS_RPC,
  WHOLESALER_STOCK_RPC,
  WholesalerMovementsInput,
} from '@app/common';
import { InboundDisputeService } from './inbound-dispute.service';
import { InboundService } from './inbound.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { ReturnInspectionService } from './return-inspection.service';
import { WholesalerStockService } from './wholesaler-stock.service';

/** BE-17: ombor qabuli, partiyalar va qaytganlarni saralash (gateway `admin/inventory/*`, `warehouse/returns`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class InboundController {
  constructor(
    private readonly inbound: InboundService,
    private readonly returns: ReturnInspectionService,
    private readonly wholesalerStock: WholesalerStockService,
    private readonly lotReturns: LotReturnRequestService,
    private readonly disputes: InboundDisputeService,
  ) {}

  /** BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz — fayllar saqlanishidan oldingi tekshiruv (yozuvsiz). */
  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.CHECK })
  disputeCheck(@Payload() data: Parameters<InboundDisputeService['check']>[0]) {
    return this.disputes.check(data);
  }

  /** BE-25 13-tur (FE-23 §6.5): e’tiroz va optovik fayllari (postavka qulfi ostida, outbox bilan). */
  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.CREATE })
  disputeCreate(
    @Payload() data: Parameters<InboundDisputeService['create']>[0],
  ) {
    return this.disputes.create(data);
  }

  /** BE-25 13-tur (FE-23 §6.5): javob fayllari saqlanishidan oldingi tekshiruv (yozuvsiz). */
  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.ANSWER_CHECK })
  disputeAnswerCheck(
    @Payload() data: Parameters<InboundDisputeService['answerCheck']>[0],
  ) {
    return this.disputes.answerCheck(data);
  }

  /** BE-25 13-tur (FE-23 §6.5): javob — ADMIN, SUPERADMIN; bitta va yakuniy. */
  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.ANSWER })
  disputeAnswer(
    @Payload() data: Parameters<InboundDisputeService['answer']>[0],
  ) {
    return this.disputes.answer(data);
  }

  /** BE-25 13-tur (FE-23 §6.5): admin ro‘yxati — ochiqlari tepada. */
  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.LIST })
  disputeList(@Payload() data: Parameters<InboundDisputeService['list']>[0]) {
    return this.disputes.list(data ?? {});
  }

  /** BE-25 13-tur (FE-23 §6.5): e’tiroz fayli (imzolangan havola uchun). */
  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.FILE_GET })
  disputeFile(@Payload() data: Parameters<InboundDisputeService['file']>[0]) {
    return this.disputes.file(data);
  }

  /** BE-30 (OPT-3): optovik paneli — ombor raqamlari. */
  @MessagePattern({ cmd: WHOLESALER_CABINET_RPC.STOCK_SUMMARY })
  wholesalerSummary(
    @Payload()
    data: Parameters<WholesalerStockService['summary']>[0],
  ) {
    return this.wholesalerStock.summary(data);
  }

  /** BE-25 (FE-23 §8): optovik partiyalari — qabul qilingan postavka qatorlari. */
  @MessagePattern({ cmd: WHOLESALER_STOCK_RPC.LOTS })
  wholesalerLots(
    @Payload() data: Parameters<WholesalerStockService['lots']>[0],
  ) {
    return this.wholesalerStock.lots(data);
  }

  /** BE-25 (FE-23 §9): bandni ushlab turgan buyurtmalar — mahsulot bo‘yicha. */
  @MessagePattern({ cmd: WHOLESALER_STOCK_RPC.RESERVED_ORDERS })
  wholesalerReservedOrders(
    @Payload() data: Parameters<WholesalerStockService['reservedOrders']>[0],
  ) {
    return this.wholesalerStock.reservedOrders(data);
  }

  /** BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi (qoldiq o‘zgarmaydi; ishlov — OMB-6, M2). */
  @MessagePattern({ cmd: LOT_RETURN_REQUEST_RPC.CREATE })
  lotReturnRequest(
    @Payload() data: Parameters<LotReturnRequestService['create']>[0],
  ) {
    return this.lotReturns.create(data);
  }

  /** BE-25 (FE-23 §9): admin — qaytarib olish so‘rovlari ro‘yxati. */
  @MessagePattern({ cmd: LOT_RETURN_REQUEST_RPC.LIST })
  lotReturnRequests(
    @Payload() data: Parameters<LotReturnRequestService['list']>[0],
  ) {
    return this.lotReturns.list(data ?? {});
  }

  /** BE-25 (FE-23 §9): harakatlar jurnali — davr, HQ qoldig‘i, qabuldagi brak bilan. */
  @MessagePattern({ cmd: WHOLESALER_STOCK_RPC.MOVEMENTS })
  wholesalerMovements(@Payload() data: WholesalerMovementsInput) {
    return this.wholesalerStock.movements(data);
  }

  /** BE-25 (FE-23 §7): mahsulot kartasi «Qaytganlar» — saralanib omborga qaytgani va brak (panel hisobi). */
  @MessagePattern({ cmd: WHOLESALER_RETURNS_RPC.INSPECTIONS })
  wholesalerProductReturns(
    @Payload() data: Parameters<WholesalerStockService['productReturns']>[0],
  ) {
    return this.wholesalerStock.productReturns(data);
  }

  @MessagePattern({ cmd: INBOUND_RPC.DECLARE })
  declare(
    @Payload()
    data: Parameters<InboundService['declare']>[0],
  ) {
    return this.inbound.declare(data);
  }

  @MessagePattern({ cmd: INBOUND_RPC.LIST })
  list(
    @Payload()
    data: Parameters<InboundService['list']>[0],
  ) {
    return this.inbound.list(data ?? {});
  }

  @MessagePattern({ cmd: INBOUND_RPC.GET })
  get(@Payload() data: Parameters<InboundService['get']>[0]) {
    return this.inbound.get(data);
  }

  @MessagePattern({ cmd: INBOUND_RPC.IN_TRANSIT })
  inTransit(@Payload() data: Parameters<InboundService['inTransit']>[0]) {
    return this.inbound.inTransit(data);
  }

  /** BE-25 (FE-23 §6.3): optovik jo‘natilmagan arizani tahrirlaydi. */
  @MessagePattern({ cmd: INBOUND_RPC.UPDATE })
  update(@Payload() data: Parameters<InboundService['update']>[0]) {
    return this.inbound.update(data);
  }

  /** BE-25 (FE-23 §6.2): optovik qabulgacha bekor qiladi. */
  @MessagePattern({ cmd: INBOUND_RPC.CANCEL })
  cancel(@Payload() data: Parameters<InboundService['cancel']>[0]) {
    return this.inbound.cancel(data);
  }

  @MessagePattern({ cmd: INBOUND_RPC.RECEIVE })
  receive(
    @Payload()
    data: Parameters<InboundService['receive']>[0],
  ) {
    return this.inbound.receive(data);
  }

  @MessagePattern({ cmd: INBOUND_RPC.ACT_PDF })
  actPdf(@Payload() data: Parameters<InboundService['actPdf']>[0]) {
    return this.inbound.actPdf(data);
  }

  @MessagePattern({ cmd: INBOUND_RPC.LOTS })
  lots(@Payload() data: { state?: 'BLOCKED' | 'SELLABLE' | 'ALL' }) {
    return this.inbound.lots(data ?? {});
  }

  /** BE-25 (FE-17): yig‘ish ro‘yxati uchun yacheykalar (OMB-2). */
  @MessagePattern({ cmd: INVENTORY_VARIANT_CELLS })
  cells(@Payload() data: { variantIds?: string[] }) {
    return this.inbound.variantCells(data?.variantIds ?? []);
  }

  @MessagePattern({ cmd: INBOUND_RPC.RETURN_GRADE })
  grade(@Payload() data: Parameters<ReturnInspectionService['grade']>[0]) {
    return this.returns.grade(data);
  }

  @MessagePattern({ cmd: INBOUND_RPC.RETURN_GET })
  inspection(@Payload() data: { orderRef: string }) {
    return this.returns.get(data);
  }

  /** BE-25 (FE-23 §9): `variantIds` berilsa — optovik kabineti, faqat uning qatorlari (BA- raqami bilan). */
  @MessagePattern({ cmd: INBOUND_RPC.DEFECT_ACT_PDF })
  defectAct(
    @Payload() data: Parameters<ReturnInspectionService['defectActPdf']>[0],
  ) {
    return this.returns.defectActPdf(data);
  }
}
