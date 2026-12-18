import { BadRequestException } from '@nestjs/common';
import {
  ErrorCode,
  hasNulChar,
  isLeadBigintId,
  OperatorTeamCreateRpc,
  OperatorTeamGetRpc,
  OperatorTeamOfSupervisorRpc,
  OperatorTeamSetMemberRpc,
  OperatorTeamUpdateSupervisorRpc,
} from '@app/common';

/** BE-55 operatorlar jamoasi — foydalanuvchiga ko‘rinadigan matnlar (spec §3.2). */
export const OPERATOR_TEAM_MESSAGES = {
  SUPERADMIN_ONLY: 'Faqat SUPERADMIN uchun',
  SUPERVISOR_INVALID: 'Nazoratchi roli bor faol xodimni tanlang',
  SUPERVISOR_HAS_TEAM: 'Bu nazoratchining jamoasi bor',
  TEAM_NOT_FOUND: 'Jamoa topilmadi',
  OPERATOR_ONLY: 'Jamoaga faqat operator biriktiriladi',
  TEAM_ID_REQUIRED: 'teamId majburiy (null — jamoadan chiqarish)',
  REASON_TEXT: 'reason matn bo‘lishi kerak',
  REASON_TOO_LONG: 'reason 500 belgidan oshmasin',
} as const;

const REASON_MAX = 500;

/** Maydon bo‘yicha 400 (`details: [{field, error}]` gateway javobigacha yetadi). */
export function teamFieldError(field: string, message: string) {
  return new BadRequestException({
    message,
    errorCode: ErrorCode.VALIDATION_ERROR,
    details: [{ field, error: message }],
  });
}

type Payload = Record<string, unknown>;

function payloadOf(data: unknown): Payload {
  return data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Payload)
    : {};
}

/** ID — musbat bigint satr (`isLeadBigintId`); aks holda 400 — bazaga yetib 500 bermaydi. */
export function teamIdField(value: unknown, field: string): string {
  if (!isLeadBigintId(value))
    throw teamFieldError(field, `${field} musbat son bo‘lishi kerak`);
  return value;
}

/** Ixtiyoriy sabab: trim, ≤500; bo‘sh — yo‘q. */
export function teamReasonOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string')
    throw teamFieldError('reason', OPERATOR_TEAM_MESSAGES.REASON_TEXT);
  const reason = value.trim();
  if (reason.length > REASON_MAX)
    throw teamFieldError('reason', OPERATOR_TEAM_MESSAGES.REASON_TOO_LONG);
  if (hasNulChar(reason))
    throw teamFieldError('reason', 'reason da NUL belgisi bo‘lmasin');
  return reason || undefined;
}

function ipOf(value: unknown): string | null {
  return typeof value === 'string' && value ? value.slice(0, 64) : null;
}

export function parseTeamCreate(data: unknown): OperatorTeamCreateRpc {
  const p = payloadOf(data);
  return {
    actorId: teamIdField(p.actorId, 'actorId'),
    supervisorId: teamIdField(p.supervisorId, 'supervisorId'),
    reason: teamReasonOf(p.reason),
    ip: ipOf(p.ip),
  };
}

export function parseTeamUpdateSupervisor(
  data: unknown,
): OperatorTeamUpdateSupervisorRpc {
  const p = payloadOf(data);
  return {
    actorId: teamIdField(p.actorId, 'actorId'),
    teamId: teamIdField(p.teamId, 'teamId'),
    supervisorId: teamIdField(p.supervisorId, 'supervisorId'),
    reason: teamReasonOf(p.reason),
    ip: ipOf(p.ip),
  };
}

/** `teamId` kaliti majburiy: null — jamoadan chiqarish. */
export function parseTeamSetMember(data: unknown): OperatorTeamSetMemberRpc {
  const p = payloadOf(data);
  const actorId = teamIdField(p.actorId, 'actorId');
  const userId = teamIdField(p.userId, 'userId');
  if (p.teamId === undefined)
    throw teamFieldError('teamId', OPERATOR_TEAM_MESSAGES.TEAM_ID_REQUIRED);
  return {
    actorId,
    userId,
    teamId: p.teamId === null ? null : teamIdField(p.teamId, 'teamId'),
    reason: teamReasonOf(p.reason),
    ip: ipOf(p.ip),
  };
}

export function parseTeamOfSupervisor(
  data: unknown,
): OperatorTeamOfSupervisorRpc {
  return {
    supervisorId: teamIdField(payloadOf(data).supervisorId, 'supervisorId'),
  };
}

export function parseTeamGet(data: unknown): OperatorTeamGetRpc {
  return { teamId: teamIdField(payloadOf(data).teamId, 'teamId') };
}
