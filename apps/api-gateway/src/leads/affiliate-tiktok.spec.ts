import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { of } from 'rxjs';
import {
  AffiliateCapiDeliveriesQueryDto,
  AffiliateCapiEvent,
  AffiliateDeliveryView,
  AffiliateStreamDto,
  AffiliateTiktokDeliveryDto,
  CreateLandingClickDto,
  Role,
  ROLES_KEY,
  UpdateAffiliateStreamDto,
} from '@app/common';
import { AffiliateStreamsController } from './affiliate-streams.controller';

/** main.ts dagi sozlama: e’lon qilinmagan maydon — 400. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const parse = <T>(metatype: new () => T, value: unknown): Promise<T> =>
  pipe.transform(value, { type: 'body', metatype });
const props = (dto: new () => unknown): string[] =>
  (
    Reflect.getMetadata(
      'swagger/apiModelPropertiesArray',
      dto.prototype,
    ) as string[]
  ).map((p) => p.replace(/^:/, ''));

describe('BE-111: TikTok — sotuvchi API si', () => {
  it('jurnal va tafsilot: faqat AFFILIATE, sotuvchi ID si tokendan, filtrlar RPC ga o‘tadi', async () => {
    const send = jest.fn(() => of({ ok: true }));
    const aff = new AffiliateStreamsController({ send } as never);
    expect(Reflect.getMetadata(ROLES_KEY, AffiliateStreamsController)).toEqual([
      Role.AFFILIATE,
    ]);
    const query = {
      page: 2,
      limit: 10,
      streamId: '3301',
      event: AffiliateCapiEvent.PURCHASE,
      status: AffiliateDeliveryView.FAILED,
      from: '2027-01-08',
      to: '2027-01-14',
      leadId: '1284',
    };
    await aff.tiktokDeliveries(
      '77',
      await parse(AffiliateCapiDeliveriesQueryDto, query),
    );
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'lead.tiktok.journal' },
      { affiliateId: '77', query },
    );
    await aff.tiktokDelivery('77', '601');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'lead.tiktok.detail' },
      { affiliateId: '77', id: '601' },
    );
  });

  it('klik: ttclid va ttp qabul qilinadi', async () => {
    const click = { code: 'k7Qm2x', ttclid: 'E.C.P.abc', ttp: '2abcDEF' };
    await expect(parse(CreateLandingClickDto, click)).resolves.toEqual(click);
    await expect(
      parse(CreateLandingClickDto, { ...click, ttclid: 'x'.repeat(1025) }),
    ).rejects.toThrow();
  });

  it('token: chetdagi bo‘shliq olinadi, bo‘sh satr — o‘chirish; ichida bo‘shliq yoki qator ko‘chirish — 400', async () => {
    await expect(
      parse(UpdateAffiliateStreamDto, { tiktokToken: ' abc123\n' }),
    ).resolves.toEqual({ tiktokToken: 'abc123' });
    await expect(
      parse(UpdateAffiliateStreamDto, { tiktokToken: '' }),
    ).resolves.toEqual({ tiktokToken: '' });
    for (const bad of [
      'abc 123',
      'abc\r\nX-Evil: 1',
      'токен',
      'abc"1',
      'abc\\1',
      '   ',
      5,
    ])
      await expect(
        parse(UpdateAffiliateStreamDto, { tiktokToken: bad }),
      ).rejects.toThrow();
  });

  it('token javobda qaytmaydi; jurnal maydonlari CAPI jurnali bilan bir xil', () => {
    expect(props(AffiliateStreamDto)).toEqual(
      expect.arrayContaining(['hasTiktokToken', 'tiktokTokenSetAt']),
    );
    expect(props(AffiliateStreamDto)).not.toContain('tiktokToken');
    expect(props(AffiliateTiktokDeliveryDto).sort()).toEqual(
      [
        'id',
        'leadId',
        'streamCode',
        'event',
        'status',
        'attempts',
        'responseCode',
        'lastError',
        'value',
        'deliveredAt',
        'nextAttemptAt',
        'createdAt',
      ].sort(),
    );
  });
});
