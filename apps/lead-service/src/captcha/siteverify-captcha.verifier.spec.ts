import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { setFlagsFromString } from 'v8';
import { runInNewContext } from 'vm';
import { RPC_TIMEOUT_MS } from '@app/common';
import { Lead } from '../entities';
import { CaptchaGateService } from './captcha-gate.service';
import { captchaVerifierOf, captchaVerifierProvider } from './captcha.provider';
import { CaptchaResult } from './captcha-verifier';
import {
  CAPTCHA_RESPONSE_MAX_BYTES,
  CAPTCHA_VERIFY_TIMEOUT_MS,
  SiteverifyCaptchaVerifier,
} from './siteverify-captcha.verifier';

/** BE-86: `siteverify` adapteri — lokal soxta provayder serveri bilan (tashqi so‘rov yo‘q). */
describe('SiteverifyCaptchaVerifier (BE-86)', () => {
  let server: Server;
  let url: string;
  let reply: (req: IncomingMessage, res: ServerResponse) => void;
  let paths: string[];
  let received: { type?: string; body: URLSearchParams } | undefined;
  let errorLog: jest.SpyInstance;

  const json = (body: unknown, status = 200) => {
    reply = (_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
  };
  const verify = (timeoutMs?: number) =>
    new SiteverifyCaptchaVerifier(url, 'sinov-kalit', timeoutMs).verify(
      'sinov-token',
    );

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        paths.push(req.url!);
        received = {
          type: req.headers['content-type'],
          body: new URLSearchParams(Buffer.concat(chunks).toString()),
        };
        reply(req, res);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/verify`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    received = undefined;
    paths = [];
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('success: true — VALID; so‘rov form shaklida, faqat kalit va token', async () => {
    json({ success: true });
    expect(await verify()).toBe(CaptchaResult.VALID);
    expect(received?.type).toContain('application/x-www-form-urlencoded');
    expect(Object.fromEntries(received!.body)).toEqual({
      secret: 'sinov-kalit',
      response: 'sinov-token',
    });
  });

  it('token xatosi (soxta, eskirgan, takror; kodsiz ham) — INVALID', async () => {
    for (const codes of [
      ['invalid-input-response'],
      ['timeout-or-duplicate'],
      ['expired-input-response'],
      ['already-seen-response'],
      ['invalid-or-already-seen-response'],
      [],
      undefined,
    ]) {
      json({ success: false, 'error-codes': codes });
      expect(await verify()).toBe(CaptchaResult.INVALID);
    }
    json({ success: false, 'error-codes': ['invalid-input-response'] }, 400);
    expect(await verify()).toBe(CaptchaResult.INVALID);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('bizning tomondagi yoki provayder xatosi — UNAVAILABLE (mijoz 400 olmaydi); logda token va kalit yo‘q', async () => {
    json({ success: false, 'error-codes': ['invalid-input-secret'] });
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    // token xatosi bilan birga kalit xatosi ham — mijoz ayblanmaydi
    json({
      success: false,
      'error-codes': ['invalid-input-secret', 'invalid-input-response'],
    });
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    json({ success: false, 'error-codes': ['internal-error'] });
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    json({ success: true }, 503);
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    // manzil yoki chegara xatosi: mijoz tokeni aybdor emas
    json({ success: false, errors: ['forbidden'] }, 403);
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    json({ success: false }, 429);
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    json({ xato: 'boshqa shakl' });
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    json(null);
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    reply = (_req, res) => res.end('<html>');
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    reply = (req) => req.socket.destroy();
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(errorLog).toHaveBeenCalledTimes(10);
    expect(logged).not.toContain('sinov-token');
    expect(logged).not.toContain('sinov-kalit');
  });

  it('provayder javob bermasa — vaqt chegarasida UNAVAILABLE', async () => {
    expect(CAPTCHA_VERIFY_TIMEOUT_MS).toBeLessThan(RPC_TIMEOUT_MS / 2);
    reply = () => undefined;
    expect(await verify(100)).toBe(CaptchaResult.UNAVAILABLE);
    // sarlavha keldi, tana tugamadi (GC dan keyin ham chegara ishlaydi)
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    reply = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"success":');
      setTimeout(gc, 50);
    };
    expect(await verify(300)).toBe(CaptchaResult.UNAVAILABLE);
  });

  it('juda katta javob oxirigacha o‘qilmaydi — UNAVAILABLE', async () => {
    reply = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        `{"success":true,"x":"${'a'.repeat(CAPTCHA_RESPONSE_MAX_BYTES)}"}`,
      );
    };
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
  });

  it('yo‘naltirish (307) kuzatilmaydi: kalit boshqa manzilga ketmaydi', async () => {
    reply = (_req, res) => {
      res.writeHead(307, { location: '/boshqa' });
      res.end();
    };
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    expect(paths).toEqual(['/verify']);
  });

  it('adapter sozlamadan: provayder yo‘q, bo‘sh yoki off — null (captcha o‘chiq); siteverify — manzil va kalit o‘z o‘rnida', async () => {
    for (const CAPTCHA_PROVIDER of [undefined, '', 'off'])
      expect(
        captchaVerifierOf(new ConfigService({ CAPTCHA_PROVIDER })),
      ).toBeNull();
    json({ success: true });
    const adapter = captchaVerifierOf(
      new ConfigService({
        CAPTCHA_PROVIDER: 'siteverify',
        CAPTCHA_VERIFY_URL: url,
        CAPTCHA_SECRET_KEY: 'sinov-kalit',
      }),
    );
    expect(await adapter!.verify('sinov-token')).toBe(CaptchaResult.VALID);
    expect(received!.body.get('secret')).toBe('sinov-kalit');
  });

  it('modul ulanishi: provayder sozlanmagan bo‘lsa ham servis ko‘tariladi va arizani to‘xtatmaydi', async () => {
    const count = jest.fn();
    const module = await Test.createTestingModule({
      providers: [
        CaptchaGateService,
        captchaVerifierProvider,
        { provide: ConfigService, useValue: new ConfigService({}) },
        { provide: getRepositoryToken(Lead), useValue: { count } },
      ],
    }).compile();
    await expect(
      module.get(CaptchaGateService).passed({
        lead: { captchaToken: 'sinov-token' },
        ip: '203.0.113.7',
        now: new Date(),
        rules: {} as never,
      }),
    ).resolves.toBe(false);
    expect(count).not.toHaveBeenCalled();
  });
});
