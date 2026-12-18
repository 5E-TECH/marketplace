import { FraudActionType } from '@app/common';
import {
  callbackReminderMessage,
  callbackTime,
  fraudMeasureMessage,
  streamCodeOf,
} from './lead-messages';

describe('BE-66 lid-sotuv xabar matnlari', () => {
  it('TC1: ogohlantirish — tur va sabab, sahifa kodi bilan; SMS yo‘q', () => {
    expect(
      fraudMeasureMessage({
        action: FraudActionType.WARN,
        reason: '51 lid, yaroqli 58%',
        streamCode: 'k7Qm2x',
      }),
    ).toEqual({
      title: 'Ogohlantirish',
      body: 'Sahifa k7Qm2x bo‘yicha sizga ogohlantirish berildi. Sabab: 51 lid, yaroqli 58%. Takrorlansa sahifa to‘xtatilishi mumkin.',
      sms: null,
    });
  });

  it('sahifani to‘xtatish va bloklash — kabinetda sabab, SMS qisqa va sababsiz', () => {
    const stop = fraudMeasureMessage({
      action: FraudActionType.STOP_STREAM,
      reason: 'Aldovli reklama.',
      streamCode: 'abc123',
    })!;
    expect(stop.title).toBe('Sahifa to‘xtatildi');
    expect(stop.body).toBe(
      'Sahifa abc123 to‘xtatildi — yangi buyurtma qabul qilinmaydi. Sabab: Aldovli reklama.',
    );
    expect(stop.sms).toContain('abc123');
    expect(stop.sms).not.toContain('Aldovli');

    const block = fraudMeasureMessage({
      action: FraudActionType.BLOCK_AFFILIATE,
      reason: 'Mijoz bazasini o‘g‘irlash',
    })!;
    expect(block.title).toBe('Hisobingiz bloklandi');
    expect(block.body).toContain('Sabab: Mijoz bazasini o‘g‘irlash.');
    expect(block.sms).not.toContain('o‘g‘irlash');
  });

  it('kodsiz (eski hodisa), bo‘sh sabab va xavfli kod — matn baribir to‘g‘ri', () => {
    expect(
      fraudMeasureMessage({
        action: FraudActionType.STOP_STREAM,
        reason: '  ',
        streamCode: '<b>x</b>',
      }),
    ).toMatchObject({
      body: 'Sahifangiz to‘xtatildi — yangi buyurtma qabul qilinmaydi.',
    });
    expect(streamCodeOf(undefined)).toBeNull();
    expect(streamCodeOf(' k7Qm2x ')).toBe('k7Qm2x');
  });

  it('sotuvchiga tegishli bo‘lmagan chora — xabar yo‘q', () => {
    for (const action of [
      FraudActionType.HOLD_FEE,
      FraudActionType.REVOKE_BONUS,
      FraudActionType.DISMISS,
      'X',
    ])
      expect(fraudMeasureMessage({ action, reason: 'r' })).toBeNull();
  });

  it('juda uzun sabab 1000 belgida kesiladi', () => {
    const body = fraudMeasureMessage({
      action: FraudActionType.WARN,
      reason: 'a'.repeat(5000),
    })!.body;
    expect(body.length).toBeLessThan(1100);
  });

  it('TC3: operator eslatmasi — lid raqami va Toshkent vaqti', () => {
    const now = new Date('2026-12-18T09:00:00.000Z'); // 14:00 Toshkent
    expect(
      callbackReminderMessage(
        { leadId: '1277', callbackAt: '2026-12-18T09:05:00.000Z' },
        now,
      ),
    ).toEqual({
      title: 'Qayta qo‘ng‘iroq vaqti yaqin',
      body: 'Lid #1277: 14:05 da mijozga qayta qo‘ng‘iroq qilish kerak.',
    });
    // boshqa kun (Toshkentda 19.12 00:02)
    expect(callbackTime(new Date('2026-12-18T19:02:00.000Z'), now)).toBe(
      '19.12 00:02',
    );
    expect(
      callbackReminderMessage({ leadId: '5', callbackAt: 'yo‘q' }, now).body,
    ).toBe('Lid #5: rejalashtirilgan qayta qo‘ng‘iroq vaqti yaqinlashdi.');
  });
});
