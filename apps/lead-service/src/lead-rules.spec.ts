import {
  LeadOrderStatus,
  LeadRejectReason,
  LeadReviewReason,
  LeadStatus,
  PROBLEM_ORDER_RULES,
} from '@app/common';
import {
  afterOrderNote,
  afterRejectionNote,
  deviceWindowStart,
  duplicateDecision,
  FINISHED_ORDER_STATUSES,
  isHoneypotFilled,
  isOrderFinished,
  LEAD_RULES,
  leadDeviceId,
  phoneOperatorAllowed,
  rateReview,
  rateReviewNote,
  repeatLeadNote,
} from './lead-rules';

const now = new Date('2026-12-10T10:00:00.000Z');
const prev = (status: LeadStatus) => ({ id: '7001', status });

describe('Lid qoidalari (BE-12; TZ 5-bo‘lim)', () => {
  it('qiymatlar TZ va karta bilan bir xil', () => {
    expect(LEAD_RULES).toEqual({
      duplicateWindowDays: 30,
      rejectedDailyMax: 3, // BE-141: spam to‘sig‘i [taklif]
      contactWindowDays: 3,
      ipWindowMinutes: 10,
      ipMaxLeads: 5,
      deviceWindowMinutes: 10,
      deviceMaxLeads: 5,
      blacklistRejections: 2,
      finishedOrderNewLead: true,
      noAnswerSms: false, // BE-49: 13-qoida SMS i sukutda o‘chiq (ega qarori)
    });
  });

  it('avvalgi lid yo‘q → yangi lid', () => {
    expect(duplicateDecision(null)).toEqual({ kind: 'NEW' });
  });

  it.each([
    LeadStatus.NEW,
    LeadStatus.BOOKED,
    LeadStatus.CALLBACK,
    LeadStatus.CONFIRMED,
  ])('9-qoida: avvalgi lid %s → qo‘shiladi', (status) => {
    expect(duplicateDecision(prev(status))).toEqual({
      kind: 'MERGE',
      rootId: '7001',
    });
  });

  it('10-qoida: «Aloqa bo‘lmadi» → qayta ochiladi', () => {
    expect(duplicateDecision(prev(LeadStatus.NO_CONTACT))).toEqual({
      kind: 'REOPEN_AND_MERGE',
      rootId: '7001',
    });
  });

  it('BE-141 (10-qoida): «Rad etildi» → darhol yangi lid, rad sababi havolada; 24 soatda 3 ta rad bo‘lsa — qo‘shiladi', () => {
    const rejected = {
      ...prev(LeadStatus.REJECTED),
      rejectReason: LeadRejectReason.TOO_EXPENSIVE,
    };
    const decide = (rejectedToday: number) =>
      duplicateDecision(rejected, {
        finishedOrderNewLead: true,
        rejectedToday,
      });
    for (const count of [1, 2])
      expect(decide(count)).toEqual({
        kind: 'NEW',
        afterRejection: {
          leadId: '7001',
          rejectReason: LeadRejectReason.TOO_EXPENSIVE,
        },
      });
    expect(decide(LEAD_RULES.rejectedDailyMax)).toEqual({
      kind: 'MERGE',
      rootId: '7001',
    });
    expect(duplicateDecision(prev(LeadStatus.REJECTED))).toEqual({
      kind: 'NEW',
      afterRejection: { leadId: '7001', rejectReason: null },
    });
    expect(afterRejectionNote('7001', 'Qimmat')).toBe(
      'Avvalgi lid #7001 rad etilgan («Qimmat») — yangi ariza yangi lid (10-qoida)',
    );
  });

  describe('BE-50: buyurtmasi yakunlangan liddan keyingi ariza (9-qoida, EQ-04 [taklif])', () => {
    const confirmed = (
      orderStatus: LeadOrderStatus | null,
      orderId: string | null = '9001',
    ) => ({
      id: '7001',
      status: LeadStatus.CONFIRMED,
      orderId,
      orderStatus,
    });

    it('yakunlangan holatlar: yetkazildi va keyingilari, rad va qaytish, bekor — BE-96 ochiq ro‘yxatining aynan to‘ldiruvchisi', () => {
      expect([...FINISHED_ORDER_STATUSES].sort()).toEqual(
        [
          LeadOrderStatus.DELIVERED,
          LeadOrderStatus.REMITTED,
          LeadOrderStatus.RETURN_REQUESTED,
          LeadOrderStatus.SETTLED,
          LeadOrderStatus.REFUSED,
          LeadOrderStatus.RETURNING,
          LeadOrderStatus.RETURNED_GRADED,
          LeadOrderStatus.CANCELLED,
        ].sort(),
      );
      for (const status of Object.values(LeadOrderStatus))
        expect([status, isOrderFinished(status)]).toEqual([
          status,
          !PROBLEM_ORDER_RULES.signalOpen.includes(status),
        ]);
      expect(isOrderFinished(null)).toBe(false);
      expect(isOrderFinished(undefined)).toBe(false);
    });

    it('TC1: avvalgi lid buyurtmasi «Yetkazildi», 10 kundan keyin ariza → yangi lid, avvalgi lidga havola', () => {
      expect(duplicateDecision(confirmed(LeadOrderStatus.DELIVERED))).toEqual({
        kind: 'NEW',
        afterOrder: {
          leadId: '7001',
          orderId: '9001',
          orderStatus: LeadOrderStatus.DELIVERED,
        },
      });
    });

    it('TC2: avvalgi buyurtma «Yo‘lda» (va boshqa ochiq holatlar) → avvalgi lidga qo‘shiladi', () => {
      for (const status of PROBLEM_ORDER_RULES.signalOpen)
        expect(duplicateDecision(confirmed(status))).toEqual({
          kind: 'MERGE',
          rootId: '7001',
        });
      // holat hodisasi hali kelmagan yoki buyurtma hali yaratilmagan — ochiq deb olinadi (BE-96 bilan bir xil)
      expect(duplicateDecision(confirmed(null))).toEqual({
        kind: 'MERGE',
        rootId: '7001',
      });
      expect(duplicateDecision(confirmed(null, null))).toEqual({
        kind: 'MERGE',
        rootId: '7001',
      });
    });

    it('TC3: bekor qilingan buyurtma → yangi lid; rad etilgan va qaytgan posilka ham', () => {
      for (const status of [
        LeadOrderStatus.CANCELLED,
        LeadOrderStatus.REFUSED,
        LeadOrderStatus.RETURNING,
        LeadOrderStatus.RETURNED_GRADED,
        LeadOrderStatus.REMITTED,
        LeadOrderStatus.RETURN_REQUESTED,
        LeadOrderStatus.SETTLED,
      ])
        expect(duplicateDecision(confirmed(status))).toMatchObject({
          kind: 'NEW',
          afterOrder: { leadId: '7001', orderStatus: status },
        });
    });

    it('sozlama o‘chiq (`finished_order_new_lead` = 0) → eski tartib: qo‘shiladi', () => {
      expect(
        duplicateDecision(confirmed(LeadOrderStatus.DELIVERED), {
          finishedOrderNewLead: false,
        }),
      ).toEqual({ kind: 'MERGE', rootId: '7001' });
    });

    it('faqat «Tasdiqlangan» lidga: boshqa holatdagi lidda buyurtma holati qarorni o‘zgartirmaydi', () => {
      for (const status of [
        LeadStatus.NEW,
        LeadStatus.BOOKED,
        LeadStatus.CALLBACK,
      ])
        expect(
          duplicateDecision({
            ...confirmed(LeadOrderStatus.DELIVERED),
            status,
          }),
        ).toEqual({ kind: 'MERGE', rootId: '7001' });
      // «Rad etildi» — 10-qoida: buyurtma havolasi emas, rad havolasi
      expect(
        duplicateDecision({
          ...confirmed(LeadOrderStatus.CANCELLED),
          status: LeadStatus.REJECTED,
        }),
      ).toEqual({
        kind: 'NEW',
        afterRejection: { leadId: '7001', rejectReason: null },
      });
    });

    it('lid tarixi izohlari: holat nomi o‘zbekcha, havola ikkala tomonda', () => {
      const link = {
        leadId: '7001',
        orderId: '9001',
        orderStatus: LeadOrderStatus.DELIVERED,
      };
      expect(afterOrderNote(link)).toBe(
        'Avvalgi lid #7001 buyurtmasi yakunlangan (Yetkazildi) — yangi ariza yangi lid (9-qoida)',
      );
      expect(
        repeatLeadNote(
          { ...link, orderStatus: LeadOrderStatus.CANCELLED },
          '7002',
        ),
      ).toBe(
        'Mijoz yana ariza qoldirdi — yangi lid #7002 ochildi: buyurtma yakunlangan (Bekor qilindi), 9-qoida',
      );
    });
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
