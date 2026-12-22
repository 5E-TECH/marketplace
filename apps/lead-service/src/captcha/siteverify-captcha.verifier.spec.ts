import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { Lead } from '../entities';
import { CaptchaGateService } from './captcha-gate.service';
import { captchaVerifierOf, captchaVerifierProvider } from './captcha.provider';
import { CaptchaResult } from './captcha-verifier';
import { SiteverifyCaptchaVerifier } from './siteverify-captcha.verifier';

/** BE-86: `siteverify` adapteri — lokal soxta provayder serveri bilan (tashqi so‘rov yo‘q). */
describe('SiteverifyCaptchaVerifier (BE-86)', () => {
  let server: Server;
  let url: string;
  let reply: (req: IncomingMessage, res: ServerResponse) => void;
  let received: { type?: string; body: URLSearchParams } | undefined;
  let errorLog: jest.SpyInstance;

  const json = (body: unknown, status = 200) => {
    reply = (_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
  };
  const verify = () =>
    new SiteverifyCaptchaVerifier(url, 'sinov-kalit').verify('sinov-token');

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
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
    expect(errorLog).toHaveBeenCalledTimes(9);
    expect(logged).not.toContain('sinov-token');
    expect(logged).not.toContain('sinov-kalit');
  });

  it('provayder javob bermasa — vaqt chegarasida UNAVAILABLE', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => timeout(50));
    reply = () => undefined;
    expect(await verify()).toBe(CaptchaResult.UNAVAILABLE);
    expect(spy).toHaveBeenCalledWith(3_000);
  });

  it('adapter sozlamadan: provayder yo‘q, bo‘sh yoki off — null (captcha o‘chiq)', () => {
    for (const CAPTCHA_PROVIDER of [undefined, '', 'off'])
      expect(
        captchaVerifierOf(new ConfigService({ CAPTCHA_PROVIDER })),
      ).toBeNull();
    expect(
      captchaVerifierOf(
        new ConfigService({
          CAPTCHA_PROVIDER: 'siteverify',
          CAPTCHA_VERIFY_URL: url,
          CAPTCHA_SECRET_KEY: 'sinov-kalit',
        }),
      ),
    ).toBeInstanceOf(SiteverifyCaptchaVerifier);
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
