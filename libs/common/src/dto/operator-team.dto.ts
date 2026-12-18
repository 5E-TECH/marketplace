import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Role } from '../enums';
import { NoNulChar } from './admin-stream.dto';
import { IsLeadBigintId, trimLeadText } from './lead.dto';
import {
  PlatformFinanceMetricsDto,
  PlatformLeadMetricsRowDto,
  PlatformMetricsGroupBy,
} from './platform-metrics.dto';

// BE-55: operatorlar jamoasi — operator → nazoratchi (SUPERVISOR) bog‘lanishi (FE-15 §8, FE-22). Jamoani faqat
// SUPERADMIN o‘zgartiradi (karta), har o‘zgarish auditda. Lidlar jamoaga bo‘linmaydi: jamoa faqat nazoratchi
// kimni kuzatishini belgilaydi. Yo‘llar va nomlar [taklif].

/** identity-service RPC lari. */
export const OPERATOR_TEAM_RPC = {
  LIST: 'identity.operator-team.list',
  GET: 'identity.operator-team.get',
  CREATE: 'identity.operator-team.create',
  UPDATE_SUPERVISOR: 'identity.operator-team.update-supervisor',
  SET_MEMBER: 'identity.operator-team.set-member',
  OF_SUPERVISOR: 'identity.operator-team.of-supervisor',
} as const;

export class OperatorTeamPersonDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: 'Dilnoza Karimova' }) name: string;
}

export class OperatorTeamDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty({
    type: () => OperatorTeamPersonDto,
    nullable: true,
    description:
      'Nazoratchi rolini yo‘qotgan bo‘lsa null — «Nazoratchisiz jamoa»',
  })
  supervisor: OperatorTeamPersonDto | null;
  @ApiProperty({ example: 4 }) operatorCount: number;
  @ApiProperty({ type: [OperatorTeamPersonDto] })
  operators: OperatorTeamPersonDto[];
  @ApiProperty({ example: '2026-12-01T10:00:00.000Z' }) createdAt: Date;
}

export class OperatorTeamsDto {
  @ApiProperty({ type: [OperatorTeamDto] }) items: OperatorTeamDto[];
}

export class CreateOperatorTeamDto {
  @ApiProperty({ example: '15', description: 'Nazoratchi (SUPERVISOR) ID si' })
  @IsLeadBigintId('supervisorId')
  supervisorId: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @MaxLength(500, { message: 'reason 500 belgidan oshmasin' })
  @NoNulChar('reason')
  reason?: string;
}

export class UpdateOperatorTeamDto extends CreateOperatorTeamDto {}

export class SetUserTeamDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: '3',
    description: 'Jamoa ID si; null — jamoadan chiqarish (kalit majburiy)',
  })
  @ValidateIf((o: { teamId?: unknown }) => o.teamId !== null)
  @IsDefined({ message: 'teamId majburiy (null — jamoadan chiqarish)' })
  @IsLeadBigintId('teamId')
  teamId: string | null;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @MaxLength(500, { message: 'reason 500 belgidan oshmasin' })
  @NoNulChar('reason')
  reason?: string;
}

/** Operatorning jamoasi (admin foydalanuvchilar ro‘yxati va kartasida `team`, `/supervisor/team` da `team`). */
export class SupervisorTeamRefDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty({ type: String, nullable: true, example: '15' }) supervisorId:
    string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Sardor Aliyev' })
  supervisorName: string | null;
}

export class SetUserTeamResultDto {
  @ApiProperty({ example: '12' }) userId: string;
  @ApiProperty({ type: String, nullable: true, example: '3' }) teamId:
    string | null;
  @ApiProperty({ type: () => SupervisorTeamRefDto, nullable: true })
  team: SupervisorTeamRefDto | null;
}

export class SupervisorOperatorBlockDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  at: Date | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Akmal Sobirov',
    description: 'Kim (ism)',
  })
  by: string | null;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
}

