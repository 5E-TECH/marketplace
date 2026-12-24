import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NoNulChar } from './admin-stream.dto';
import { trimLeadText } from './lead.dto';

// BE-25 (FE-15 §5–§7, §9): xodim kartasidagi xavfsizlik bloklari — faol sessiyalar, kirishlar tarixi, admin parolni
// tiklaydi, blok va 2FA tiklash sababi. Yo‘llar va maydon nomlari frontend taklifi bo‘yicha
// (docs/api-taklif/fe-15-admin-foydalanuvchilar.md); qarorlar — docs/BE-25-FE15-SESSIYALAR.md.

/** identity-service RPC lari (gateway `admin/users/:id/sessions|logins|password/reset`). */
export const ADMIN_USER_SECURITY_RPC = {
  SESSIONS_LIST: 'identity.user.sessions.admin-list',
  SESSION_END: 'identity.user.sessions.admin-end',
  SESSIONS_END_ALL: 'identity.user.sessions.admin-end-all',
  LOGINS: 'identity.user.logins.admin-list',
  PASSWORD_RESET: 'identity.user.password.admin-reset',
} as const;

/** Gateway so‘rovdan oladi: kirish va sessiya jurnali uchun (identity ichida qisqartiriladi). */
export interface AuthClientInfo {
  ip?: string | null;
  userAgent?: string | null;
  /** BE-78 (DZ-11): so‘rov telefon yoki planshetdan (`isRemoteClient`) — ruxsatsiz operatorga sessiya berilmaydi. */
  remote?: boolean;
}

/** Kirish urinishining natijasi (FE `LoginOutcome`). */
export enum LoginOutcome {
  SUCCESS = 'SUCCESS',
  WRONG_PASSWORD = 'WRONG_PASSWORD',
  WRONG_CODE = 'WRONG_CODE',
  /** Parol (yoki kod) to‘g‘ri, lekin hisob bloklangan. */
  BLOCKED = 'BLOCKED',
}

/** Kirish usuli (FE `LoginMethod`). */
export enum LoginMethod {
  /** Faqat parol (2FA talab qilinmagan rol). */
  PASSWORD = 'PASSWORD',
  /** Parol + ilovadagi 2FA kodi. */
  PASSWORD_CODE = 'PASSWORD_CODE',
  /** Parol + bir martalik tiklash kodi. */
  RECOVERY_CODE = 'RECOVERY_CODE',
  /** SMS kod (sotuvchi va optovik). */
  SMS = 'SMS',
}

/** Vaqtinchalik parolni yetkazish usuli. */
export enum PasswordDelivery {
  SMS = 'SMS',
  SHOW = 'SHOW',
}

/** Kirishlar tarixi va sessiyalar ro‘yxatining yuqori chegarasi. */
export const ADMIN_USER_LOGINS_MAX = 50;
/** Kirish urinishlari jurnalining saqlanish muddati (kun) [taklif]. */
export const LOGIN_ATTEMPT_RETENTION_DAYS = 90;

export class AdminUserSessionDto {
  @ApiProperty({
    example: '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60',
    description:
      'Sessiya (qurilma) ID si — refresh almashganda o‘zgarmaydi; `DELETE …/sessions/{id}` shu bilan',
  })
  id: string;
  @ApiProperty({
    example: 'Chrome',
    description: 'User-Agent dan; aniqlanmasa — bo‘sh qator',
  })
  browser: string;
  @ApiProperty({
    example: 'Windows',
    description: 'User-Agent dan; aniqlanmasa — bo‘sh qator',
  })
  os: string;
  @ApiProperty({
    example: '203.0.113.31',
    description: 'Oxirgi kirish yoki yangilanish IP si; noma’lum — bo‘sh qator',
  })
  ip: string;
  @ApiProperty({
    example: '2026-12-19T06:10:00.000Z',
    format: 'date-time',
    description: 'Kirgan payt (parol yoki kod bilan)',
  })
  createdAt: Date;
  @ApiProperty({
    example: '2026-12-19T09:40:00.000Z',
    format: 'date-time',
    description:
      'Oxirgi faollik — oxirgi token yangilanishi (access token muddati aniqligida, sukut 1 soat)',
  })
  lastSeenAt: Date;
  @ApiProperty({
    example: false,
    description: 'So‘rayotgan adminning o‘z joriy sessiyasi («shu qurilma»)',
  })
  current: boolean;
}

export class AdminUserSessionEndedDto {
  @ApiProperty({ example: '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60' })
  id: string;
  @ApiProperty({ example: true }) revoked: true;
}

export class AdminUserSessionsEndedDto {
  @ApiProperty({ example: true }) revoked: true;
}

export class AdminUserLoginsQueryDto {
  @ApiPropertyOptional({
    default: 5,
    minimum: 1,
    maximum: ADMIN_USER_LOGINS_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_USER_LOGINS_MAX)
  limit?: number;
}

export class AdminUserLoginDto {
  @ApiProperty({ example: '2026-12-19T06:10:00.000Z', format: 'date-time' })
  at: Date;
  @ApiProperty({ enum: LoginOutcome, example: LoginOutcome.SUCCESS })
  outcome: LoginOutcome;
  @ApiProperty({ enum: LoginMethod, example: LoginMethod.PASSWORD_CODE })
  method: LoginMethod;
  @ApiProperty({ example: 'Chrome' }) browser: string;
  @ApiProperty({ example: 'Windows' }) os: string;
  @ApiProperty({ example: '203.0.113.31' }) ip: string;
}

export class AdminPasswordResetDto {
  @ApiProperty({
    enum: PasswordDelivery,
    description:
      'SMS — vaqtinchalik parol SMS bilan (SMS kanali ulanmagan bo‘lsa parol javobda qaytadi, `smsSent: false`); SHOW — adminga bir marta ko‘rsatiladi',
  })
  @IsEnum(PasswordDelivery, {
    message: 'delivery SMS yoki SHOW bo‘lishi kerak',
  })
  delivery: PasswordDelivery;
}

export class AdminPasswordResetResultDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'q3Vd7mPz1Xk9aB2c',
    description:
      'Vaqtinchalik parol — faqat shu javobda (bazada xeshi). SMS bilan yuborilgan bo‘lsa — null',
  })
  temporaryPassword: string | null;
  @ApiProperty({
    example: false,
    description:
      'true — parol SMS bilan ketdi (ekranda ko‘rsatilmaydi). Hozir har doim false: parol SMS kanali yo‘q (EQ-03)',
  })
  smsSent: boolean;
}

/** BE-25 (FE-15 §9): 2FA tiklash sababi — audit `user.2fa.reset` `meta.reason`. */
export class AdminTwoFactorResetDto {
  @ApiPropertyOptional({
    example: 'Telefon yo‘qolgan — xodim bilan qo‘ng‘iroqda tekshirildi',
    maxLength: 500,
  })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @MaxLength(500, { message: 'reason 500 belgidan oshmasin' })
  @NoNulChar('reason')
  reason?: string;
}

/** BE-25 (FE-15 §5): kartadagi blok — oxirgi `user.block` audit yozuvidan. */
export class AdminUserBlockInfoDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Audit yozuvi topilmasa (eski blok) — null',
  })
  at: Date | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Nodira Karimova',
    description: 'Kim blokladi (ism)',
  })
  by: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Aldovli reklama' })
  reason: string | null;
}
