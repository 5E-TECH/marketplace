import { BadRequestException, ValidationPipe } from '@nestjs/common';
// `index` orqali — ishlab chiqarishdagi yuklanish tartibi (aylana `require` bo‘lsa, enum `undefined` bo‘lib qolardi)
import {
  AdminShipmentDisputeAnswerCreateDto,
  AdminShipmentDisputeDto,
  AdminShipmentDisputeQueryDto,
  INBOUND_DISPUTE_FILE_KEY,
  INBOUND_DISPUTE_MESSAGES,
  INBOUND_DISPUTE_WINDOW_DAYS,
  InboundDisputeStatus,
  inboundDisputeNumber,
  inboundDisputeUntil,
  InboundShipmentDto,
  InboundShipmentStatus,
  privateDocumentTypeOf,
  ShipmentDisputeAnswerDto,
  ShipmentDisputeDto,
  signatureMatches,
  WholesalerShipmentDisputeCreateDto,
} from '../index';

const swagger = (target: object, property: string) =>
  Reflect.getMetadata(
    'swagger/apiModelProperties',
    (target as { prototype: object }).prototype,
    property,
  ) as Record<string, unknown> | undefined;

/** BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz — raqam, kalit, tur, muddat va gateway ValidationPipe (main.ts). */
describe('qabul aktiga e’tiroz — umumiy shartnomalar', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = <T>(
    metatype: new () => T,
    value: Record<string, unknown>,
    type: 'body' | 'query' = 'body',
  ) => pipe.transform(value, { type, metatype }) as Promise<T>;
  const messagesOf = async <T>(
    metatype: new () => T,
    value: Record<string, unknown>,
    type: 'body' | 'query' = 'body',
  ): Promise<string[]> => {
    const error = (await check(metatype, value, type).catch(
      (e: unknown) => e,
    )) as BadRequestException;
    expect(error).toBeInstanceOf(BadRequestException);
    return (error.getResponse() as { message: string[] }).message;
  };

  it('raqam: E-000001, 6 xonadan uzuni o‘z holicha', () => {
    expect(inboundDisputeNumber('1')).toBe('E-000001');
    expect(inboundDisputeNumber('12')).toBe('E-000012');
    expect(inboundDisputeNumber('1234567')).toBe('E-1234567');
  });

  it('fayl kaliti: faqat e’tiroz papkasi, postavka ID si 1-guruhda; «..», boshqa papka, GIF — yo‘q', () => {
    const uuid = '0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6';
    expect(
      INBOUND_DISPUTE_FILE_KEY.exec(
        `private/inbound-disputes/14/${uuid}.pdf`,
      )?.[1],
    ).toBe('14');
    for (const ext of ['jpg', 'png'])
      expect(
        INBOUND_DISPUTE_FILE_KEY.test(
          `private/inbound-disputes/14/${uuid}.${ext}`,
        ),
      ).toBe(true);
    for (const key of [
      `private/inbound-disputes/14/../15/${uuid}.pdf`,
      `private/inbound-disputes/../wholesaler/15/${uuid}.pdf`,
      `private/wholesaler/14/${uuid}.pdf`,
      `private/returns/14/${uuid}.jpg`,
      `private/inbound-disputes/14/${uuid}.gif`,
      `private/inbound-disputes/14/${uuid}.pdf.html`,
      `private/inbound-disputes/x/${uuid}.pdf`,
      `/private/inbound-disputes/14/${uuid}.pdf`,
    ])
      expect(INBOUND_DISPUTE_FILE_KEY.test(key)).toBe(false);
  });

  it('tur bosh baytlardan: PDF, JPEG, PNG; GIF, HTML, qisqa bufer — null', () => {
    expect(privateDocumentTypeOf(Buffer.from('%PDF-1.7\n'))).toBe(
      'application/pdf',
    );
    expect(
      privateDocumentTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])),
    ).toBe('image/jpeg');
    expect(
      privateDocumentTypeOf(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      ),
    ).toBe('image/png');
    expect(privateDocumentTypeOf(Buffer.from('GIF89a......'))).toBeNull();
    expect(privateDocumentTypeOf(Buffer.from('<html><body>'))).toBeNull();
    expect(privateDocumentTypeOf(Buffer.from('%PDF'))).toBeNull();
    expect(privateDocumentTypeOf(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(
      privateDocumentTypeOf(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
    ).toBeNull();
    expect(privateDocumentTypeOf(Buffer.alloc(0))).toBeNull();
    expect(signatureMatches(Buffer.from('%PDF-1.4'), 'image/png')).toBe(false);
  });

  it('muddat: akt + 14 kun; akt yo‘q yoki noto‘g‘ri sana — null', () => {
    expect(INBOUND_DISPUTE_WINDOW_DAYS).toBe(14);
    expect(
      inboundDisputeUntil(new Date('2027-01-01T06:40:00.000Z'))?.toISOString(),
    ).toBe('2027-01-15T06:40:00.000Z');
    expect(inboundDisputeUntil('2027-01-01T06:40:00.000Z')?.toISOString()).toBe(
      '2027-01-15T06:40:00.000Z',
    );
    expect(inboundDisputeUntil(null)).toBeNull();
    expect(inboundDisputeUntil(undefined)).toBeNull();
    expect(inboundDisputeUntil('emas')).toBeNull();
  });

  it('xabarlar frontend chegarasidan (160 belgi) qisqa; muddat xabarida 14 kun', () => {
    for (const message of Object.values(INBOUND_DISPUTE_MESSAGES))
      expect(message.length).toBeLessThan(160);
    expect(INBOUND_DISPUTE_MESSAGES.WINDOW_PASSED).toBe(
      'E’tiroz muddati o‘tgan — akt 14 kun ichida e’tiroz qilinadi',
    );
  });

  it('optovik e’tirozi (multipart): matn ixtiyoriy shakl — uzunlik xizmatda; begona maydon — 400; matn takrori (massiv) — o‘zbekcha', async () => {
    await expect(
      check(WholesalerShipmentDisputeCreateDto, { text: '  Qopqoq  ' }),
    ).resolves.toMatchObject({ text: '  Qopqoq  ' });
    await expect(
      check(WholesalerShipmentDisputeCreateDto, {}),
    ).resolves.toBeInstanceOf(WholesalerShipmentDisputeCreateDto);
    // 1000 dan uzun — DTO o‘tkazadi: frontend mock tartibi (404 → 409 → 400 matn) xizmatda saqlanadi
    await expect(
      check(WholesalerShipmentDisputeCreateDto, { text: 'a'.repeat(1001) }),
    ).resolves.toBeDefined();
    expect(
      await messagesOf(WholesalerShipmentDisputeCreateDto, {
        text: 'a',
        foo: '1',
      }),
    ).toEqual(['property foo should not exist']);
    expect(
      await messagesOf(WholesalerShipmentDisputeCreateDto, {
        text: ['a', 'b'],
      }),
    ).toEqual(['E’tiroz matnini yozing']);
  });

  it('admin javobi: `actChanged` qabul qilinmaydi (akt o‘zgarmaydi)', async () => {
    await expect(
      check(AdminShipmentDisputeAnswerCreateDto, { text: 'Javob' }),
    ).resolves.toMatchObject({ text: 'Javob' });
    expect(
      await messagesOf(AdminShipmentDisputeAnswerCreateDto, {
        text: 'Javob',
        actChanged: 'true',
      }),
    ).toEqual(['property actChanged should not exist']);
  });

  it('admin ro‘yxati filtri: holat, optovik, sahifa — standart 1/20; noto‘g‘ri — 400', async () => {
    const ok = await check(
      AdminShipmentDisputeQueryDto,
      { status: 'OPEN', wholesalerId: '15', page: '2', limit: '50' },
      'query',
    );
    expect(ok).toMatchObject({
      status: InboundDisputeStatus.OPEN,
      wholesalerId: '15',
      page: 2,
      limit: 50,
    });
    expect(
      await check(AdminShipmentDisputeQueryDto, {}, 'query'),
    ).toMatchObject({ page: 1, limit: 20 });
    expect(
      await messagesOf(AdminShipmentDisputeQueryDto, { status: 'X' }, 'query'),
    ).toEqual(['status — OPEN, ANSWERED dan biri']);
    expect(
      await messagesOf(
        AdminShipmentDisputeQueryDto,
        { wholesalerId: '9999999999999999999' },
        'query',
      ),
    ).toEqual(['wholesalerId musbat son bo‘lishi kerak']);
    await expect(
      check(AdminShipmentDisputeQueryDto, { page: '0' }, 'query'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(AdminShipmentDisputeQueryDto, { limit: '101' }, 'query'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('Swagger: aylana yo‘q — postavka holati enum, karta va javob turlari aniq (bo‘sh `object` emas)', () => {
    expect(swagger(AdminShipmentDisputeDto, 'shipmentStatus')?.enum).toEqual(
      Object.values(InboundShipmentStatus),
    );
    expect(swagger(AdminShipmentDisputeQueryDto, 'status')?.enum).toEqual(
      Object.values(InboundDisputeStatus),
    );
    expect(swagger(InboundShipmentDto, 'dispute')).toMatchObject({
      type: ShipmentDisputeDto,
      nullable: true,
    });
    expect(swagger(InboundShipmentDto, 'disputeUntil')).toMatchObject({
      type: String,
      nullable: true,
    });
    expect(swagger(ShipmentDisputeDto, 'answer')).toMatchObject({
      type: ShipmentDisputeAnswerDto,
      nullable: true,
    });
    // meros: admin ko‘rinishida e’tiroz maydonlari ham bor
    expect(swagger(AdminShipmentDisputeDto, 'answer')).toMatchObject({
      type: ShipmentDisputeAnswerDto,
    });
  });
});
