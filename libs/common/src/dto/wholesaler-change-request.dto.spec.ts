import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  phoneChangeOtpPurpose,
  ReviewWholesalerChangeDto,
  WholesalerBankChangeDto,
  WholesalerChangeCodeDto,
  WholesalerChangeDecision,
  WholesalerPhoneChangeDto,
  WholesalerRequisitesChangeDto,
} from './wholesaler-change-request.dto';
import { WholesalerDto } from './wholesaler.dto';

/** BE-25 13-tur (FE-23 §10): gateway ValidationPipe (main.ts) bilan — frontend birinchi xabarni ko‘rsatadi. */
describe('optovik rekvizit/bank/kirish raqami DTO lari', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = <T>(metatype: new () => T, body: Record<string, unknown>) =>
    pipe.transform(body, { type: 'body', metatype }) as Promise<T>;
  const messagesOf = async <T>(
    metatype: new () => T,
    body: Record<string, unknown>,
  ): Promise<string[]> => {
    const error = (await check(metatype, body).catch(
      (e: unknown) => e,
    )) as BadRequestException;
    expect(error).toBeInstanceOf(BadRequestException);
    return (error.getResponse() as { message: string[] }).message;
  };

  const REQUISITES = {
    name: 'Gadget Trade Group MChJ',
    directorName: 'Karimov Akmal',
  };

  it('rekvizit: nom va rahbar — bo‘shliqlarsiz; manzil bo‘sh — o‘zgarmaydi (undefined); hujjat ixtiyoriy', async () => {
    await expect(
      check(WholesalerRequisitesChangeDto, {
        name: '  Gadget Trade Group MChJ ',
        directorName: ' Karimov Akmal ',
        address: '  Toshkent, Chilonzor 5 ',
        documentId: '17',
      }),
    ).resolves.toEqual({
      name: 'Gadget Trade Group MChJ',
      directorName: 'Karimov Akmal',
      address: 'Toshkent, Chilonzor 5',
      documentId: '17',
    });
    const blank = await check(WholesalerRequisitesChangeDto, {
      ...REQUISITES,
      address: '   ',
    });
    expect(blank.address).toBeUndefined();
    await expect(
      check(WholesalerRequisitesChangeDto, REQUISITES),
    ).resolves.toEqual(REQUISITES);
  });

  it('rekvizit: frontend matnlari, maydonga bitta xabar, tartib — nom, rahbar, STIR', async () => {
    await expect(
      messagesOf(WholesalerRequisitesChangeDto, {
        name: '  ',
        directorName: '',
        tin: '305123456',
      }),
    ).resolves.toEqual([
      'Kompaniya nomini yozing',
      'Rahbar F.I.Sh. ni yozing',
      'STIR o‘zgarmaydi — boshqa STIR bilan yangi ariza beriladi',
    ]);
    await expect(
      messagesOf(WholesalerRequisitesChangeDto, {}),
    ).resolves.toEqual(['Kompaniya nomini yozing', 'Rahbar F.I.Sh. ni yozing']);
    await expect(
      messagesOf(WholesalerRequisitesChangeDto, {
        name: 'x'.repeat(256),
        directorName: 'y'.repeat(256),
        address: 'z'.repeat(1001),
      }),
    ).resolves.toEqual([
      'Kompaniya nomi 255 belgidan oshmasin',
      'Rahbar F.I.Sh. 255 belgidan oshmasin',
      'Manzil 1000 belgidan oshmasin',
    ]);
    // `tin` — umumiy «property tin should not exist» emas
    await expect(
      messagesOf(WholesalerRequisitesChangeDto, { ...REQUISITES, tin: '1' }),
    ).resolves.toEqual([
      'STIR o‘zgarmaydi — boshqa STIR bilan yangi ariza beriladi',
    ]);
    for (const documentId of ['D-17', '0', '9999999999999999999', 17])
      await expect(
        messagesOf(WholesalerRequisitesChangeDto, {
          ...REQUISITES,
          documentId,
        }),
      ).resolves.toEqual(['Asos hujjat topilmadi — qayta yuklang']);
    await expect(
      messagesOf(WholesalerRequisitesChangeDto, { ...REQUISITES, extra: 1 }),
    ).resolves.toEqual(['property extra should not exist']);
  });

  const BANK = {
    bankName: 'Kapitalbank',
    bankMfo: '00873',
    bankAccount: '20208000405128739001',
    documentId: '18',
  };

  it('bank: MFO 5 raqam, hisob 20 raqam, bank xati majburiy (yo‘q va noto‘g‘ri — boshqa matn)', async () => {
    await expect(
      check(WholesalerBankChangeDto, { ...BANK, bankName: ' Kapitalbank ' }),
    ).resolves.toEqual(BANK);
    for (const bankMfo of ['0087', '008733', '0087a'])
      await expect(
        messagesOf(WholesalerBankChangeDto, { ...BANK, bankMfo }),
      ).resolves.toEqual(['MFO 5 raqamdan iborat bo‘lishi kerak']);
    for (const bankAccount of ['2'.repeat(19), '2'.repeat(21)])
      await expect(
        messagesOf(WholesalerBankChangeDto, { ...BANK, bankAccount }),
      ).resolves.toEqual(['Hisob raqami 20 raqamdan iborat bo‘lishi kerak']);
    await expect(
      messagesOf(WholesalerBankChangeDto, { ...BANK, bankName: ' ' }),
    ).resolves.toEqual(['Bank nomini yozing']);
    const { documentId: _omit, ...noDocument } = BANK;
    await expect(
      messagesOf(WholesalerBankChangeDto, noDocument),
    ).resolves.toEqual(['Bank xatini yuklang']);
    await expect(
      messagesOf(WholesalerBankChangeDto, { ...BANK, documentId: '' }),
    ).resolves.toEqual(['Bank xatini yuklang']);
    await expect(
      messagesOf(WholesalerBankChangeDto, { ...BANK, documentId: 'D-18' }),
    ).resolves.toEqual(['Bank xati topilmadi — qayta yuklang']);
  });

  it('kod — 6 raqam; kirish raqami — +998 va 9 raqam (bo‘shliqlarsiz)', async () => {
    await expect(
      check(WholesalerChangeCodeDto, { code: '305918' }),
    ).resolves.toEqual({ code: '305918' });
    for (const code of ['12345', 'abcdef', '1234567', 123456])
      await expect(
        messagesOf(WholesalerChangeCodeDto, { code }),
      ).resolves.toEqual(['Kod 6 raqamdan iborat']);
    await expect(
      check(WholesalerPhoneChangeDto, { phone: ' +998901234567 ' }),
    ).resolves.toEqual({ phone: '+998901234567' });
    for (const phone of ['998901234567', '+99890123456', '+7901234567'])
      await expect(
        messagesOf(WholesalerPhoneChangeDto, { phone }),
      ).resolves.toEqual(['Raqam +998 va 9 raqam bo‘lishi kerak']);
  });

  it('admin qarori: APPROVE/REJECT; izoh bo‘shliqlarsiz, bo‘sh — null, 1000 dan uzun — 400', async () => {
    await expect(
      check(ReviewWholesalerChangeDto, { decision: 'APPROVE' }),
    ).resolves.toEqual({ decision: WholesalerChangeDecision.APPROVE });
    await expect(
      check(ReviewWholesalerChangeDto, {
        decision: 'REJECT',
        note: '  Bank xatida muhr yo‘q ',
      }),
    ).resolves.toEqual({
      decision: WholesalerChangeDecision.REJECT,
      note: 'Bank xatida muhr yo‘q',
    });
    await expect(
      check(ReviewWholesalerChangeDto, { decision: 'REJECT', note: '   ' }),
    ).resolves.toEqual({ decision: 'REJECT', note: null });
    await expect(
      messagesOf(ReviewWholesalerChangeDto, { decision: 'REQUEST_DOCUMENTS' }),
    ).resolves.toEqual(['decision — APPROVE yoki REJECT']);
    await expect(
      messagesOf(ReviewWholesalerChangeDto, {
        decision: 'REJECT',
        note: 'x'.repeat(1001),
      }),
    ).resolves.toEqual(['Izoh 1000 belgidan oshmasin']);
  });

  it('kirish raqami kodi foydalanuvchiga bog‘lanadi va identity ustuniga (VARCHAR(30)) sig‘adi', () => {
    expect(phoneChangeOtpPurpose('501')).toBe('PC:501');
    expect(phoneChangeOtpPurpose('9223372036854775807').length).toBe(22);
  });

  it('WholesalerDto — yangi kalitlar ixtiyoriy (eski konstruktorlar buzilmaydi), Swagger turi bilan', () => {
    const properties = Reflect.getMetadata(
      'swagger/apiModelPropertiesArray',
      WholesalerDto.prototype,
    ) as string[];
    expect(properties).toEqual(
      expect.arrayContaining([
        ':requisitesChangeRequest',
        ':bankChangeRequest',
      ]),
    );
    const meta = (key: string) =>
      Reflect.getMetadata(
        'swagger/apiModelProperties',
        WholesalerDto.prototype,
        key,
      ) as { required: boolean; nullable: boolean; type: unknown };
    for (const key of ['requisitesChangeRequest', 'bankChangeRequest']) {
      expect(meta(key)).toMatchObject({ required: false, nullable: true });
      expect(typeof meta(key).type).toBe('function');
    }
  });
});
