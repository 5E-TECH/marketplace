import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

// BE-51 (TZ 5-bo‘lim 14-qoida, 2.5-5, OPR-7, 7-bo‘lim): operatorga sotuv bonusi va moliya uchun oylik bonus hisoboti.
// Sozlama va hisoblash qoidalari — docs/BE-51-SOTUV-BONUSI.md. Upsell bonusi (BE-45) shu jadvalda `kind = UPSELL`.

/** Bonus turi (`lead.operator_bonus.kind`). */
export enum OperatorBonusKind {
  /** 14-qoida: buyurtmani tasdiqlagan operatorga (`lead.confirmed_by`), bir buyurtmaga bitta. */
  SALE = 'SALE',
  /** BE-45 TC6: har qo‘shilgan boshqa tovarga bitta, qatorni qo‘shgan operatorga. */
  UPSELL = 'UPSELL',
}

/** Bonus nega bekor qilindi. */
export enum OperatorBonusCancelReason {
  /** Mijoz olgan buyurtma keyin qaytarildi («Qaytmoqda»), BE-44. */
  RETURNED = 'RETURNED',
  /** Firibgarlik markazida admin qarori — REVOKE_BONUS (TZ 7: soxta tasdiq → bonus qaytariladi). */
  FRAUD = 'FRAUD',
}

/** Oylik hisobot so‘rovi. */
export class OperatorBonusReportQueryDto {
  @ApiProperty({
    example: '2026-12',
    description:
      'Oy, `YYYY-MM` (Toshkent vaqti bo‘yicha 1-kun 00:00 dan keyingi oyning 1-kuni 00:00 gacha)',
  })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month: YYYY-MM kerak' })
  month: string;
}

/** Oylik hisobotning bitta operatori (yoki jami qatori — `operatorId` va `operatorName` bo‘sh). */
export class OperatorBonusReportRowDto {
  @ApiProperty({ example: '61', nullable: true, type: String })
  operatorId: string | null;

  @ApiProperty({
    example: 'Dilnoza Karimova',
    nullable: true,
    type: String,
    description: 'Identity javob bermasa — `#ID`; jami qatorida bo‘sh',
  })
  operatorName: string | null;

  @ApiProperty({
    example: 3,
    description:
      'Sotuv soni: shu oyda birinchi marta yetkazilgan (mijoz olgan) va shu operator tasdiqlagan buyurtmalar — yozilgan sotuv bonuslari soni',
  })
  sales: number;

  @ApiProperty({
    example: 15000,
    description:
      'Shu oyda yozilgan sotuv bonuslari, so‘m (har biri yozilgan paytdagi sozlama summasi bilan)',
  })
  salesBonusEarned: number;

  @ApiProperty({
    example: 2,
    description:
      'Shu oyda yozilgan upsell bonuslari soni (qo‘shilgan tovarlar, BE-45)',
  })
  upsells: number;

  @ApiProperty({
    example: 20000,
    description: 'Shu oyda yozilgan upsell bonuslari, so‘m',
  })
  upsellBonusEarned: number;

  @ApiProperty({
    example: 1,
    description:
      'Shu oyda bekor qilingan bonuslar soni (ikkala tur): yetkazilgandan keyin qaytarilgan buyurtma yoki firibgarlik qarori. Bonus qaysi oyda yozilganidan qat’i nazar — bekor qilingan oyda ayiriladi',
  })
  cancelledCount: number;

  @ApiProperty({
    example: 5000,
    description:
      'Shu oyda bekor qilinganlar, so‘m (`cancelledReturned + cancelledFraud`)',
  })
  cancelled: number;

  @ApiProperty({
    example: 5000,
    description: 'Shundan qaytarish sababli, so‘m',
  })
  cancelledReturned: number;

  @ApiProperty({
    example: 0,
    description: 'Shundan firibgarlik qarori (REVOKE_BONUS) bilan, so‘m',
  })
  cancelledFraud: number;

