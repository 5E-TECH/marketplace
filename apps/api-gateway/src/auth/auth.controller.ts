import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Ip,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { AllowAccountGate, AllowStaleToken } from './current-role.guard';
import type { Request, Response } from 'express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiGoneResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ACCESS_TOKEN_COOKIE,
  ACCOUNT_RPC,
  AccountGate,
  AFFILIATE_AUTH_RPC,
  AuthClientInfo,
  isRemoteClient,
  TwoFactorChallengeDto,
  TwoFactorChallengeResultDto,
  TwoFactorEnableDto,
  TwoFactorSetupResultDto,
  TwoFactorVerifyDto,
  AuthErrorResponseDto,
  ChangePasswordDto,
  CurrentUserDto,
  LoginMethodsDto,
  OPERATOR_APPLICATION_RPC,
  OtpPurpose,
  OtpSendResultDto,
  PHONE_CHANGE_MESSAGES,
  RegisterAffiliateDto,
  RegisterOperatorDto,
  RegisterWholesalerDto,
  SendOtpDto,
  VerifyOtpDto,
  AuthUserDto,
  ForgotPasswordDto,
  CurrentUser,
  IgnoreAuthCookie,
  JwtUser,
  LoginDto,
  RefreshTokenDto,
  ResetPasswordDto,
  LoginSuccessResponseDto,
  LogoutSuccessResponseDto,
  Public,
  RegisterDto,
  RmqClient,
  Role,
  UpdateProfileDto,
  VerifyPhoneDto,
  rawResponse,
  readCookie,
  sendRpc,
  WHOLESALER_CABINET_RPC,
} from '@app/common';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  private static readonly REFRESH_COOKIE_NAME = 'refreshToken';
  private static readonly REFRESH_COOKIE_PATH = '/api/v1/auth';
  private static readonly ACCESS_COOKIE_PATH = '/api/v1';
  private static readonly FALLBACK_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly jwt: JwtService,
    @Optional() private readonly config?: ConfigService,
    // BE-30: optovik ro‘yxati optovik yozuvini catalog da ochadi
    @Optional()
    @Inject(RmqClient.CATALOG)
    private readonly catalog?: ClientProxy,
  ) {}

  /**
   * `AUTH_TOKENS_IN_BODY=false` — tokenlar faqat HttpOnly cookie'da. Body'da
   * qolsa XSS `POST /auth/refresh`ni chaqirib access tokenni o'qib olishi
   * mumkin; frontend cookie rejimiga o'tgach o'chiriladi.
   */
  private get tokensInBody(): boolean {
    return String(this.config?.get('AUTH_TOKENS_IN_BODY') ?? true) !== 'false';
  }

  /**
   * Cookie bayroqlari NODE_ENV emas, so'rovning haqiqiy protokoli bo'yicha
   * tanlanadi. Sababi: `Secure` cookie'ni brauzer HTTP orqali umuman
   * saqlamaydi, `SameSite=None` esa `Secure`siz rad etiladi. Domen hali
   * olinmagan va API HTTP orqali ishlayotgan bo'lsa, qat'iy qiymatlar
   * refresh oqimini butunlay ishlamas holga keltirardi.
   *
   * HTTPS'da: `Secure` + `SameSite=None` — boshqa domendagi kabinet ham
   * cookie'ni yubora oladi. HTTP'da: `SameSite=Lax` — port farq qilsa ham
   * brauzer buni bir xil sayt deb hisoblaydi, shuning uchun ishlaydi.
   */
  private static isHttps(request: Request): boolean {
    return request.secure || request.headers['x-forwarded-proto'] === 'https';
  }

  /**
   * Access cookie refresh bilan birga yashaydi (uning `exp`i emas): muddati
   * o'tgan access baribir yuboriladi va guard 401 qaytaradi — frontend xuddi
   * Bearer rejimidagidek refresh qiladi. Aks holda brauzer cookie'ni jim
   * tashlab yuborar, @Public() route'lar esa xaridorni anonim deb bilardi.
   */
  private setAuthCookies(
    request: Request,
    response: Response,
    tokens: { accessToken: string; refreshToken: string },
  ): void {
    const decoded = this.jwt.decode(tokens.refreshToken) as {
      exp?: number;
    } | null;
    const expiresAt = decoded?.exp
      ? decoded.exp * 1000
      : Date.now() + AuthController.FALLBACK_REFRESH_TTL_MS;
    const https = AuthController.isHttps(request);
    const options = {
      httpOnly: true,
      secure: https,
      sameSite: https ? ('none' as const) : ('lax' as const),
      maxAge: Math.max(1, expiresAt - Date.now()),
    };

    response.cookie(AuthController.REFRESH_COOKIE_NAME, tokens.refreshToken, {
      ...options,
      path: AuthController.REFRESH_COOKIE_PATH,
    });
    response.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, {
      ...options,
      path: AuthController.ACCESS_COOKIE_PATH,
    });
  }

  /**
   * BE-25 (FE-15 §7): qurilma — admin kartasidagi «Faol sessiyalar» va «Kirishlar tarixi» uchun identity ga uziladi
   * (IP — `trust proxy` bilan haqiqiy mijoz manzili; identity tozalaydi va qisqartiradi).
   */
  private static clientOf(request: Request): AuthClientInfo {
    const userAgent = request.headers?.['user-agent'];
    return {
      ip: request.ip ?? null,
      userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 512) : null,
      // BE-78 (DZ-11): telefon yoki planshet — ruxsatsiz operatorga sessiya berilmaydi (403)
      ...(isRemoteClient(request.headers) ? { remote: true } : {}),
    };
  }

  private clearAuthCookies(request: Request, response: Response): void {
    const https = AuthController.isHttps(request);
    const options = {
      httpOnly: true,
      secure: https,
      sameSite: https ? ('none' as const) : ('lax' as const),
    };
    response.clearCookie(AuthController.REFRESH_COOKIE_NAME, {
      ...options,
      path: AuthController.REFRESH_COOKIE_PATH,
    });
    response.clearCookie(ACCESS_TOKEN_COOKIE, {
      ...options,
      path: AuthController.ACCESS_COOKIE_PATH,
    });
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  @ApiOperation({
    summary: 'Eski ochiq ro‘yxat (parol bilan) — yopilgan, doim 410 (BE-06)',
    description:
      'Sotuvchi: `POST /auth/otp/send` (REGISTER) → `POST /auth/otp/verify` → `POST /auth/register/affiliate`. ' +
      'Optovik: `POST /auth/register/wholesaler`. Yo‘l frontend shartnoma tekshiruvi uchun qoldirilgan.',
    deprecated: true,
  })
  // FE `contractAssertions.ts` `AuthUserDto` sxemasini tekshiradi — 201 javobi olib tashlangach ham components da qolsin
  @ApiExtraModels(AuthUserDto)
  @ApiBadRequestResponse({
    description:
      'Request body validatsiyadan o‘tmadi (410 dan oldin tekshiriladi)',
    type: AuthErrorResponseDto,
  })
  @ApiGoneResponse({
    description:
      'BUSINESS_RULE_VIOLATION — parol bilan ochiq ro‘yxat yopilgan (identity `auth.register`)',
    type: AuthErrorResponseDto,
  })
  async register(
    @Body() dto: RegisterDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<{
      accessToken: string;
      refreshToken: string;
    }>(this.identity, { cmd: 'auth.register' }, dto);
    this.setAuthCookies(request, response, result);
    if (this.tokensInBody) return result;
    const { accessToken: _access, refreshToken: _refresh, ...rest } = result;
    return rest;
  }

  // ---------------------------------------------------------------- BE-140: kirish rejimi

  @Public()
  @IgnoreAuthCookie()
  @Get('login-methods')
  @ApiOperation({
    summary:
      'Kirish rejimi: sotuvchi va optovik SMS kod bilanmi yoki parol bilan (kirish sahifasi uchun)',
  })
  @ApiOkResponse({ type: LoginMethodsDto })
  loginMethods(): Promise<LoginMethodsDto> {
    return sendRpc(this.identity, { cmd: ACCOUNT_RPC.LOGIN_METHODS }, {});
  }

  // ---------------------------------------------------------------- BE-06: SMS kod (SOT-1, FE-04)

  @Public()
  @IgnoreAuthCookie()
  // IP bo‘yicha cheklov `resend-code` bilan bir xil (SMS pul turadi)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('otp/send')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'SMS kod yuborish: REGISTER — sotuvchi ro‘yxati, LOGIN — sotuvchi va optovik kirishi (kod 5 daqiqa)',
  })
  @ApiOkResponse({ type: OtpSendResultDto })
  @ApiBadRequestResponse({
    description:
      'PHONE_OPERATOR_INVALID — raqam O‘zbekiston mobil operatoriniki emas',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'PHONE_ALREADY_REGISTERED (REGISTER); SMS_LOGIN_DISABLED — SMS kod vaqtincha o‘chiq (BE-140)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({ status: 404, description: 'ACCOUNT_NOT_FOUND (LOGIN)' })
  @ApiResponse({
    status: 423,
    description:
      'OTP_BLOCKED — 3 xatodan keyin 15 daqiqa; `retryAfterSeconds`, `Retry-After`',
  })
  sendOtp(@Body() dto: SendOtpDto): Promise<OtpSendResultDto> {
    return sendRpc(this.identity, { cmd: AFFILIATE_AUTH_RPC.OTP_SEND }, dto);
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'SMS kodni tekshirish: REGISTER → bir martalik `registrationToken`; LOGIN → kirish (`/auth/login` kabi, cookie)',
  })
  @ApiOkResponse({
    schema: {
      example: { registrationToken: 'eyJhbGciOiJIUzI1NiIs…' },
    },
  })
  @ApiBadRequestResponse({
    description: 'OTP_INVALID — kod noto‘g‘ri; `attemptsLeft`',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'SMS_LOGIN_DISABLED — SMS kod vaqtincha o‘chiq (BE-140), kirish `POST /auth/login`',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: 410,
    description: 'OTP_EXPIRED — muddati o‘tgan yoki so‘ralmagan',
  })
  @ApiResponse({
    status: 423,
    description: 'OTP_BLOCKED — `retryAfterSeconds`',
  })
  async verifyOtp(
    @Body() dto: VerifyOtpDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<
      | { registrationToken: string }
      | { accessToken: string; refreshToken: string }
    >(
      this.identity,
      { cmd: AFFILIATE_AUTH_RPC.OTP_VERIFY },
      { ...dto, client: AuthController.clientOf(request) },
    );
    if (dto.purpose === OtpPurpose.REGISTER || 'registrationToken' in result)
      return result;
    this.setAuthCookies(request, response, result);
    return rawResponse({
      accessToken: this.tokensInBody ? result.accessToken : null,
    });
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register/wholesaler')
  @ApiOperation({
    summary:
      'Optovik ro‘yxati (OPT-1): SMS tasdig‘idan keyin rekvizitlar, komissiya shartnomasi va rozilik; sessiya ochiladi, holat PENDING (admin tasdiqlaydi)',
  })
  @ApiCreatedResponse({
    description:
      'profileCompleted false — foydalanuvchi yaratildi, optovik yozuvi ochilmadi (masalan, STIR band): kabinetda POST /wholesaler/profile',
    schema: {
      example: {
        accessToken: null,
        profileCompleted: true,
        profileError: null,
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'OFFER_NOT_ACCEPTED — shartnoma yoki rozilikning joriy versiyasi qabul qilinmagan',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'PHONE_ALREADY_REGISTERED; shartnoma matni hali e’lon qilinmagan; SMS_LOGIN_DISABLED (BE-140)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: 410,
    description: 'REGISTRATION_EXPIRED — telefonni qayta tasdiqlang',
  })
  async registerWholesaler(
    @Body() dto: RegisterWholesalerDto,
    @Ip() ip: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { registrationToken, contractVersion, consentVersion, ...profile } =
      dto;
    // avval SMS token (identity tekshiradi) — STIR bandligini tokensiz so‘rab bo‘lmasin
    const result = await sendRpc<{
      accessToken: string;
      refreshToken: string;
      user: { id: string | number; phone: string };
    }>(
      this.identity,
      { cmd: WHOLESALER_CABINET_RPC.REGISTER_USER },
      {
        dto: {
          registrationToken,
          contractVersion,
          consentVersion,
          name: profile.name,
        },
        ip: ip ?? null,
      },
    );
    this.setAuthCookies(request, response, result);
    // optovik yozuvi ochilmasa (STIR band va h.k.) — sessiya baribir beriladi, kabinetda POST /wholesaler/profile
    let profileError: string | null = null;
    try {
      await sendRpc(
        this.catalog!,
        { cmd: WHOLESALER_CABINET_RPC.SELF_REGISTER },
        {
          ...profile,
          ownerUserId: String(result.user.id),
          phone: result.user.phone,
          contractVersion,
        },
      );
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      profileError = error.message;
    }
    return rawResponse({
      accessToken: this.tokensInBody ? result.accessToken : null,
      profileCompleted: profileError === null,
      profileError,
    });
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register/affiliate')
  @ApiOperation({
    summary:
      'Sotuvchi ro‘yxati: SMS tasdig‘idan keyin oferta va rozilik versiyasi bilan; sessiya darhol ochiladi',
  })
  @ApiCreatedResponse({ schema: { example: { accessToken: null } } })
  @ApiBadRequestResponse({
    description:
      'OFFER_NOT_ACCEPTED — oferta yoki rozilikning joriy versiyasi qabul qilinmagan',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'PHONE_ALREADY_REGISTERED; SMS_LOGIN_DISABLED — ro‘yxat yopiq, hisobni administrator ochadi (BE-140)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: 410,
    description: 'REGISTRATION_EXPIRED — telefonni qayta tasdiqlang',
  })
  async registerAffiliate(
    @Body() dto: RegisterAffiliateDto,
    @Ip() ip: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<{ accessToken: string; refreshToken: string }>(
      this.identity,
      { cmd: AFFILIATE_AUTH_RPC.REGISTER },
      { dto, ip: ip ?? null },
    );
    this.setAuthCookies(request, response, result);
    return rawResponse({
      accessToken: this.tokensInBody ? result.accessToken : null,
    });
  }

  /** BE-80: uydan ishlaydigan (YaTT) operator — hisob tasdiqlanmagan holda ochiladi. */
  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register/operator')
  @ApiOperation({
    summary:
      'YaTT operator ro‘yxati: SMS tasdig‘idan keyin operator ofertasi va rozilik versiyasi bilan',
    description:
      'Sessiya darhol ochiladi, lekin faqat ariza uchun: YaTT ma’lumoti `POST /operator/application` bilan yuboriladi, admin ' +
      'tasdiqlamaguncha boshqa yo‘llar 403 `OPERATOR_NOT_APPROVED`. Keyingi kirish — SMS kod bilan (`LOGIN`).',
  })
  @ApiCreatedResponse({ schema: { example: { accessToken: null } } })
  @ApiBadRequestResponse({
    description:
      'OFFER_NOT_ACCEPTED — oferta yoki rozilikning joriy versiyasi qabul qilinmagan',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'PHONE_ALREADY_REGISTERED; OFFER_NOT_ACCEPTED — operator ofertasi hali e’lon qilinmagan; SMS_LOGIN_DISABLED — SMS kod ' +
      'vaqtincha o‘chiq (BE-140)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: 410,
    description: 'REGISTRATION_EXPIRED — telefonni qayta tasdiqlang',
  })
  async registerOperator(
    @Body() dto: RegisterOperatorDto,
    @Ip() ip: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<{ accessToken: string; refreshToken: string }>(
      this.identity,
      { cmd: OPERATOR_APPLICATION_RPC.REGISTER },
      { dto, ip: ip ?? null, client: AuthController.clientOf(request) },
    );
    this.setAuthCookies(request, response, result);
    return rawResponse({
      accessToken: this.tokensInBody ? result.accessToken : null,
    });
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  @ApiOperation({
    summary: 'Telefon va parol orqali tizimga kirish',
    description:
      'Xodimlar — doim. Sotuvchi va optovik — faqat SMS kod o‘chiq rejimda (`GET /auth/login-methods` → ' +
      '`smsLogin: false`, BE-140); javobda `mustChangePassword: true` bo‘lsa — avval `POST /auth/password/change`.',
  })
  @ApiCreatedResponse({
    description:
      'Login muvaffaqiyatli; access token body’da va HttpOnly accessToken ' +
      'cookie’da, refresh token HttpOnly cookie’da qaytarildi',
    type: LoginSuccessResponseDto,
    headers: {
      'Set-Cookie': {
        description: 'HttpOnly accessToken va refreshToken cookie',
        schema: { type: 'string' },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Request body validatsiyadan o‘tmadi',
    type: AuthErrorResponseDto,
  })
  @ApiUnauthorizedResponse({
    description:
      'Telefon yoki parol xato (raqam ro‘yxatda bo‘lmasa ham shu javob)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: 429,
    description:
      'RATE_LIMITED — IP dan daqiqada 5 tadan ortiq urinish; SMS o‘chiq rejimda raqam bo‘yicha ketma-ket 10 xato → 15 ' +
      'daqiqa (`retryAfterSeconds`, `Retry-After`)',
  })
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<
      | {
          user?: { mustChangePassword?: boolean };
          accessToken: string;
          refreshToken: string;
        }
      | TwoFactorChallengeResultDto
    >(
      this.identity,
      { cmd: 'auth.login' },
      { ...dto, client: AuthController.clientOf(request) },
    );

    // BE-26: admin va moliya (ADMIN_2FA=on) — sessiya yo‘q, keyingi qadam 2FA kodi; cookie yozilmaydi
    if ('challengeToken' in result) return rawResponse(result);
    this.setAuthCookies(request, response, result);
    return rawResponse({
      ...(this.tokensInBody ? { accessToken: result.accessToken } : {}),
      // BE-140: vaqtinchalik parol — frontend parolni almashtirish oynasini ochadi
      ...(result.user?.mustChangePassword ? { mustChangePassword: true } : {}),
    });
  }

  /**
   * BE-140: har kim o‘z parolini hozirgi parol bilan almashtiradi (vaqtinchalik parolni — majburiy) — hamma rol uchun
   * yagona yo‘l. Hamma qurilmadagi sessiyalar yopiladi, shu qurilmaga yangisi beriladi — qayta kirish shart emas.
   */
  @ApiBearerAuth()
  @AllowAccountGate(
    AccountGate.PASSWORD_CHANGE_REQUIRED,
    AccountGate.OFFER_NOT_ACCEPTED,
    AccountGate.OPERATOR_NOT_APPROVED,
  )
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password/change')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Parolni almashtirish (xodim — doim; sotuvchi, optovik va YaTT operator — SMS kod o‘chiq rejimda) — boshqa ' +
      'sessiyalar yopiladi, bu qurilma yangi token oladi',
  })
  @ApiOkResponse({
    description:
      'Yangi tokenlar `POST /auth/login` dagi kabi (HttpOnly cookie; `accessToken` body’da — sozlamaga qarab)',
    type: LoginSuccessResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'Hozirgi parol noto‘g‘ri — `details[currentPassword]`; yangi parol qisqa, uzun yoki hozirgisi bilan bir xil — ' +
      '`details[newPassword]`',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'SMS_LOGIN_ENABLED — SMS kod yoqiq, sotuvchi, optovik va YaTT operatorda parol ishlatilmaydi; CONFLICT — parol shu orada o‘zgargan (qayta kiring)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: 429,
    description:
      'RATE_LIMITED — ketma-ket 10 noto‘g‘ri hozirgi parol → 15 daqiqa (`retryAfterSeconds`)',
  })
  async changePassword(
    @CurrentUser() user: JwtUser,
    @Body() dto: ChangePasswordDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<{ accessToken: string; refreshToken: string }>(
      this.identity,
      { cmd: ACCOUNT_RPC.PASSWORD_CHANGE },
      {
        ...dto,
        userId: user.sub,
        mfa: user.mfa === true,
        client: AuthController.clientOf(request),
      },
    );
    this.setAuthCookies(request, response, result);
    return rawResponse(
      this.tokensInBody ? { accessToken: result.accessToken } : {},
    );
  }

  // ---------------------------------------------------------------- BE-26: xodim 2FA (TOTP)

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/setup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '2FA ni ulash: QR uchun sir va otpauth havola (parol bosqichidagi challengeToken bilan)',
  })
  @ApiOkResponse({ type: TwoFactorSetupResultDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiConflictResponse({
    description: '2FA allaqachon ulangan',
    type: AuthErrorResponseDto,
  })
  setupTwoFactor(
    @Body() dto: TwoFactorChallengeDto,
  ): Promise<TwoFactorSetupResultDto> {
    return sendRpc(this.identity, { cmd: 'auth.2fa.setup' }, dto);
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/enable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '2FA ni yoqish: birinchi kod → bir martalik tiklash kodlari (faqat shu javobda) va sessiya',
  })
  @ApiOkResponse({
    schema: { example: { recoveryCodes: ['K7QM2XPA4D'], accessToken: null } },
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  async enableTwoFactor(
    @Body() dto: TwoFactorEnableDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<{
      recoveryCodes: string[];
      accessToken: string;
      refreshToken: string;
    }>(
      this.identity,
      { cmd: 'auth.2fa.enable' },
      { ...dto, client: AuthController.clientOf(request) },
    );
    this.setAuthCookies(request, response, result);
    return rawResponse({
      recoveryCodes: result.recoveryCodes,
      accessToken: this.tokensInBody ? result.accessToken : null,
    });
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kirish: 2FA kodi yoki tiklash kodi → sessiya (3 xato → 15 daqiqa blok)',
  })
  @ApiOkResponse({ schema: { example: { accessToken: null } } })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  async verifyTwoFactor(
    @Body() dto: TwoFactorVerifyDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc<{ accessToken: string; refreshToken: string }>(
      this.identity,
      { cmd: 'auth.2fa.verify' },
      { ...dto, client: AuthController.clientOf(request) },
    );
    this.setAuthCookies(request, response, result);
    return rawResponse({
      accessToken: this.tokensInBody ? result.accessToken : null,
    });
  }

  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sessiyani yangilash (refresh token cookie’dan yoki body’dan)',
  })
  @ApiOkResponse({
    description:
      'Yangi tokenlar HttpOnly cookie’da; access token body’da ham (sukut), `AUTH_TOKENS_IN_BODY=false` bo‘lsa — `{}`',
    type: LoginSuccessResponseDto,
    headers: {
      'Set-Cookie': {
        description: 'HttpOnly accessToken va refreshToken cookie',
        schema: { type: 'string' },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description:
      'Refresh token yaroqsiz yoki muddati o‘tgan (cookie’lar tozalanadi)',
    type: AuthErrorResponseDto,
  })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookie = readCookie(req.headers, AuthController.REFRESH_COOKIE_NAME);
    let result: { accessToken: string; refreshToken: string };
    try {
      result = await sendRpc(
        this.identity,
        { cmd: 'auth.refresh' },
        {
          refreshToken: dto.refreshToken ?? cookie ?? '',
          client: AuthController.clientOf(req),
        },
      );
    } catch (error) {
      // HttpOnly cookie'ni JS o'chira olmaydi. Refresh o'lgan bo'lsa eski
      // access cookie har so'rovda 401 berib qolmasligi uchun shu yerda tozalaymiz.
      this.clearAuthCookies(req, res);
      throw error;
    }
    this.setAuthCookies(req, res, result);
    return rawResponse(
      this.tokensInBody ? { accessToken: result.accessToken } : {},
    );
  }
  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Parolni tiklash kodi (SMS)' })
  @ApiOkResponse({
    description:
      'Kod SMS da yuborildi (`expiresIn` — soniya). Raqam ro‘yxatda bo‘lmasa ham javob bir xil — raqamlar tekshirib chiqilmasin',
    schema: { example: { sent: true, expiresIn: 300 } },
  })
  @ApiConflictResponse({
    description:
      'SMS_LOGIN_DISABLED — SMS kod vaqtincha o‘chiq, parolni administrator tiklaydi (BE-140; hamma raqamga bir xil)',
    type: AuthErrorResponseDto,
  })
  forgot(@Body() dto: ForgotPasswordDto) {
    return sendRpc(this.identity, { cmd: 'auth.forgot-password' }, dto);
  }
  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'SMS kodi bilan yangi parol o‘rnatish' })
  @ApiOkResponse({
    description: 'Parol yangilandi, eski sessiyalar bekor',
    schema: { example: { reset: true } },
  })
  @ApiConflictResponse({
    description: 'SMS_LOGIN_DISABLED — SMS kod vaqtincha o‘chiq (BE-140)',
    type: AuthErrorResponseDto,
  })
  reset(@Body() dto: ResetPasswordDto) {
    return sendRpc(this.identity, { cmd: 'auth.reset-password' }, dto);
  }
  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('verify-phone')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Telefon raqamini SMS kodi bilan tasdiqlash' })
  @ApiOkResponse({ schema: { example: { verified: true } } })
  verify(@Body() dto: VerifyPhoneDto) {
    return sendRpc(this.identity, { cmd: 'auth.verify-phone' }, dto);
  }
  @Public()
  @IgnoreAuthCookie()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('resend-code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Telefonni tasdiqlash kodini qayta yuborish' })
  @ApiOkResponse({
    description:
      'Kod SMS da yuborildi (`expiresIn` — soniya). Raqam ro‘yxatda bo‘lmasa ham javob bir xil — raqamlar tekshirib chiqilmasin',
    schema: { example: { sent: true, expiresIn: 300 } },
  })
  resend(@Body() dto: ForgotPasswordDto) {
    return sendRpc(this.identity, { cmd: 'auth.resend-code' }, dto);
  }
  @Get('sessions')
  @ApiOperation({ summary: 'Mening sessiyalarim (yangisi tepada)' })
  @ApiOkResponse({
    description:
      '`active` — bekor qilinmagan va muddati o‘tmagan; `current` hozircha har doim false',
    schema: {
      example: [
        {
          id: '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60',
          createdAt: '2026-12-01T08:00:00.000Z',
          expiresAt: '2026-12-08T08:00:00.000Z',
          current: false,
          active: true,
        },
      ],
    },
  })
  sessions(@CurrentUser() user: JwtUser) {
    return sendRpc(
      this.identity,
      { cmd: 'auth.sessions.list' },
      { userId: user.sub },
    );
  }
  @Delete('sessions/:id')
  @ApiOperation({ summary: 'Sessiyani bekor qilish' })
  @ApiOkResponse({
    schema: {
      example: { id: '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60', revoked: true },
    },
  })
  @ApiBadRequestResponse({
    description:
      'ID UUID emas, sessiya topilmadi yoki allaqachon bekor qilingan',
    type: AuthErrorResponseDto,
  })
  revoke(
    @CurrentUser() user: JwtUser,
    // sessiya ID si — UUID (auth_session.id); boshqa qiymat bazada 22P02 (500) berardi
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return sendRpc(
      this.identity,
      { cmd: 'auth.sessions.revoke' },
      { userId: user.sub, sessionId: id },
    );
  }

  @ApiBearerAuth()
  @AllowAccountGate(
    AccountGate.PASSWORD_CHANGE_REQUIRED,
    AccountGate.OFFER_NOT_ACCEPTED,
    AccountGate.OPERATOR_NOT_APPROVED,
  )
  @Get('me')
  @ApiOperation({ summary: 'Joriy foydalanuvchini olish' })
  @ApiOkResponse({ type: CurrentUserDto })
  me(@CurrentUser() user: JwtUser) {
    return sendRpc(this.identity, { cmd: 'auth.me' }, { userId: user.sub });
  }

  @ApiBearerAuth()
  @Patch('profile')
  @ApiOperation({
    summary:
      'Joriy foydalanuvchi o‘z profilini yangilashi (parol — `POST /auth/password/change`)',
    description:
      'Xodim kirish raqamini (`phone`) almashtirsa — `currentPassword` shart; hozirgi raqam qaytarib yuborilsa parol ' +
      'so‘ralmaydi. Sessiyalar yopilmaydi, token o‘zgarmaydi. BE-90 (OPR-10): `language` (uz | ru) — operator keyingi ' +
      'lid kartasida shu tildagi offer skriptini oladi',
  })
  @ApiOkResponse({
    description: 'Yangilangan profil (parol xeshi qaytmaydi)',
    type: CurrentUserDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Maydon noto‘g‘ri; `password` yuborilsa (har qanday rol) — `details[password]`, hech narsa saqlanmaydi: parol ' +
      'faqat `POST /auth/password/change` bilan, hozirgi parol so‘raladi (BE-140). Xodim boshqa `phone` yuborsa-yu ' +
      '`currentPassword` yo‘q yoki noto‘g‘ri bo‘lsa — `details[currentPassword]`, hech narsa saqlanmaydi',
  })
  @ApiUnauthorizedResponse({
    description:
      'Token yaroqsiz; boshqa `phone` — ADMIN_2FA yoqiq, sessiya esa 2FA siz ochilgan («2FA kerak — qayta kiring»)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'Optovik (WHOLESALER) `phone` yuborsa — kirish raqami faqat ' +
      '`POST /wholesaler/profile/phone-change` (SMS kod) bilan almashtiriladi; sotuvchi yoki YaTT operator hozirgisidan ' +
      'boshqa `phone` yuborsa — raqam hozircha almashtirilmaydi, administratorga murojaat',
  })
  @ApiConflictResponse({
    description:
      'CONFLICT — raqam band; yoki raqam, parol, rol shu orada o‘zgargan (sahifani yangilab, qayta urining). ' +
      'SMS_LOGIN_DISABLED — SMS kod o‘chiq rejimda sotuvchi yoki YaTT operator boshqa `phone` yuborsa (BE-140)',
    type: AuthErrorResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'RATE_LIMITED — ketma-ket 10 noto‘g‘ri hozirgi parol → 15 daqiqa (`retryAfterSeconds`); hisob ' +
      '`POST /auth/password/change` bilan umumiy',
  })
  updateProfile(
    @CurrentUser() user: JwtUser,
    @Body() dto: UpdateProfileDto,
    @Ip() ip?: string,
  ) {
    // BE-25 13-tur: optovik kirish raqamini faqat `POST /wholesaler/profile/phone-change` (yangi raqamga SMS kod) bilan
    // almashtiradi — bu yerda kodsiz almashtirilsa, o‘g‘irlangan sessiya bank hisobini ham o‘zgartira olardi
    if (user.role === Role.WHOLESALER && dto.phone !== undefined)
      throw new ForbiddenException(PHONE_CHANGE_MESSAGES.VIA_PROFILE);
    return sendRpc(
      this.identity,
      { cmd: 'auth.profile.update' },
      { userId: user.sub, dto, mfa: user.mfa === true, ip: ip ?? null },
    );
  }

  @ApiBearerAuth()
  @Post('logout')
  @AllowStaleToken() // BE-05: bloklangan foydalanuvchi ham chiqib, cookie'larini tozalaydi
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh tokenni bekor qilib tizimdan chiqish' })
  @ApiOkResponse({
    description:
      'Logout bajarildi va foydalanuvchining barcha refresh sessiyalari bekor qilindi',
    type: LogoutSuccessResponseDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Access token yaroqsiz',
    type: AuthErrorResponseDto,
  })
  async logout(
    @CurrentUser() user: JwtUser,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await sendRpc(
      this.identity,
      { cmd: 'auth.logout' },
      {
        userId: user.sub,
      },
    );
    this.clearAuthCookies(request, response);
    return result;
  }
}
