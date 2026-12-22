import { noAnswerSmsText } from './no-answer-sms';
import { NO_ANSWER_SMS_QUIET_HOURS, smsQuietUntil } from './sms-quiet-hours';

const tashkent = (iso: string) => new Date(`${iso}+05:00`);

describe('BE-49 13-qoida SMS matni va oynasi', () => {
  it('matn: TZ gapi + brend; aloqa telefoni bo‘lsa oxirida', () => {
    expect(noAnswerSmsText()).toBe(
      'Elchi Market: Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik, lekin bog‘lana olmadik. Tez orada yana qo‘ng‘iroq qilamiz.',
    );
    expect(noAnswerSmsText('+998712000000')).toMatch(
      /qilamiz\. Aloqa: \+998 71 200 00 00$/,
    );
    // noto‘g‘ri raqam matnga tushmaydi
    expect(noAnswerSmsText('71-200-00-00')).not.toContain('Aloqa');
  });

  it.each([
    ['2026-12-22T08:59:00', '2026-12-22T09:00:00'],
    ['2026-12-22T09:00:00', null],
    ['2026-12-22T20:59:59', null],
    ['2026-12-22T21:00:00', '2026-12-23T09:00:00'],
    ['2026-12-22T21:30:00', '2026-12-23T09:00:00'],
    ['2026-12-23T00:30:00', '2026-12-23T09:00:00'],
  ])('oyna 09:00–21:00: %s → %s', (at, expected) => {
    expect(
      smsQuietUntil(tashkent(at), NO_ANSWER_SMS_QUIET_HOURS)?.toISOString() ??
        null,
    ).toBe(expected ? tashkent(expected).toISOString() : null);
  });
});
