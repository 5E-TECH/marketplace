import { ConfigService } from '@nestjs/config';
import { EventEmitter } from 'events';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import { Writable } from 'stream';
import { randomBytes } from 'crypto';
import {
  CALL_RPC,
  CallRecordingSource,
  encryptRecording,
  IDENTITY_USER_NAMES,
  MemoryRecordingStore,
  parseRecordingKey,
  RecordingMode,
  Role,
  ROLES_KEY,
  sha256Hex,
} from '@app/common';
import { CallRecordingCopyService } from './call-recording-copy.service';
import { AdminOperatorPhoneController } from './admin-operator-phone.controller';
import { CallRecordingsController } from './call-recordings.controller';
import { CallsController } from './calls.controller';
import { RecordingLinkService } from './recording-link';

const config = (over: Record<string, unknown> = {}) =>
  new ConfigService({ JWT_SECRET: 'jwt-secret-for-tests-1', ...over });
const user = (role: Role, sub = '41') => ({ sub, role }) as never;
const target = { callId: '501', leadId: '7001', operatorId: '41' };

describe('RecordingLinkService (BE-15, TEL-7)', () => {
  const links = new RecordingLinkService(config());

  it('havola: to‘g‘ri — ochiladi, buzilgan, muddati o‘tgan yoki boshqa kalit — yo‘q', () => {
    const now = Date.now();
    const link = links.sign(
      { callId: '501', mode: RecordingMode.LISTEN, userId: '41' },
      now,
    );
    const token = link.url.split('/').at(-1)!;
    expect(link.url).toMatch(/^\/api\/v1\/call-recordings\//);
    expect(links.verify(token, now)).toEqual({
      callId: '501',
      mode: RecordingMode.LISTEN,
      userId: '41',
    });
    const [payload, mac] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({
        c: '502',
        u: '41',
        d: true,
        e: Math.floor(now / 1000) + 600,
      }),
    ).toString('base64url');
    for (const bad of [
      '',
      payload,
      `${payload}.`,
      `${forged}.${mac}`,
      `${token}.x`,
      token.slice(0, -1),
    ])
      expect(links.verify(bad, now)).toBeNull();
    expect(links.verify(token, new Date(link.expiresAt).getTime())).toBeNull();
    expect(
      new RecordingLinkService(
        config({ FILE_LINK_SECRET: 'boshqa-kalit' }),
      ).verify(token, now),
    ).toBeNull();
    const download = links.sign({
      callId: '501',
      mode: RecordingMode.DOWNLOAD,
      userId: '3',
    });
    expect(links.verify(download.url.split('/').at(-1)!)?.mode).toBe(
      RecordingMode.DOWNLOAD,
    );
  });
});

