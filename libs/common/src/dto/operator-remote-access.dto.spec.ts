import { isRemoteClient } from './operator-remote-access.dto';

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const CHROME_ANDROID_TABLET =
  'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('BE-78 isRemoteClient (qurilma turi)', () => {
  it('`X-Client-Platform: mobile` — masofaviy (katta-kichik harf, bo‘shliq, massiv)', () => {
    expect(isRemoteClient({ 'x-client-platform': 'mobile' })).toBe(true);
    expect(isRemoteClient({ 'x-client-platform': ' Mobile ' })).toBe(true);
    expect(isRemoteClient({ 'x-client-platform': ['MOBILE', 'web'] })).toBe(
      true,
    );
  });

  it('telefon va planshet brauzeri — sarlavhasiz ham, `web` deb yuborsa ham masofaviy', () => {
    expect(isRemoteClient({ 'user-agent': SAFARI_IPHONE })).toBe(true);
    expect(isRemoteClient({ 'user-agent': CHROME_ANDROID_TABLET })).toBe(true);
    expect(
      isRemoteClient({
        'x-client-platform': 'web',
        'user-agent': SAFARI_IPHONE,
      }),
    ).toBe(true);
  });

  it('kompyuter brauzeri, sarlavhasiz so‘rov va boshqa qiymat — masofaviy emas', () => {
    expect(isRemoteClient({ 'user-agent': CHROME_WINDOWS })).toBe(false);
    expect(
      isRemoteClient({
        'x-client-platform': 'web',
        'user-agent': CHROME_WINDOWS,
      }),
    ).toBe(false);
    expect(isRemoteClient({ 'x-client-platform': 'tablet' })).toBe(false);
    expect(isRemoteClient({})).toBe(false);
    expect(isRemoteClient(undefined)).toBe(false);
  });
});
