import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, SELLER_RATINGS_RPC } from '@app/common';
import { SellerRatingsService } from './seller-ratings.service';

/** BE-143 (FE-58): admin sotuvchilar reytingi — kun qatorlari (gateway `GET /admin/seller-ratings`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class SellerRatingsController {
  constructor(private readonly ratings: SellerRatingsService) {}

  @MessagePattern({ cmd: SELLER_RATINGS_RPC.DAY })
  day(@Payload() input: { day?: string }) {
    return this.ratings.day(input ?? {});
  }
}
