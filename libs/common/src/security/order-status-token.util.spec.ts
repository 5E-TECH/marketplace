import { ConfigService } from '@nestjs/config';
import {
  orderStatusLeadId,
  orderStatusLink,
  orderStatusToken,
} from './order-status-token.util';

const SECRET = 'be137-sinov-kaliti-0123456789-abcdef';
const URL = 'https://elchimarket.uz/buyurtma/holat';
const config = (values: Record<string, string> = {}) =>
  new ConfigService({
    ORDER_STATUS_SECRET: SECRET,
    ORDER_STATUS_URL: URL,
    ...values,
  });

describe('buyurtma holati tokeni (BE-137)', () => {
  it('imzolangan token faqat o‘z arizasini ochadi; ichida telefon yo‘q', () => {
    const token = orderStatusToken(config(), '7001')!;
    expect(token).toMatch(/^7001\.[A-Za-z0-9_-]{22}$/);
    expect(orderStatusLeadId(config(), token)).toBe('7001');
    expect(orderStatusToken(config(), '7001')).toBe(token);
    // imzo boshqa arizaga ko‘chirib bo‘lmaydi
    expect(
      orderStatusLeadId(config(), token.replace('7001.', '7002.')),
    ).toBeNull();
  });

  it('begona kalit, buzilgan yoki noto‘g‘ri shakldagi token — null', () => {
    const token = orderStatusToken(config(), '7001')!;
    const last = token.endsWith('A') ? 'B' : 'A';
    for (const bad of [
      orderStatusToken(config({ ORDER_STATUS_SECRET: `${SECRET}x` }), '7001'),
      token.slice(0, -1) + last,
      token.slice(0, -1),
      `${token}A`,
      ` ${token}`,
      `0${token}`,
      '7001.',
      '7001',
      '',
      undefined,
      null,
      7001,
      { token },
      `99999999999999999999.${token.split('.')[1]}`,
    ])
      expect(orderStatusLeadId(config(), bad)).toBeNull();
  });

  it('kalit yo‘q yoki qisqa — token berilmaydi va hech qaysi token o‘tmaydi', () => {
    const token = orderStatusToken(config(), '7001');
    for (const secret of ['', '   ', 'qisqa', 'x'.repeat(31)]) {
      const weak = config({ ORDER_STATUS_SECRET: secret });
      expect(orderStatusToken(weak, '7001')).toBeNull();
      expect(orderStatusLeadId(weak, token)).toBeNull();
      expect(orderStatusLink(weak, '7001')).toBeNull();
    }
  });

  it('havola faqat https manzil va kalit bilan; oxiridagi «/» takrorlanmaydi', () => {
    const token = orderStatusToken(config(), '7001');
    expect(orderStatusLink(config(), '7001')).toBe(`${URL}/${token}`);
    expect(
      orderStatusLink(config({ ORDER_STATUS_URL: `${URL}//` }), '7001'),
    ).toBe(`${URL}/${token}`);
    for (const url of ['', 'http://elchimarket.uz/holat', 'elchimarket.uz'])
      expect(
        orderStatusLink(config({ ORDER_STATUS_URL: url }), '7001'),
      ).toBeNull();
    expect(orderStatusLink(config(), 'abc')).toBeNull();
  });
});
