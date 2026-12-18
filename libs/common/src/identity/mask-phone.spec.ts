import { maskPhone } from './mask-phone';

describe('maskPhone', () => {
  it('faqat oxirgi 4 raqam qoladi', () => {
    expect(maskPhone('+998901112233')).toBe('****2233');
  });

  it('bo‘sh yoki yo‘q raqam — null', () => {
    expect(maskPhone(null)).toBeNull();
    expect(maskPhone(undefined)).toBeNull();
    expect(maskPhone('')).toBeNull();
  });
});
