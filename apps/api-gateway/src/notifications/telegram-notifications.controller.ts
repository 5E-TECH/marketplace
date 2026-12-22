import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  JwtUser,
  RmqClient,
  Roles,
  sendRpc,
  TELEGRAM_BOT_ROLES,
  TELEGRAM_BOT_RPC,
  TelegramConnectionDto,
  TelegramLinkDto,
  TelegramTopic,
  UpdateTelegramTopicDto,
} from '@app/common';

const IMPERSONATION =
  'Impersonation rejimida Telegram ulanmaydi, uzilmaydi va sozlanmaydi';

/**
 * BE-84 (SOT-10, TZ 6.12): sotuvchi va optovik kabinetidan Telegram botni ulash, uzish va xabar turlarini tanlash.
 * Foydalanuvchi ID si faqat tokendan. Superadmin «nomidan kirish» rejimida faqat ko‘radi — aks holda foydalanuvchi
 * xabarlari uning Telegramiga ketardi.
 */
@ApiTags('notifications')
@Roles(...TELEGRAM_BOT_ROLES)
@ApiBearerAuth()
@Controller('notifications/telegram')
export class TelegramNotificationsController {
  constructor(
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Telegram ulanishi va xabar turlari',
    description:
      '`available: false` — bot serverda hali yoqilmagan, «Telegramni ulash» ko‘rsatilmaydi. `DISCONNECTED` + `BLOCKED` — foydalanuvchi botni bloklagan, qayta ulash kerak.',
  })
  @ApiOkResponse({ type: TelegramConnectionDto })
  status(@CurrentUser() user: JwtUser): Promise<TelegramConnectionDto> {
    return sendRpc(
      this.notifications,
      { cmd: TELEGRAM_BOT_RPC.STATUS },
      { userId: user.sub, role: user.role },
    );
  }

  @Post('link')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Telegramni ulash: bir martalik havola',
    description:
      'Foydalanuvchi havolani ochib botda «Start» ni bosadi; keyin `GET /notifications/telegram` da `ACTIVE`. Havola 10 daqiqa va bir marta ishlaydi, yangi havola eskisini bekor qiladi. Boshqa Telegram ulansa, avvalgisining o‘rnini oladi.',
  })
  @ApiOkResponse({ type: TelegramLinkDto })
  @ApiForbiddenResponse({ description: 'Rol mos emas yoki impersonation' })
  @ApiServiceUnavailableResponse({
    description:
      '`TELEGRAM_NOT_CONFIGURED` — bot yoqilmagan; `TELEGRAM_UNAVAILABLE` — Telegram javob bermadi, keyinroq urinib ko‘ring',
  })
  link(@CurrentUser() user: JwtUser): Promise<TelegramLinkDto> {
    ownOnly(user);
    return sendRpc(
      this.notifications,
      { cmd: TELEGRAM_BOT_RPC.LINK },
      { userId: user.sub },
      // ichida Telegram so‘rovi bor (10 s gacha)
      15_000,
    );
  }

  @Delete()
  @ApiOperation({
    summary: 'Telegramni uzish',
    description:
      'Navbatdagi xabarlar ham yuborilmaydi; ishlatilmagan havola bekor bo‘ladi. Xabar turlari sozlamasi saqlanadi.',
  })
  @ApiOkResponse({ type: TelegramConnectionDto })
  @ApiForbiddenResponse({ description: 'Rol mos emas yoki impersonation' })
  unlink(@CurrentUser() user: JwtUser): Promise<TelegramConnectionDto> {
    ownOnly(user);
    return sendRpc(
      this.notifications,
      { cmd: TELEGRAM_BOT_RPC.UNLINK },
      { userId: user.sub, role: user.role },
    );
  }

  @Patch('topics/:topic')
  @ApiOperation({
    summary: 'Xabar turini yoqish yoki o‘chirish',
    description:
      'Faqat Telegramga ta’sir qiladi — kabinet xabari va SMS o‘zgarmaydi.',
  })
  @ApiParam({ name: 'topic', enum: TelegramTopic })
  @ApiOkResponse({ type: TelegramConnectionDto })
  @ApiForbiddenResponse({ description: 'Rol mos emas yoki impersonation' })
  @ApiNotFoundResponse({
    description: 'Bunday tur yo‘q yoki shu rolga tegishli emas',
  })
  setTopic(
    @CurrentUser() user: JwtUser,
    @Param('topic') topic: string,
    @Body() dto: UpdateTelegramTopicDto,
  ): Promise<TelegramConnectionDto> {
    ownOnly(user);
    return sendRpc(
      this.notifications,
      { cmd: TELEGRAM_BOT_RPC.SET_TOPIC },
      { userId: user.sub, role: user.role, topic, enabled: dto.enabled },
    );
  }
}

function ownOnly(user: JwtUser): void {
  if (user.impersonatedBy) throw new ForbiddenException(IMPERSONATION);
}
