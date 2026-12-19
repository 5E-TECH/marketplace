import { describeAgent, normalizeClient } from './client-info';

/** BE-25 (FE-15 §7): qurilma — IP va User-Agent tozalanadi, kartada «Chrome · Windows». */
describe('client-info (BE-25 FE-15)', () => {
  it('IP: IPv4-mapped `::ffff:` olib tashlanadi, IPv6 qoladi, yaroqsiz — null', () => {
    expect(normalizeClient({ ip: '::ffff:203.0.113.31' }).ip).toBe(
      '203.0.113.31',
    );
    expect(normalizeClient({ ip: ' 2001:db8::1 ' }).ip).toBe('2001:db8::1');
    expect(normalizeClient({ ip: '::1' }).ip).toBe('::1');
    for (const ip of ['', 'localhost', '1.2.3.4; DROP', 'a'.repeat(65), 42])
      expect([ip, normalizeClient({ ip }).ip]).toEqual([ip, null]);
    expect(normalizeClient(undefined)).toEqual({ ip: null, userAgent: null });
    expect(normalizeClient('x')).toEqual({ ip: null, userAgent: null });
  });

  it('User-Agent: boshqaruv belgilari olib tashlanadi, 512 belgigacha, bo‘sh — null', () => {
    expect(normalizeClient({ userAgent: 'A\u0000B\nC' }).userAgent).toBe(
      'A B C',
    );
    expect(
      normalizeClient({ userAgent: 'x'.repeat(600) }).userAgent,
    ).toHaveLength(512);
    expect(normalizeClient({ userAgent: '   ' }).userAgent).toBeNull();
  });

  it.each([
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Chrome',
      'Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      'Edge',
      'Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 YaBrowser/24.12.0.0 Safari/537.36',
      'Yandex',
      'Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0',
      'Opera',
      'Windows',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      'Safari',
      'iPhone',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
      'Chrome',
      'iPhone',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:128.0) Gecko/20100101 Firefox/128.0',
      'Firefox',
      'macOS',
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
      'Samsung Internet',
      'Android',
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Chrome',
      'Linux',
    ],
    ['curl/8.5.0', '', ''],
  ])('%s → %s · %s', (ua, browser, os) => {
    expect(describeAgent(ua)).toEqual({ browser, os });
  });

  it('User-Agent yo‘q — bo‘sh qatorlar', () => {
    expect(describeAgent(null)).toEqual({ browser: '', os: '' });
  });
});
