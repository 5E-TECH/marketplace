import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  AffiliateApiKeyCreatedDto,
  AffiliateApiKeyDto,
  AffiliateCapiDeliveriesPageDto,
  AffiliateCapiDeliveriesQueryDto,
  AffiliateDeliveryDetailDto,
  AffiliateDeliveryJournalQueryDto,
  AffiliatePostbackDto,
  AffiliatePostbackTestDto,
  AffiliateLeadsPageDto,
  AffiliateLeadsQueryDto,
  AffiliateOffersPageDto,
  AffiliateOffersQueryDto,
  AffiliatePageQueryDto,
  AffiliatePostbacksPageDto,
  AffiliatePostbacksQueryDto,
  AffiliateStatsDto,
  AffiliateStatsQueryDto,
  AffiliateStreamDto,
  AffiliateStreamsPageDto,
  AffiliateTiktokDeliveriesPageDto,
  CreateAffiliateApiKeyDto,
  CreateAffiliateStreamDto,
  CurrentUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdateAffiliateStreamDto,
  AffiliateOfferDetailDto,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';

/**
 * «Sinov postback» RPC kutishi (FE-28 §1): lead-service da treker 10 s gacha kutiladi, ustiga baza va RMQ — umumiy
 * 10 s (`RPC_TIMEOUT_MS`) yetmaydi.
 */
export const POSTBACK_TEST_RPC_TIMEOUT_MS = 15_000;

/** Jurnal filtrlari RPC ga faqat ma’lum maydonlar bilan (FE-28 §5). */
const journalQuery = (
  query: AffiliateDeliveryJournalQueryDto & { event?: string },
) => ({
  page: query.page,
  limit: query.limit,
  streamId: query.streamId,
  event: query.event,
  status: query.status,
  from: query.from,
  to: query.to,
  leadId: query.leadId,
});

/**
 * Sotuvchi (AFFILIATE) kabineti API si (BE-25 shartnomasi).
 * Real kod: BE-11 (offer va sahifa), BE-28 (statistika va lidlar ro‘yxati).
 * Faqat sotuvchi (BE-05). Shaxsiy kabinet: superadmin ham bu yerda emas — u sotuvchi ma’lumotini admin yo‘llarida
 * ko‘radi (sotuvchi ID si tokendan, `sub`).
 */
