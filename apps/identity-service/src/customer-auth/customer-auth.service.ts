import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ClientProxy } from '@nestjs/microservices';
import { DataSource, EntityManager } from 'typeorm';
import {
  BusinessException,
  CUSTOMER_OTP_PURPOSE,
  CUSTOMER_OTP_SEND_LIMITS,
  CUSTOMER_TOKEN_TTL_SECONDS,
  CustomerOtpSendDto,
  CustomerOtpVerifyDto,
  CustomerSessionDto,
  ErrorCode,
  OTP_TTL_SECONDS,
  OtpSendResultDto,
  RmqClient,
  signCustomerToken,
} from '@app/common';
import { OtpGuardService } from '../affiliate-auth/otp-guard.service';
import {
  isAllowedOperatorPhone,
  PHONE_OPERATOR_INVALID_MESSAGE,
} from '../affiliate-auth/phone-operator';
import {
  recordVerificationCode,
  sendVerificationCodeNow,
} from '../verification-code-outbox';

/**
 * BE-107 (TZ 6.11 SAYT-3): mijoz kabinetiga kirish. Mijoz `identity.users` da yo‘q va yaratilmaydi (T01:140) — sessiya
 * SMS kod bilan tasdiqlangan telefonning qisqa muddatli tokeni. Kod qoidasi — `OtpGuardService` (SOT-1: 5 daqiqa, 3 xato
 * → 15 daqiqa blok), maqsadi alohida.
 *
 * Raqam bo‘yicha enumeratsiya yo‘q: bu servis raqamning buyurtmasi bor-yo‘qligini bilmaydi va tekshirmaydi — har raqamga
 * kod ham, javob ham bir xil; buyurtmasi yo‘q raqam bo‘sh ro‘yxat ko‘radi.
 */
@Injectable()
export class CustomerAuthService {
  constructor(
    private readonly otp: OtpGuardService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
  ) {}

  async sendOtp(dto: CustomerOtpSendDto): Promise<OtpSendResultDto> {
    const phone = String(dto?.phone ?? '');
    if (!isAllowedOperatorPhone(phone, this.config))
      throw new BusinessException(
        PHONE_OPERATOR_INVALID_MESSAGE,
        ErrorCode.PHONE_OPERATOR_INVALID,
        HttpStatus.BAD_REQUEST,
      );
    const purpose = CUSTOMER_OTP_PURPOSE;
    const outboxId = await this.dataSource.transaction(async (m) => {
      const { code, expiresAt } = await this.otp.issueWithExpiry(
        m,
        phone,
        purpose,
      );
      await this.assertSendAllowed(m, phone);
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

  async verifyOtp(dto: CustomerOtpVerifyDto): Promise<CustomerSessionDto> {
    const phone = String(dto?.phone ?? '');
    // xato hisobi va blok commit bo‘ladi, xato javobi — undan keyin
    const result = await this.dataSource.transaction((m) =>
      this.otp.check(m, phone, CUSTOMER_OTP_PURPOSE, String(dto?.code ?? '')),
    );
    this.otp.throwUnlessOk(result);
    return {
      accessToken: signCustomerToken(this.jwt, this.config, phone),
      expiresIn: CUSTOMER_TOKEN_TTL_SECONDS,
    };
  }

  /**
   * Raqam bo‘yicha SMS chegarasi. Yangi kod yozilgandan keyin, `issueWithExpiry` olgan qulf ostida sanaladi — parallel
   * so‘rovlar chegaradan o‘tib ketmaydi; oshsa tranzaksiya qaytariladi va avvalgi kod o‘z kuchida qoladi.
   */
  private async assertSendAllowed(
    m: EntityManager,
    phone: string,
  ): Promise<void> {
    const longest = Math.max(
      ...CUSTOMER_OTP_SEND_LIMITS.map((limit) => limit.windowSeconds),
    );
    const most = Math.max(
      ...CUSTOMER_OTP_SEND_LIMITS.map((limit) => limit.max),
    );
    const rows = (await m.query(
      `SELECT EXTRACT(EPOCH FROM now() - created_at)::float8 AS age
         FROM identity.verification_code
        WHERE phone = $1 AND purpose = $2 AND created_at > now() - make_interval(secs => $3)
        ORDER BY created_at DESC LIMIT $4`,
      [phone, CUSTOMER_OTP_PURPOSE, longest, most + 1],
    )) as Array<{ age: number }>;
    const waits = CUSTOMER_OTP_SEND_LIMITS.map(({ windowSeconds, max }) => {
      // yangi kod bilan birga `max` dan oshgan birinchi qator; u oynadan chiqquncha kutiladi
      const over = rows[max];
      return over ? windowSeconds - Number(over.age) : 0;
    });
    const wait = Math.ceil(Math.max(...waits));
    if (wait > 0)
      throw new BusinessException(
        'Bu raqamga kod yaqinda yuborilgan — birozdan keyin qayta so‘rang',
        ErrorCode.RATE_LIMITED,
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfterSeconds: wait },
      );
  }
}
