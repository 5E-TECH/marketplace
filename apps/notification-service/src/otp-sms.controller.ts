import { Controller, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventPattern, Payload } from '@nestjs/microservices';
import {
  BACK_IN_STOCK_OTP_PURPOSE,
  DevPlainText,
  maskPhone,
} from '@app/common';
import { SmsAdapter } from './adapters/sms.adapter';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { SmsJournalService } from './sms/sms-journal.service';
import { isPermanentSmsError, SMS_RETRY_DELAYS_MS } from './sms/sms-provider';

export interface VerificationCodeRequestedEvent {
  /** BE-68: identity outboxi beradi — bir hodisa ikki marta kelsa SMS bir marta. */
  eventId?: string;
  phone: string;
  code: string;
  /** REGISTER, LOGIN (BE-06), PASSWORD_RESET, PHONE_VERIFY (eski), BANK_CHANGE va PHONE_CHANGE (BE-25 13-tur). */
  purpose: string;
  /** ISO; berilsa va o‘tgan bo‘lsa — kod yuborilmaydi (BE-71). */
  expiresAt?: string;
}

interface OtpSms {
  key: string;
  phone: string;
  body: string;
  purpose: string;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * BE-06 (T9-9): identity `auth.verification-code.requested` — SMS kod. Ilgari qabul qiluvchi yo‘q edi (kod hech
 * kimga bormasdi). Kod bazaga (bildirishnoma jurnaliga) yozilmaydi — to‘g‘ridan-to‘g‘ri SMS adapteriga.
 * SMS sozlanmagan bo‘lsa: prod’dan boshqa muhitda kod logga chiqadi (test stub, BE-06 TC4; raqam — oxirgi 4 xona,
 * BE-73); prod’da — xato logi.
 * Provayder — `SMS_PROVIDER` (BE-71, EQ-03); yetkazish holati jurnalda (`sms_message`, kod va to‘liq raqamsiz).
 *
 * BE-68: hodisa identity outboxidan keladi («kamida bir marta») — `eventId` bo‘yicha bir marta (`processed_event`
 * belgisi; kodning o‘zi bazaga yozilmaydi).
 */
@Controller()
export class OtpSmsController {
  private readonly logger = new Logger(OtpSmsController.name);

  constructor(
    private readonly sms: SmsAdapter,
    private readonly config: ConfigService,
    private readonly notifications?: NotificationService,
    private readonly journal?: SmsJournalService,
  ) {}

  @EventPattern('auth.verification-code.requested')
  async onCode(
    @Payload() event: VerificationCodeRequestedEvent,
  ): Promise<void> {
    const phone = String(event?.phone ?? '');
    const code = String(event?.code ?? '');
    if (!/^\+998\d{9}$/.test(phone) || !/^\d{6}$/.test(code)) {
      this.logger.warn('SMS kod hodisasi noto‘g‘ri — tashlandi');
      return;
    }
    // navbatda turib qolgan (servis to‘xtagan) kod: eskirgani chalkashtiradi, foydalanuvchi yangisini so‘raydi
    if (Date.parse(String(event.expiresAt)) <= Date.now()) {
      this.logger.warn(
        `SMS kod muddati o‘tgan — yuborilmadi (${maskPhone(phone)})`,
      );
      return;
    }
    if (
      this.notifications &&
      !(await this.notifications.claimEvent(
        EVENT_CONSUMERS.VERIFICATION_CODE,
        event.eventId,
      ))
    )
      return;
    if (!this.sms.isConfigured()) {
      if (this.config.get<string>('NODE_ENV') === 'production')
        this.logger.error(
          `SMS adapteri sozlanmagan — ${maskPhone(phone)} ga kod yuborilmadi`,
        );
      else
        // Niqobsiz kod faqat shu yerda va faqat dev/testda: usiz lokal muhitda kirib bo‘lmaydi (BE-73)
        this.logger.warn(
          new DevPlainText(
            `[SMS stub] ${maskPhone(phone)} (${event.purpose}): kod ${code}`,
          ),
        );
      return;
    }
    // yangi kod — shu raqam va maqsad uchun eski kodning qayta urinishi bekor (eski kod endi yaroqsiz)
    const key = `${phone}:${event.purpose}`;
    clearTimeout(this.pending.get(key)?.timer);
    const sms: OtpSms = {
      key,
      phone,
      body: otpText(code, event.purpose),
      purpose: event.purpose,
    };
    this.pending.set(key, sms);
    await this.deliver(sms, 0);
  }

