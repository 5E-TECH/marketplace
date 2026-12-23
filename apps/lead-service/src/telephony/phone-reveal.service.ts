import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  LEAD_PHONE_REVEAL_AUDIT,
  LeadCardDto,
  LeadPhoneViewer,
  LeadStatus,
  OPERATOR_PHONE_REVEAL_ENV,
  OPERATOR_TEAM_RPC,
  OperatorTeamOfSupervisorRpc,
  RmqClient,
  Role,
  sendRpc,
  SupervisorTeamDto,
} from '@app/common';
import { Lead } from '../entities';
import { TelephonyProvider } from './telephony.provider';

/** Jamoa va audit so‘rovi: identity javob bermasa karta raqamsiz ochiladi, operator kutib qolmaydi [taklif: 2 s]. */
const IDENTITY_TIMEOUT_MS = 2_000;

/**
 * BE-139 (ega qarori 2026-12-23): telefoniya ulanmagan MVP da mijozning to‘liq raqami. Vaqtincha.
 * - `OPERATOR_PHONE_REVEAL` yoqilgan va telefoniya ulanmagan bo‘lsa; aks holda hech kimga;
 * - faqat bron davomida (`BOOKED`, muddati o‘tmagan): bron egasiga (operator yoki nazoratchi) va shu operator
 *   jamoasining nazoratchisiga (BE-55). Boshqa rollarga, superadminga ham — yo‘q [taklif];
 * - avval audit, keyin raqam: audit yozilmasa raqam berilmaydi (qo‘ng‘iroq yozuvi havolasi bilan bir qoida, TEL-6).
 * To‘liq raqam kartaga faqat shu yerda qo‘yiladi; audit va logda u yo‘q.
 */
@Injectable()
export class PhoneRevealService {
  private readonly logger = new Logger(PhoneRevealService.name);

  constructor(
    @InjectRepository(Lead) private readonly leads: Repository<Lead>,
    private readonly config: ConfigService,
    private readonly telephony: TelephonyProvider,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  enabled(): boolean {
    const flag = String(
      this.config.get<string>(OPERATOR_PHONE_REVEAL_ENV) ?? '',
    )
      .trim()
      .toLowerCase();
    return (flag === 'on' || flag === 'true') && !this.telephony.isConfigured();
  }

  /** Mijozga (brauzerga) ketadigan karta: ruxsat bo‘lsa to‘liq raqam bilan, aks holda o‘zgarishsiz (`phone: null`). */
  async withPhone<T extends LeadCardDto>(
    card: T,
    viewer: LeadPhoneViewer | undefined,
  ): Promise<T> {
    if (!viewer?.userId || !this.enabled()) return card;
    // karta yig‘ilguncha lid boshqasiga o‘tgan bo‘lishi mumkin — bron bazadan qayta o‘qiladi
    const lead = await this.leads.findOne({
      where: { id: card.id, isDeleted: false },
    });
    if (
      !lead?.operatorId ||
      lead.status !== LeadStatus.BOOKED ||
      !lead.bookedUntil ||
      lead.bookedUntil.getTime() <= Date.now() ||
      !(await this.allowed(viewer, lead.operatorId)) ||
      !(await this.audit(viewer, lead.id, lead.operatorId))
    )
      return card;
    return { ...card, phone: lead.phoneE164 };
  }

  private async allowed(
    viewer: LeadPhoneViewer,
    operatorId: string,
  ): Promise<boolean> {
    if (![Role.OPERATOR_LEAD, Role.SUPERVISOR].includes(viewer.role))
      return false;
    if (String(viewer.userId) === operatorId) return true;
    if (viewer.role !== Role.SUPERVISOR) return false;
    try {
      const payload: OperatorTeamOfSupervisorRpc = {
        supervisorId: String(viewer.userId),
      };
      const mine = await sendRpc<SupervisorTeamDto>(
        this.identity,
        { cmd: OPERATOR_TEAM_RPC.OF_SUPERVISOR },
        payload,
        IDENTITY_TIMEOUT_MS,
      );
      return (mine?.operators ?? []).some((o) => String(o.id) === operatorId);
    } catch (error) {
      this.logger.warn(
        `To‘liq raqam berilmadi: nazoratchi ${viewer.userId} jamoasi olinmadi — ${(error as Error)?.message}`,
      );
      return false;
    }
  }

  private async audit(
    viewer: LeadPhoneViewer,
    leadId: string,
    operatorId: string,
  ): Promise<boolean> {
    try {
      await sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId: String(viewer.userId),
          action: LEAD_PHONE_REVEAL_AUDIT.ACTION,
          entityType: LEAD_PHONE_REVEAL_AUDIT.ENTITY,
          entityId: leadId,
          meta: { role: viewer.role, operatorId, ip: viewer.ip ?? null },
        },
        IDENTITY_TIMEOUT_MS,
      );
      return true;
    } catch (error) {
      this.logger.error(
        `To‘liq raqam berilmadi: audit yozilmadi (lid ${leadId}, foydalanuvchi ${viewer.userId}) — ${(error as Error)?.message}`,
      );
      return false;
    }
  }
}
