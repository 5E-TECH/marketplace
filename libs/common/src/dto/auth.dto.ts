import {
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Role } from '../enums';
import { SupervisorTeamRefDto } from './operator-team.dto';
import { AdminUserBlockInfoDto } from './admin-user-security.dto';
import { UserLanguage } from './user-names.dto';
import { OperatorEmployment } from './operator-application.dto';

const PHONE_REGEX = /^\+998\d{9}$/;
const PHONE_MSG = { message: "phone +998XXXXXXXXX formatida bo'lishi kerak" };

export class RegisterDto {
  @ApiProperty({ example: 'Akmal' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name: string;

  @ApiProperty({ example: '+998901112233' })
  @Matches(PHONE_REGEX, PHONE_MSG)
  phone: string;

  @ApiProperty({ example: 'Secret123', minLength: 8 })
  @IsString()
  @MinLength(8)
  password: string;

  @ApiPropertyOptional({ example: 'akmal@example.com' })
  @IsOptional()
  @IsEmail()
  email?: string;

  // BE-05: ochiq ro‘yxat faqat sotuvchi uchun (T01:140 — mijoz foydalanuvchi emas). Optovikni admin kiritadi
  // (BE-07), xodimlarni SUPERADMIN jamoa bo‘limida yaratadi. Boshqa rol berilsa — 400.
  @ApiPropertyOptional({ enum: [Role.AFFILIATE], default: Role.AFFILIATE })
  @IsOptional()
  @IsIn([Role.AFFILIATE])
  role?: Role.AFFILIATE;
}

export class LoginDto {
  @ApiProperty({
    example: '+998900000000',
    description: 'Ro‘yxatdan o‘tgan telefon raqami',
  })
  @Matches(PHONE_REGEX, PHONE_MSG)
  phone: string;

  @ApiProperty({
    example: '0990',
    description: 'Development SELLER paroli',
  })
  @IsString()
  password: string;
}

export class RefreshTokenDto {
  @ApiPropertyOptional({
    description: 'Cookie ishlatilmasa refresh token body orqali yuboriladi',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: '+998901112233' })
  @Matches(PHONE_REGEX, PHONE_MSG)
  phone: string;
}

export class ResetPasswordDto extends ForgotPasswordDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/, { message: 'code 6 xonali bo‘lishi kerak' })
  code: string;

  @ApiProperty({ example: 'NewSecret123', minLength: 8 })
  @IsString()
  @MinLength(8)
  newPassword: string;
}

export class VerifyPhoneDto extends ForgotPasswordDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/, { message: 'code 6 xonali bo‘lishi kerak' })
  code: string;
}