describe('CallsController: tinglash va audit (TC4)', () => {
  const setup = (access: unknown, audit: jest.Mock = jest.fn(() => of({}))) => {
    const lead = jest.fn(() => of(access));
    const controller = new CallsController(
      { send: lead } as never,
      { send: audit } as never,
      new RecordingLinkService(config()),
    );
    return { controller, lead, audit };
  };

  it('rollar: hisobot — nazoratchi, admin, superadmin; havola ruxsati — lead-service da', () => {
    const roles = (name: 'list' | 'recordingLink') =>
      Reflect.getMetadata(ROLES_KEY, CallsController.prototype[name]);
    expect(roles('list')).toEqual([
      Role.SUPERVISOR,
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
    // guard’siz: rolni lead-service hal qiladi, rad ham auditda (TEL-7)
    expect(roles('recordingLink')).toBeUndefined();
  });

  it.each([
    [RecordingMode.LISTEN, 'call.recording.listen'],
    [RecordingMode.DOWNLOAD, 'call.recording.download'],
  ])('%s — audit `%s` va havola', async (mode, action) => {
    const { controller, lead, audit } = setup({ allowed: true, ...target });
    const link = await controller.recordingLink(
      '501',
      { mode },
      user(Role.ADMIN, '3'),
      '1.2.3.4',
    );
    expect(link.url).toContain('/call-recordings/');
    expect(lead).toHaveBeenCalledWith(
      { cmd: CALL_RPC.RECORDING_ACCESS },
      { callId: '501', userId: '3', role: Role.ADMIN, mode },
    );
    expect(audit).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '3',
        action,
        entityType: 'Call',
        entityId: '501',
        meta: {
          leadId: '7001',
          operatorId: '41',
          role: Role.ADMIN,
          ip: '1.2.3.4',
        },
      },
    );
  });

  it('TC4: boshqa operator yozuvi → 403 va audit yozuvi', async () => {
    const { controller, audit } = setup({
      allowed: false,
      reason: 'NOT_OWNER',
      ...target,
    });
    await expect(
      controller.recordingLink(
        '501',
        {},
        user(Role.OPERATOR_LEAD, '42'),
        '::1',
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(audit).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '42',
        action: 'call.recording.denied',
        meta: expect.objectContaining({
          reason: 'NOT_OWNER',
          operatorId: '41',
          mode: RecordingMode.LISTEN,
        }),
      }),
    );
  });

  it('audit yozilmasa havola berilmaydi (503); rad bo‘lsa baribir 403', async () => {
    const down = jest.fn(() => throwError(() => new Error('identity yo‘q')));
    const allowed = setup({ allowed: true, ...target }, down);
    await expect(
      allowed.controller.recordingLink('501', {}, user(Role.SUPERVISOR), ''),
    ).rejects.toMatchObject({ status: 503 });
    const denied = setup(
      { allowed: false, reason: 'DOWNLOAD_FORBIDDEN', ...target },
      down,
    );
    await expect(
      denied.controller.recordingLink(
        '501',
        { mode: RecordingMode.DOWNLOAD },
        user(Role.SUPERVISOR),
        '',
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('CallsController: yozuv muddati va nizo (BE-52, TEL-6)', () => {
  const retention = {
    keepUntil: '2027-12-22T09:00:00.000Z',
    dispute: {
      reason: 'ADMIN',
      note: 'Mijoz shikoyati',
      at: '2026-12-22T09:00:00.000Z',
      until: '2027-12-22T09:00:00.000Z',
    },
    copy: 'PENDING',
  };
  const setup = () => {
    const lead = jest.fn((pattern: { cmd: string }) =>
      of(
        pattern.cmd === CALL_RPC.RETENTION_SET
          ? {
              before: { retentionDays: 90 },
              after: { retentionDays: 30, disputeKeepDays: 365 },
            }
          : retention,
      ),
    );
    const audit = jest.fn(() => of({}));
    const controller = new CallsController(
      { send: lead } as never,
      { send: audit } as never,
      new RecordingLinkService(config()),
    );
    return { controller, lead, audit };
  };
  const roles = (name: keyof CallsController) =>
    Reflect.getMetadata(ROLES_KEY, CallsController.prototype[name]);

  it('TC5: nizo qo‘yish/olish — faqat admin va superadmin (OPERATOR — RolesGuard 403); muddatni o‘zgartirish — faqat superadmin', () => {
    expect(roles('setDispute')).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    expect(roles('clearDispute')).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    expect(roles('retention')).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    expect(roles('setRetention')).toEqual([Role.SUPERADMIN]);
    for (const name of ['setDispute', 'clearDispute', 'setRetention'] as const)
      expect(roles(name)).not.toContain(Role.OPERATOR_LEAD);
  });

  it('nizo qo‘yish va olish — lead-service ga, auditda', async () => {
    const { controller, lead, audit } = setup();
    await expect(
      controller.setDispute(
        '501',
        { note: 'Mijoz shikoyati' },
        user(Role.ADMIN, '3'),
        '1.2.3.4',
      ),
    ).resolves.toEqual(retention);
    expect(lead).toHaveBeenCalledWith(
      { cmd: CALL_RPC.DISPUTE_SET },
      { callId: '501', note: 'Mijoz shikoyati', actorId: '3' },
    );
    expect(audit).toHaveBeenLastCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '3',
        action: 'call.recording.dispute.set',
        entityType: 'Call',
        entityId: '501',
        meta: {
          note: 'Mijoz shikoyati',
          until: '2027-12-22T09:00:00.000Z',
          ip: '1.2.3.4',
        },
      },
    );
    await controller.clearDispute('501', user(Role.SUPERADMIN, '1'), '');
    expect(lead).toHaveBeenLastCalledWith(
      { cmd: CALL_RPC.DISPUTE_CLEAR },
      { callId: '501', actorId: '1' },
    );
    expect(audit).toHaveBeenLastCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'call.recording.dispute.clear',
        entityId: '501',
      }),
    );
  });

  it('TC3: muddat 30 ga — auditda avvalgi va yangi qiymat', async () => {
    const { controller, lead, audit } = setup();
    await expect(
      controller.setRetention(
        { retentionDays: 30 },
        user(Role.SUPERADMIN, '1'),
        '1.2.3.4',
      ),
    ).resolves.toMatchObject({ retentionDays: 30 });
    expect(lead).toHaveBeenCalledWith(
      { cmd: CALL_RPC.RETENTION_SET },
      { dto: { retentionDays: 30 }, actorId: '1' },
    );
    expect(audit).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '1',
        action: 'call.recording.retention.update',
        entityType: 'Call',
        entityId: 'retention',
        meta: { before: 90, after: 30, ip: '1.2.3.4' },
      },
    );
  });
});

