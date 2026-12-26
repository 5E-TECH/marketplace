import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  ACCOUNT_OTP_PURPOSE,
  bankChangeOtpPurpose,
  ACCOUNT_PHONE_CHANGED_EVENT,
  AccountOtpIssueInput,
  AccountOtpIssueResult,
  AccountOtpVerifyInput,
  AccountOtpVerifyResult,
  AccountPhoneChangedEvent,
  BANK_CHANGE_AFTER_PHONE_COOLDOWN_HOURS,
  BusinessException,
  emitWithin,
  ErrorCode,
  isLeadBigintId,
  OTP_TTL_SECONDS,
  PHONE_CHANGE_HOURLY_CAP,
  PHONE_CHANGE_MESSAGES,
  PhoneChangeConfirmInput,
  PhoneChangeConfirmResult,
  phoneChangeOtpPurpose,
  PhoneChangeRequestInput,
  publishOutboxEventSoon,
  recordOutboxEvent,
  returningRows,
  RmqClient,
  Role,
  WHOLESALER_CHANGE_MESSAGES,
  WholesalerChangeChallengeDto,
} from '@app/common';
import { OtpCheck, OtpGuardService } from '../affiliate-auth/otp-guard.service';
import {
  IDENTITY_OUTBOX,
  recordVerificationCode,
  sendVerificationCodeNow,
} from '../verification-code-outbox';
import {
  isAllowedOperatorPhone,
  LOGIN_PHONE_PATTERN,
  PHONE_OPERATOR_INVALID_MESSAGE,
} from '../affiliate-auth/phone-operator';
import { assertSmsLoginEnabled } from '../password-login/sms-login';

/** BE-140: SMS o‘chiq — kelmaydigan kod kutilmasin; bank hisobini admin optovik kartasida o‘zgartiradi. */
export const BANK_CODE_SMS_OFF_MESSAGE =
  'SMS kod vaqtincha o‘chiq — bank hisobini administrator o‘zgartiradi, unga murojaat qiling';
export const PHONE_CODE_SMS_OFF_MESSAGE =
  'SMS kod vaqtincha o‘chiq — kirish raqami hozircha almashtirilmaydi, administratorga murojaat qiling';

/** Darhol yuborish: navbat javob bermasa tasdiq shuncha kutadi, keyin hodisa outboxda qoladi (relay yuboradi). */
const EMIT_TIMEOUT_MS = 3_000;
const USERS_PHONE_UNIQUE = 'uq_identity_users_phone';

export const ACCOUNT_INACTIVE_MESSAGE = 'Hisob faol emas';
export const PHONE_CHANGE_WHOLESALER_ONLY_MESSAGE =
  'Kirish raqami bu yo‘l bilan faqat optovik hisobida almashtiriladi';
export const ACCOUNT_OTP_WHOLESALER_ONLY_MESSAGE =
  'Bank hisobi kodi faqat optovik hisobiga yuboriladi';
export const ACCOUNT_OTP_PURPOSE_MESSAGE = 'purpose — faqat BANK_CHANGE';

/** `phone_change_request.status`. */
export enum PhoneChangeStatus {
  AWAITING_CODE = 'AWAITING_CODE',
  CONFIRMED = 'CONFIRMED',
  CANCELLED = 'CANCELLED',
}

const phoneError = (
  message: string,
  errorCode: ErrorCode = ErrorCode.VALIDATION_ERROR,
) =>
  new BadRequestException({
    message,
    errorCode,
    details: [{ field: 'phone', error: message }],
  });
const phoneTaken = () =>
  new BusinessException(
    PHONE_CHANGE_MESSAGES.TAKEN,
    ErrorCode.PHONE_ALREADY_REGISTERED,
    HttpStatus.CONFLICT,
  );
const notFound = () =>
  new NotFoundException(WHOLESALER_CHANGE_MESSAGES.NOT_FOUND);
const codeExpired = () =>
  new BusinessException(
    WHOLESALER_CHANGE_MESSAGES.CODE_EXPIRED,
    ErrorCode.OTP_EXPIRED,
    HttpStatus.GONE,
  );