export class SupervisorOperatorDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ enum: [Role.OPERATOR_LEAD], example: Role.OPERATOR_LEAD })
  role: Role;
  @ApiProperty({ example: 'Dilnoza Karimova' }) name: string;
  @ApiProperty({ type: String, nullable: true }) firstName: string | null;
  @ApiProperty({ type: String, nullable: true }) lastName: string | null;
  @ApiProperty({
    example: '+998901112233',
    description: 'Xodimning ish raqami',
  })
  phone: string;
  @ApiProperty({ example: true }) isActive: boolean;
  @ApiProperty({ example: false }) isBlocked: boolean;
  @ApiProperty({ example: '2026-10-01T08:00:00.000Z' }) createdAt: Date;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'null — hali kirmagan',
  })
  lastLoginAt: Date | null;
  @ApiProperty({ type: () => SupervisorOperatorBlockDto, nullable: true })
  block: SupervisorOperatorBlockDto | null;
}

export class SupervisorTeamDto {
  @ApiProperty({
    type: () => SupervisorTeamRefDto,
    nullable: true,
    description: 'Jamoa yo‘q — null',
  })
  team: SupervisorTeamRefDto | null;
  @ApiProperty({ type: [SupervisorOperatorDto] })
  operators: SupervisorOperatorDto[];
}

/** Nazoratchi ko‘rsatkichlari: faqat kun yoki operator kesimi (FE-22). */
export const SUPERVISOR_METRICS_GROUPS = [
  PlatformMetricsGroupBy.DAY,
  PlatformMetricsGroupBy.OPERATOR,
] as const;

export class SupervisorMetricsQueryDto {
  @ApiProperty({ example: '2026-12-01', description: 'Toshkent kuni (kiradi)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from YYYY-MM-DD sana' })
  from: string;

  @ApiProperty({ example: '2026-12-07', description: 'Toshkent kuni (kiradi)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to YYYY-MM-DD sana' })
  to: string;

  @ApiPropertyOptional({
    enum: SUPERVISOR_METRICS_GROUPS,
    default: PlatformMetricsGroupBy.DAY,
  })
  @IsOptional()
  @IsIn(SUPERVISOR_METRICS_GROUPS, {
    message: 'groupBy faqat DAY yoki OPERATOR',
  })
  groupBy?: PlatformMetricsGroupBy;
}

export class SupervisorMetricsRowDto extends PlatformLeadMetricsRowDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Operator ismi (kun kesimida null)',
  })
  name: string | null;
}

export class SupervisorLeadMetricsDto {
  @ApiProperty({ type: [SupervisorMetricsRowDto] })
  rows: SupervisorMetricsRowDto[];
  @ApiProperty({ type: () => PlatformLeadMetricsRowDto })
  totals: PlatformLeadMetricsRowDto;
}

/** BE-46 `PlatformMetricsDto` shakli (FE parseri bir) + jamoa; faqat o‘z jamoasi operatorlari. */
export class SupervisorMetricsDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ enum: SUPERVISOR_METRICS_GROUPS })
  groupBy: PlatformMetricsGroupBy;
  @ApiProperty({ type: () => SupervisorLeadMetricsDto })
  leads: SupervisorLeadMetricsDto;
  @ApiProperty({
    type: () => PlatformFinanceMetricsDto,
    nullable: true,
    example: null,
    description: 'Nazoratchiga moliya ko‘rsatkichi berilmaydi — doim null',
  })
  finance: PlatformFinanceMetricsDto | null;
  @ApiProperty({ type: () => SupervisorTeamRefDto, nullable: true })
  team: SupervisorTeamRefDto | null;
  @ApiProperty({
    type: [OperatorTeamPersonDto],
    description: 'Jamoaning hozirgi operatorlari (ro‘yxat uchun)',
  })
  operators: OperatorTeamPersonDto[];
}

/** RPC yuklamalari (gateway → identity). `actorId` — JWT `sub`; identity ichida SUPERADMIN qayta tekshiriladi. */
export interface OperatorTeamCreateRpc {
  actorId: string;
  supervisorId: string;
  reason?: string;
  ip?: string | null;
}

export interface OperatorTeamUpdateSupervisorRpc extends OperatorTeamCreateRpc {
  teamId: string;
}

export interface OperatorTeamSetMemberRpc {
  actorId: string;
  userId: string;
  teamId: string | null;
  reason?: string;
  ip?: string | null;
}

export interface OperatorTeamOfSupervisorRpc {
  supervisorId: string;
}

export interface OperatorTeamGetRpc {
  teamId: string;
}
