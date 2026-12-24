import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { createHash, randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  assertBackInStockEnabled,
  BACK_IN_STOCK_CONFIRMED_EVENT,
  BACK_IN_STOCK_OTP_PURPOSE,
  BACK_IN_STOCK_OTP_SEND_LIMITS,
  BackInStockCodeDto,
  BackInStockConfirmedEvent,
  BackInStockSubscribeDto,
  BackInStockSubscribedDto,
  BusinessException,
  emitWithin,
  ErrorCode,
  OTP_TTL_SECONDS,
  OtpSendResultDto,
  publishOutboxEventSoon,
  recordOutboxEvent,
  RmqClient,
} from '@app/common';
import { OtpGuardService } from '../affiliate-auth/otp-guard.service';
import {
  isAllowedOperatorPhone,
  PHONE_OPERATOR_INVALID_MESSAGE,
} from '../affiliate-auth/phone-operator';
import {
  IDENTITY_OUTBOX,
  recordVerificationCode,
  sendVerificationCodeNow,
} from '../verification-code-outbox';
import { assertOtpSendAllowed } from './otp-send-limit';

/**
 * BE-136: «Qaytganda xabar bering» obunasida telefonni tasdiqlash. Obuna faqat to‘g‘ri kod bilan: hodisa kodni
 * ishlatish bilan bitta tranzaksiyada outboxga yoziladi (kod ishlatilib, obuna yo‘qolib qolmaydi) va
 * notification-service uni saqlaydi.
 *
 * Bu servis raqamning obunasi bor-yo‘qligini bilmaydi: har raqamga javob bir xil.
 */
@Injectable()
export class BackInStockOtpService {
  constructor(
    private readonly otp: OtpGuardService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
  ) {}

  async sendCode(dto: BackInStockCodeDto): Promise<OtpSendResultDto> {
    assertBackInStockEnabled(this.config);
    const phone = String(dto?.phone ?? '');
    if (!isAllowedOperatorPhone(phone, this.config))
      throw new BusinessException(
        PHONE_OPERATOR_INVALID_MESSAGE,
        ErrorCode.PHONE_OPERATOR_INVALID,
        HttpStatus.BAD_REQUEST,
      );
    const purpose = BACK_IN_STOCK_OTP_PURPOSE;
    const outboxId = await this.dataSource.transaction(async (m) => {
      const { code, expiresAt } = await this.otp.issueWithExpiry(
        m,
        phone,
        purpose,
      );
      await assertOtpSendAllowed(
        m,
        phone,
        purpose,
        BACK_IN_STOCK_OTP_SEND_LIMITS,
      );
      return recordVerificationCode(m, this.otp, {
        phone,
        code,
        purpose,
        expiresAt,
      });
    });
    await this.otp.cleanup(this.dataSource);
    await sendVerificationCodeNow(
      this.dataSource,
      this.otp,
      this.notifications,
      outboxId,
    );
    return { expiresIn: OTP_TTL_SECONDS, delivery: 'SENT' };
  }

  async confirm(
    dto: BackInStockSubscribeDto,
  ): Promise<BackInStockSubscribedDto> {
    assertBackInStockEnabled(this.config);
    const phone = String(dto?.phone ?? '');
    const productId = String(dto?.productId ?? '');
    // Raqam va mahsulotdan kalit bilan: qayta obunada o‘sha token — boshqa qurilmadagi ham ishlayveradi. `hash` —
    // server siri bilan HMAC, `back-in-stock:` boshlanmasi uni 6 raqamli kod xeshidan ajratadi.
    const unsubscribeToken = this.otp.hash(
      `back-in-stock:${phone}:${productId}`,
    );
    const event: BackInStockConfirmedEvent = {
      eventId: randomUUID(),
      productId,
      phone,
      tokenHash: createHash('sha256').update(unsubscribeToken).digest('hex'),
    };
    // xato hisobi va blok commit bo‘ladi, xato javobi — undan keyin
    const { result, outboxId } = await this.dataSource.transaction(
      async (m) => {
        const checked = await this.otp.check(
          m,
          phone,
          BACK_IN_STOCK_OTP_PURPOSE,
          String(dto?.code ?? ''),
        );
        if (checked.kind !== 'ok') return { result: checked, outboxId: null };
        const { id } = await recordOutboxEvent(m, IDENTITY_OUTBOX, {
          aggregateType: 'back_in_stock',
          aggregateId: event.eventId,
          eventType: BACK_IN_STOCK_CONFIRMED_EVENT,
          payload: event,
        });
        return { result: checked, outboxId: id };
      },
    );
    this.otp.throwUnlessOk(result);
    // darhol; navbat javob bermasa — qator PENDING da, relay yuboradi
    await publishOutboxEventSoon(
      this.dataSource,
      IDENTITY_OUTBOX,
      outboxId!,
      (e) => emitWithin(this.notifications, e.eventType, e.payload),
    );
    return { subscribed: true, unsubscribeToken };
  }
}
