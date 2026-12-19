import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { of } from 'rxjs';
import {
  AdminLeadListItemDto,
  CreateLeadDto,
  LEAD_DEVICE_ID_PATTERN,
  LeadReviewReason,
  SiteOrderDto,
} from '@app/common';
import { PublicLeadsController } from './public-leads.controller';

/** main.ts dagi global pipe bilan bir xil. */
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const run = (metatype: new () => object, body: Record<string, unknown>) =>
  pipe.transform(body, { type: 'body', metatype }) as Promise<{
    deviceId?: string;
  }>;
async function messagesOf(
  metatype: new () => object,
  body: Record<string, unknown>,
): Promise<string[]> {
  const error = await run(metatype, body).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  return (error as BadRequestException).getResponse()[
    'message' as never
  ] as string[];
}

// @nestjs/swagger ichki metadata kalitlari
const SWAGGER_PROPS = 'swagger/apiModelPropertiesArray';
const SWAGGER_PROP = 'swagger/apiModelProperties';

const lead = {
  code: 'k7Qm2x',
  name: 'Aziza',
  phone: '+998901234567',
  regionSoato: '1726',
  districtSoato: '1726266',
  addressLine: 'Turkiston ko‘chasi, 27-uy',
  whereDeliver: 'ADDRESS',
  consentVersion: '2026-11-16',
};
const order = {
  name: 'Aziza',
  phone: '+998901234567',
  regionSoato: '1726',
  districtSoato: '1726266',
  addressLine: 'Turkiston ko‘chasi, 27-uy',
  whereDeliver: 'ADDRESS',
  confirmMode: 'CALL',
  consentVersion: '2026-11-16',
};

/** BE-53 (LID-5): `deviceId` — `POST /leads` va `POST /storefront/orders` da ixtiyoriy, format va uzunlik cheklangan. */
describe('BE-53 deviceId (gateway DTO)', () => {
  describe.each([
    ['POST /leads — CreateLeadDto', CreateLeadDto, lead],
    ['POST /storefront/orders — SiteOrderDto', SiteOrderDto, order],
  ] as const)('%s', (_name, dto, body) => {
    it('ixtiyoriy: yuborilmasa, bo‘sh yoki faqat bo‘shliq — xatosiz, qiymat yo‘q (qurilma qoidasi qo‘llanmaydi)', async () => {
      expect((await run(dto, { ...body })).deviceId).toBeUndefined();
      expect((await run(dto, { ...body, deviceId: '' })).deviceId).toBe(
        undefined,
      );
      expect(
        (await run(dto, { ...body, deviceId: '   ' })).deviceId,
      ).toBeUndefined();
      expect((await run(dto, { ...body, deviceId: null })).deviceId).toBeNull();
    });

    it('to‘g‘ri format: UUID, barmoq izi ID si, 8 va 64 belgi; chetidagi bo‘shliq kesiladi', async () => {
      for (const id of [
        '3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8',
        'fp_9Kq2LmXo71ZtVb3c',
        'abcd1234',
        'A'.repeat(64),
      ])
        expect((await run(dto, { ...body, deviceId: id })).deviceId).toBe(id);
      expect(
        (await run(dto, { ...body, deviceId: '  abcd_1234 ' })).deviceId,
      ).toBe('abcd_1234');
    });

    it('noto‘g‘ri format yoki uzunlik — 400, xabar maydon nomi bilan', async () => {
      for (const bad of [
        'abc1234', // 7 belgi
        'a'.repeat(65),
        'qurilma 123',
        'device.id.01',
        'qurilma’123',
        '<script>x</script>',
      ])
        expect(await messagesOf(dto, { ...body, deviceId: bad })).toEqual([
          'deviceId 8–64 belgidan iborat bo‘lishi kerak: lotin harfi, raqam, - yoki _',
        ]);
      for (const bad of [12345678, ['abcd1234'], { id: 'abcd1234' }])
        expect(await messagesOf(dto, { ...body, deviceId: bad })).toEqual(
          expect.arrayContaining(['deviceId satr bo‘lishi kerak']),
        );
    });

    it('Swagger: ixtiyoriy satr, naqsh va uzunlik bilan', () => {
      const props: string[] = Reflect.getMetadata(SWAGGER_PROPS, dto.prototype);
      expect(props).toContain(':deviceId');
      expect(
        Reflect.getMetadata(SWAGGER_PROP, dto.prototype, 'deviceId'),
      ).toMatchObject({
        type: String,
        required: false,
        pattern: LEAD_DEVICE_ID_PATTERN.source,
        minLength: 8,
        maxLength: 64,
      });
    });
  });

  it('POST /leads: deviceId lead-service ga o‘zgarmay boradi', async () => {
    const send = jest.fn(() => of({ leadId: '7001', duplicate: false }));
    const controller = new PublicLeadsController({ send } as never);
    const body = await run(CreateLeadDto, {
      ...lead,
      deviceId: '3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8',
    });
    await controller.createLead(
      body as CreateLeadDto,
      '203.0.113.7',
      'Mozilla/5.0',
    );
    expect(send).toHaveBeenCalledWith(
      { cmd: 'lead.create' },
      {
        lead: expect.objectContaining({
          deviceId: '3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8',
        }),
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0',
      },
    );
  });

  it('admin ro‘yxati: tekshiruv sababi (IP_RATE, DEVICE_RATE) va qurilma ID si shartnomada', () => {
    const props: string[] = Reflect.getMetadata(
      SWAGGER_PROPS,
      AdminLeadListItemDto.prototype,
    );
    expect(props).toEqual(
      expect.arrayContaining([':reviewReason', ':deviceId']),
    );
    expect(
      Reflect.getMetadata(
        SWAGGER_PROP,
        AdminLeadListItemDto.prototype,
        'reviewReason',
      ),
    ).toMatchObject({
      enum: [LeadReviewReason.IP_RATE, LeadReviewReason.DEVICE_RATE],
      nullable: true,
    });
  });
});
