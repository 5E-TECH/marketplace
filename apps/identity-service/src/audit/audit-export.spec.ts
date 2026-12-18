import { auditCsvLine, auditMetaText, tashkentStamp } from './audit-export';

/** BE-79 (ADM-6): audit CSV qatori — telefon raqamlari niqoblangan, matn formula bo‘lib ochilmaydi. */
describe('audit CSV (BE-79)', () => {
  it('telefon maydoni (kalitida phone) — oxirgi 4 raqam, ichma-ich ham', () => {
    expect(
      JSON.parse(
        auditMetaText({
          phone: '+998901112233',
          target: { phoneE164: '998935554433', name: 'Ali' },
          phones: ['+998971234567'],
          phoneVerified: true,
        }),
      ),
    ).toEqual({
      phone: '****2233',
      target: { phoneE164: '****4433', name: 'Ali' },
      phones: ['****4567'],
      phoneVerified: true,
    });
  });

  it('matn ichidagi raqam ham yashiriladi; sana, vaqt tamg‘asi, IP va ID o‘zgarmaydi', () => {
    const meta = JSON.parse(
      auditMetaText({
        reason:
          'Mijoz +998 90 123-45-67 va 93 555 44 33 raqamidan qo‘ng‘iroq qildi',
        day: '2026-12-19',
        at: 1734567890123,
        stamp: '1734567890123',
        ip: '192.168.10.25',
        leadId: '1234',
      }),
    ) as Record<string, unknown>;
    expect(meta.reason).toBe(
      'Mijoz ****4567 va ****4433 raqamidan qo‘ng‘iroq qildi',
    );
    expect(meta).toMatchObject({
      day: '2026-12-19',
      at: 1734567890123,
      stamp: '1734567890123',
      ip: '192.168.10.25',
      leadId: '1234',
    });
    expect(auditMetaText(null)).toBe('');
  });

  it('qator: ustunlar tartibi, Toshkent vaqti, «;» va formula himoyasi', () => {
    expect(tashkentStamp('2026-12-19T05:04:03.000Z')).toBe(
      '2026-12-19 10:04:03',
    );
    expect(
      auditCsvLine(
        {
          id: '12',
          createdAt: new Date('2026-12-19T05:04:03.000Z'),
          actorId: '7',
          action: 'user.block',
          entityType: 'User',
          entityId: '=HYPERLINK("x")',
          meta: { reason: '=cmd; spam' },
        },
        'Nodira Karimova',
      ),
    ).toBe(
      // JSON katagi «{» bilan boshlanadi — formula emas; formula bilan boshlangan katak «'» oladi
      '12;2026-12-19 10:04:03;Nodira Karimova;7;user.block;User;"\'=HYPERLINK(""x"")";"{""reason"":""=cmd; spam""}"',
    );
    expect(
      auditCsvLine(
        {
          id: '13',
          createdAt: '2026-12-19T05:04:03.000Z',
          actorId: null,
          action: 'system.job',
          entityType: null,
          entityId: null,
          meta: null,
        },
        null,
      ),
    ).toBe('13;2026-12-19 10:04:03;;;system.job;;;');
  });
});
