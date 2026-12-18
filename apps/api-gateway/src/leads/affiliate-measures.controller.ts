import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AFFILIATE_MEASURES_RPC,
  AffiliateMeasuresOverviewDto,
  AffiliateMeasuresPageDto,
  AffiliateMeasuresQueryDto,
  CurrentUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

/**
 * BE-66 [taklif]: sotuvchi kabinetida o‘z choralari — tarix, ushlangan haq va sahifalar sifati. Faqat sotuvchi;
 * sotuvchi ID si faqat tokendan (`sub`) — so‘rovda boshqa sotuvchi ID sini berib bo‘lmaydi (TC8). Chora xabari
 * (`fraud.measure.applied`) kabinetning umumiy xabarlarida (`GET /notifications`).
 */
@ApiTags('affiliate')
@Roles(Role.AFFILIATE)
@ApiBearerAuth()
@Controller('affiliate/measures')
export class AffiliateMeasuresController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get()
  @ApiOperation({
    summary: 'Choralarim: tarix (yangisi oldin)',
    description:
      'Ogohlantirish, sahifa to‘xtatildi yoki qayta ochildi, haq ushlandi yoki qo‘yib yuborildi, hisob bloklandi — sabab va sahifa kodi bilan. Dalil, admin va hodisa ID si yo‘q. Faqat o‘z choralari.',
  })
  @ApiOkResponse({ type: AffiliateMeasuresPageDto })
  history(
    @CurrentUser('sub') affiliateId: string,
    @Query() query: AffiliateMeasuresQueryDto,
  ): Promise<AffiliateMeasuresPageDto> {
    return sendRpc(
      this.lead,
      { cmd: AFFILIATE_MEASURES_RPC.HISTORY },
      { affiliateId, query: { page: query.page, limit: query.limit } },
    );
  }

  @Get('overview')
  @ApiOperation({
    summary: 'Choralarim: joriy jazo, ushlangan haq va sahifalar sifati',
    description:
      'Joriy jazo (admin «Sotuvchilar» ro‘yxatidagi bilan bir xil), haqi ushlangan lidlar (kutilgan haq summasi bilan) va har sahifa sifati — firibgarlik qoidasi bilan bir xil ta’rif va davr (7 kun, ≥50 lid, yaroqli ≥60%, tasdiq ≥25%).',
  })
  @ApiOkResponse({ type: AffiliateMeasuresOverviewDto })
  overview(
    @CurrentUser('sub') affiliateId: string,
  ): Promise<AffiliateMeasuresOverviewDto> {
    return sendRpc(
      this.lead,
      { cmd: AFFILIATE_MEASURES_RPC.OVERVIEW },
      { affiliateId },
    );
  }
}
