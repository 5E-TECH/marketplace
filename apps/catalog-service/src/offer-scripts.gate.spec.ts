import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of, throwError } from 'rxjs';
import { OfferScriptsGate } from './offer-scripts.gate';

describe('BE-90 (OPR-10): OfferScriptsGate', () => {
  const gate = (flag: string | undefined, send: jest.Mock) =>
    new OfferScriptsGate(
      new ConfigService(
        flag === undefined ? {} : { OFFER_SCRIPTS_REQUIRED: flag },
      ),
      { send } as never,
    );
  const content = (callScript: string | null, callScriptRu: string | null) =>
    of({
      productId: '10',
      callScript,
      callScriptRu,
      highlights: [],
      boxContents: [],
    });

  it('bayroq o‘chiq — tekshirmaydi, so‘rov yubormaydi', async () => {
    const send = jest.fn();
    await expect(
      gate(undefined, send).assertReady('10'),
    ).resolves.toBeUndefined();
    await expect(gate('off', send).assertReady('10')).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('yoqilganda: ikkala skript — o‘tadi; ru yoki uz bo‘sh (probel ham) — 400', async () => {
    await expect(
      gate(
        'on',
        jest.fn(() => content('Salom', 'Привет')),
      ).assertReady('10'),
    ).resolves.toBeUndefined();
    for (const [uz, ru] of [
      ['Salom', null],
      ['Salom', '  '],
      [null, 'Привет'],
    ])
      await expect(
        gate(
          'on',
          jest.fn(() => content(uz, ru)),
        ).assertReady('10'),
      ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('offer matni hali yo‘q (null) — 400', async () => {
    await expect(
      gate(
        'true',
        jest.fn(() => of(null)),
      ).assertReady('10'),
    ).rejects.toThrow(/o‘zbek va rus skripti kiritilmagan/);
  });

  it('yoqilganda lead-service javob bermasa — 503 (qoida tekshiruvsiz o‘tib ketmaydi)', async () => {
    await expect(
      gate(
        'on',
        jest.fn(() => throwError(() => ({ status: 500, message: 'x' }))),
      ).assertReady('10'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