const alreadyConfirmed = () =>
  new BusinessException(
    PHONE_CHANGE_MESSAGES.CONFIRMED,
    ErrorCode.CHANGE_REQUEST_CLOSED,
    HttpStatus.CONFLICT,
  );

interface LockedUser {
  id: string;
  phone: string;
  role: Role;
  isActive: boolean;
  isBlocked: boolean;
}

type ConfirmOutcome =
  | { kind: 'code'; check: OtpCheck }
  | { kind: 'changed'; result: PhoneChangeConfirmResult; outboxId: string };

/**
 * BE-25 13-tur (FE-23 §10): optovik kirish raqamini almashtiradi. Kod YANGI raqamga (bitta qadam — frontendda bitta
 * kod oynasi) [taklif, 99-savol: eski raqamga ikkinchi kod keyin, jadvalda `old_code_verified_at`]; tasdiqda
 * `users.phone` almashadi, `auth_version` +1 (hamma access token darhol o‘ladi) va hamma refresh sessiyalar yopiladi.
 *
 * Kod foydalanuvchiga bog‘langan: bazada maqsad `PC:<userId>` (`phoneChangeOtpPurpose`) — ikki foydalanuvchi bir xil
 * yangi raqamni so‘rasa, biri ikkinchisining kodini bekor qilmaydi, xato urinishlari bloklamaydi va kodi boshqasining
 * so‘roviga o‘tmaydi. SMS hodisasida maqsad `PHONE_CHANGE` (matn uchun).
 *
 * Qulf tartibi har doim: foydalanuvchi qatori → so‘rov qatori → yangi raqam (advisory, ro‘yxat bilan bir xil kalit) —
 * so‘rov va tasdiq bir-birini deadlock qilmaydi; ro‘yxat/kabinet ochish bilan bir raqamni bir vaqtda egallab bo‘lmaydi.
 *
 * Bank hisobi kodi (`BANK_CHANGE`) ham shu yerda: kirish raqamiga, bazada `BC:<userId>` maqsadi bilan — foydalanuvchiga
 * bog‘langan (so‘rov holatini catalog yuritadi); kirish raqami 72 soat ichida almashtirilgan bo‘lsa — berilmaydi va
 * tekshirilmaydi.
 */
