import {
  BadRequestException,
  ConflictException,
  Optional,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ClientProxy } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { createHash, randomUUID } from 'crypto';
import {
  ActivityLog,
  BusinessException,
  CreateSupportTicketDto,
  ForgotPasswordDto,
  LoginDto,
  PHONE_CHANGE_MESSAGES,
  RegisterDto,
  ResetPasswordDto,
  Role,
  RmqClient,
  UpdateProfileDto,
  USER_NAMES_LIMIT,
  UserLanguage,
  UserNameRow,
  VerifyPhoneDto,
  ErrorCode,
  LoginMethod,
  LoginOutcome,
  type AuthClientInfo,
} from '@app/common';
import { User } from '../entities/user.entity';
import { AuthSession } from '../entities/auth-session.entity';
import { OtpCheck, OtpGuardService } from '../affiliate-auth/otp-guard.service';
import { TwoFactorGate } from '../two-factor/two-factor.gate';
import { withOperatorTeams } from '../operator-team/operator-team-refs';
import {
  recordVerificationCode,
  sendVerificationCodeNow,
} from '../verification-code-outbox';
import { normalizeClient } from '../user-security/client-info';
import { recordLoginAttempt } from '../user-security/login-attempts';
import {
  endOtherDevices,
  isSingleDeviceRole,
} from '../user-security/single-device';
import { withBlockInfo } from '../user-security/user-block-info';
import { assertRemoteAllowed } from '../remote-access/remote-access.gate';
import { PHONE_CODE_SMS_OFF_MESSAGE } from '../account-change/account-change.service';
// BE-140: SMS o‘chiq rejim (`SMS_LOGIN=off`) — sotuvchi va optovik parol bilan kiradi
import {
  clearPasswordAttempts,
  PASSWORD_ATTEMPT,
  passwordAttemptsBlocked,
  reservePasswordAttempt,
} from '../password-login/password-attempts';
import {
  assertSmsLoginEnabled,
  passwordChangeRequired,
  passwordClosed,
  signsInBySms,
  smsLoginEnabled,
  temporarySessionClosed,
} from '../password-login/sms-login';
import { passwordMatches } from '../password-login/temporary-password';
import {
  isFreelanceOperator,
  maySignIn,
} from '../operator-application/freelance-operator'; // BE-80
import { assertSuperadminRemains } from '../team/last-superadmin';

const BCRYPT_ROUNDS = 10;
const SMS_RESET_DISABLED_MESSAGE =
  'SMS kod vaqtincha o‘chiq — parolni administrator tiklaydi';
const PASSWORD_VIA_CHANGE_MESSAGE =
  'Parol hozirgi parol bilan almashtiriladi: POST /auth/password/change';
const PHONE_NEEDS_PASSWORD_MESSAGE =
  'Kirish raqamini almashtirish uchun hozirgi parolni kiriting';

export const fieldError = (field: string, message: string) =>
  new BadRequestException({ message, details: [{ field, error: message }] });

