import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  ActivityLog,
  BusinessException,
  ChangePasswordInput,
  ErrorCode,
  isLeadBigintId,
  LoginMethodsDto,
  OpenAccountInput,
  OpenAccountResult,
  PrepareWholesalerAccountInput,
  Role,
} from '@app/common';
import { AffiliateAuthService } from '../affiliate-auth/affiliate-auth.service';
import {
  isAllowedOperatorPhone,
  PHONE_OPERATOR_INVALID_MESSAGE,
} from '../affiliate-auth/phone-operator';
import { AuthResult, AuthService } from '../auth/auth.service';
import { User } from '../entities/user.entity';
import {
  AFFILIATE_DOCUMENTS,
  publishedAffiliateDocuments,
} from './account-gate';
import { neverActivated } from './never-activated';
import {
  clearPasswordAttempts,
  PASSWORD_ATTEMPT,
  passwordAttemptsBlocked,
  reservePasswordAttempt,
} from './password-attempts';
import { replacePassword } from './replace-password';
import {
  assertSmsLoginDisabled,
  signsInBySms,
  smsLoginEnabled,
} from './sms-login';
import { maySignIn } from '../operator-application/freelance-operator'; // BE-80
import {
  hashPassword,
  PASSWORD_MAX_BYTES,
  passwordMatches,
  temporaryPassword,
} from './temporary-password';

const PHONE_TAKEN_MESSAGE = 'Bu raqam allaqachon ro‘yxatdan o‘tgan';
const phoneTaken = (message: string) =>
  new BusinessException(
    message,
    ErrorCode.PHONE_ALREADY_REGISTERED,
    HttpStatus.CONFLICT,
  );
const fieldError = (field: string, message: string) =>
  new BadRequestException({ message, details: [{ field, error: message }] });