  @ApiProperty({
    example: 10000,
    description:
      'Sof sotuv bonusi, so‘m: shu oyda yozilgan minus shu oyda bekor qilingan sotuv bonuslari — operatorning `GET /operator/stats` (shu oy davri) `salesBonus` qiymati bilan bir xil. Manfiy bo‘lishi mumkin',
  })
  salesBonus: number;

  @ApiProperty({
    example: 20000,
    description:
      'Sof upsell bonusi, so‘m — `GET /operator/stats` `upsellBonus` bilan bir xil',
  })
  upsellBonus: number;

  @ApiProperty({
    example: 30000,
    description:
      'Ish haqiga qo‘shiladigan jami, so‘m: `salesBonus + upsellBonus` (manfiy — keyingi to‘lovdan ushlanadi)',
  })
  total: number;
}

export class OperatorBonusReportDto {
  @ApiProperty({ example: '2026-12' }) month: string;
  @ApiProperty({
    example: '2026-12-01',
    description: 'Birinchi kun (Toshkent)',
  })
  from: string;
  @ApiProperty({ example: '2026-12-31', description: 'Oxirgi kun (Toshkent)' })
  to: string;

  @ApiProperty({
    example: true,
    description:
      'Oy tugaganmi: `false` — joriy (yoki kelajak) oy, raqamlar hali o‘zgaradi. Tugagan oy keyin o‘zgarmaydi: qaytarish va firibgarlik qarori o‘z oyida ayiriladi',
  })
  closed: boolean;

  @ApiProperty({ example: '2027-01-02T05:00:00.000Z' }) generatedAt: string;

  @ApiProperty({
    example: 5000,
    description: 'Hozirgi sotuv bonusi sozlamasi, so‘m (ma’lumot uchun)',
  })
  saleBonusSetting: number;

  @ApiProperty({
    example: 10000,
    description: 'Hozirgi upsell bonusi sozlamasi, so‘m (ma’lumot uchun)',
  })
  upsellBonusSetting: number;

  @ApiProperty({
    type: [OperatorBonusReportRowDto],
    description:
      'Shu oyda bonusi yozilgan yoki bekor qilingan operatorlar, ID bo‘yicha',
  })
  items: OperatorBonusReportRowDto[];

  @ApiProperty({
    type: OperatorBonusReportRowDto,
    description: 'Jami (operatorId va operatorName — bo‘sh)',
  })
  totals: OperatorBonusReportRowDto;
}

/** Operator statistikasida bekor qilingan bonus («Bonus qaytarib olindi» oynasi). */
export class OperatorBonusCancellationDto {
  @ApiProperty({ enum: OperatorBonusKind, enumName: 'OperatorBonusKind' })
  kind: OperatorBonusKind;

  @ApiProperty({ example: '4512' }) leadId: string;

  @ApiProperty({ example: '90123', nullable: true, type: String })
  orderId: string | null;

  @ApiProperty({ example: 5000 }) amount: number;

  @ApiProperty({
    example: '2026-12-03T07:10:00.000Z',
    nullable: true,
    type: String,
  })
  confirmedAt: string | null;

  @ApiProperty({ example: '2026-12-20T09:00:00.000Z' }) cancelledAt: string;

  @ApiProperty({
    enum: OperatorBonusCancelReason,
    enumName: 'OperatorBonusCancelReason',
    description:
      '`RETURNED` — mijoz olgan buyurtma qaytarildi; `FRAUD` — firibgarlik markazida admin qarori',
  })
  reason: OperatorBonusCancelReason;

  @ApiProperty({
    example: 'FAKE_CONFIRM',
    nullable: true,
    type: String,
    description:
      '`FRAUD` da — hodisa qoidasi (masalan `FAKE_CONFIRM`), aks holda bo‘sh',
  })
  rule: string | null;

  @ApiProperty({
    example: 'Nodira Karimova',
    nullable: true,
    type: String,
    description:
      'Qaror qilgan admin ismi (`FRAUD`); qaytarishda — bo‘sh (tizim)',
  })
  decidedBy: string | null;
}
