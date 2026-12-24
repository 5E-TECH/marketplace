import { LeadOrderStatus, OrderStatusChangedEvent } from '@app/common';
import { customerSmsText } from '../order-sms';
import { otpText } from '../otp-sms.controller';
import { smsParts, toGsmText } from './sms-text';

describe('BE-71: SMS matni GSM-7 da', () => {
  it('o‘zbekcha apostroflar, tire, qo‘shtirnoq va bo‘shliqlar oddiy belgiga', () => {
    expect(
      toGsmText('o‘ g’ oʻ gʼ o` o´ — – − «A» “B” … ×2 №5 1\u00A0000'),
    ).toBe("o' g' o' g' o' o' - - - \"A\" \"B\" ... x2 N5 1 000");
    // kirill va havola o‘zgarmaydi
    const same = 'Сизнинг буюртмангиз https://elchimarket.uz/t/a_b-C?x=1';
    expect(toGsmText(same)).toBe(same);
  });

  it('bo‘laklar soni: GSM 160/153, kengaytma belgisi ikki o‘rin, UCS-2 70/67', () => {
    expect(smsParts('a'.repeat(160))).toBe(1);
    expect(smsParts('a'.repeat(161))).toBe(2);
    expect(smsParts('a'.repeat(306))).toBe(2);
    expect(smsParts('a'.repeat(307))).toBe(3);
    expect(smsParts(`${'a'.repeat(159)}€`)).toBe(2);
    expect(smsParts('ш'.repeat(70))).toBe(1);
    expect(smsParts('ш'.repeat(71))).toBe(2);
    expect(smsParts('ш'.repeat(135))).toBe(3);
  });

  it('haqiqiy matnlar: kirish kodi 2 → 1; bitta buyurtmaning uchta SMS i kam bo‘lakda', () => {
    const otp = otpText('305918', 'LOGIN');
    expect([smsParts(otp), smsParts(toGsmText(otp))]).toEqual([2, 1]);

    const event = (status: LeadOrderStatus) =>
      ({
        orderId: '1284',
        orderNumber: 'L-1284',
        status,
        recipient: { whereDeliver: 'CENTER' },
        items: [
          { name: 'Simsiz quloqchinlar', quantity: 1, salePrice: 262000 },
        ],
        delivery: { mode: 'PARTIAL', cost: 30000 },
        codAmount: 292000,
        parcel: { shipmentId: '1251131', trackingUrl: null },
      }) as unknown as OrderStatusChangedEvent;
    const texts = [
      LeadOrderStatus.CONFIRMED,
      LeadOrderStatus.IN_TRANSIT,
      LeadOrderStatus.DELIVERED,
    ].map((status) => customerSmsText(event(status), 'Qo‘qon shahri')!.body);
    const total = (list: string[]) =>
      list.reduce((sum, text) => sum + smsParts(text), 0);
    expect([total(texts), total(texts.map(toGsmText))]).toEqual([7, 5]);
  });
});