describe('CallRecordingsController: yozuv oqimi', () => {
  const AUDIO = Buffer.from('0123456789');
  let server: Server;
  let url: string;
  let reply: 'audio' | 'html' | 'missing' | 'error' | 'redirect' | 'range' =
    'audio';
  const seen: Array<{ path?: string; auth?: string; range?: string }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({
        path: req.url,
        auth: req.headers.authorization,
        range: req.headers.range,
      });
      if (reply === 'missing') return void res.writeHead(404).end();
      if (reply === 'range')
        return void res.writeHead(416, { 'content-range': 'bytes */10' }).end();
      if (reply === 'error') return void res.writeHead(500).end('x');
      if (reply === 'redirect')
        return void res
          .writeHead(302, { location: 'http://169.254.169.254/' })
          .end();
      if (reply === 'html')
        return void res
          .writeHead(200, { 'content-type': 'text/html' })
          .end('<script>');
      if (req.headers.range === 'bytes=2-4')
        return void res
          .writeHead(206, {
            'content-type': 'audio/mpeg',
            'content-range': 'bytes 2-4/10',
            'content-length': 3,
          })
          .end(AUDIO.subarray(2, 5));
      res
        .writeHead(200, {
          'content-type': 'audio/mpeg; charset=binary',
          'content-length': AUDIO.length,
          'accept-ranges': 'bytes',
          'set-cookie': 'provider=1',
        })
        .end(AUDIO);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  beforeEach(() => {
    reply = 'audio';
    seen.length = 0;
    source = undefined;
  });

  const links = new RecordingLinkService(config());
  // BE-52: o‘z nusxasi (MinIO o‘rniga xotira)
  const KEY = randomBytes(32).toString('base64');
  const store = new MemoryRecordingStore();
  let source: CallRecordingSource | undefined;
  const get = async (
    token: string,
    range?: string,
    over: Record<string, unknown> = {},
    method = 'GET',
  ) => {
    const send = jest.fn(() =>
      of(source ?? { recordingRef: 'rec/../5521?x', copy: null }),
    );
    const audit = jest.fn(() => of({}));
    const settings = config({
      TELEPHONY_API_URL: url,
      TELEPHONY_API_TOKEN: 'provider-token',
      CALL_RECORDING_ENCRYPTION_KEY: KEY,
      ...over,
    });
    const controller = new CallRecordingsController(
      { send } as never,
      { send: audit } as never,
      links,
      settings,
      new CallRecordingCopyService(settings, store),
    );
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    const res = Object.assign(
      new Writable({
        write(chunk: Buffer, _e, done) {
          chunks.push(chunk);
          done();
        },
      }),
      {
        code: 200,
        status(code: number) {
          this.code = code;
          return this;
        },
        setHeader(name: string, value: unknown) {
          headers[name.toLowerCase()] = String(value);
        },
      },
    );
    await controller.stream(
      token,
      range,
      Object.assign(new EventEmitter(), { method, ip: '1.2.3.4' }) as never,
      res as never,
    );
    return {
      send,
      audit,
      body: Buffer.concat(chunks).toString(),
      headers,
      res,
    };
  };
  const token = (mode = RecordingMode.LISTEN) =>
    links.sign({ callId: '501', mode, userId: '41' }).url.split('/').at(-1)!;

  it('to‘liq yozuv: provayder kaliti serverda, yo‘l kodlangan, keshsiz; provayder cookie si uzatilmaydi', async () => {
    const { body, headers, res, send, audit } = await get(token());
    expect(body).toBe('0123456789');
    expect(res.code).toBe(200);
    expect(send).toHaveBeenCalledWith(
      { cmd: CALL_RPC.RECORDING_SOURCE },
      { callId: '501' },
    );
    expect(seen).toEqual([
      {
        path: '/recordings/rec%2F..%2F5521%3Fx',
        auth: 'Bearer provider-token',
        range: undefined,
      },
    ]);
    expect(headers).toMatchObject({
      'content-type': 'audio/mpeg',
      'content-length': '10',
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      // panel boshqa domenda — helmet sukuti `<audio>` ni to‘smasin
      'cross-origin-resource-policy': 'cross-origin',
      'content-disposition': 'inline; filename="qongiroq-501.mp3"',
    });
    expect(headers['set-cookie']).toBeUndefined();
    // TEL-6: ijro boshlanishi havola egasi nomidan auditda
    expect(audit).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '41',
        action: 'call.recording.play',
        entityType: 'Call',
        entityId: '501',
        meta: { mode: RecordingMode.LISTEN, ip: '1.2.3.4', source: 'PROVIDER' },
      },
    );
  });

  it('`Range` — 206; noto‘g‘ri `Range` uzatilmaydi; yuklab olish — attachment', async () => {
    const part = await get(token(), 'bytes=2-4');
    expect(part.res.code).toBe(206);
    expect(part.body).toBe('234');
    expect(part.headers['content-range']).toBe('bytes 2-4/10');
    expect(part.audit).not.toHaveBeenCalled(); // oldinga surish — yangi tinglash emas
    const head = await get(token(), undefined, {}, 'HEAD');
    expect(head.body).toBe('');
    expect(head.headers['content-length']).toBe('10');
    expect(head.audit).not.toHaveBeenCalled();
    reply = 'range';
    const beyond = await get(token(), 'bytes=99-');
    expect(beyond.res.code).toBe(416);
    reply = 'audio';
    await get(token(), 'bytes=0-1,5-6');
    expect(seen.at(-1)!.range).toBeUndefined();
    const file = await get(token(RecordingMode.DOWNLOAD));
    expect(file.headers['content-disposition']).toBe(
      'attachment; filename="qongiroq-501.mp3"',
    );
  });

  it('havola yaroqsiz — 403; provayderda yo‘q — 404; xato, audio emas, yo‘naltirish — 502; ulanmagan — 503', async () => {
    await expect(get('x.y')).rejects.toMatchObject({ status: 403 });
    expect(seen).toEqual([]);
    for (const [mode, status] of [
      ['missing', 404],
      ['error', 502],
      ['html', 502],
      ['redirect', 502],
    ] as const) {
      reply = mode;
      await expect(get(token())).rejects.toMatchObject({ status });
    }
    await expect(
      get(token(), undefined, { TELEPHONY_API_URL: '' }),
    ).rejects.toMatchObject({ status: 503 });
  });

  describe('BE-52: nizoli yozuvning o‘z nusxasi', () => {
    const stored = async (callId = '501') => {
      const key = parseRecordingKey(KEY)!;
      const objectKey = `calls/${callId}/copy.elcr`;
      await store.put(objectKey, encryptRecording(AUDIO, key, callId));
      return {
        recordingRef: null,
        copy: {
          objectKey,
          contentType: 'audio/mpeg',
          sizeBytes: AUDIO.length,
          sha256: sha256Hex(AUDIO),
          keyVersion: 1,
        },
      };
    };

    it('TC8: provayder yozuvni o‘chirgan (404) — baribir o‘z nusxasidan; provayderga so‘rov yo‘q; auditda manba', async () => {
      source = await stored();
      reply = 'missing';
      const { body, res, headers, audit } = await get(token(), undefined, {
        TELEPHONY_API_URL: '',
      });
      expect(res.code).toBe(200);
      expect(body).toBe('0123456789');
      expect(seen).toEqual([]);
      expect(headers).toMatchObject({
        'content-type': 'audio/mpeg',
        'content-length': '10',
        'accept-ranges': 'bytes',
        'cache-control': 'private, no-store',
        'content-disposition': 'inline; filename="qongiroq-501.mp3"',
      });
      expect(audit).toHaveBeenCalledWith(
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          action: 'call.recording.play',
          meta: {
            mode: RecordingMode.LISTEN,
            ip: '1.2.3.4',
            source: 'OWN_COPY',
          },
        }),
      );
    });

    it('o‘z nusxasida `Range`: 206, oxiri, chegaradan tashqari — 416; HEAD — tanasiz', async () => {
      source = await stored();
      const part = await get(token(), 'bytes=2-4');
      expect(part.res.code).toBe(206);
      expect(part.body).toBe('234');
      expect(part.headers['content-range']).toBe('bytes 2-4/10');
      expect(part.audit).not.toHaveBeenCalled();
      const tail = await get(token(), 'bytes=-3');
      expect(tail.body).toBe('789');
      expect(tail.headers['content-range']).toBe('bytes 7-9/10');
      const beyond = await get(token(), 'bytes=99-');
      expect(beyond.res.code).toBe(416);
      expect(beyond.headers['content-range']).toBe('bytes */10');
      const head = await get(token(), undefined, {}, 'HEAD');
      expect(head.body).toBe('');
      expect(head.headers['content-length']).toBe('10');
    });

    it('TC7: kalitsiz yoki boshqa kalit bilan ochilmaydi; boshqa qo‘ng‘iroq fayli, buzilgan fayl, xesh mos emas — 502', async () => {
      source = await stored();
      await expect(
        get(token(), undefined, { CALL_RECORDING_ENCRYPTION_KEY: '' }),
      ).rejects.toMatchObject({ status: 503 });
      await expect(
        get(token(), undefined, {
          CALL_RECORDING_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        }),
      ).rejects.toMatchObject({ status: 502 });
      // MinIO dagi baytlar — ochiq audio emas
      const raw = await store.get(source.copy!.objectKey);
      expect(raw!.includes(AUDIO)).toBe(false);
      // boshqa qo‘ng‘iroq nusxasi shu qo‘ng‘iroq nomidan ochilmaydi (AAD)
      source = await stored('777');
      await expect(get(token())).rejects.toMatchObject({ status: 502 });
      source = await stored();
      const tampered = Buffer.from(raw!);
      tampered[tampered.length - 20] ^= 1;
      await store.put(source.copy!.objectKey, tampered);
      await expect(get(token())).rejects.toMatchObject({ status: 502 });
      source = await stored();
      source.copy!.sha256 = sha256Hex(Buffer.from('boshqa'));
      await expect(get(token())).rejects.toMatchObject({ status: 502 });
      await store.remove(source.copy!.objectKey);
      await expect(get(token())).rejects.toMatchObject({ status: 502 });
    });
  });
});

