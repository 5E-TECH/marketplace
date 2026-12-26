import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { Role } from '../enums';

/**
 * BE-78 (DZ-11): operator telefon yoki planshetdan (masofadan) ishlashi. Admin ruxsat beradi; ruxsatsiz operatorning
 * masofaviy so‘rovi 403, ruxsat olinsa sessiyalar tugaydi (401) va bronlar navbatga qaytadi.
 */

/** Ruxsat tekshiriladigan rollar [taklif]: faqat operator (nazoratchi va admin masofadan cheklanmaydi). */
export const REMOTE_GATED_ROLES: readonly Role[] = [Role.OPERATOR_LEAD];

/**
 * Mijoz (ilova yoki panel) qurilma turini shu sarlavhada yuboradi [taklif, BE-94 bilan mos]: `mobile` — telefon yoki
 * planshet ilovasi, `web` — kompyuter paneli. Sarlavhasiz so‘rovda User-Agent qaraladi (`isRemoteClient`).
 */
export const CLIENT_PLATFORM_HEADER = 'x-client-platform';

export enum ClientPlatform {
  WEB = 'web',
  MOBILE = 'mobile',
}

/** Telefon va planshet brauzerlari (iPadOS 13+ o‘zini «Macintosh» deb ko‘rsatadi — uni ilova sarlavhasi qoplaydi). */
const MOBILE_USER_AGENT = /\b(?:iPhone|iPad|iPod|Android|Mobile)\b/;

type HeaderBag = Record<string, string | string[] | undefined> | undefined;

const headerOf = (headers: HeaderBag, name: string): string => {
  const raw = headers?.[name];
  return (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
};

/**
 * So‘rov masofaviymi (telefon yoki planshet): `X-Client-Platform: mobile` yoki mobil User-Agent [taklif]. Sarlavha
 * faqat «masofaviy» tomonga ishlaydi: telefon brauzeri `web` yuborsa ham User-Agent bo‘yicha masofaviy hisoblanadi.
 */
export function isRemoteClient(headers: HeaderBag): boolean {
  if (headerOf(headers, CLIENT_PLATFORM_HEADER).toLowerCase() === 'mobile')
    return true;
  return MOBILE_USER_AGENT.test(headerOf(headers, 'user-agent'));
}

export enum RemoteAccessErrorCode {
  /** Ruxsatsiz operator telefon yoki planshetdan kirdi — 403 (TC1, TC5). */
  REMOTE_ACCESS_DENIED = 'REMOTE_ACCESS_DENIED',
  /** Masofaviy operatorga mobil raqam biriktirilmagan — «Keyingi lid» va qo‘ng‘iroq 409 (TC4, ega-savollari 76). */
  OPERATOR_MOBILE_MISSING = 'OPERATOR_MOBILE_MISSING',
}

/** Ichki RPC nomlari. */
export const REMOTE_ACCESS_RPC = {
  /** gateway → identity */
  GET: 'identity.user.remote-access.get',
  SET: 'identity.user.remote-access.set',
  /** gateway → lead: operatorning bronlari navbatga, holati «chiqdi» */
  RELEASE_OPERATOR: 'lead.queue.release-operator',
} as const;

export class SetOperatorRemoteAccessDto {
  @ApiProperty({
    example: true,
    description: '`true` — telefon yoki planshetdan ishlashi mumkin',
  })
  @IsBoolean()
  allowed: boolean;
}

export class OperatorRemoteAccessDto {
  @ApiProperty({ example: '41' }) operatorId: string;

  @ApiProperty({ example: false, description: 'Sukut — `false`' })
  allowed: boolean;

  @ApiProperty({
    example: false,
    description:
      'Operatorga MOBILE telefon biriktirilgan (`PUT /admin/operators/{id}/phone`). `false` bo‘lsa masofaviy ' +
      'operatorga lid berilmaydi (409 OPERATOR_MOBILE_MISSING)',
  })
  mobileReady: boolean;

  @ApiProperty({
    example: 0,
    description:
      'Ruxsat olinganda navbatga qaytgan bronlar soni (boshqa holatda 0)',
  })
  releasedBookings: number;
}

/** identity javobi (`REMOTE_ACCESS_RPC.GET` / `SET`). */
export interface RemoteAccessState {
  operatorId: string;
  allowed: boolean;
  /** SET: qiymat haqiqatan o‘zgardi (bir xil qiymat — auditsiz). */
  changed?: boolean;
}

/**
 * Bronlar nega qaytarildi: masofaviy ruxsat olindi (BE-78), YaTT operator tasdig‘i qaytarib olindi (BE-80), rol lid
 * bilan ishlamaydigan rolga almashdi, hisob bloklandi yoki xodim jamoadan o‘chirildi.
 */
export enum OperatorReleaseReason {
  REMOTE_REVOKED = 'REMOTE_REVOKED',
  APPROVAL_REVOKED = 'APPROVAL_REVOKED',
  ROLE_CHANGED = 'ROLE_CHANGED',
  ACCOUNT_BLOCKED = 'ACCOUNT_BLOCKED',
  ACCOUNT_DELETED = 'ACCOUNT_DELETED',
}

/** lead javobi (`REMOTE_ACCESS_RPC.RELEASE_OPERATOR`). */
export interface OperatorReleaseResult {
  released: number;
}