@Injectable()
export class AccountChangeService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly otp: OtpGuardService,
    private readonly config: ConfigService,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
  ) {}

  // ------------------------------------------------------------------ bank hisobi kodi

  /**
   * Bank hisobini o‘zgartirish kodi — optovikning o‘z kirish raqamiga (gateway avval catalog da kod kutayotgan so‘rov
   * yaratadi va bu yerda xato bo‘lsa uni bekor qiladi). Faqat faol optovik; maqsad faqat `BANK_CHANGE` — ichki RPC
   * orqali kirish yoki ro‘yxat kodini chiqarib bo‘lmaydi. Kod kirish raqami va `BC:<userId>` bo‘yicha (BE-06 qoidasi:
   * 5 daqiqa, eski kod bekor, 3 xato — 15 daqiqa blok, blokda 423 va hech narsa yozilmaydi). Raqam boshqa hisobga
   * o‘tsa, oldingi egasining kodi yangi egasining so‘rovini tasdiqlamaydi.
   *
   * [taklif] Kirish raqami oxirgi 72 soatda almashtirilgan — 409 `RECENT_PHONE_CHANGE`: o‘g‘irlangan sessiya raqamni
   * o‘ziga olib, darhol to‘lovni o‘z hisobiga burib ololmaydi. Foydalanuvchi qatori qulflanadi — raqam almashtirish
   * tasdig‘i bilan ketma-ket: kod eski raqamga ketgan bo‘lsa, tekshiruv yangi raqam bilan bo‘ladi (410).
   */
  async issueAccountOtp(
    input: AccountOtpIssueInput,
  ): Promise<AccountOtpIssueResult> {
    const purpose = accountOtpPurposeOf(input?.purpose);
    const userId = userIdOf(input?.userId);
    assertSmsLoginEnabled(this.config, BANK_CODE_SMS_OFF_MESSAGE);
    const issued = await this.dataSource.transaction(async (m) => {
      const user = await this.lockBankOtpUser(m, userId);
      await this.assertNoRecentPhoneChange(m, userId);
      const { code, expiresAt } = await this.otp.issueWithExpiry(
        m,
        user.phone,
        bankChangeOtpPurpose(userId),
      );
      // BE-68: SMS hodisasi kod bilan bitta tranzaksiyada outboxga — matn `BANK_CHANGE` bo‘yicha
      const outboxId = await recordVerificationCode(m, this.otp, {
        phone: user.phone,
        code,
        purpose,
        expiresAt,
      });
      return { phone: user.phone, expiresAt, outboxId };
    });
    await this.otp.cleanup(this.dataSource);
    // BE-06 kabi: kod bazaga yozilgach SMS (notification-service) — commitdan keyin darhol
    await sendVerificationCodeNow(
      this.dataSource,
      this.otp,
      this.notifications,
      issued.outboxId,
    );
    return {
      sentTo: issued.phone,
      expiresAt: issued.expiresAt.toISOString(),
    };
  }

  /**
   * Bank kodi tekshiruvi (hozirgi kirish raqami bilan). To‘g‘ri — kod ishlatiladi; noto‘g‘ri — 400 `OTP_INVALID`
   * (`attemptsLeft`, xato hisobi saqlanadi), 3-xato — 423; muddati o‘tgan, ishlatilgan yoki so‘ralmagan — 410.
   */
  async verifyAccountOtp(
    input: AccountOtpVerifyInput,
  ): Promise<AccountOtpVerifyResult> {
    accountOtpPurposeOf(input?.purpose);
    const userId = userIdOf(input?.userId);
    const code = typeof input?.code === 'string' ? input.code : '';
    // xato hisobi va blok tranzaksiya bilan yoziladi, xato — commitdan keyin
    const check = await this.dataSource.transaction(async (m) => {
      const user = await this.lockBankOtpUser(m, userId);
      // kod berilgandan keyin raqam almashgan bo‘lsa ham — 72 soat (kod sarflanmaydi, xato hisobi o‘zgarmaydi)
      await this.assertNoRecentPhoneChange(m, userId);
      return this.otp.check(m, user.phone, bankChangeOtpPurpose(userId), code);
    });
    this.otp.throwUnlessOk(check);
    return { ok: true };
  }

  // ------------------------------------------------------------------ kirish raqami

  /**
   * 1-qadam: yangi raqamga kod. Tekshiruv tartibi: format → operator → hozirgi raqam → boshqa hisobniki (o‘chirilgan
   * ham — `uq_identity_users_phone`) → soatlik chegara. Kutayotgan eski so‘rov bekor qilinadi (frontend «Qayta
   * yuborish» va «Orqaga» qayta so‘raydi), uning kodi ham. Blokdagi raqam (3 xato) — 423, hech narsa yozilmaydi.
   */
  async requestPhoneChange(
    input: PhoneChangeRequestInput,
  ): Promise<WholesalerChangeChallengeDto> {
    const userId = userIdOf(input?.userId);
    assertSmsLoginEnabled(this.config, PHONE_CODE_SMS_OFF_MESSAGE);
    const phone = typeof input?.phone === 'string' ? input.phone.trim() : '';
    if (!LOGIN_PHONE_PATTERN.test(phone))
      throw phoneError(PHONE_CHANGE_MESSAGES.FORMAT);
    if (!isAllowedOperatorPhone(phone, this.config))
      throw phoneError(
        PHONE_OPERATOR_INVALID_MESSAGE,
        ErrorCode.PHONE_OPERATOR_INVALID,
      );
    const purpose = phoneChangeOtpPurpose(userId);
    const issued = await this.dataSource.transaction(async (m) => {
      const user = await this.lockWholesaler(m, userId);
      if (user.phone === phone) throw phoneError(PHONE_CHANGE_MESSAGES.SAME);
      const [taken] = (await m.query(
        `SELECT 1 FROM identity.users WHERE phone = $1 LIMIT 1`,
        [phone],
      )) as unknown[];
      if (taken) throw phoneTaken();
      const [recent] = (await m.query(
        `SELECT count(*)::int AS count FROM identity.phone_change_request
          WHERE user_id = $1 AND created_at > now() - interval '1 hour'`,
        [userId],
      )) as Array<{ count: number }>;
      if (Number(recent?.count ?? 0) >= PHONE_CHANGE_HOURLY_CAP)
        throw new BusinessException(
          WHOLESALER_CHANGE_MESSAGES.RATE_LIMITED,
          ErrorCode.RATE_LIMITED,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      const superseded = returningRows<{ newPhone: string }>(
        await m.query(
          `UPDATE identity.phone_change_request
              SET status = $2, cancelled_at = now(), updated_at = now()
            WHERE user_id = $1 AND status = $3
            RETURNING new_phone AS "newPhone"`,
          [
            userId,
            PhoneChangeStatus.CANCELLED,
            PhoneChangeStatus.AWAITING_CODE,
          ],
        ),
      );
      // boshqa raqamga so‘ralgan eski kod ham ishlamasin (shu raqamnikini `issue` o‘zi bekor qiladi)
      for (const row of superseded)
        if (row.newPhone !== phone)
          await this.otp.revoke(m, row.newPhone, purpose);
      const { code, expiresAt } = await this.otp.issueWithExpiry(
        m,
        phone,
        purpose,
      );
      // `now()` — tranzaksiya vaqti: muddat kodnikiga aynan teng
      const [request] = (await m.query(
        `INSERT INTO identity.phone_change_request (user_id, new_phone, status, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(secs => $4))
         RETURNING id::text AS id`,
        [userId, phone, PhoneChangeStatus.AWAITING_CODE, OTP_TTL_SECONDS],
      )) as Array<{ id: string }>;
      // BE-68: SMS hodisasi (YANGI raqamga) kod bilan bitta tranzaksiyada outboxga; maqsad — SMS matni uchun
      const outboxId = await recordVerificationCode(m, this.otp, {
        phone,
        code,
        purpose: ACCOUNT_OTP_PURPOSE.PHONE_CHANGE,
        expiresAt,
      });
      return { requestId: request.id, expiresAt, outboxId };
    });
    await this.otp.cleanup(this.dataSource);
    await sendVerificationCodeNow(
      this.dataSource,
      this.otp,
      this.notifications,
      issued.outboxId,
    );
    return {
      requestId: issued.requestId,
      sentTo: phone,
      expiresAt: issued.expiresAt.toISOString(),
    };
  }

  /**
   * 2-qadam: kod to‘g‘ri — raqam almashadi. Javoblar: boshqaning yoki noma’lum so‘rov — 404; tasdiqlangan — 409;
   * almashtirilgan yoki muddati o‘tgan — 410; raqam shu orada band bo‘lgan — 409 (kod ishlatilmaydi); kod noto‘g‘ri —
   * 400 `attemptsLeft` (xato hisobi saqlanadi), 3-xato — 423. Muvaffaqiyatdan keyin bu foydalanuvchining har qanday
   * so‘rovi (shu tasdiqning takrori ham) gatewayda 401 oladi — token o‘lgan; frontend baribir `/login` ga o‘tadi.
   */
  async confirmPhoneChange(
    input: PhoneChangeConfirmInput,
  ): Promise<PhoneChangeConfirmResult> {
    const userId = userIdOf(input?.userId);
    const requestId =
      typeof input?.requestId === 'string' ? input.requestId : '';
    if (!isLeadBigintId(requestId)) throw notFound();
    const code = typeof input?.code === 'string' ? input.code : '';
    const purpose = phoneChangeOtpPurpose(userId);
    let outcome: ConfirmOutcome;
    try {
      outcome = await this.dataSource.transaction(async (m) => {
        const user = await this.lockWholesaler(m, userId);
        const [request] = (await m.query(
          `SELECT id::text AS id, new_phone AS "newPhone", status, expires_at <= now() AS expired
             FROM identity.phone_change_request
            WHERE id = $1 AND user_id = $2
            FOR UPDATE`,
          [requestId, userId],
        )) as Array<{
          id: string;
          newPhone: string;
          status: PhoneChangeStatus;
          expired: boolean;
        }>;
        if (!request) throw notFound();
        if (request.status === PhoneChangeStatus.CONFIRMED)
          throw alreadyConfirmed();
        if (request.status === PhoneChangeStatus.CANCELLED || request.expired)
          throw codeExpired();
        // raqam hozirgisiga teng bo‘lib qolgan (boshqa yo‘l bilan almashgan) — almashtiradigan narsa yo‘q
        if (user.phone === request.newPhone) throw alreadyConfirmed();
        // ro‘yxat va optovik kabineti bilan bir xil kalit: shu raqamga bir vaqtda ikki hisob bo‘lmaydi
        await m.query(
          `SELECT pg_advisory_xact_lock(hashtext('identity.register:' || $1))`,
          [request.newPhone],
        );
        const [taken] = (await m.query(
          `SELECT 1 FROM identity.users WHERE phone = $1 AND id <> $2 LIMIT 1`,
          [request.newPhone, userId],
        )) as unknown[];
        // kod tekshirilmaydi (ishlatilmaydi, xato hisobi o‘zgarmaydi)
        if (taken) throw phoneTaken();
        const check = await this.otp.check(m, request.newPhone, purpose, code);
        // xato hisobi va blok tranzaksiya bilan yoziladi, xato — commitdan keyin
        if (check.kind !== 'ok') return { kind: 'code', check };
        await m.query(
          `UPDATE identity.users
              SET phone = $2, phone_verified_at = now(), auth_version = auth_version + 1, updated_at = now()
            WHERE id = $1`,
          [userId, request.newPhone],
        );
        const [confirmed] = returningRows<{ confirmedAt: Date }>(
          await m.query(
            `UPDATE identity.phone_change_request
                SET status = $2, old_phone = $3, confirmed_at = now(), updated_at = now()
              WHERE id = $1
              RETURNING confirmed_at AS "confirmedAt"`,
            [request.id, PhoneChangeStatus.CONFIRMED, user.phone],
          ),
        );
        // eski raqamga olingan, ishlatilmagan bank kodi — bekor (tekshiruv baribir yangi raqam bilan)
        await this.otp.revoke(m, user.phone, bankChangeOtpPurpose(userId));
        // hamma qurilmadagi refresh sessiyalar (shu qurilma ham) — `auth.logout` bilan bir xil
        await m.query(
          `UPDATE identity.auth_session SET revoked_at = now()
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId],
        );
        // BE-68: eski raqamga ogohlantirish — raqam almashishi bilan bitta tranzaksiyada outboxga
        const { id: outboxId } = await recordOutboxEvent(m, IDENTITY_OUTBOX, {
          aggregateType: 'phone_change_request',
          aggregateId: request.id,
          eventType: ACCOUNT_PHONE_CHANGED_EVENT,
          payload: {
            eventId: `phone-change:${request.id}`,
            requestId: request.id,
            userId,
            oldPhone: user.phone,
            newPhoneTail: request.newPhone.slice(-2),
            changedAt: new Date(confirmed.confirmedAt).toISOString(),
          } satisfies AccountPhoneChangedEvent,
        });
        return {
          kind: 'changed',
          result: { phone: request.newPhone, previousPhone: user.phone },
          outboxId,
        };
      });
    } catch (error) {
      // advisory qulfsiz yozuvchi bilan poyga (masalan eski parolli yo‘l) — 500 emas
      const driver = (error as QueryFailedError).driverError as
        { code?: string; constraint?: string } | undefined;
      if (
        error instanceof QueryFailedError &&
        driver?.code === '23505' &&
        driver.constraint === USERS_PHONE_UNIQUE
      )
        throw phoneTaken();
      throw error;
    }
    if (outcome.kind === 'code') {
      this.otp.throwUnlessOk(outcome.check);
      // `ok` bu yerga kelmaydi; tur uchun
      throw codeExpired();
    }
    // commitdan keyin darhol; navbat javob bermasa — log, relay keyin yuboradi (raqam baribir almashgan)
    await publishOutboxEventSoon(
      this.dataSource,
      IDENTITY_OUTBOX,
      outcome.outboxId,
      (e) =>
        emitWithin(this.notifications, e.eventType, e.payload, EMIT_TIMEOUT_MS),
    );
    return outcome.result;
  }

  // ------------------------------------------------------------------ yordamchilar

  /** Faol optovik foydalanuvchisi, qator qulfi bilan (so‘rov, tasdiq va bank kodi ketma-ket). */
  private async lockWholesaler(
    m: EntityManager,
    userId: string,
    notWholesalerMessage: string = PHONE_CHANGE_WHOLESALER_ONLY_MESSAGE,
  ): Promise<LockedUser> {
    const [user] = (await m.query(
      `SELECT id::text AS id, phone, role, is_active AS "isActive", is_blocked AS "isBlocked"
         FROM identity.users
        WHERE id = $1 AND is_deleted = FALSE
        FOR UPDATE`,
      [userId],
    )) as LockedUser[];
    if (!user || user.isBlocked || !user.isActive)
      throw new ForbiddenException(ACCOUNT_INACTIVE_MESSAGE);
    if (user.role !== Role.WHOLESALER)
      throw new ForbiddenException(notWholesalerMessage);
    return user;
  }

  /**
   * [taklif] Kirish raqami oxirgi 72 soatda almashtirilgan — 409 `RECENT_PHONE_CHANGE`. Kod berishda ham, tekshirishda
   * ham (foydalanuvchi qatori qulfi ostida): kod raqam almashishidan oldin olingan bo‘lsa ham o‘tmaydi.
   */
  private async assertNoRecentPhoneChange(
    m: EntityManager,
    userId: string,
  ): Promise<void> {
    const [recent] = (await m.query(
      `SELECT 1 FROM identity.phone_change_request
        WHERE user_id = $1 AND status = $2
          AND confirmed_at > now() - make_interval(hours => $3::int)
        LIMIT 1`,
      [
        userId,
        PhoneChangeStatus.CONFIRMED,
        BANK_CHANGE_AFTER_PHONE_COOLDOWN_HOURS,
      ],
    )) as unknown[];
    if (recent)
      throw new BusinessException(
        WHOLESALER_CHANGE_MESSAGES.RECENT_PHONE_CHANGE,
        ErrorCode.RECENT_PHONE_CHANGE,
        HttpStatus.CONFLICT,
      );
  }

  /** Bank kodi — kirish raqamiga: optovik SMS bilan kiradi, raqamsiz (yoki eski ko‘rinishdagi) hisobga kod yo‘q. */
  private async lockBankOtpUser(
    m: EntityManager,
    userId: string,
  ): Promise<LockedUser> {
    const user = await this.lockWholesaler(
      m,
      userId,
      ACCOUNT_OTP_WHOLESALER_ONLY_MESSAGE,
    );
    if (!LOGIN_PHONE_PATTERN.test(user.phone ?? ''))
      throw new ForbiddenException(ACCOUNT_INACTIVE_MESSAGE);
    return user;
  }
}

/**
 * Ichki RPC maqsadi — faqat `BANK_CHANGE` (aniq teng): boshqa qiymat bilan kirish, ro‘yxat yoki raqam almashtirish
 * kodini chiqarib yoki tekshirib bo‘lmaydi.
 */
function accountOtpPurposeOf(
  value: unknown,
): typeof ACCOUNT_OTP_PURPOSE.BANK_CHANGE {
  if (value === ACCOUNT_OTP_PURPOSE.BANK_CHANGE) return value;
  throw new BadRequestException({
    message: ACCOUNT_OTP_PURPOSE_MESSAGE,
    details: [{ field: 'purpose', error: ACCOUNT_OTP_PURPOSE_MESSAGE }],
  });
}

/** Ichki RPC: foydalanuvchi ID si gatewaydagi JWT dan; noto‘g‘ri — hisob yo‘q. */
function userIdOf(value: unknown): string {
  const id = typeof value === 'string' ? value : String(value ?? '');
  if (!isLeadBigintId(id))
    throw new ForbiddenException(ACCOUNT_INACTIVE_MESSAGE);
  return id;
}
