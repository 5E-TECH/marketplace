import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  BannedItemsQueryDto,
  CreateBannedItemDto,
  CreateModerationCheckItemDto,
  MODERATION_RULES_RPC,
  RpcHttpExceptionFilter,
  UpdateBannedItemDto,
  UpdateModerationCheckItemDto,
} from '@app/common';
import { ModerationRulesService } from './moderation-rules.service';

/** BE-64: taqiqlangan ro‘yxat, tekshiruv bandlari (admin) va sotuvchi qoidalari (faqat o‘qish). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ModerationRulesController {
  constructor(private readonly rules: ModerationRulesService) {}

  @MessagePattern({ cmd: MODERATION_RULES_RPC.BANNED_LIST })
  listBanned(@Payload() data: { query?: BannedItemsQueryDto }) {
    return this.rules.listBanned(data?.query ?? {});
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.BANNED_CREATE })
  createBanned(
    @Payload() data: { dto: CreateBannedItemDto; actorId?: string | null },
  ) {
    return this.rules.createBanned(data?.dto, data?.actorId);
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.BANNED_UPDATE })
  updateBanned(
    @Payload()
    data: {
      id: string;
      dto: UpdateBannedItemDto;
      actorId?: string | null;
    },
  ) {
    return this.rules.updateBanned(data?.id, data?.dto ?? {}, data?.actorId);
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.BANNED_DELETE })
  deleteBanned(@Payload() data: { id: string; actorId?: string | null }) {
    return this.rules.deleteBanned(data?.id, data?.actorId);
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.CHECKLIST_LIST })
  listChecklist() {
    return this.rules.listChecklist();
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.CHECKLIST_CREATE })
  createCheck(
    @Payload()
    data: {
      dto: CreateModerationCheckItemDto;
      actorId?: string | null;
    },
  ) {
    return this.rules.createCheck(data?.dto, data?.actorId);
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.CHECKLIST_UPDATE })
  updateCheck(
    @Payload()
    data: {
      id: string;
      dto: UpdateModerationCheckItemDto;
      actorId?: string | null;
    },
  ) {
    return this.rules.updateCheck(data?.id, data?.dto ?? {}, data?.actorId);
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.CHECKLIST_DELETE })
  deleteCheck(@Payload() data: { id: string; actorId?: string | null }) {
    return this.rules.deleteCheck(data?.id, data?.actorId);
  }

  @MessagePattern({ cmd: MODERATION_RULES_RPC.AD_RULES })
  adRules() {
    return this.rules.adRules();
  }
}
