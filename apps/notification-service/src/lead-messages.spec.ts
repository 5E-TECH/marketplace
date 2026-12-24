import { FraudActionType } from '@app/common';
import {
  callbackReminderMessage,
  callbackTime,
  feeOverdueMessage,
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

  it('BE-65 TC3: ushlangan haq muddati — eslatma va avtomatik qo‘yib yuborish; ko‘pi bilan 10 lid raqami; noto‘g‘ri — null', () => {
    const holds = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        leadId: String(100 + i),
        affiliateId: '42',
        incidentId: '7',
        heldAt: '2026-11-01T00:00:00.000Z',
        days: 31,
      }));
    expect(
      feeOverdueMessage({ mode: 'REMIND', maxDays: 30, holds: holds(2) }),
    ).toEqual({
      title: 'Ushlangan haq muddati o‘tdi',
      body: '2 ta lid bo‘yicha sotuvchi haqi 30 kundan ortiq ushlab turilibdi — qaror kerak (Firibgarlik markazi): #100, #101.',
      leadIds: ['100', '101'],
    });
    const released = feeOverdueMessage({
      mode: 'RELEASED',
      maxDays: 14,
      holds: holds(12),
    })!;
    expect(released.title).toBe('Ushlangan haq avtomatik qo‘yib yuborildi');
    expect(released.body).toBe(
      '12 ta lid bo‘yicha sotuvchi haqi 14 kun o‘tgani uchun avtomatik qo‘yib yuborildi: #100, #101, #102, #103, #104, #105, #106, #107, #108, #109 va yana 2 ta.',
    );
    expect(released.leadIds).toHaveLength(12);
    expect(
      feeOverdueMessage({
        mode: 'BOSHQA' as never,
        maxDays: 30,
        holds: holds(1),
      }),
    ).toBeNull();
    expect(
      feeOverdueMessage({ mode: 'REMIND', maxDays: 0, holds: holds(1) }),
    ).toBeNull();
    expect(
      feeOverdueMessage({
        mode: 'REMIND',
        maxDays: 30,
        holds: [{ leadId: '<script>' } as never],
      }),
    ).toBeNull();
  });
});
