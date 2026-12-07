import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  ACCOUNT_OTP_PURPOSE,
  ACCOUNT_PHONE_CHANGED_EVENT,
  AccountPhoneChangedEvent,
  BusinessException,
  ErrorCode,
  isLeadBigintId,
  OTP_TTL_SECONDS,
  PHONE_CHANGE_HOURLY_CAP,
  PHONE_CHANGE_MESSAGES,
  PhoneChangeConfirmInput,
  PhoneChangeConfirmResult,
  phoneChangeOtpPurpose,
  PhoneChangeRequestInput,
  returningRows,
  RmqClient,
  Role,
  WHOLESALER_CHANGE_MESSAGES,
  WholesalerChangeChallengeDto,
} from '@app/common';
import { OtpCheck, OtpGuardService } from '../affiliate-auth/otp-guard.service';
import {
  isAllowedOperatorPhone,
  LOGIN_PHONE_PATTERN,
  PHONE_OPERATOR_INVALID_MESSAGE,
} from '../affiliate-auth/phone-operator';

/** identity → notification: SMS kod (BE-06 bilan bir xil hodisa; matn `purpose` bo‘yicha). */
const VERIFICATION_CODE_EVENT = 'auth.verification-code.requested';
/** Best-effort xabar: navbat javob bermasa tasdiq shuncha kutadi, keyin ogohlantirish bilan davom etadi. */
const EMIT_TIMEOUT_MS = 3_000;
const USERS_PHONE_UNIQUE = 'uq_identity_users_phone';

export const ACCOUNT_INACTIVE_MESSAGE = 'Hisob faol emas';
export const PHONE_CHANGE_WHOLESALER_ONLY_MESSAGE =
  'Kirish raqami bu yo‘l bilan faqat optovik hisobida almashtiriladi';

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
  | { kind: 'changed'; result: PhoneChangeConfirmResult; changedAt: Date };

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
 */
@Injectable()
export class AccountChangeService {
  private readonly logger = new Logger(AccountChangeService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly otp: OtpGuardService,
    private readonly config: ConfigService,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
  ) {}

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
      return { requestId: request.id, code, expiresAt };
    });
    await this.otp.cleanup(this.dataSource);
    // BE-06 kabi: kod bazaga yozilgach SMS (notification-service); maqsad — SMS matni uchun
    this.notifications.emit(VERIFICATION_CODE_EVENT, {
      phone,
      code: issued.code,
      purpose: ACCOUNT_OTP_PURPOSE.PHONE_CHANGE,
    });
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
        // hamma qurilmadagi refresh sessiyalar (shu qurilma ham) — `auth.logout` bilan bir xil
        await m.query(
          `UPDATE identity.auth_session SET revoked_at = now()
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId],
        );
        return {
          kind: 'changed',
          result: { phone: request.newPhone, previousPhone: user.phone },
          changedAt: new Date(confirmed.confirmedAt),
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
    await this.emit(ACCOUNT_PHONE_CHANGED_EVENT, {
      requestId,
      userId,
      oldPhone: outcome.result.previousPhone,
      newPhoneTail: outcome.result.phone.slice(-2),
      changedAt: outcome.changedAt.toISOString(),
    } satisfies AccountPhoneChangedEvent);
    return outcome.result;
  }

  // ------------------------------------------------------------------ yordamchilar

  /** Faol optovik foydalanuvchisi, qator qulfi bilan (so‘rov va tasdiq ketma-ket). */
  private async lockWholesaler(
    m: EntityManager,
    userId: string,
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
      throw new ForbiddenException(PHONE_CHANGE_WHOLESALER_ONLY_MESSAGE);
    return user;
  }

  /** Best-effort: navbat javob bermasa — ogohlantirish logi, tasdiq buzilmaydi (raqam allaqachon almashgan). */
  private async emit(pattern: string, payload: unknown): Promise<void> {
    try {
      await firstValueFrom(
        this.notifications
          .emit(pattern, payload)
          .pipe(timeout(EMIT_TIMEOUT_MS)),
        { defaultValue: undefined },
      );
    } catch (error) {
      this.logger.warn(
        `${pattern} hodisasi yuborilmadi: ${(error as Error)?.message}`,
      );
    }
  }
}

/** Ichki RPC: foydalanuvchi ID si gatewaydagi JWT dan; noto‘g‘ri — hisob yo‘q. */
function userIdOf(value: unknown): string {
  const id = typeof value === 'string' ? value : String(value ?? '');
  if (!isLeadBigintId(id))
    throw new ForbiddenException(ACCOUNT_INACTIVE_MESSAGE);
  return id;
}