/** Sessiya natijasi (`buildAuthResult`). */
export type AuthResult = Awaited<ReturnType<AuthService['buildAuthResult']>>;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(AuthSession)
    private readonly sessions: Repository<AuthSession>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
    @Optional() otpGuard?: OtpGuardService,
    @Optional() twoFactor?: TwoFactorGate,
  ) {
    // BE-06: parolni tiklash va telefon kodi ham SMS kod qoidasi bilan (3 xato → 15 daqiqa blok)
    this.otp = otpGuard ?? new OtpGuardService(config);
    this.twoFactor = twoFactor ?? new TwoFactorGate(jwt, config);
  }

  private readonly twoFactor: TwoFactorGate;

  private readonly otp: OtpGuardService;

  /** Parol bilan foydalanuvchi yaratish — ichki (testlar). Ochiq RPC `auth.register` BE-06 da yopilgan. */
  async register(dto: RegisterDto) {
    const exists = await this.users.findOne({ where: { phone: dto.phone } });
    if (exists) {
      throw BusinessException.conflict(
        "Bu telefon raqam allaqachon ro'yxatdan o'tgan",
      );
    }
    // BE-05: ochiq ro‘yxat faqat sotuvchi uchun; mijoz foydalanuvchi emas (T01:140). DTO ham shuni tekshiradi.
    const role = dto.role ?? Role.AFFILIATE;
    if (role !== Role.AFFILIATE) {
      throw new BadRequestException(
        'Ochiq ro‘yxatdan faqat sotuvchi (AFFILIATE) o‘tadi',
      );
    }
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const user = await this.users.save(
      this.users.create({
        name: dto.name,
        phone: dto.phone,
        email: dto.email ?? null,
        passwordHash,
        role,
        // SMS kod va oferta tasdig‘i — BE-06; ungacha sotuvchi darrov faol [taklif]
        isActive: true,
      }),
    );
    return this.buildAuthResult(user);
  }

  /**
   * C2.19 eski checkout mehmon xaridorni BUYER foydalanuvchi qilib yaratardi. BE-05: mijoz foydalanuvchi emas
   * (T01:140) — uning ma’lumoti lid va buyurtmada; eski checkout yo‘li BE-18 da yopiladi. Shu vaqtgacha aniq rad.
   */
  createGuestCustomer(): never {
    throw BusinessException.invalidState(
      'Mijoz tizim foydalanuvchisi emas: buyurtma lid orqali rasmiylashtiriladi',
    );
  }

  /**
   * BE-25 (FE-15 §7): `client` — gateway uzatgan qurilma (IP, User-Agent): sessiyaga va kirishlar jurnaliga yoziladi.
   * Jurnalga faqat mavjud foydalanuvchi urinishi tushadi; 2FA bosqichi (challenge) — yozilmaydi, natija 2FA kodida.
   *
   * BE-140, `SMS_LOGIN=off`: sotuvchi va optovik ham shu yerdan kiradi, raqam bo‘yicha ketma-ket 10 xatodan keyin 15
   * daqiqa blok (429) — ro‘yxatda yo‘q raqamga ham bir xil. Xodimni begona odam uning raqami bilan bloklab qo‘ymasin:
   * u blokda ham to‘g‘ri parol bilan kiradi (noto‘g‘risiga javob — hammaniki kabi 429).
   */
  async login(dto: LoginDto & { client?: unknown }) {
    const smsLogin = smsLoginEnabled(this.config);
    const wait = smsLogin
      ? 0
      : await reservePasswordAttempt(
          this.dataSource,
          dto.phone,
          PASSWORD_ATTEMPT.LOGIN,
        );
    const user = await this.users.findOne({
      where: { phone: dto.phone, isDeleted: false },
    });
    const matches =
      (await passwordMatches(dto.password, user?.passwordHash)) &&
      !!user &&
      !passwordClosed(user, smsLogin);
    // urinishlar jadvali yo‘q raqamlar bilan cheksiz o‘smasin (1 kundan eski, bloksiz qatorlar)
    if (!smsLogin && !matches) await this.otp.cleanup(this.dataSource);
    if (wait && !(matches && !signsInBySms(user)))
      throw passwordAttemptsBlocked(wait);
    // Bir xil xabar — foydalanuvchi mavjudligini oshkor qilmaslik uchun
    if (!user) throw new UnauthorizedException('Telefon yoki parol xato');
    const attempt = (outcome: LoginOutcome) =>
      recordLoginAttempt(this.dataSource, {
        userId: user.id,
        outcome,
        method: LoginMethod.PASSWORD,
        client: dto.client,
      });
    if (!matches) {
      await attempt(LoginOutcome.WRONG_PASSWORD);
      throw new UnauthorizedException('Telefon yoki parol xato');
    }
    if (!smsLogin)
      await clearPasswordAttempts(
        this.dataSource,
        [dto.phone],
        [PASSWORD_ATTEMPT.LOGIN],
      );
    // C1.29 — bloklangan foydalanuvchi tizimga kira olmaydi.
    if (user.isBlocked) {
      await attempt(LoginOutcome.BLOCKED);
      throw new UnauthorizedException('Hisobingiz bloklangan');
    }
    // BE-140: SMS kirishidagi qoida (`verifyOtp`) — faol bo‘lmagan sotuvchi yoki optovik kirmaydi
    if (!smsLogin && signsInBySms(user) && !maySignIn(user))
      throw new UnauthorizedException('Hisob faol emas');
    // BE-26: admin va moliya — sessiya o‘rniga 2FA bosqichi (bayroq yoqilganda)
    if (this.twoFactor.required(user)) return this.twoFactor.challenge(user);
    const result = await this.buildAuthResult(user, { client: dto.client });
    await attempt(LoginOutcome.SUCCESS);
    return result;
  }

  async getById(userId: string) {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw BusinessException.conflict('Foydalanuvchi topilmadi');
    return this.sanitize(user);
  }

  /** Foydalanuvchini faollashtiradi/o'chiradi (admin approve/reject). */
  async setActive(userId: string, isActive: boolean) {
    const saved = await this.changeLocked({ id: userId }, async (user, m) => {
      // BE-80: YaTT operatorni faqat ariza qarori yoqadi va o‘chiradi (`OperatorReviewService`)
      if (isFreelanceOperator(user))
        throw BusinessException.invalidState(
          'YaTT operator ariza orqali tasdiqlanadi',
        );
      if (!isActive && user.role === Role.SUPERADMIN)
        await assertSuperadminRemains(m, user.id);
      user.isActive = isActive;
    });
    if (!saved) throw BusinessException.conflict('Foydalanuvchi topilmadi');
    return this.sanitize(saved);
  }

  /** BE-25: ism va rol ID bo‘yicha; o‘chirilgani ham (tarix), noto‘g‘ri va takroriy ID tashlanadi. */
  async userNames(ids: string[]): Promise<UserNameRow[]> {
    const unique = [...new Set((Array.isArray(ids) ? ids : []).map(String))]
      .filter((id) => /^[1-9]\d{0,18}$/.test(id))
      .slice(0, USER_NAMES_LIMIT);
    if (!unique.length) return [];
    const rows = await this.users.find({
      where: { id: In(unique) },
      select: {
        id: true,
        name: true,
        role: true,
        language: true,
        isActive: true,
        isBlocked: true,
        isDeleted: true,
      },
    });
    return rows.map((u) => ({
      id: String(u.id),
      name: u.name?.trim() || null,
      role: u.role,
      language: u.language, // BE-90: lid kartasidagi skript tili
      // lid o‘tkazsa bo‘ladigan operatorlar ro‘yxati (lead-service `transferRefusal`)
      isActive: u.isActive,
      isBlocked: u.isBlocked,
      isDeleted: u.isDeleted,
    }));
  }

  /** BE-09: faol (bloklanmagan, o‘chirilmagan) foydalanuvchilar — bildirishnoma qabul qiluvchilari. */
  async activeByRole(
    role: Role,
  ): Promise<Array<{ id: string; phone: string; email: string | null }>> {
    if (!Object.values(Role).includes(role)) return [];
    const rows = await this.users.find({
      where: { role, isActive: true, isBlocked: false, isDeleted: false },
      select: { id: true, phone: true, email: true },
      order: { id: 'ASC' },
      take: 100,
    });
    return rows.map((u) => ({
      id: String(u.id),
      phone: u.phone,
      email: u.email ?? null,
    }));
  }

  /**
   * C1.29 — admin: foydalanuvchilar ro'yxati (rol/blok/qidiruv filtri +
   * pagination). Qidiruv ism yoki telefon bo'yicha. Parol hash chiqmaydi.
   */
  async adminListUsers(query: {
    role?: string;
    blocked?: boolean;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(query?.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query?.limit ?? 20)));

    const qb = this.users
      .createQueryBuilder('u')
      .where('u.is_deleted = FALSE')
      // SUPERADMIN platformaning yashirin egasi: umumiy admin userlar
      // ro'yxatida va qidiruv natijalarida ko'rsatilmaydi.
      .andWhere('u.role != :hiddenRole', { hiddenRole: Role.SUPERADMIN });
    if (query?.role) {
      qb.andWhere('u.role = :role', { role: query.role });
    }
    if (query?.blocked !== undefined) {
      qb.andWhere('u.is_blocked = :blocked', { blocked: query.blocked });
    }
    if (query?.search?.trim()) {
      qb.andWhere('(u.name ILIKE :s OR u.phone ILIKE :s)', {
        s: `%${query.search.trim()}%`,
      });
    }
    qb.orderBy('u.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [rows, total] = await qb.getManyAndCount();
    const items = rows.map((u) => this.sanitize(u));
    return {
      // BE-55: team; BE-25 (FE-15 §5): block — oxirgi `user.block` auditidan (vaqt, kim, sabab)
      items: await withBlockInfo(
        this.dataSource,
        await withOperatorTeams(this.dataSource, items),
      ),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** C1.29 — admin: bitta foydalanuvchi profili (parol hash chiqmaydi). */
  async adminGetUser(userId: string) {
    const user = await this.users.findOne({
      where: { id: String(userId), isDeleted: false },
    });
    if (!user) throw BusinessException.conflict('Foydalanuvchi topilmadi');
    const item = this.sanitize(user);
    const [withTeam] = await withOperatorTeams(this.dataSource, [item]); // BE-55
    return (await withBlockInfo(this.dataSource, [withTeam]))[0]; // BE-25 (FE-15 §5)
  }

  /**
   * Foydalanuvchi o‘z profilini yangilaydi. Parol bu yerda hech bir rolga va hech bir rejimda almashmaydi (2026-12-24):
   * hozirgi parol so‘ralmasa, o‘g‘irlangan sessiya yangi parol qo‘yib hisobni egallardi. Yo‘li —
   * `POST /auth/password/change`. So‘rovdagi boshqa maydonlar ham saqlanmaydi.
   *
   * Kirish raqamini faqat xodim va faqat hozirgi paroli (`currentPassword`) bilan almashtiradi — `confirmPhoneChange`.
   */
  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
    session: { mfa?: boolean; ip?: string | null } = {},
  ) {
    if (dto.password) throw fieldError('password', PASSWORD_VIA_CHANGE_MESSAGE);
    const confirmed = await this.confirmPhoneChange(userId, dto, session.mfa);
    const saved = await this.changeLocked(
      { id: String(userId), isDeleted: false },
      (user, m) =>
        this.applyProfile(user, dto, m, confirmed, session.ip ?? null),
    );
    if (!saved) throw BusinessException.conflict('Foydalanuvchi topilmadi');
    return this.sanitize(saved);
  }

  /**
   * Kirish raqami almashadigan bo‘lsa — ruxsat va hozirgi parol tekshiriladi, tekshirilgan foydalanuvchi qaytadi.
   * Raqam yuborilmagan yoki hozirgisi bilan bir xil (frontend butun formani yuborgan) — null, parol so‘ralmaydi.
   *
   * 2026-12-24: xodim raqamni parolsiz almashtirardi — o‘g‘irlangan sessiya uni o‘ziniki qilib, `forgot-password`
   * kodi bilan parol ham qo‘yardi; SMS o‘chiq rejimda esa egasi eski raqami bilan kira olmay qolardi.
   */
  private async confirmPhoneChange(
    userId: string,
    dto: UpdateProfileDto,
    mfa: unknown,
  ): Promise<User | null> {
    if (!dto.phone) return null;
    const user = await this.users.findOne({
      where: { id: String(userId), isDeleted: false },
    });
    if (!user || user.phone === dto.phone) return null;
    // BE-25 13-tur: optovik kirish raqamini faqat kabinetda SMS kod bilan almashtiradi (gateway ham rad etadi) —
    // kodsiz almashtirish bank hisobi o‘zgarishining 72 soatlik cheklovini chetlab o‘tardi.
    if (user.role === Role.WHOLESALER)
      throw new ForbiddenException(PHONE_CHANGE_MESSAGES.VIA_PROFILE);
    // Sotuvchi va YaTT operator ham shu raqamga kelgan SMS kod bilan kiradi: tasdiqsiz almashtirilsa, o‘g‘irlangan
    // sessiya hisobni butunlay egallardi. Optovik oqimi kodni faqat YANGI raqamga yuboradi — bunga to‘siq emas,
    // shuning uchun eski raqam tasdig‘i qurilguncha yo‘l yopiq [taklif]. SMS o‘chiq — optovikdagi kabi 409.
    if (signsInBySms(user)) {
      assertSmsLoginEnabled(this.config, PHONE_CODE_SMS_OFF_MESSAGE);
      throw new ForbiddenException(PHONE_CHANGE_MESSAGES.CLOSED);
    }
    // gateway tekshiruvidan keyin bloklangan bo‘lsa (parolni almashtirishdagi kabi)
    if (user.isBlocked || !maySignIn(user))
      throw new ForbiddenException('Hisob faol emas');
    this.assertTwoFactorPassed(user, mfa);
    if (!dto.currentPassword)
      throw fieldError('currentPassword', PHONE_NEEDS_PASSWORD_MESSAGE);
    await this.confirmPassword(user, dto.currentPassword);
    return user;
  }

  /** `updateProfile` o‘zgarishlari — foydalanuvchi qatori qulfi ostida; `confirmed` — `confirmPhoneChange` natijasi. */
  private async applyProfile(
    user: User,
    dto: UpdateProfileDto,
    m: EntityManager,
    confirmed: User | null,
    ip: string | null,
  ): Promise<void> {
    if (dto.phone && dto.phone !== user.phone) {
      // Tekshiruvdan beri parol, rol, blok yoki sessiyalar o‘zgargan (`authVersion` +1), yoki raqam tekshiruvda hali
      // hozirgisi edi (shu orada boshqa oynada almashgan) — tasdiqsiz raqam yozilmaydi.
      if (!confirmed || confirmed.authVersion !== user.authVersion)
        throw new ConflictException(
          'Raqam, parol yoki hisob holati shu orada o‘zgardi — sahifani yangilab, qayta urining',
        );
      const duplicate = await m.getRepository(User).findOne({
        where: { phone: dto.phone },
      });
      if (duplicate && String(duplicate.id) !== String(user.id)) {
        throw BusinessException.conflict(
          "Bu telefon raqam allaqachon ro'yxatdan o'tgan",
        );
      }
      const logs = m.getRepository(ActivityLog);
      await logs.save(
        logs.create({
          actorId: String(user.id),
          action: 'user.phone.change',
          entityType: 'User',
          entityId: String(user.id),
          meta: {
            phoneLast4: dto.phone.slice(-4),
            previousPhoneLast4: user.phone.slice(-4),
            ip,
          },
        }),
      );
      user.phone = dto.phone;
    }
    if (dto.name !== undefined) user.name = dto.name.trim();
    if (dto.avatarUrl !== undefined) user.avatarUrl = dto.avatarUrl;
    // BE-90 (OPR-10): profil tili — keyingi lid kartasi shu tilda (gateway DTO tekshiradi; bu yer — ichki chaqiruvlar uchun)
    if (dto.language !== undefined) {
      if (!Object.values(UserLanguage).includes(dto.language))
        throw new BadRequestException('language uz yoki ru bo‘lishi kerak');
      user.language = dto.language;
    }
  }

  /**
   * BE-140: foydalanuvchi qatori qulf ostida o‘qiladi va saqlanadi. `save` bazadagidan farq qiladigan HAR ustunni
   * yozadi, shuning uchun qulfsiz o‘qilgan eski nusxa parallel parol tiklash yoki blokni qaytarib qo‘yardi: eski parol va
   * eski token yana ishlab ketardi. Foydalanuvchi topilmasa — null.
   */
  private changeLocked(
    where:
      { id: string; isDeleted?: boolean } | { phone: string; isDeleted: false },
    change: (user: User, m: EntityManager) => void | Promise<void>,
  ): Promise<User | null> {
    return this.dataSource.transaction(async (m) => {
      const users = m.getRepository(User);
      const user = await users.findOne({
        where,
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) return null;
      await change(user, m);
      return users.save(user);
    });
  }

  /**
   * C1.29 — admin foydalanuvchini bloklaydi/blokdan chiqaradi. O'zini bloklab
   * bo'lmaydi (409). Bloklangan user login qila olmaydi (auth.login 401). Har
   * amal audit sifatida log'ga yoziladi.
   *
   * BE-05 (QA 2026-12-16): blokda hamma refresh sessiyasi ham yopiladi — `authVersion` bilan bitta tranzaksiyada
   * (`updateRole` kabi). Aks holda blok paytida ishlatilmagan refresh token (boshqa qurilma yoki o‘g‘irlangan)
   * blokdan chiqarilgach yangi sessiya ochardi. Firibgarlik markazidagi blok ham shu RPC dan o‘tadi.
   * Bloklanmagan foydalanuvchini «blokdan chiqarish» hech narsani o‘zgartirmaydi: `authVersion` oshsa, `refresh`
   * endi uni tekshirgani uchun faol foydalanuvchi bekorga tizimdan chiqib ketardi.
   * Oxirgi kira oladigan superadmin bloklanmaydi — 409 (`assertSuperadminRemains`).
   */
  async setBlocked(actorId: string, userId: string, blocked: boolean) {
    if (blocked && String(actorId) === String(userId)) {
      throw BusinessException.conflict("O'zingizni bloklay olmaysiz");
    }
    const saved = await this.dataSource.transaction(async (manager) => {
      const users = manager.getRepository(User);
      const user = await users.findOne({
        where: { id: String(userId), isDeleted: false },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw BusinessException.conflict('Foydalanuvchi topilmadi');
      // BE-05: admin va superadmin hisobini faqat superadmin bloklaydi (jamoani ham faqat u boshqaradi)
      if (user.role === Role.ADMIN || user.role === Role.SUPERADMIN) {
        const actor = await users.findOne({
          where: { id: String(actorId), isDeleted: false },
        });
        if (actor?.role !== Role.SUPERADMIN) {
          throw new ForbiddenException(
            'Admin yoki superadmin hisobini faqat superadmin bloklaydi',
          );
        }
      }
      if (!blocked && !user.isBlocked) return user;
      if (blocked && user.role === Role.SUPERADMIN)
        await assertSuperadminRemains(manager, user.id, actorId);

      user.isBlocked = blocked;
      user.authVersion = (user.authVersion ?? 1) + 1;
      const row = await users.save(user);
      if (blocked)
        await manager
          .getRepository(AuthSession)
          .update(
            { userId: user.id, revokedAt: IsNull() },
            { revokedAt: new Date() },
          );
      return row;
    });
    // Audit: kim kimni qachon (structured log).
    this.logger.log(
      `admin ${actorId} ${blocked ? 'blocked' : 'unblocked'} user ${userId}`,
    );
    return this.sanitize(saved);
  }

  async logout(userId: string): Promise<null> {
    await this.sessions.update(
      { userId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    return null;
  }

  /** BE-25 (FE-15 §7): yangi qator shu qurilma oilasida (`family_id`, kirgan payt), IP va User-Agent yangilanadi. */
  async refresh(refreshToken: string, client?: unknown) {
    if (!refreshToken)
      throw new UnauthorizedException('Refresh token topilmadi');
    let payload: {
      sub: string;
      jti: string;
      role: Role;
      authVersion?: number;
      mfa?: boolean;
    };
    try {
      payload = await this.jwt.verifyAsync(refreshToken, {
        secret: this.config.get<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException(
        'Refresh token yaroqsiz yoki muddati tugagan',
      );
    }
    const session = await this.sessions.findOne({ where: { id: payload.jti } });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      session.tokenHash !== this.hashToken(refreshToken)
    ) {
      throw new UnauthorizedException('Sessiya bekor qilingan');
    }
    session.revokedAt = new Date(); // rotation: eski token qayta ishlatilmaydi
    await this.sessions.save(session);
    const user = await this.users.findOne({
      where: { id: payload.sub, isDeleted: false },
    });
    if (!user || !maySignIn(user) || user.isBlocked)
      throw new UnauthorizedException('Hisob faol emas');
    // BE-05 (QA 2026-12-16): blok, rol, parol, telefon yoki 2FA almashgach (`authVersion` +1) eski refresh token
    // yangi sessiya ochmaydi — sessiyasi biror sababdan yopilmay qolgan bo‘lsa ham (access token bilan bir qoida)
    if ((user.authVersion ?? 1) !== Number(payload.authVersion))
      throw new UnauthorizedException('Sessiya bekor qilingan');
    // BE-140: SMS yoqiq — almashtirilmagan vaqtinchalik parol bilan ochilgan sessiya davom etmaydi
    if (temporarySessionClosed(user, smsLoginEnabled(this.config)))
      throw new UnauthorizedException('Sessiya bekor qilingan');
    this.assertTwoFactorPassed(user, payload.mfa);
    const now = normalizeClient(client);
    return this.buildAuthResult(user, {
      mfa: payload.mfa === true,
      client: {
        ip: now.ip ?? session.ip ?? null,
        userAgent: now.userAgent ?? session.userAgent ?? null,
        remote: (client as AuthClientInfo | undefined)?.remote === true,
      },
      family: {
        id: session.familyId ?? session.id,
        startedAt: session.startedAt ?? session.createdAt,
      },
    });
  }

  /**
   * BE-26: 2FA yoqilgan bo‘lsa — 2FA siz ochilgan (eski yoki bayroqdan oldingi) xodim sessiyasi o‘rniga yangisi
   * berilmaydi: refresh da ham, parolni almashtirishda ham (`AccountService.changePassword`). Kirish raqami ham
   * almashmaydi.
   */
  assertTwoFactorPassed(user: User, mfa: unknown): void {
    if (this.twoFactor.required(user) && mfa !== true)
      throw new UnauthorizedException('2FA kerak — qayta kiring');
  }

  /**
   * Hozirgi parol tasdig‘i — parolni (`AccountService.changePassword`) va kirish raqamini almashtirishda bir xil,
   * urinishlar hisobi ham umumiy. Noto‘g‘ri — 400 (401 emas: frontend uni sessiya tugagan deb o‘ylardi), ketma-ket
   * 10 xato — 15 daqiqa 429.
   */
  async confirmPassword(user: User, password: string): Promise<void> {
    const userId = String(user.id);
    const wait = await reservePasswordAttempt(
      this.dataSource,
      userId,
      PASSWORD_ATTEMPT.CHANGE,
    );
    if (wait) throw passwordAttemptsBlocked(wait);
    if (!(await passwordMatches(password, user.passwordHash)))
      throw fieldError('currentPassword', 'Hozirgi parol noto‘g‘ri');
    await clearPasswordAttempts(
      this.dataSource,
      [userId],
      [PASSWORD_ATTEMPT.CHANGE],
    );
  }

  async createVerificationCode(
    dto: ForgotPasswordDto,
    purpose = 'PASSWORD_RESET',
  ) {
    // BE-140: SMS o‘chiq — kelmaydigan kod kutilmasin; javob hamma raqamga bir xil (hisob borligi bilinmaydi)
    if (purpose === 'PASSWORD_RESET')
      assertSmsLoginEnabled(this.config, SMS_RESET_DISABLED_MESSAGE);
    const user = await this.users.findOne({
      where: { phone: dto.phone, isDeleted: false },
    });
    // Enumerationdan himoya: user topilmasa ham bir xil javob.
    if (!user) return { sent: true, expiresIn: 300 };
    let outboxId: string;
    try {
      // BE-06 (T9-9): kriptografik tasodifiy kod, HMAC, blok qoidasi — `OtpGuardService`;
      // BE-68: SMS hodisasi kod bilan bitta tranzaksiyada outboxga
      outboxId = await this.dataSource.transaction(async (m) => {
        const { code, expiresAt } = await this.otp.issueWithExpiry(
          m,
          dto.phone,
          purpose,
        );
        return recordVerificationCode(m, this.otp, {
          phone: dto.phone,
          code,
          purpose,
          expiresAt,
        });
      });
      await this.otp.cleanup(this.dataSource);
    } catch (error) {
      // blokda ham bir xil javob (raqam holati oshkor bo‘lmasin) — kod yuborilmaydi
      if (
        error instanceof BusinessException &&
        error.errorCode === ErrorCode.OTP_BLOCKED
      )
        return { sent: true, expiresIn: 300 };
      throw error;
    }
    await sendVerificationCodeNow(
      this.dataSource,
      this.otp,
      this.notifications,
      outboxId,
    );
    return { sent: true, expiresIn: 300 };
  }

  /**
   * BE-06: kod tekshiruvi SMS kod qoidasi bilan — xato hisobi, 3 xato → 15 daqiqa blok (TZ SOT-1). Eski yo‘llarda
   * (parolni tiklash, telefon kodi) har qanday xato bir xil javob: hisob borligi bilinmasin (forgot-password kabi).
   */
  private async consumeCode(phone: string, code: string, purpose: string) {
    let result: OtpCheck;
    try {
      result = await this.dataSource.transaction((m) =>
        this.otp.check(m, phone, purpose, code),
      );
    } catch (error) {
      if (
        error instanceof BusinessException &&
        error.errorCode === ErrorCode.OTP_BLOCKED
      )
        result = { kind: 'blocked' };
      else throw error;
    }
    if (result.kind !== 'ok')
      throw new BadRequestException(
        'Tasdiqlash kodi noto‘g‘ri yoki muddati tugagan',
      );
  }

  async resetPassword(dto: ResetPasswordDto) {
    assertSmsLoginEnabled(this.config, SMS_RESET_DISABLED_MESSAGE); // BE-140
    await this.consumeCode(dto.phone, dto.code, 'PASSWORD_RESET');
    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    const user = await this.changeLocked(
      { phone: dto.phone, isDeleted: false },
      (locked) => {
        locked.passwordHash = passwordHash;
        locked.authVersion = (locked.authVersion ?? 1) + 1;
        locked.mustChangePassword = false; // BE-140: egasi o‘zi tanladi
        locked.smsOffPasswordAt = null;
      },
    );
    if (!user)
      throw new BadRequestException(
        'Tasdiqlash kodi noto‘g‘ri yoki muddati tugagan',
      );
    await this.logout(user.id);
    return { reset: true };
  }

  async verifyPhone(dto: VerifyPhoneDto) {
    await this.consumeCode(dto.phone, dto.code, 'PHONE_VERIFY');
    await this.dataSource.query(
      `UPDATE identity.users SET phone_verified_at=now(), updated_at=now() WHERE phone=$1 AND is_deleted=FALSE`,
      [dto.phone],
    );
    return { verified: true };
  }

  async listSessions(userId: string) {
    const rows = await this.sessions.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      current: false,
      active: !s.revokedAt && s.expiresAt > new Date(),
    }));
  }

  async revokeSession(userId: string, id: string) {
    const result = await this.sessions.update(
      { id, userId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    if (!result.affected) throw new BadRequestException('Sessiya topilmadi');
    return { id, revoked: true };
  }

  async createTicket(userId: string, dto: CreateSupportTicketDto) {
    return this.dataSource.transaction(async (m) => {
      const [ticket] = await m.query(
        `INSERT INTO identity.support_ticket(user_id,subject,order_id) VALUES($1,$2,$3) RETURNING id,subject,order_id AS "orderId",status,created_at AS "createdAt",updated_at AS "updatedAt"`,
        [userId, dto.subject.trim(), dto.orderId ?? null],
      );
      const [message] = await m.query(
        `INSERT INTO identity.support_message(ticket_id,sender_user_id,message) VALUES($1,$2,$3) RETURNING id,message,created_at AS "createdAt"`,
        [ticket.id, userId, dto.message.trim()],
      );
      return { ...ticket, message };
    });
  }
  async listTickets(
    userId: string,
    query: { status?: string; page?: number; limit?: number },
  ) {
    const page = query.page ?? 1,
      limit = query.limit ?? 20,
      params: unknown[] = [userId];
    let where = 'user_id=$1';
    if (query.status) {
      params.push(query.status);
      where += ` AND status=$${params.length}`;
    }
    const [count] = await this.dataSource.query(
      `SELECT COUNT(*)::int total FROM identity.support_ticket WHERE ${where}`,
      params,
    );
    const rows = await this.dataSource.query(
      `SELECT id,subject,order_id AS "orderId",status,created_at AS "createdAt",updated_at AS "updatedAt" FROM identity.support_ticket WHERE ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit],
    );
    const total = Number(count?.total ?? 0);
    return {
      items: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
  async getTicket(userId: string, id: string) {
    const [ticket] = await this.dataSource.query(
      `SELECT id,subject,order_id AS "orderId",status,created_at AS "createdAt",updated_at AS "updatedAt" FROM identity.support_ticket WHERE id=$1 AND user_id=$2`,
      [id, userId],
    );
    if (!ticket) throw new BadRequestException('Murojaat topilmadi');
    ticket.messages = await this.dataSource.query(
      `SELECT id,sender_user_id AS "senderUserId",message,created_at AS "createdAt" FROM identity.support_message WHERE ticket_id=$1 ORDER BY created_at`,
      [id],
    );
    return ticket;
  }
  async addTicketMessage(userId: string, id: string, message: string) {
    await this.getTicket(userId, id);
    const [row] = await this.dataSource.query(
      `INSERT INTO identity.support_message(ticket_id,sender_user_id,message) VALUES($1,$2,$3) RETURNING id,message,created_at AS "createdAt"`,
      [id, userId, message.trim()],
    );
    await this.dataSource.query(
      `UPDATE identity.support_ticket SET updated_at=now() WHERE id=$1`,
      [id],
    );
    return row;
  }

  /** BE-06: SMS kod bilan kirish va ro‘yxat ham shu sessiyani ochadi (`AffiliateAuthService`); BE-26: 2FA tasdig‘idan
   * keyin ham (`TwoFactorService`). */
  async buildAuthResult(
    user: User,
    opts: {
      mfa?: boolean;
      /** BE-25 (FE-15 §7): qurilma (IP, User-Agent) — admin kartasidagi «Faol sessiyalar». */
      client?: unknown;
      /** Refresh: shu qurilmaning oilasi va kirgan payti; yo‘q — yangi kirish (yangi oila). */
      family?: { id: string; startedAt: Date };
    } = {},
  ) {
    // BE-78 (DZ-11): ruxsatsiz operatorga telefon yoki planshetda sessiya ochilmaydi (kirish, kod, refresh) — 403
    assertRemoteAllowed(
      user,
      (opts.client as AuthClientInfo | undefined)?.remote,
    );
    const sessionId = randomUUID();
    const familyId = opts.family?.id ?? sessionId;
    // BE-05: tokenda do‘kon (shopId) yo‘q — sotuvchi, optovik va xodim o‘z ID si (`sub`) bo‘yicha.
    // BE-26: `mfa` — sessiya 2FA dan o‘tib ochilgan; refresh shu belgini olib yuradi.
    // BE-25 (FE-15 §7): `sid` — qurilma (oila) ID si: admin shu sessiyani tugatsa access token ham darhol 401.
    const payload = {
      sub: user.id,
      role: user.role,
      authVersion: user.authVersion ?? 1,
      sid: familyId,
      ...(opts.mfa ? { mfa: true } : {}),
    };
    const accessToken = this.jwt.sign(payload, {
      expiresIn: this.config.get<string>('JWT_EXPIRES_IN', '1h') as any,
    });
    const refreshToken = this.jwt.sign(
      { ...payload, jti: sessionId },
      {
        secret: this.config.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: this.config.get<string>(
          'JWT_REFRESH_EXPIRES_IN',
          '7d',
        ) as any,
      },
    );
    const decoded = this.jwt.decode(refreshToken) as { exp: number };
    const client = normalizeClient(opts.client);
    const session = this.sessions.create({
      id: sessionId,
      userId: user.id,
      tokenHash: this.hashToken(refreshToken),
      expiresAt: new Date(decoded.exp * 1000),
      revokedAt: null,
      familyId,
      startedAt: opts.family?.startedAt ?? new Date(),
      ...client,
      endedAt: null,
    });
    // BE-94: operator yangi qurilmada kirsa — oldingi qurilmalari shu tranzaksiyada tugatiladi (refresh — o‘sha oila)
    if (!opts.family && isSingleDeviceRole(user.role))
      await this.dataSource.transaction(async (m) => {
        await m.getRepository(AuthSession).save(session);
        await endOtherDevices(m, user.id, familyId, client.ip);
      });
    else await this.sessions.save(session);
    return { user: this.sanitize(user), accessToken, refreshToken };
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private sanitize(user: User) {
    const {
      passwordHash,
      smsOffPasswordAt,
      accountOpenedAt,
      freelanceEndedAt, // BE-80
      ...rest
    } = user;
    return {
      ...rest,
      // BE-140: faqat hozirgi rejimda haqiqatan talab qilinsa (SMS yoqiq — doim false)
      mustChangePassword: passwordChangeRequired(
        user,
        smsLoginEnabled(this.config),
      ),
      employment: user.role === Role.OPERATOR_LEAD ? user.employment : null, // BE-80
    };
  }
}