/** Barcha autentifikatsiyalangan rollar uchun o'z profilini tahrirlash DTO'si. */
export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Ali Valiyev' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({
    example: '+998901234567',
    description:
      'Kirish raqami. Hozirgisidan boshqa bo‘lsa — `currentPassword` shart (xodim); hozirgisi bilan bir xil — ' +
      'o‘zgarish emas, parol so‘ralmaydi',
  })
  @IsOptional()
  @Matches(PHONE_REGEX, PHONE_MSG)
  phone?: string;

  @ApiPropertyOptional({
    example: 'Xodim-Parol-2026',
    maxLength: 255,
    description:
      'Hozirgi parol — faqat `phone` hozirgisidan boshqa bo‘lsa kerak; qolgan hollarda e’tiborsiz (tekshirilmaydi)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  currentPassword?: string;

  @ApiPropertyOptional({ example: 'https://cdn.example.com/avatar.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  avatarUrl?: string;

  // Yopiq, lekin DTO da qoldi: eski frontend «property password should not exist» emas, aniq xabar oladi
  @ApiPropertyOptional({
    example: '1234',
    minLength: 4,
    deprecated: true,
    description:
      'Yopiq: yuborilsa — 400 `details[password]`, parol faqat `POST /auth/password/change` bilan (hozirgi parol kerak). ' +
      'Bo‘sh qiymat e’tiborsiz',
  })
  @Transform(({ value }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @IsOptional()
  @IsString()
  @MinLength(4)
  password?: string;

  @ApiPropertyOptional({
    enum: UserLanguage,
    example: UserLanguage.RU,
    description:
      'BE-90 (OPR-10): profil tili — operator lid kartasida shu tildagi offer skriptini oladi (rus skripti bo‘sh — o‘zbekcha)',
  })
  @IsOptional()
  @IsEnum(UserLanguage)
  language?: UserLanguage;
}

export class AuthUserDto {
  @ApiProperty({ example: '42' })
  id: string;

  @ApiProperty({ enum: Role, example: Role.AFFILIATE })
  role: Role;

  @ApiProperty({ example: 'Akmal' })
  name: string;

  @ApiProperty({ example: '+998901112233' })
  phone: string;

  @ApiProperty({
    example: 'akmal@example.com',
    nullable: true,
    type: String,
  })
  email: string | null;

  @ApiProperty({ example: null, nullable: true, type: String })
  avatarUrl: string | null;

  @ApiProperty({ example: true })
  isActive: boolean;

  @ApiProperty({ example: false })
  isDeleted: boolean;

  @ApiProperty({
    enum: UserLanguage,
    example: UserLanguage.UZ,
    description:
      'BE-90 (OPR-10): profil tili (sukut uz) — operator lid kartasidagi offer skripti shu tilda',
  })
  language: UserLanguage;

  @ApiProperty({ example: '2026-07-25T10:00:00.000Z', format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ example: '2026-07-25T10:00:00.000Z', format: 'date-time' })
  updatedAt: Date;
}

/**
 * BE-25 TC3: admin foydalanuvchi kartasi — identity `adminGetUser`/`setBlocked` qaytaradigan shakl (parol xeshisiz
 * foydalanuvchi qatori). Rol o‘zgartirish (`updateRole`) qisqa ko‘rinish qaytaradi — controllerdagi misol.
 */
export class AdminUserDto extends AuthUserDto {
  @ApiProperty({ example: 'Akmal', nullable: true, type: String })
  firstName: string | null;
  @ApiProperty({ example: 'Karimov', nullable: true, type: String })
  lastName: string | null;
  @ApiProperty({ example: false, description: 'Bloklangan — hamma token 401' })
  isBlocked: boolean;
  @ApiProperty({
    example: 3,
    description:
      'Token versiyasi: blok yoki rol o‘zgarsa oshadi (eski tokenlar bekor)',
  })
  authVersion: number;
  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    format: 'date-time',
    description: '2FA ulangan vaqt (BE-26); ulanmagan — null',
  })
  totpEnabledAt: Date | null;
  @ApiProperty({
    example: false,
    description:
      'BE-140: sotuvchi yoki optovik vaqtinchalik parolni hali almashtirmagan — `POST /auth/password/change` gacha boshqa ' +
      'yo‘llar 403 `PASSWORD_CHANGE_REQUIRED`. SMS kod yoqiq rejimda doim false',
  })
  mustChangePassword: boolean;
  @ApiProperty({
    enum: OperatorEmployment,
    example: null,
    nullable: true,
    description:
      'BE-80: faqat OPERATOR_LEAD da (boshqa rolda null). `FREELANCE` — YaTT operator; `isActive: false` bo‘lsa arizasi ' +
      'tasdiqlanmagan — `/operator/application` dan boshqa yo‘llar 403 `OPERATOR_NOT_APPROVED`',
  })
  employment: OperatorEmployment | null;
  @ApiPropertyOptional({
    type: () => SupervisorTeamRefDto,
    nullable: true,
    description:
      'BE-55: faqat OPERATOR_LEAD da — operatorlar jamoasi va nazoratchisi; null — jamoasiz',
  })
  team?: SupervisorTeamRefDto | null;
  @ApiPropertyOptional({
    type: () => AdminUserBlockInfoDto,
    nullable: true,
    description:
      'BE-25 (FE-15 §5): bloklangan bo‘lsa — oxirgi `user.block` audit yozuvi (vaqt, kim, sabab); bloklanmagan — null',
  })
  block?: AdminUserBlockInfoDto | null;
}

/**
 * BE-25 (QA 2026-11-23, 2-tur): `GET /auth/me` va `PATCH /auth/profile` — identity `sanitize(user)` (parol xeshisiz
 * foydalanuvchi qatori; maydonlar admin kartasi bilan bir xil). `team` (BE-55) va `block` (FE-15 §5) faqat admin
 * ro‘yxati va kartasida.
 */
export class CurrentUserDto extends OmitType(AdminUserDto, [
  'team',
  'block',
] as const) {}

export class AuthTokensDto {
  @ApiProperty({ type: AuthUserDto })
  user: AuthUserDto;

  @ApiPropertyOptional({
    description:
      'Himoyalangan endpointlar uchun Bearer access token. ' +
      '`AUTH_TOKENS_IN_BODY=false` bo‘lsa qaytmaydi — faqat HttpOnly cookie’da',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  accessToken?: string;

  @ApiPropertyOptional({
    description:
      'Sessiyani yangilash yoki logout qilish uchun refresh token. ' +
      '`AUTH_TOKENS_IN_BODY=false` bo‘lsa qaytmaydi — faqat HttpOnly cookie’da',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  refreshToken?: string;
}

export class AuthSuccessResponseDto {
  @ApiProperty({ example: 201 })
  statusCode: number;

  @ApiProperty({ example: 'OK' })
  message: string;

  @ApiProperty({ type: AuthTokensDto })
  data: AuthTokensDto;
}

export class LoginSuccessResponseDto {
  @ApiPropertyOptional({
    example: true,
    description:
      'BE-140: faqat `POST /auth/login` da va faqat true — vaqtinchalik parol, avval `POST /auth/password/change`',
  })
  mustChangePassword?: boolean;

  @ApiPropertyOptional({
    description:
      'Himoyalangan endpointlar uchun Bearer access token. ' +
      '`AUTH_TOKENS_IN_BODY=false` bo‘lsa qaytmaydi — faqat HttpOnly cookie’da',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  accessToken?: string;
}

export class LogoutSuccessResponseDto {
  @ApiProperty({ example: 200 })
  statusCode: number;

  @ApiProperty({ example: 'OK' })
  message: string;

  @ApiProperty({
    description: 'Logout muvaffaqiyatli bajarilganda data null bo‘ladi',
    type: 'object',
    properties: {},
    example: null,
    nullable: true,
  })
  data: null;
}

export class ApiErrorDetailDto {
  @ApiProperty({ example: '' })
  field: string;

  @ApiProperty({ example: 'phone +998XXXXXXXXX formatida bo‘lishi kerak' })
  error: string;
}

export class AuthErrorResponseDto {
  @ApiProperty({ example: 400 })
  statusCode: number;

  @ApiProperty({
    oneOf: [
      { type: 'string', example: 'Telefon yoki parol xato' },
      {
        type: 'array',
        items: { type: 'string' },
        example: ['password must be longer than or equal to 8 characters'],
      },
    ],
  })
  message: string | string[];

  @ApiProperty({ example: 'VALIDATION_ERROR' })
  errorCode: string;

  @ApiPropertyOptional({ type: [ApiErrorDetailDto] })
  details?: ApiErrorDetailDto[];
}
