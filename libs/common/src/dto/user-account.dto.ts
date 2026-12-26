import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Role } from '../enums';
import { AuthUserDto } from './auth.dto';
import type { AuthClientInfo } from './admin-user-security.dto';
import { IsLeadBigintId, trimLeadText } from './lead.dto';

// BE-140 (ega qarori 2026-12-23): SMS kod vaqtincha o‘chiq rejim (`SMS_LOGIN=off`) — sotuvchi va optovik hisobini
// superadmin ochadi, ular telefon va parol bilan kiradi. Qarorlar: docs/BE-140-PAROL-BILAN-KIRISH.md.

export const ACCOUNT_RPC = {
  /** Kirish rejimi (kirish sahifasi uchun). */
  LOGIN_METHODS: 'auth.login-methods',
  /** Optovik hisobi, 1-qadam: raqamga parolsiz WHOLESALER foydalanuvchisi (keyin catalog bog‘laydi). */
  PREPARE_WHOLESALER: 'identity.account.prepare-wholesaler',
  /** Hisobni ochish: vaqtinchalik parol (faqat shu javobda). */
  OPEN: 'identity.account.open',
  PASSWORD_CHANGE: 'auth.password.change',
} as const;

/** Superadmin ochadigan rollar; xodim — `POST /admin/team`. */
export const ACCOUNT_ROLES = [Role.AFFILIATE, Role.WHOLESALER] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

/** Hisob to‘liq ochilguncha qolgan qadam — 403 javobidagi `errorCode` bilan bir xil. */
export enum AccountGate {
  /** Vaqtinchalik parolni almashtirish (`POST /auth/password/change`). */
  PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED',
  /** Oferta va rozilikni qabul qilish (`POST /affiliate/agreements`). */
  OFFER_NOT_ACCEPTED = 'OFFER_NOT_ACCEPTED',
  /** BE-80: YaTT operator arizasi tasdiqlanmagan (`GET /operator/application`). */
  OPERATOR_NOT_APPROVED = 'OPERATOR_NOT_APPROVED',
}

export class LoginMethodsDto {
  @ApiProperty({
    example: false,
    description:
      'true — sotuvchi va optovik SMS kod bilan kiradi va o‘zi ro‘yxatdan o‘tadi; false — faqat telefon va parol ' +
      '(`POST /auth/login`), hisobni administrator ochadi. Xodimlar doim parol bilan',
  })
  smsLogin: boolean;
}

export class OpenUserAccountDto {
  @ApiProperty({ enum: ACCOUNT_ROLES, example: Role.AFFILIATE })
  @IsIn(ACCOUNT_ROLES, { message: 'role AFFILIATE yoki WHOLESALER bo‘lsin' })
  role: AccountRole;

  @ApiProperty({
    example: '+998901112233',
    description:
      'Kirish raqami. Keyin SMS kod yoqilganda ham shu raqam bilan kiriladi — O‘zbekiston mobil raqami',
  })
  @Transform(trimLeadText)
  @Matches(/^\+998\d{9}$/, {
    message: 'Telefon +998XXXXXXXXX formatida bo‘lishi kerak',
  })
  phone: string;

  @ApiProperty({ example: 'Akmal Karimov', maxLength: 100 })
  @Transform(trimLeadText)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    type: String,
    example: '15',
    description:
      'Katalogdagi optovik ID si — WHOLESALER uchun majburiy (kabinet egasi yo‘q bo‘lsin); AFFILIATE da yuborilmaydi',
  })
  @ValidateIf(
    (dto: OpenUserAccountDto) =>
      dto.role === Role.WHOLESALER || dto.wholesalerId !== undefined,
  )
  @IsLeadBigintId('wholesalerId')
  wholesalerId?: string;
}

/** Hisob ochilgan optovik (qisqa). */
export class OpenedWholesalerDto {
  @ApiProperty({ example: '15' }) id: string;
  @ApiProperty({ example: 'Gadget Savdo MChJ' }) name: string;
  @ApiProperty({ example: 'ACTIVE' }) status: string;
}

export class OpenUserAccountResultDto extends PickType(AuthUserDto, [
  'id',
  'name',
  'phone',
  'createdAt',
] as const) {
  @ApiProperty({ enum: ACCOUNT_ROLES, example: Role.AFFILIATE })
  role: AccountRole;

  @ApiProperty({
    example: 'q3Vd7mPz1Xk9aB2c',
    description:
      'Vaqtinchalik parol — faqat shu javobda, bir marta (bazada xeshi). Yo‘qolsa — `POST /admin/users/{id}/password/reset`',
  })
  temporaryPassword: string;

  @ApiProperty({
    example: true,
    description: 'Birinchi kirishda parolni almashtirish shart',
  })
  mustChangePassword: true;

  @ApiProperty({
    type: OpenedWholesalerDto,
    nullable: true,
    description: 'Bog‘langan optovik; AFFILIATE — null',
  })
  wholesaler: OpenedWholesalerDto | null;
}

export class ChangePasswordDto {
  @ApiProperty({
    example: 'q3Vd7mPz1Xk9aB2c',
    description: 'Hozirgi (birinchi kirishda — vaqtinchalik) parol',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  currentPassword: string;

  @ApiProperty({
    example: 'YangiParol2026',
    minLength: 8,
    maxLength: 72,
    description: 'Hozirgisidan boshqa; UTF-8 da 72 baytgacha',
  })
  @IsString()
  @MinLength(8, { message: 'Yangi parol kamida 8 belgi bo‘lsin' })
  @MaxLength(72, { message: 'Yangi parol 72 belgidan oshmasin' })
  newPassword: string;
}

/** Ichki: gateway → identity. */
export interface PrepareWholesalerAccountInput {
  actorId: string;
  phone: string;
  name: string;
  /** Optovikning hozirgi egasi (catalog); yo‘q — null. */
  ownerUserId: string | null;
}

/** Ichki: `identity.account.open`. Optovik — avval tayyorlangan va catalog da bog‘langan foydalanuvchi. */
export type OpenAccountInput = { actorId: string; ip?: string | null } & (
  | { role: Role.AFFILIATE; phone: string; name: string }
  | { role: Role.WHOLESALER; userId: string; wholesalerId: string }
);

export type OpenAccountResult = Omit<OpenUserAccountResultDto, 'wholesaler'>;

/** Ichki: `auth.password.change`. */
export interface ChangePasswordInput extends ChangePasswordDto {
  userId: string;
  /** Hozirgi sessiya 2FA dan o‘tgan (tokendagi belgi, BE-26) — yangi sessiya ham shunday bo‘ladi. */
  mfa?: boolean;
  client?: AuthClientInfo;
}