  /**
   * Raqam va maqsad bo‘yicha eng yangi kod — yuborilyapti yoki qayta urinishni kutyapti. Faqat shu qayta yuboriladi:
   * yo‘ldagi eski kod xato bersa ham yangisidan keyin ketmaydi.
   */
  private readonly pending = new Map<string, OtpSms>();

  /**
   * BE-24 (TC5): provayder javob bermasa kod yo‘qolmaydi — u 5 daqiqa amal qiladi, SMS 15 s va 60 s dan keyin qayta
   * yuboriladi [taklif]. Kod bazaga yozilmaydi, shuning uchun qayta urinish xotirada (servis qayta ishga tushsa —
   * foydalanuvchi yangi kod so‘raydi).
   */
  private async deliver(sms: OtpSms, attempt: number): Promise<void> {
    const { key, phone, body } = sms;
    let delay: number | undefined;
    try {
      const receipt = await this.sms.send({
        recipient: phone,
        title: 'Elchi',
        body,
      });
      if (receipt)
        await this.journal?.sent(receipt, {
          kind: `otp:${otpPurpose(sms.purpose)}`,
          phone,
        });
    } catch (error) {
      // BE-71: provayder raqam yoki matnni rad etdi — takrorlash foydasiz
      if (this.pending.get(key) === sms && !isPermanentSmsError(error))
        delay = SMS_RETRY_DELAYS_MS[attempt];
      this.logger.error(
        `SMS kod yuborilmadi (${maskPhone(phone)}, ${attempt + 1}-urinish): ${(error as Error).message}` +
          (delay ? ` — ${delay / 1000} s dan keyin qayta` : ''),
      );
    }
    if (delay) {
      sms.timer = setTimeout(() => void this.deliver(sms, attempt + 1), delay);
      sms.timer.unref?.();
    } else if (this.pending.get(key) === sms) this.pending.delete(key);
  }
}

/** Dizayn (xabar-otp): «{kod} — {maqsad} kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.» */
const OTP_PURPOSE_TEXT: Record<string, string> = {
  REGISTER: 'ro‘yxatdan o‘tish kodi',
  LOGIN: 'kabinetga kirish kodi',
  PHONE_VERIFY: 'yangi raqamni tasdiqlash kodi',
  PASSWORD_RESET: 'parolni tiklash kodi',
  // BE-25 13-tur: optovik bank hisobini o‘zgartirish — kod kirish raqamiga (hisob raqami SMS ga yozilmaydi)
  BANK_CHANGE: 'bank hisobini o‘zgartirish kodi',
  // BE-25 13-tur: optovik kirish raqamini almashtirish — kod YANGI raqamga
  PHONE_CHANGE: 'kirish raqamini almashtirish kodi',
  // BE-136: «Qaytganda xabar bering» obunasi
  [BACK_IN_STOCK_OTP_PURPOSE]: 'tovar qaytganda xabar olish kodi',
};

/** Jurnaldagi tur: faqat ma’lum maqsadlar (`PC:<id>` kabi ichki qiymat tushmaydi). */
const otpPurpose = (purpose: string): string =>
  OTP_PURPOSE_TEXT[String(purpose ?? '')] ? purpose : 'OTHER';

export function otpText(code: string, purpose: string): string {
  const what = OTP_PURPOSE_TEXT[String(purpose ?? '')] ?? 'tasdiqlash kodi';
  return `${code} — ${what}. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.`;
}
