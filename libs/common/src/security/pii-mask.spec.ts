import { activePiiTerms } from '../dto/pii-retention.dto';
import { maskPhone } from '../identity/mask-phone';
import {
  isPiiPhoneToken,
  PII_PHONE_TOKEN_PATTERN,
  piiPhoneToken,
} from './pii-mask';

const SECRET = 'test_integration_secret_min16';

describe('BE-127: telefon niqobi', () => {
  it('16 belgi, to‘liq raqam yo‘q, oxirgi 4 raqam va `maskPhone` ko‘rinishi saqlanadi', () => {
    const token = piiPhoneToken('+998901234567', SECRET);
    expect(token).toHaveLength(16);
    expect(token).toMatch(new RegExp(PII_PHONE_TOKEN_PATTERN));
    expect(token).not.toContain('90123');
    expect(maskPhone(token)).toBe('****4567');
  });

  it('bir raqam — bir niqob, oxirgi 4 raqami bir xil boshqa raqam — boshqa niqob', () => {
    const token = piiPhoneToken('+998901234567', SECRET);
    expect(piiPhoneToken('+998901234567', SECRET)).toBe(token);
    expect(piiPhoneToken('+998911234567', SECRET)).not.toBe(token);
    expect(piiPhoneToken('+998901234567', `${SECRET}-2`)).not.toBe(token);
  });

  it('qayta niqoblash o‘zgartirmaydi; kalitsiz niqoblanmaydi', () => {
    const token = piiPhoneToken('+998901234567', SECRET);
    expect(piiPhoneToken(token, SECRET)).toBe(token);
    expect(isPiiPhoneToken('+998901234567')).toBe(false);
    expect(() => piiPhoneToken('+998901234567', '')).toThrow();
  });
});

describe('BE-127: amaldagi muddatlar — shubhali holat o‘chiq', () => {
  const on = {
    enabled: true,
    leadRetentionDays: 365,
    orderRetentionDays: null,
  };

  it.each([
    ['javob yo‘q', undefined],
    ['null', null],
    ['sukut', { ...on, enabled: false }],
    ['enabled matn', { ...on, enabled: 'true' }],
    ['muddat bo‘sh', { ...on, leadRetentionDays: null }],
    ['muddat 0', { ...on, leadRetentionDays: 0 }],
    ['muddat qisqa', { ...on, leadRetentionDays: 89 }],
    ['muddat matn', { ...on, leadRetentionDays: '365' }],
  ])('%s — null', (_name, setting) => {
    expect(activePiiTerms(setting)).toBeNull();
  });

  it('yoqilgan va muddat berilgan — faqat shu qism', () => {
    expect(activePiiTerms(on)).toEqual({ leadDays: 365, orderDays: null });
  });
});