@ApiTags('affiliate')
@Roles(Role.AFFILIATE)
@ApiBearerAuth()
@Controller('affiliate')
export class AffiliateStreamsController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get('offers')
  @ApiOperation({
    summary: 'Offerlar: mahsulot, narx, haq, EPC, tasdiq va sotilish foizi',
  })
  @ApiOkResponse({ type: AffiliateOffersPageDto })
  listOffers(
    @Query() query: AffiliateOffersQueryDto,
  ): Promise<AffiliateOffersPageDto> {
    return sendRpc(this.lead, { cmd: 'lead.offer.list' }, { query });
  }

  /** BE-08 (QA TC5): offer kartasi — kreativlar ochiq havola bilan (sotuvchi videoni ko‘radi). */
  @Get('offers/:productId')
  @ApiOperation({
    summary: 'Offer kartasi: tafsilot va kreativlar',
    description:
      'Ro‘yxat maydonlari va tafsilot (kategoriya, tavsif, og‘irlik, yetkazish, BAD, holat, kreativlar). Katalogda hali bo‘lmagan qismlar (yetkazish rejimi, narx taqsimoti, hamma sotuvchilar natijasi) — null. Yopiq offer — 404.',
  })
  @ApiOkResponse({ type: AffiliateOfferDetailDto })
  @ApiNotFoundResponse({ description: 'Offer topilmadi yoki yopiq' })
  getOffer(
    @Param('productId', ParseLeadIdPipe) productId: string,
  ): Promise<AffiliateOfferDetailDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.offer.get-affiliate' },
      { productId },
    );
  }

  @Post('streams')
  @ApiOperation({
    summary: 'Sotuvchi sahifasini yaratish (bitta tugma)',
    description:
      'Faqat offer ID: standart shablon, tasdiqlangan narx va unikal kod bilan tayyor havola. Qoldiq 0 bo‘lsa rad (BE-11).',
  })
  @ApiCreatedResponse({ type: AffiliateStreamDto })
  @ApiNotFoundResponse({ description: 'Offer topilmadi' })
  @ApiConflictResponse({ description: 'Qoldiq yo‘q yoki offer yopiq' })
  createStream(
    @CurrentUser('sub') affiliateId: string,
    @Body() dto: CreateAffiliateStreamDto,
  ): Promise<AffiliateStreamDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.stream.create' },
      { affiliateId, productId: dto.productId },
    );
  }

  @Get('streams')
  @ApiOperation({ summary: '«Mening sahifalarim»' })
  @ApiOkResponse({ type: AffiliateStreamsPageDto })
  listStreams(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: AffiliatePageQueryDto,
  ): Promise<AffiliateStreamsPageDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.stream.list' },
      { affiliateId, page: query.page, limit: query.limit },
    );
  }

  @Patch('streams/:id')
  @ApiOperation({
    summary: 'Sotuvchi sahifasi sozlamalari',
    description:
      'Shablon, narx (tasdiqlangan narxdan +10% gacha), sub1–sub5, piksellar. Sir va token faqat yoziladi.',
  })
  @ApiOkResponse({ type: AffiliateStreamDto })
  @ApiBadRequestResponse({ description: 'Narx chegaradan tashqarida' })
  @ApiConflictResponse({ description: 'Offer narxi tasdiqlanmagan' })
  @ApiNotFoundResponse({ description: 'Sahifa bu sotuvchiniki emas' })
  updateStream(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
    @Body() patch: UpdateAffiliateStreamDto,
  ): Promise<AffiliateStreamDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.stream.update' },
      { affiliateId, streamId, patch },
    );
  }

  @Get('stats')
  @ApiOperation({
    summary: 'Sotuvchi statistikasi: kun, sahifa yoki sub bo‘yicha',
    description:
      'Kliklar, lidlar, yaroqli, tasdiq, yetkazildi, rad, daromad. Variant, manzil va telefon yo‘q (BE-28).',
  })
  @ApiOkResponse({ type: AffiliateStatsDto })
  stats(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: AffiliateStatsQueryDto,
  ): Promise<AffiliateStatsDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.stats.affiliate' },
      { affiliateId, query },
    );
  }

  @Get('leads')
  @ApiOperation({
    summary: 'Sotuvchining lidlari: CSV manbasi',
    description:
      'Har lid: keldi, sahifa, sub, raqam ****4567, lid va buyurtma holati, haq. ' +
      'Ism, manzil, to‘liq raqam va variant yo‘q. CSV ni frontend umumiy yuklab olish bilan yig‘adi (BE-28 TC2, FE-06 TC2).',
  })
  @ApiOkResponse({ type: AffiliateLeadsPageDto })
  listLeads(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: AffiliateLeadsQueryDto,
  ): Promise<AffiliateLeadsPageDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.stats.affiliate-leads' },
      { affiliateId, query },
    );
  }

  @Get('capi-deliveries')
  @ApiOperation({
    summary:
      'Meta CAPI yuborish jurnali: Lead va Purchase, holat va xato sababi (BE-31)',
    description:
      'FE-28 §5: `event`, `status` (SKIPPED — urinishsiz FAILED), `from`/`to` (Toshkent kuni), `leadId` filtrlari; ' +
      '`summary` — holatlar sanog‘i `status` filtrisiz.',
  })
  @ApiOkResponse({ type: AffiliateCapiDeliveriesPageDto })
  capiDeliveries(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: AffiliateCapiDeliveriesQueryDto,
  ): Promise<AffiliateCapiDeliveriesPageDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.capi.journal' },
      { affiliateId, query: journalQuery(query) },
    );
  }

  @Get('capi-deliveries/:id')
  @ApiOperation({
    summary: 'Meta CAPI qatori tafsiloti (FE-28 §2)',
    description:
      'Urinishlar (vaqt, javob kodi, xato), yuborilgan so‘rov (token yo‘q, telefon faqat xeshlangan, mijoz IP si ' +
      'yashirilgan) va Meta javobi (1 KB gacha). Faqat o‘z sahifasining qatori.',
  })
  @ApiOkResponse({ type: AffiliateDeliveryDetailDto })
  @ApiNotFoundResponse({ description: 'Yozuv yo‘q yoki boshqa sotuvchiniki' })
  capiDelivery(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<AffiliateDeliveryDetailDto> {
    return sendRpc(this.lead, { cmd: 'lead.capi.detail' }, { affiliateId, id });
  }

  @Get('tiktok-deliveries')
  @ApiOperation({
    summary:
      'TikTok Events API yuborish jurnali: Lead va Purchase, holat va xato sababi (BE-111)',
    description:
      'Filtrlar va `summary` — `GET /affiliate/capi-deliveries` niki bilan bir xil.',
  })
  @ApiOkResponse({ type: AffiliateTiktokDeliveriesPageDto })
  tiktokDeliveries(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: AffiliateCapiDeliveriesQueryDto,
  ): Promise<AffiliateTiktokDeliveriesPageDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.tiktok.journal' },
      { affiliateId, query: journalQuery(query) },
    );
  }

  @Get('tiktok-deliveries/:id')
  @ApiOperation({
    summary: 'TikTok Events API qatori tafsiloti (BE-111)',
    description:
      'Urinishlar (vaqt, javob kodi, xato), yuborilgan so‘rov (token yo‘q, mijoz IP si va telefon xeshi yashirilgan) va ' +
      'TikTok javobi (1 KB gacha). Faqat o‘z sahifasining qatori.',
  })
  @ApiOkResponse({ type: AffiliateDeliveryDetailDto })
  @ApiNotFoundResponse({ description: 'Yozuv yo‘q yoki boshqa sotuvchiniki' })
  tiktokDelivery(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<AffiliateDeliveryDetailDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.tiktok.detail' },
      { affiliateId, id },
    );
  }

  @Get('postbacks')
  @ApiOperation({
    summary:
      'Yuborilganlar jurnali: postback hodisalari va javob kodlari (BE-14)',
    description:
      'FE-28 §4–§5: qatorda `lastError`; `event` (sinov — `test`), `status` (SKIPPED — urinishsiz FAILED), ' +
      '`from`/`to` (Toshkent kuni), `leadId` filtrlari; `summary` — holatlar sanog‘i `status` filtrisiz.',
  })
  @ApiOkResponse({ type: AffiliatePostbacksPageDto })
  postbacks(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: AffiliatePostbacksQueryDto,
  ): Promise<AffiliatePostbacksPageDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.postback.journal' },
      { affiliateId, query: journalQuery(query) },
    );
  }

  @Get('postbacks/:id')
  @ApiOperation({
    summary: 'Postback qatori tafsiloti (FE-28 §2)',
    description:
      'Urinishlar (vaqt, javob kodi, xato), so‘rov (makrolar almashgan manzil, User-Agent, X-Elchi-Timestamp, ' +
      'X-Elchi-Signature — imzo, sir emas) va treker javobi (1 KB gacha). So‘rov yuborilmagan qatorda `request` bo‘sh. ' +
      'Faqat o‘z sahifasining qatori.',
  })
  @ApiOkResponse({ type: AffiliateDeliveryDetailDto })
  @ApiNotFoundResponse({ description: 'Yozuv yo‘q yoki boshqa sotuvchiniki' })
  postback(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<AffiliateDeliveryDetailDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.postback.detail' },
      { affiliateId, id },
    );
  }

  @Post('postbacks/:id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Qayta yuborish» (FE-28 §3)',
    description:
      'Faqat 5 urinishdan keyin «Xato» bo‘lgan postback: yangi 5 urinish, birinchisi keyingi navbat aylanishida ' +
      '(30 soniyagacha), imzo yangi vaqt bilan. Javob — PENDING, attempts 0.',
  })
  @ApiOkResponse({ type: AffiliatePostbackDto })
  @ApiNotFoundResponse({ description: 'Yozuv yo‘q yoki boshqa sotuvchiniki' })
  @ApiConflictResponse({
    description:
      'Qator «Xato» emas (SENT, PENDING), «O‘tkazib yuborildi», «Sinov» yoki postback manzili o‘chirilgan',
  })
  retryPostback(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<AffiliatePostbackDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.postback.retry' },
      { affiliateId, id },
    );
  }

  @Post('streams/:id/postback-test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Sinov postback» (FE-28 §1)',
    description:
      'Lidsiz «test» hodisasi: `{status}` = test, `{lead_id}` va `{click_id}` bo‘sh, sub — sahifa sozlamasidan. ' +
      'Birinchi urinish shu so‘rov ichida (10 soniya), o‘tmasa — odatdagi navbat (1, 2, 4, 8 daqiqa). Jurnalga yoziladi. ' +
      'Ichki manzilga so‘rov yuborilmaydi (SSRF, BE-14). Sahifaga daqiqasiga 5, soatiga 30 ta [taklif].',
  })
  @ApiOkResponse({ type: AffiliatePostbackTestDto })
  @ApiNotFoundResponse({ description: 'Sahifa bu sotuvchiniki emas' })
  @ApiConflictResponse({ description: 'Postback manzili saqlanmagan' })
  @ApiTooManyRequestsResponse({ description: 'Sinov juda tez-tez' })
  testPostback(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) streamId: string,
  ): Promise<AffiliatePostbackTestDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.postback.test' },
      { affiliateId, streamId },
      POSTBACK_TEST_RPC_TIMEOUT_MS,
    );
  }

  @Get('api-keys')
  @ApiOperation({ summary: 'Lid API kalitlarim (BE-43, SOT-6)' })
  @ApiOkResponse({ type: [AffiliateApiKeyDto] })
  listApiKeys(
    @CurrentUser('sub') affiliateId: string,
  ): Promise<AffiliateApiKeyDto[]> {
    return sendRpc(this.lead, { cmd: 'lead.api-key.list' }, { affiliateId });
  }

  @Post('api-keys')
  @ApiOperation({
    summary: 'Yangi lid API kaliti',
    description:
      'To‘liq kalit faqat shu javobda ko‘rsatiladi; bazada faqat xeshi va oxirgi 4 belgisi saqlanadi. ' +
      'FE-28 §6: ixtiyoriy `name` (1–60 belgi); tanasiz so‘rov — nomsiz kalit.',
  })
  @ApiCreatedResponse({ type: AffiliateApiKeyCreatedDto })
  createApiKey(
    @CurrentUser('sub') affiliateId: string,
    @Body() dto: CreateAffiliateApiKeyDto = {},
  ): Promise<AffiliateApiKeyCreatedDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.api-key.create' },
      { affiliateId, name: dto?.name || null },
    );
  }

  @Delete('api-keys/:id')
  @ApiOperation({ summary: 'Kalitni bekor qilish — darhol ishlamaydi' })
  @ApiOkResponse({ type: AffiliateApiKeyDto })
  @ApiNotFoundResponse({ description: 'Kalit topilmadi' })
  revokeApiKey(
    @CurrentUser('sub') affiliateId: string,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<AffiliateApiKeyDto> {
    return sendRpc(
      this.lead,
      { cmd: 'lead.api-key.revoke' },
      { affiliateId, id },
    );
  }
}
