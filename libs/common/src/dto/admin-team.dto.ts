import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Role, STAFF_ROLES } from '../enums';
import { IsLeadBigintId } from './lead.dto';
import { OperatorEmployment } from './operator-application.dto';

/** BE-05: jamoa — platforma xodimlari (operator, nazoratchi, omborchi, moliya, admin, superadmin). */
const TEAM_ROLES = STAFF_ROLES;
type TeamRole = (typeof STAFF_ROLES)[number];

export class CreateAdminTeamMemberDto {
  @ApiProperty({ example: 'Admin Operator' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name: string;

  @ApiProperty({ example: '+998901112233' })
  @Matches(/^\+998\d{9}$/, {
    message: "phone +998XXXXXXXXX formatida bo'lishi kerak",
  })
  phone: string;

  @ApiProperty({ enum: TEAM_ROLES, example: Role.OPERATOR_LEAD })
  @IsIn(TEAM_ROLES)
  role: TeamRole;

  @ApiPropertyOptional({
    minLength: 8,
    description: 'Berilmasa bir martalik vaqtinchalik parol yaratiladi',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;

  /** BE-55: operatorni darhol jamoaga biriktirish (faqat OPERATOR_LEAD; null yoki yo‘q — jamoasiz). */
  @ApiPropertyOptional({ type: String, nullable: true, example: '3' })
  @IsOptional()
  @IsLeadBigintId('teamId')
  teamId?: string | null;
}

export class UpdateAdminTeamRoleDto {
  @ApiProperty({ enum: TEAM_ROLES, example: Role.OPERATOR_LEAD })
  @IsIn(TEAM_ROLES)
  role: TeamRole;
}

export class AdminTeamMemberDto {
  @ApiProperty({ example: '7' })
  id: string;

  @ApiProperty({ example: 'Admin Operator' })
  name: string;

  @ApiProperty({ example: '+998901112233' })
  phone: string;

  @ApiProperty({ enum: TEAM_ROLES })
  role: TeamRole;

  @ApiProperty({ example: true })
  isActive: boolean;

  @ApiProperty({
    enum: OperatorEmployment,
    example: OperatorEmployment.STAFF,
    nullable: true,
    description:
      'BE-80: faqat OPERATOR_LEAD da. `FREELANCE` — tasdiqlangan YaTT operator. Tasdiqlanmagani bu ro‘yxatda yo‘q: u ' +
      '`GET /admin/users` da (`isActive: false`), arizasi `GET /admin/operator-applications` da',
  })
  employment: OperatorEmployment | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class CreateAdminTeamMemberResultDto extends AdminTeamMemberDto {
  @ApiPropertyOptional({
    description: 'Parol bodyda berilmagan bo‘lsa faqat shu javobda qaytadi',
  })
  temporaryPassword?: string;
}