/**
 * BE-140 (ega qarori 2026-12-23): SMS o‘chiq rejimda (`SMS_LOGIN=off`) superadmin sotuvchi va optovik hisobini ochadi,
 * ular vaqtinchalik parol bilan kirib, uni almashtiradi. SMS yoqiq rejimda bu amallar 409 `SMS_LOGIN_ENABLED`; xodim
 * parolini ikkala rejimda almashtiradi.
 *
 * Vaqtinchalik parol faqat javobda (bir marta): bazada xeshi, auditga ham, logga ham yozilmaydi. Takror so‘rov yangi
 * parol bermaydi (409) — yo‘qolgan bo‘lsa admin parolni tiklaydi.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
    private readonly affiliateAuth: AffiliateAuthService,
  ) {}

  /** Kirish sahifasi qaysi formani ko‘rsatishi (foydalanuvchiga bog‘liq emas). */
  loginMethods(): LoginMethodsDto {
    return { smsLogin: smsLoginEnabled(this.config) };
  }

  /**
   * Optovik hisobi, 1-qadam: raqamga WHOLESALER foydalanuvchisi — hali parolsiz, shuning uchun keyingi qadam (catalog
   * bog‘lashi) o‘tmasa ham hech kim kira olmaydi va shu raqam bilan qayta urinish mumkin. Raqam boshqa roldagi yoki
   * hisobi allaqachon ochilgan foydalanuvchiniki — 409.
   *
   * `ownerUserId` — optovikning egasi allaqachon bor: faqat shu raqamdagi, hali ochilmagan hisob bo‘lsa davom etadi
   * (bog‘lash yozilib, parol qadami o‘tmay qolgan yoki SMS davrida bog‘langan), aks holda 409.
   */
  async prepareWholesaler(
    input: PrepareWholesalerAccountInput,
  ): Promise<{ userId: string; created: boolean }> {
    assertSmsLoginDisabled(this.config);
    await this.assertSuperadmin(this.dataSource.manager, input?.actorId);
    this.assertPhone(input?.phone);
    if (input.ownerUserId) {
      const owner = await this.dataSource
        .getRepository(User)
        .findOne({ where: { id: String(input.ownerUserId) } });
      if (
        owner?.phone !== input.phone ||
        owner.role !== Role.WHOLESALER ||
        owner.isDeleted ||
        !(await neverActivated(this.dataSource, owner))
      )
        throw new ConflictException(
          'Optovikning kabinet egasi allaqachon bor — parolni uning kartasidan tiklang',
        );
      assertOpenable(owner);
      return { userId: String(owner.id), created: false };
    }
    const prepared = await this.affiliateAuth.ensureWholesalerUser({
      phone: input.phone,
      name: input.name,
    });
    if (!prepared.created)
      assertOpenable(
        await this.dataSource
          .getRepository(User)
          .findOneByOrFail({ id: prepared.userId }),
      );
    return prepared;
  }

  /**
   * Hisobni ochadi: AFFILIATE — yangi foydalanuvchi, WHOLESALER — tayyorlangan va catalog da bog‘langan foydalanuvchi.
   * Bitta hisob bir marta ochiladi (`account_opened_at`, qator qulfi bilan) — parallel ikki so‘rovdan faqat bittasi
   * parol oladi. Audit `user.account.open` shu tranzaksiyada.
   */
  async open(input: OpenAccountInput): Promise<OpenAccountResult> {
    assertSmsLoginDisabled(this.config);
    if (input?.role !== Role.AFFILIATE && input?.role !== Role.WHOLESALER)
      throw new BadRequestException(
        'Hisob faqat AFFILIATE yoki WHOLESALER uchun ochiladi',
      );
    if (input.role === Role.AFFILIATE) this.assertPhone(input.phone);
    const password = temporaryPassword();
    const passwordHash = await hashPassword(password);
    return this.dataSource.transaction(async (m) => {
      await this.assertSuperadmin(m, input.actorId);
      const user =
        input.role === Role.AFFILIATE
          ? await this.newAffiliate(m, input, passwordHash)
          : await this.openWholesaler(m, input.userId, passwordHash);
      await clearPasswordAttempts(m, [user.phone, String(user.id)]);
      await this.audit(m, input.actorId, 'user.account.open', user.id, {
        role: user.role,
        phoneLast4: user.phone.slice(-4),
        ...(input.role === Role.WHOLESALER
          ? { wholesalerId: String(input.wholesalerId) }
          : {}),
        ip: input.ip ?? null,
      });
      return {
        id: String(user.id),
        name: user.name,
        phone: user.phone,
        role: input.role,
        createdAt: user.createdAt,
        temporaryPassword: password,
        mustChangePassword: true as const,
      };
    });
  }

  /**
   * Foydalanuvchi parolini o‘zi almashtiradi — hamma rol uchun yagona yo‘l (vaqtinchalik parolni birinchi kirishda —
   * majburiy): hozirgi parol tekshiriladi, hamma sessiya yopiladi va shu qurilmaga yangisi ochiladi (2FA dan o‘tgani —
   * `mfa` — saqlanadi). Noto‘g‘ri hozirgi parol — 400 (401 emas: frontend uni sessiya tugagan deb o‘ylardi), ketma-ket
   * 10 xato — 429. Xodim — ikkala rejimda; SMS kod bilan kiradigan rollar — faqat SMS o‘chiq rejimda (409).
   */
  async changePassword(input: ChangePasswordInput): Promise<AuthResult> {
    const users = this.dataSource.getRepository(User);
    const user = isLeadBigintId(String(input?.userId ?? ''))
      ? await users.findOne({
          where: { id: String(input.userId), isDeleted: false },
        })
      : null;
    if (!user || user.isBlocked || !maySignIn(user))
      throw new ForbiddenException('Hisob faol emas');
    if (signsInBySms(user)) assertSmsLoginDisabled(this.config);
    this.auth.assertTwoFactorPassed(user, input.mfa);
    const current = String(input.currentPassword ?? '');
    const next = String(input.newPassword ?? '');
    if (next.length < 8 || Buffer.byteLength(next) > PASSWORD_MAX_BYTES)
      throw fieldError(
        'newPassword',
        `Yangi parol kamida 8 belgi, ${PASSWORD_MAX_BYTES} baytdan oshmasin`,
      );
    const wait = await reservePasswordAttempt(
      this.dataSource,
      String(user.id),
      PASSWORD_ATTEMPT.CHANGE,
    );
    if (wait) throw passwordAttemptsBlocked(wait);
    if (!(await passwordMatches(current, user.passwordHash)))
      throw fieldError('currentPassword', 'Hozirgi parol noto‘g‘ri');
    await clearPasswordAttempts(
      this.dataSource,
      [String(user.id)],
      [PASSWORD_ATTEMPT.CHANGE],
    );
    if (next === current)
      throw fieldError(
        'newPassword',
        'Yangi parol hozirgisidan boshqa bo‘lsin',
      );
    const passwordHash = await hashPassword(next);
    const changed = await this.dataSource.transaction(async (m) => {
      const fresh = await this.locked(m, user.id);
      // tekshiruvdan beri admin parolni tiklagan yoki hisobni bloklagan — eski parol bilan ustidan yozilmaydi
      if (!fresh || fresh.isBlocked || fresh.passwordHash !== user.passwordHash)
        throw new ConflictException(
          'Parol yoki hisob holati shu orada o‘zgardi — qayta kiring',
        );
      const temporary = fresh.mustChangePassword;
      const fields = {
        passwordHash,
        mustChangePassword: false,
        // xodim paroli rejimga bog‘liq emas
        smsOffPasswordAt: signsInBySms(fresh) ? new Date() : null,
      };
      const sessionsRevoked = await replacePassword(m, fresh.id, fields);
      await this.audit(m, user.id, 'user.password.change', user.id, {
        temporary,
        sessionsRevoked,
        ip: input.client?.ip ?? null,
      });
      // sessiya aynan shu o‘zgarish versiyasi bilan ochiladi (qayta o‘qilmaydi): shu orada admin parolni tiklasa yoki
      // bloklasa, uning `authVersion`+1 i bu sessiyani ham yopadi
      return Object.assign(fresh, fields, {
        authVersion: (fresh.authVersion ?? 1) + 1,
      });
    });
    return this.auth.buildAuthResult(changed, {
      client: input.client,
      mfa: input.mfa === true,
    });
  }

  // ------------------------------------------------------------------

  private async newAffiliate(
    m: EntityManager,
    input: { phone: string; name: string },
    passwordHash: string,
  ): Promise<User> {
    // BE-06 bilan bir xil: ofertasiz sotuvchi ishlamaydi — e’lon qilinmagan bo‘lsa hisob ham ochilmaydi
    const published = await publishedAffiliateDocuments(m);
    if (published.length < AFFILIATE_DOCUMENTS.length)
      throw new BusinessException(
        'Sotuvchi ofertasi yoki rozilik matni hali e’lon qilinmagan — avval e’lon qiling',
        ErrorCode.OFFER_NOT_ACCEPTED,
        HttpStatus.CONFLICT,
      );
    // ro‘yxat va raqam almashtirish bilan bir xil qulf: bitta raqamga ikki hisob bo‘lmaydi
    await m.query(
      `SELECT pg_advisory_xact_lock(hashtext('identity.register:' || $1))`,
      [input.phone],
    );
    const users = m.getRepository(User);
    if (await users.findOne({ where: { phone: input.phone } }))
      throw phoneTaken(PHONE_TAKEN_MESSAGE);
    try {
      return await users.save(
        users.create({
          name: String(input.name ?? '')
            .trim()
            .slice(0, 100),
          phone: input.phone,
          email: null,
          role: Role.AFFILIATE,
          isActive: true,
          passwordHash,
          ...openedState(),
        }),
      );
    } catch (error) {
      // qulfsiz yozuvchi bilan poyga (jamoa, profilda raqam almashtirish) — 500 emas
      const driver = (error as QueryFailedError).driverError as
        { code?: string } | undefined;
      if (error instanceof QueryFailedError && driver?.code === '23505')
        throw phoneTaken(PHONE_TAKEN_MESSAGE);
      throw error;
    }
  }

  private async openWholesaler(
    m: EntityManager,
    userId: string,
    passwordHash: string,
  ): Promise<User> {
    const user = isLeadBigintId(String(userId ?? ''))
      ? await this.locked(m, userId)
      : null;
    if (user?.role !== Role.WHOLESALER)
      throw new NotFoundException('Optovik foydalanuvchisi topilmadi');
    assertOpenable(user);
    await replacePassword(m, user.id, {
      passwordHash,
      ...openedState(),
    });
    return user;
  }

  private locked(m: EntityManager, userId: string): Promise<User | null> {
    return m.getRepository(User).findOne({
      where: { id: String(userId), isDeleted: false },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** Keyin SMS kod yoqilganda ham shu raqam bilan kiriladi — operator qoidasi BE-06 bilan bir xil. */
  private assertPhone(phone: unknown): void {
    if (!isAllowedOperatorPhone(String(phone ?? ''), this.config))
      throw new BadRequestException({
        message: PHONE_OPERATOR_INVALID_MESSAGE,
        errorCode: ErrorCode.PHONE_OPERATOR_INVALID,
        details: [{ field: 'phone', error: PHONE_OPERATOR_INVALID_MESSAGE }],
      });
  }

  private async assertSuperadmin(
    m: EntityManager,
    actorId: string,
  ): Promise<void> {
    const actor = isLeadBigintId(String(actorId ?? ''))
      ? await m.getRepository(User).findOne({
          where: {
            id: String(actorId),
            role: Role.SUPERADMIN,
            isActive: true,
            isBlocked: false,
            isDeleted: false,
          },
          select: { id: true },
        })
      : null;
    if (!actor) throw new ForbiddenException('Faqat SUPERADMIN uchun');
  }

  private audit(
    m: EntityManager,
    actorId: string,
    action: string,
    userId: string,
    meta: Record<string, unknown>,
  ) {
    const logs = m.getRepository(ActivityLog);
    return logs.save(
      logs.create({
        actorId: String(actorId),
        action,
        entityType: 'User',
        entityId: String(userId),
        meta,
      }),
    );
  }
}

const openedState = () => ({
  mustChangePassword: true,
  smsOffPasswordAt: new Date(),
  accountOpenedAt: new Date(),
});

function assertOpenable(user: User): void {
  if (user.accountOpenedAt)
    throw phoneTaken(
      'Bu raqamga hisob allaqachon ochilgan — parolni foydalanuvchi kartasidan tiklang',
    );
  if (user.isBlocked || !user.isActive)
    throw new ConflictException(
      'Bu raqamdagi optovik hisobi bloklangan yoki faol emas',
    );
}
