import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AFFILIATE_MEASURES_RPC,
  AffiliateQualityDto,
  AuthErrorResponseDto,
  CurrentUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

/**
 * BE-65 [taklif] (TZ 7-bo‘lim, SOT-8 bilan bog‘liq): sotuvchi o‘z sifat ko‘rsatkichini va unga qo‘llangan choralarni
 * ko‘radi. Faqat sotuvchi; ID faqat tokendan (`sub`) — boshqa sotuvchi ma’lumoti ko‘rinmaydi (TC4). Mijoz raqami,
 * ismi, manzili, dalil va admin ID si yo‘q. Sahifalar bo‘yicha tafsilot — `GET /affiliate/measures/overview` (BE-66),
 * to‘liq tarix — `GET /affiliate/measures`.
 */
@ApiTags('affiliate')
@Roles(Role.AFFILIATE)
@ApiBearerAuth()
@Controller('affiliate/quality')
export class AffiliateQualityController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get()
  @ApiOperation({
    summary:
      'Sifatim: yaroqli %, tasdiq %, ogohlantirishlar va oxirgi choralar',
    description:
      'Hamma sahifalar birga, firibgarlik qoidasi davri va ta’rifi bilan (amaldagi sozlama: `rules`). ' +
      '`quality`: NOT_RATED — lid chegaradan kam, LOW — yaroqli yoki tasdiq chegaradan past, OK. Ogohlantirishlar ' +
      'soni, joriy jazo, ushlangan haq (soni va summasi) va oxirgi 10 chora (sabab va sahifa kodi bilan). ' +
      'BE-83 (SOT-8): `rating` — oxirgi kunlik reyting (yaroqli %, tasdiq %, sotilish %, lid soni; har kuni ' +
      'yangilanadi, NOT_RATED — «hisoblanmagan»), `ratingHistory` — oxirgi 30 kun. Faqat o‘z ma’lumoti (ID tokendan).',
  })
  @ApiOkResponse({ type: AffiliateQualityDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  quality(
    @CurrentUser('sub') affiliateId: string,
  ): Promise<AffiliateQualityDto> {
    return sendRpc(
      this.lead,
      { cmd: AFFILIATE_MEASURES_RPC.QUALITY },
      { affiliateId },
    );
  }
}
