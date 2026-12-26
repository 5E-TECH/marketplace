import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CreateLeadDto, LeadErrorCode } from '@app/common';
import { Repository } from 'typeorm';
import { Lead } from '../entities';
import { FraudRules } from '../fraud-settings';
import { countRecentLeads } from '../lead-rate';
import { leadDeviceId } from '../lead-rules';
import {
  CAPTCHA_VERIFIER,
  CaptchaResult,
  CaptchaVerifier,
} from './captcha-verifier';

/**
 * BE-86 (LID-6): captcha faqat shubhali arizada — IP yoki qurilma chegarasi oshgan (BE-12, BE-53 hisoblagichlari).
 * Lid tranzaksiyasidan oldin chaqiriladi: provayder javobi kutilayotganda baza qulfi ushlanmaydi. Parallel arizada bu
 * yerdagi sanoq kechiksa, tranzaksiyadagi aniq sanoq arizani avvalgidek tekshiruvga qo‘yadi.
 */
@Injectable()
export class CaptchaGateService {
  private readonly logger = new Logger(CaptchaGateService.name);

  constructor(
    @InjectRepository(Lead) private readonly leads: Repository<Lead>,
    @Inject(CAPTCHA_VERIFIER) private readonly verifier: CaptchaVerifier | null,
  ) {}

  /**
   * `true` — mijoz captcha’dan o‘tdi (ariza navbatga). `false` — captcha kerak emas yoki uni tekshirib bo‘lmadi:
   * tekshiruvga tushish-tushmaslikni avvalgi qoida hal qiladi. Aks holda 428 (token yo‘q) yoki 400 (token yaroqsiz).
   */
  async passed(input: {
    lead: Pick<
      CreateLeadDto,
      'captchaToken' | 'captchaUnavailable' | 'deviceId'
    >;
    ip: string | null;
    now: Date;
    rules: FraudRules;
  }): Promise<boolean> {
    if (!this.verifier) return false;
    const { review } = await countRecentLeads(this.leads, {
      ip: input.ip,
      deviceId: leadDeviceId(input.lead.deviceId),
      now: input.now,
      rules: input.rules,
    });
    if (review.reason === null) return false;

    const token = input.lead.captchaToken;
    if (!token) {
      // Mijozda captcha ishlamadi (JS o‘chiq, vidjet yuklanmadi): yo‘l yopilmaydi, lid tekshiruvga tushadi
      if (input.lead.captchaUnavailable === true) return false;
      this.logger.log(`captcha so‘raldi: ${review.reason}`);
      throw new HttpException(
        {
          message: 'Arizani yuborish uchun captcha tekshiruvidan o‘ting',
          errorCode: LeadErrorCode.CAPTCHA_REQUIRED,
        },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    return (await this.check(this.verifier, token)) === CaptchaResult.VALID;
  }

  /**
   * BE-137: ochiq forma (tokensiz shikoyat) — captcha yoqilgan bo‘lsa har safar kerak. Provayder javob bermasa mijoz
   * to‘xtatilmaydi: shikoyatni baribir admin ko‘radi, IP chegarasi ham bor.
   */
  async required(token: string | undefined): Promise<void> {
    if (!this.verifier) return;
    if (!token)
      throw new HttpException(
        {
          message: 'Yuborish uchun captcha tekshiruvidan o‘ting',
          errorCode: LeadErrorCode.CAPTCHA_REQUIRED,
        },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    await this.check(this.verifier, token);
  }

  /** Yaroqsiz token — 400; aks holda `VALID` yoki `UNAVAILABLE`. */
  private async check(
    verifier: CaptchaVerifier,
    token: string,
  ): Promise<CaptchaResult> {
    const result = await this.verify(verifier, token);
    if (result === CaptchaResult.INVALID)
      throw new BadRequestException({
        message: 'Captcha tekshiruvidan o‘tmadi, qayta urinib ko‘ring',
        errorCode: LeadErrorCode.CAPTCHA_INVALID,
      });
    return result;
  }

  /** Adapterdagi kutilmagan xato ham lidni yo‘qotmaydi. */
  private async verify(
    verifier: CaptchaVerifier,
    token: string,
  ): Promise<CaptchaResult> {
    try {
      return await verifier.verify(token);
    } catch (error) {
      this.logger.error(
        `captcha adapteri xatosi: ${(error as Error)?.name ?? 'Error'}`,
      );
      return CaptchaResult.UNAVAILABLE;
    }
  }
}
