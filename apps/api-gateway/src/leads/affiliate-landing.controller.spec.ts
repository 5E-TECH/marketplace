import { ValidationPipe } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  LANDING_BUILDER_RPC,
  LANDING_IMAGE_RPC,
  LandingBlockType,
  RejectLandingDto,
  Role,
  ROLES_KEY,
  SaveLandingDraftDto,
} from '@app/common';
import { AdminLandingController } from '../admin/admin-landing.controller';
import { AffiliateLandingController } from './affiliate-landing.controller';

const IMAGE = 'http://localhost:9000/marketplace-media/landings/1-a.jpg';

describe('BE-116 landing konstruktori (gateway)', () => {
  it('rollar: konstruktor — sotuvchi; moderatsiya — admin va superadmin', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AffiliateLandingController)).toEqual([
      Role.AFFILIATE,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, AdminLandingController)).toEqual([
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
  });

  it('qoralama: har rasm file-service da tekshiriladi (takrori bir marta), normallashgan manzil lead ga boradi', async () => {
    const lead = {
      send: jest.fn((_p: unknown, _d: unknown) => of({ streamId: '7' })),
    };
    const files = {
      send: jest.fn((_p: unknown, data: { url: string }) =>
        of({ url: data.url }),
      ),
    };
    const controller = new AffiliateLandingController(
      lead as never,
      files as never,
    );
    await controller.saveDraft('42', '7', {
      blocks: [
        { type: LandingBlockType.TEXT, text: 'Salom' },
        { type: LandingBlockType.IMAGE, imageUrl: IMAGE },
        { type: LandingBlockType.IMAGE, imageUrl: IMAGE, caption: 'Yana' },
      ],
    });
    expect(files.send).toHaveBeenCalledTimes(1);
    expect(files.send).toHaveBeenCalledWith(
      { cmd: LANDING_IMAGE_RPC.VERIFY },
      { url: IMAGE },
    );
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: LANDING_BUILDER_RPC.SAVE_DRAFT },
      {
        affiliateId: '42',
        streamId: '7',
        blocks: [
          { type: 'TEXT', text: 'Salom' },
          { type: 'IMAGE', imageUrl: IMAGE },
          { type: 'IMAGE', imageUrl: IMAGE, caption: 'Yana' },
        ],
      },
    );

    // tashqi rasm — file-service 400, lead ga yozilmaydi
    lead.send.mockClear();
    files.send.mockImplementationOnce(() =>
      throwError(() => ({ status: 400, message: 'Rasm manzili noto‘g‘ri' })),
    );
    await expect(
      controller.saveDraft('42', '7', {
        blocks: [
          {
            type: LandingBlockType.IMAGE,
            imageUrl: 'https://tracker.example/landings/p.gif',
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(lead.send).not.toHaveBeenCalled();
  });

  it('rasm yuklash: avval sahifa egasi tekshiriladi, keyin landings/ papkasiga', async () => {
    const lead = { send: jest.fn(() => of({ streamId: '7' })) };
    const files = {
      send: jest.fn((_p: unknown, _d: unknown) =>
        of({ url: IMAGE, mimeType: 'image/jpeg', size: 4 }),
      ),
    };
    const controller = new AffiliateLandingController(
      lead as never,
      files as never,
    );
    const result = await controller.uploadImage('42', '7', {
      originalname: 'rasm.jpg',
      mimetype: 'image/jpeg',
      size: 4,
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    } as Express.Multer.File);
    expect(result).toEqual({ url: IMAGE, contentType: 'image/jpeg', size: 4 });
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: LANDING_BUILDER_RPC.AFFILIATE_GET },
      { affiliateId: '42', streamId: '7' },
    );
    expect(files.send.mock.calls[0][1]).toMatchObject({ folder: 'landings' });
    await expect(
      controller.uploadImage('42', '7', undefined),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('admin: tasdiq va rad auditga yoziladi', async () => {
    const version = {
      id: '5',
      streamId: '7',
      streamCode: 'k7Qm2x',
      version: 2,
      affiliateId: '42',
    };
    const lead = { send: jest.fn((_p: unknown, _d: unknown) => of(version)) };
    const identity = {
      send: jest.fn((_p: unknown, _d: unknown) => of({})),
    };
    const controller = new AdminLandingController(
      lead as never,
      identity as never,
    );
    const user = { sub: '9' } as never;
    await controller.approve('5', user, '1.1.1.1');
    await controller.reject(
      '5',
      { reason: 'Davolash va’dasi' },
      user,
      '1.1.1.1',
    );
    expect(lead.send.mock.calls.map((call) => call[0])).toEqual([
      { cmd: LANDING_BUILDER_RPC.APPROVE },
      { cmd: LANDING_BUILDER_RPC.REJECT },
    ]);
    expect(identity.send.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({
        action: 'lead.landing.approve',
        entityType: 'LandingVersion',
        entityId: '5',
        meta: expect.objectContaining({ streamCode: 'k7Qm2x', reason: null }),
      }),
      expect.objectContaining({
        action: 'lead.landing.reject',
        meta: expect.objectContaining({ reason: 'Davolash va’dasi' }),
      }),
    ]);
  });

  it('validatsiya: bo‘sh bloklar, 21 blok, noma’lum tur, matnsiz TEXT va qisqa rad sababi — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const check = (metatype: unknown, value: unknown) =>
      pipe.transform(value, { type: 'body', metatype: metatype as never });
    for (const body of [
      { blocks: [] },
      {
        blocks: Array.from({ length: 21 }, () => ({ type: 'TEXT', text: 'a' })),
      },
      { blocks: [{ type: 'VIDEO' }] },
      { blocks: [{ type: 'TEXT' }] },
      { blocks: [{ type: 'IMAGE', imageUrl: 'javascript:alert(1)' }] },
    ])
      await expect(check(SaveLandingDraftDto, body)).rejects.toMatchObject({
        status: 400,
      });
    await expect(
      check(RejectLandingDto, { reason: 'ok' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      check(SaveLandingDraftDto, {
        blocks: [{ type: 'IMAGE', imageUrl: IMAGE, caption: 'Izoh' }],
      }),
    ).resolves.toMatchObject({ blocks: [{ type: 'IMAGE', imageUrl: IMAGE }] });
  });
});
