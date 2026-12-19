import { LeadReviewReason, LeadStatus } from '@app/common';
import {
  deviceWindowStart,
  duplicateDecision,
  isHoneypotFilled,
  LEAD_RULES,
  leadDeviceId,
  phoneOperatorAllowed,
  rateReview,
  rateReviewNote,
} from './lead-rules';

const now = new Date('2026-12-10T10:00:00.000Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 3600 * 1000);
const prev = (status: LeadStatus, rejectedAt: Date | null = null) => ({
  id: '7001',
  status,
  rejectedAt,
});

describe('Lid qoidalari (BE-12; TZ 5-bo‘lim)', () => {
  it('qiymatlar TZ va karta bilan bir xil', () => {
    expect(LEAD_RULES).toEqual({
      duplicateWindowDays: 30,
      rejectedReopenDays: 3,
      contactWindowDays: 3,
      ipWindowMinutes: 10,
      ipMaxLeads: 5,
      deviceWindowMinutes: 10,
      deviceMaxLeads: 5,
      blacklistRejections: 2,
    });
  });

  it('avvalgi lid yo‘q → yangi lid', () => {
    expect(duplicateDecision(null, now)).toEqual({ kind: 'NEW' });
  });

  it.each([
    LeadStatus.NEW,
    LeadStatus.BOOKED,
    LeadStatus.CALLBACK,
    LeadStatus.CONFIRMED,
  ])('9-qoida: avvalgi lid %s → qo‘shiladi', (status) => {
    expect(duplicateDecision(prev(status), now)).toEqual({
      kind: 'MERGE',
      rootId: '7001',
    });
  });

  it('10-qoida: «Aloqa bo‘lmadi» → qayta ochiladi', () => {
    expect(duplicateDecision(prev(LeadStatus.NO_CONTACT), now)).toEqual({
      kind: 'REOPEN_AND_MERGE',
      rootId: '7001',
    });
  });

  it('«Rad etildi»: 3 kun ichida qo‘shiladi, 3 kundan keyin yangi lid (9, 10-qoidalar)', () => {
    expect(
      duplicateDecision(prev(LeadStatus.REJECTED, daysAgo(2)), now),
    ).toEqual({ kind: 'MERGE', rootId: '7001' });
    expect(
      duplicateDecision(prev(LeadStatus.REJECTED, daysAgo(3)), now),
    ).toEqual({ kind: 'NEW' });
  });

  it('yashirin maydon: bo‘sh satr — odam, boshqa qiymat — bot', () => {
    expect(isHoneypotFilled(undefined)).toBe(false);
    expect(isHoneypotFilled('')).toBe(false);
    expect(isHoneypotFilled('x')).toBe(true);
    expect(isHoneypotFilled(0)).toBe(true);
  });

  it('operator kodi: ro‘yxat berilmasa tekshirilmaydi, berilsa faqat ro‘yxatdagilar', () => {
    expect(phoneOperatorAllowed('+998121234567', [])).toBe(true);
    expect(phoneOperatorAllowed('+998901234567', ['90', '91'])).toBe(true);
    expect(phoneOperatorAllowed('+998121234567', ['90', '91'])).toBe(false);
  });

  describe('BE-53: bir qurilmadan ko‘p ariza (LID-5)', () => {
    it('qurilma ID si: 8–64 belgi, lotin harfi, raqam, - va _; bo‘shliq kesiladi; boshqasi — null', () => {
      expect(leadDeviceId('3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8')).toBe(
        '3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8',
      );
      expect(leadDeviceId('  abcd_1234  ')).toBe('abcd_1234');
      expect(leadDeviceId('a'.repeat(64))).toBe('a'.repeat(64));
      for (const bad of [
        undefined,
        null,
        '',
        '   ',
        'abc1234', // 7 belgi
        'a'.repeat(65),
        'qurilma 123',
        'device.id.123',
        'qurilma’123',
        12345678,
        { id: 'abcd1234' },
      ])
        expect(leadDeviceId(bad)).toBeNull();
    });

    it('oraliq boshi: sozlamadagi daqiqa, sukut — 10', () => {
      expect(deviceWindowStart(now)).toEqual(
        new Date(now.getTime() - 10 * 60_000),
      );
      expect(deviceWindowStart(now, 30)).toEqual(
        new Date(now.getTime() - 30 * 60_000),
      );
    });

    it('sabab: 5 tadan ortig‘i (6-ariza) tekshiruvga; qurilma ID si yo‘q — qurilma qoidasi qo‘llanmaydi; ikkalasi oshsa — IP_RATE', () => {
      const base = { ipMaxLeads: 5, deviceMaxLeads: 5 };
      expect(rateReview({ ...base, ipLeads: 0, deviceLeads: 4 })).toEqual({
        ip: false,
        device: false,
        reason: null,
      });
      // TC1: 6-ariza (oldin 5 ta), har xil IP
      expect(rateReview({ ...base, ipLeads: 1, deviceLeads: 5 })).toEqual({
        ip: false,
        device: true,
        reason: LeadReviewReason.DEVICE_RATE,
      });
      // TC2: deviceId siz
      expect(rateReview({ ...base, ipLeads: 0, deviceLeads: null })).toEqual({
        ip: false,
        device: false,
        reason: null,
      });
      expect(rateReview({ ...base, ipLeads: 5, deviceLeads: null })).toEqual({
        ip: true,
        device: false,
        reason: LeadReviewReason.IP_RATE,
      });
      expect(rateReview({ ...base, ipLeads: 7, deviceLeads: 9 })).toEqual({
        ip: true,
        device: true,
        reason: LeadReviewReason.IP_RATE,
      });
      // sozlamadan chegara: 2 tadan ortig‘i
      expect(
        rateReview({
          ipMaxLeads: 5,
          deviceMaxLeads: 2,
          ipLeads: 0,
          deviceLeads: 2,
        }).reason,
      ).toBe(LeadReviewReason.DEVICE_RATE);
    });

    it('lid tarixi izohi: qaysi qoida(lar) oshgani', () => {
      expect(rateReviewNote({ ip: false, device: false })).toBeNull();
      expect(rateReviewNote({ ip: true, device: false })).toBe(
        'tekshiruvga: bir IP dan ko‘p ariza',
      );
      expect(rateReviewNote({ ip: false, device: true })).toBe(
        'tekshiruvga: bir qurilmadan ko‘p ariza',
      );
      expect(rateReviewNote({ ip: true, device: true })).toBe(
        'tekshiruvga: bir IP dan ko‘p ariza va bir qurilmadan ko‘p ariza',
      );
    });
  });
});
