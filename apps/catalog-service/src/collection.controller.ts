import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  COLLECTION_RPC,
  CreateCollectionDto,
  ReorderCollectionsDto,
  RpcHttpExceptionFilter,
  UpdateCollectionDto,
} from '@app/common';
import { CollectionService } from './collection.service';

/** BE-136 (SAYT-1): sayt to‘plamlari. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class CollectionController {
  constructor(private readonly collections: CollectionService) {}

  @MessagePattern({ cmd: COLLECTION_RPC.ADMIN_LIST })
  adminList() {
    return this.collections.adminList();
  }

  @MessagePattern({ cmd: COLLECTION_RPC.STOREFRONT_LIST })
  storefrontList() {
    return this.collections.storefrontList();
  }

  @MessagePattern({ cmd: COLLECTION_RPC.CREATE })
  create(@Payload() dto: CreateCollectionDto) {
    return this.collections.create(dto);
  }

  @MessagePattern({ cmd: COLLECTION_RPC.UPDATE })
  update(@Payload() data: { id: string; dto: UpdateCollectionDto }) {
    return this.collections.update(data.id, data.dto);
  }

  @MessagePattern({ cmd: COLLECTION_RPC.REORDER })
  reorder(@Payload() dto: ReorderCollectionsDto) {
    return this.collections.reorder(dto);
  }

  @MessagePattern({ cmd: COLLECTION_RPC.REMOVE })
  remove(@Payload() data: { id: string }) {
    return this.collections.remove(data.id);
  }
}
