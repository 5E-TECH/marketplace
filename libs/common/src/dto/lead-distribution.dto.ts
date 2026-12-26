import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { IsLeadBigintId } from './lead.dto';

/**
 * BE-82 (TZ 5-bo‘lim 16-qoida, OPR-1; ega qarori 2026-12-22, EQ-13 — QISMAN): sotuvchi har sahifa uchun lidni kim
 * qo‘ng‘iroq qilishini tanlaydi.
 * - `ALL` — hamma operator (sukut, BE-82 gacha bo‘lgan xatti-harakat);
 * - `SELECTED` — tanlangan operatorlar; muddatda olinmasa — umumiy navbatga (`selectedFallbackMinutes` [taklif]);
 * - `OWN` — sotuvchining o‘z operatori (EQ-23 — YaTT bozori kerakmi — javobini kutadi: kodda bor, sozlamada o‘chiq).
 */
export enum StreamDistributionMode {
  ALL = 'ALL',
  SELECTED = 'SELECTED',
  OWN = 'OWN',
}

export const LEAD_DISTRIBUTION_RPC = {
  STREAM_GET: 'lead.distribution.stream.get',
  STREAM_SET: 'lead.distribution.stream.set',
  OPERATORS: 'lead.distribution.operators',
  SETTINGS_GET: 'lead.distribution.settings.get',
  SETTINGS_SET: 'lead.distribution.settings.set',
  OWN_LIST: 'lead.distribution.own-operator.list',
  OWN_SET: 'lead.distribution.own-operator.set',
  OWN_REMOVE: 'lead.distribution.own-operator.remove',
} as const;

/** Audit: `entityType=LeadDistribution` (sozlama yoki operator ID si bilan). */
export const LEAD_DISTRIBUTION_AUDIT = {
  ENTITY: 'LeadDistribution',
  SETTINGS_UPDATE: 'lead.distribution.settings.update',
  OWN_SET: 'lead.distribution.own-operator.set',
  OWN_REMOVE: 'lead.distribution.own-operator.remove',
} as const;

/** SELECTED: bitta sahifaga ko‘pi bilan shuncha operator [taklif]. */
export const STREAM_SELECTED_OPERATORS_MAX = 20;
/** SELECTED → umumiy navbat muddati chegarasi, daqiqa [taklif]. */
export const SELECTED_FALLBACK_MINUTES_MIN = 1;
export const SELECTED_FALLBACK_MINUTES_MAX = 1440;

export class DistributionOperatorDto {
  @ApiProperty({ example: '41' })
  id: string;
  @ApiProperty({ example: 'Operator Malika', nullable: true, type: String })
  name: string | null;
  @ApiProperty({
    example: false,
    description: 'Sotuvchining o‘z operatori (OWN rejimi uchun, EQ-23)',
  })
  own: boolean;
}

/** `GET/PUT /affiliate/streams/{id}/distribution` javobi. */
export class StreamDistributionDto {
  @ApiProperty({ example: '12' })
  streamId: string;
  @ApiProperty({
    enum: StreamDistributionMode,
    example: StreamDistributionMode.SELECTED,
  })
  mode: StreamDistributionMode;
  @ApiProperty({
    type: [DistributionOperatorDto],
    description: 'SELECTED: tanlangan operatorlar; boshqa rejimda — bo‘sh',
  })
  operators: DistributionOperatorDto[];
  @ApiProperty({
    example: 10,
    description:
      'SELECTED: tanlanganlar shuncha daqiqada olmasa lid umumiy navbatga o‘tadi (superadmin sozlamasi)',
  })
  fallbackMinutes: number;
  @ApiProperty({
    example: false,
    description:
      'OWN rejimi yoqilganmi (EQ-23 gacha o‘chiq). O‘chiq bo‘lsa OWN sahifa lidlari hamma operatorga beriladi',
  })
  ownModeEnabled: boolean;
}

/** `PUT /affiliate/streams/{id}/distribution`. */
export class UpdateStreamDistributionDto {
  @ApiProperty({ enum: StreamDistributionMode })
  @IsEnum(StreamDistributionMode)
  mode: StreamDistributionMode;

  @ApiPropertyOptional({
    type: [String],
    example: ['41', '42'],
    description: `SELECTED uchun majburiy: 1–${STREAM_SELECTED_OPERATORS_MAX} ta faol operator. Boshqa sotuvchining o‘z operatori yoki faol bo‘lmagan operator — 400. ALL va OWN da berilmaydi`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STREAM_SELECTED_OPERATORS_MAX)
  @ArrayUnique()
  @IsLeadBigintId('operatorIds', { each: true })
  operatorIds?: string[];
}

export interface StreamDistributionSetInput {
  affiliateId: string;
  streamId: string;
  mode: StreamDistributionMode;
  operatorIds?: string[];
}

/** `GET /admin/settings/lead-distribution`. */
export class LeadDistributionSettingsDto {
  @ApiProperty({
    example: 10,
    description: `SELECTED → umumiy navbat muddati, daqiqa (${SELECTED_FALLBACK_MINUTES_MIN}–${SELECTED_FALLBACK_MINUTES_MAX}) [taklif]`,
  })
  selectedFallbackMinutes: number;
  @ApiProperty({
    example: false,
    description: 'OWN rejimi (sotuvchining o‘z operatori) — EQ-23 gacha o‘chiq',
  })
  ownModeEnabled: boolean;
  @ApiProperty({ example: '1', nullable: true, type: String })
  updatedBy: string | null;
  @ApiProperty({
    example: '2026-12-22T10:00:00.000Z',
    nullable: true,
    type: String,
  })
  updatedAt: string | null;
}

/** `PUT /admin/settings/lead-distribution` — berilgan maydonlar o‘zgaradi. */
export class UpdateLeadDistributionSettingsDto {
  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @IsInt()
  @Min(SELECTED_FALLBACK_MINUTES_MIN)
  @Max(SELECTED_FALLBACK_MINUTES_MAX)
  selectedFallbackMinutes?: number;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  ownModeEnabled?: boolean;
}

export interface LeadDistributionSettingsSetInput extends UpdateLeadDistributionSettingsDto {
  actorId: string;
}

export interface LeadDistributionSettingsSetResult {
  before: LeadDistributionSettingsDto;
  after: LeadDistributionSettingsDto;
}

/** Sotuvchining o‘z operatori (BE-80 gacha superadmin biriktiradi). */
export class SellerOwnOperatorDto {
  @ApiProperty({ example: '41' })
  operatorId: string;
  @ApiProperty({ example: 'Operator Malika', nullable: true, type: String })
  name: string | null;
  @ApiProperty({ example: '42' })
  affiliateId: string;
  @ApiProperty({ example: '2026-12-22T10:00:00.000Z' })
  createdAt: string;
}

/** `PUT /admin/lead-distribution/own-operators/{operatorId}`. */
export class SetSellerOwnOperatorDto {
  @ApiProperty({ example: '42', description: 'Sotuvchi (AFFILIATE) ID si' })
  @IsLeadBigintId('affiliateId')
  affiliateId: string;
}

export interface SellerOwnOperatorSetInput {
  operatorId: string;
  affiliateId: string;
  actorId: string;
}