describe('AdminOperatorPhoneController', () => {
  const setup = (names: unknown[], phone: unknown = null) => {
    const lead = jest.fn((pattern: { cmd: string }) =>
      of(
        pattern.cmd === CALL_RPC.PHONE_SET
          ? { operatorId: '41', kind: 'EXTENSION', value: '101' }
          : pattern.cmd === CALL_RPC.PHONE_DELETE
            ? { deleted: true }
            : phone,
      ),
    );
    const identity = jest.fn((pattern: { cmd: string }) =>
      of(pattern.cmd === IDENTITY_USER_NAMES ? names : {}),
    );
    return {
      controller: new AdminOperatorPhoneController(
        { send: lead } as never,
        { send: identity } as never,
      ),
      lead,
      identity,
    };
  };
  const dto = { kind: 'EXTENSION', value: '101' } as never;

  it('faqat admin va superadmin; operator yoki nazoratchiga; audit oldin → keyin', async () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminOperatorPhoneController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    const { controller, lead, identity } = setup(
      [{ id: '41', name: 'D', role: Role.OPERATOR_LEAD }],
      { kind: 'MOBILE', value: '+998907771122' },
    );
    await controller.set('41', dto, user(Role.ADMIN, '3'), '1.1.1.1');
    expect(lead).toHaveBeenCalledWith(
      { cmd: CALL_RPC.PHONE_SET },
      { operatorId: '41', dto, actorId: '3' },
    );
    expect(identity).toHaveBeenLastCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'operator.phone.set',
        entityId: '41',
        meta: {
          before: { kind: 'MOBILE', value: '+998907771122' },
          after: { kind: 'EXTENSION', value: '101' },
          ip: '1.1.1.1',
        },
      }),
    );
  });

  it('sotuvchi yoki mavjud bo‘lmagan foydalanuvchi — 400; telefon yo‘q — 404', async () => {
    for (const names of [[], [{ id: '41', name: 'S', role: Role.AFFILIATE }]]) {
      const { controller, lead } = setup(names);
      await expect(
        controller.set('41', dto, user(Role.ADMIN), ''),
      ).rejects.toMatchObject({ status: 400 });
      expect(lead).not.toHaveBeenCalled();
    }
    await expect(setup([]).controller.get('41')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('o‘chirish auditda', async () => {
    const { controller, identity } = setup([], {
      kind: 'EXTENSION',
      value: '101',
    });
    await expect(
      controller.remove('41', user(Role.SUPERADMIN, '1'), ''),
    ).resolves.toEqual({ deleted: true });
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({ action: 'operator.phone.delete' }),
    );
  });
});
