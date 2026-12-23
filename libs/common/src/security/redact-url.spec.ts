import { redactUrl } from './redact-url';

describe('redactUrl (BE-15, BE-30)', () => {
  it('imzolangan havola tokeni yashiriladi, boshqa yo‘llar o‘zgarmaydi', () => {
    expect(redactUrl('/api/v1/call-recordings/abc.def')).toBe(
      '/api/v1/call-recordings/[havola]',
    );
    expect(redactUrl('/api/v1/signed-files/abc.def?x=1')).toBe(
      '/api/v1/signed-files/[havola]?x=1',
    );
    expect(redactUrl('/api/v1/calls/501/recording-link')).toBe(
      '/api/v1/calls/501/recording-link',
    );
    // CSV chiptasi ichida filtr (qidiruvdagi mijoz ismi) bor
    expect(redactUrl('/api/v1/admin/leads/exports/eyJ2.abc')).toBe(
      '/api/v1/admin/leads/exports/[havola]',
    );
    expect(redactUrl('/api/v1/admin/leads/export')).toBe(
      '/api/v1/admin/leads/export',
    );
    // BE-108: obunadan chiqish tokeni (raqamni obunadan chiqaradi)
    expect(
      redactUrl('/api/v1/marketing-consent/unsubscribe/42.abcDEF_-0123?x=1'),
    ).toBe('/api/v1/marketing-consent/unsubscribe/[havola]?x=1');
    // BE-109: kampaniya SMS idagi shaxsiy havola
    expect(
      redactUrl('/api/v1/storefront/repeat-offers/42.abcDEF_-0123/open'),
    ).toBe('/api/v1/storefront/repeat-offers/[havola]/open');
    // BE-71: Eskiz callback siri
    expect(redactUrl('/api/v1/webhooks/sms/eskiz/abcDEF_-0123')).toBe(
      '/api/v1/webhooks/sms/eskiz/[havola]',
    );
    expect(redactUrl('/api/v1/marketing-consent')).toBe(
      '/api/v1/marketing-consent',
    );
    expect(redactUrl(undefined)).toBeUndefined();
  });
});
