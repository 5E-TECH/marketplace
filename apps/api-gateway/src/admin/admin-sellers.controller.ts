import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AdminSellerCardDto,
  AdminSellerPeriodQueryDto,
  AdminSellersPageDto,
  AdminSellersQueryDto,
  AuthErrorResponseDto,
  RmqClient,
  Role,
  Roles,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { AdminSellerCardService } from './admin-seller-card.service';
import { AdminSellersService } from './admin-sellers.service';

/**
 * BE-55 (FE-35): admin «Sotuvchilar» bo‘limi — ro‘yxat va karta. Faqat ADMIN va SUPERADMIN (TC4). Ma’lumot uch
 * servisdan gatewayda yig‘iladi (ADR 0001); telefon faqat niqoblangan (`****2233`).
 */
@ApiTags('admin-sellers')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/sellers')
export class AdminSellersController {
  private readonly sellers: AdminSellersService;
  private readonly cards: AdminSellerCardService;

  constructor(
    @Inject(RmqClient.IDENTITY) identity: ClientProxy,
    @Inject(RmqClient.LEAD) lead: ClientProxy,
    @Inject(RmqClient.FINANCE) finance: ClientProxy,
  ) {
    this.sellers = new AdminSellersService(identity, lead, finance);
    this.cards = new AdminSellerCardService(identity, lead, finance);
  }

  @Get()
  @ApiOperation({
    summary:
      'Sotuvchilar: holat, oferta, JShShIR, sahifalar, davr ko‘rsatkichlari va balans',
    description:
      'Qidiruv — ism, telefon raqamlari (kamida 4 ta), ID (U-123 yoki 123) yoki 6 belgili sahifa kodi. Holat ustunligi: BLOCKED > HOLD > WARNING > ACTIVE. Davr — Toshkent kunlari (sukut: bugun va oldingi 29 kun, ko‘pi bilan 92 kun); ko‘rsatkichlar BE-46 AFFILIATE qatori bilan bir xil. Moliya javob bermasa balans va JShShIR null, `unavailable: ["finance"]`.',
  })
  @ApiOkResponse({ type: AdminSellersPageDto })
  @ApiBadRequestResponse({
    description:
      'Filtr noto‘g‘ri: from va to faqat birga, davr 92 kundan oshmasin (`details` da maydon)',
  })
  @ApiServiceUnavailableResponse({
    description: 'Lid servisi javob bermadi — filtr qo‘llanmadi',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(@Query() query: AdminSellersQueryDto): Promise<AdminSellersPageDto> {
    return this.sellers.list(query);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Sotuvchi kartasi: sahifalar, ko‘rsatkichlar, balans, pul yechish, choralar va blok tarixi',
    description:
      'Davr ro‘yxatdagi kabi. Balans — sotuvchi kabinetidagi bilan bir xil (`finance.withdrawal.balance`). Javob bermagan manba bloki null, nomi `unavailable` da (balance, streams, withdrawals, measures, blocks, selfEmployed).',
  })
  @ApiOkResponse({ type: AdminSellerCardDto })
  @ApiNotFoundResponse({ description: 'Sotuvchi topilmadi' })
  @ApiBadRequestResponse({ description: 'id yoki davr noto‘g‘ri' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  card(
    @Param('id', ParseLeadIdPipe) id: string,
    @Query() query: AdminSellerPeriodQueryDto,
  ): Promise<AdminSellerCardDto> {
    return this.cards.card(id, query);
  }
}
