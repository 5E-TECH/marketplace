import { BadRequestException } from '@nestjs/common';
import {
  INBOUND_DISPUTE_FILE_KEY,
  signatureMatches,
  WHOLESALER_RETURN_ACT_FILE_KEY,
} from '@app/common';
import {
  documentName,
  photoType,
  PrivateFileService,
} from './private-file.service';

const config = {
  getOrThrow: (key: string) =>
    ({
      MINIO_ENDPOINT: 'minio',
      MINIO_PORT: 9000,
      MINIO_ACCESS_KEY: 'k',
      MINIO_SECRET_KEY: 's',
      MINIO_BUCKET: 'marketplace-media',
      MINIO_PUBLIC_URL: 'https://api.example.uz/media',
    })[key],
  get: (_key: string, fallback?: unknown) => fallback,
};

describe('BE-30 yopiq hujjatlar (file-service)', () => {
  it('bosh baytlar: PDF, JPEG, PNG; HTML «PDF» deb — mos emas', () => {
    expect(signatureMatches(Buffer.from('%PDF-1.7\n'), 'application/pdf')).toBe(
      true,
    );
    expect(
      signatureMatches(Buffer.from('<html><body>'), 'application/pdf'),
    ).toBe(false);
    expect(
      signatureMatches(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'),
    ).toBe(true);
    expect(
      signatureMatches(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        'image/png',
      ),
    ).toBe(true);
  });

  it('yuklash: ruxsatsiz tur yoki 10 MB dan katta — 400; kalit optovik papkasida', async () => {
    const svc = new PrivateFileService(config as never);
    await expect(
      svc.uploadPolicy({
        wholesalerId: '15',
        contentType: 'text/html',
        size: 10,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.uploadPolicy({
        wholesalerId: '15',
        contentType: 'application/pdf',
        size: 10 * 1024 * 1024 + 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('tasdiq: boshqa optovik kaliti yoki ochiq papka — 400 (MinIO ga murojaat yo‘q); o‘qish faqat yopiq papkadan', async () => {
    const svc = new PrivateFileService(config as never);
    const key = 'private-uploads/16/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.pdf';
    await expect(
      svc.verify({ wholesalerId: '15', objectKey: key }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.verify({ wholesalerId: '15', objectKey: 'creatives/1/x.png' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.get({
        objectKey: 'creatives/1/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.png',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.get({ objectKey: 'private/wholesaler/15/../16/x.pdf' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('BE-25 5-tur: sotuvchi ma’lumotnomasi', () => {
    const pdf = Buffer.from('%PDF-1.7\nnamuna');
    const make = (over: Record<string, unknown> = {}) => {
      const svc = new PrivateFileService(config as never);
      const client = {
        putObject: jest.fn().mockResolvedValue({}),
        statObject: jest.fn(),
        copyObject: jest.fn().mockResolvedValue({}),
        removeObject: jest.fn().mockResolvedValue(undefined),
        ...over,
      };
      (svc as unknown as { client: unknown }).client = client;
      return { svc, client };
    };
    const ID36 = '0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6';

    it('saqlash: sotuvchi papkasiga, nomi metama’lumotda (kirill buzilmaydi), kengaytma turdan', async () => {
      const { svc, client } = make();
      const result = await svc.storeAffiliateDocument({
        affiliateId: '77',
        fileName: '../../Маълумотнома ʻ1.html',
        base64: pdf.toString('base64'),
      });
      expect(result.name).toBe('Маълумотнома ʻ1.pdf');
      const [bucket, key, body, size, meta] = client.putObject.mock
        .calls[0] as [string, string, Buffer, number, Record<string, string>];
      expect(bucket).toBe('marketplace-media');
      expect(key).toBe(`private-uploads/affiliate/77/${result.documentId}`);
      expect(body.equals(pdf)).toBe(true);
      expect(size).toBe(pdf.length);
      expect(
        Buffer.from(meta['X-Amz-Meta-elchi-name'], 'base64url').toString(),
      ).toBe(result.name);
    });

    it('tarkib turga mos emas, bo‘sh, katta — rad, MinIO ga yozilmaydi', async () => {
      const { svc, client } = make();
      const store = (body: Buffer) =>
        svc.storeAffiliateDocument({
          affiliateId: '77',
          fileName: 'x',
          base64: body.toString('base64'),
        });
      await expect(store(Buffer.from('<html>'))).rejects.toMatchObject({
        response: { errorCode: 'FILE_TYPE_INVALID' },
      });
      await expect(store(Buffer.alloc(0))).rejects.toMatchObject({
        response: { errorCode: 'FILE_REQUIRED' },
      });
      await expect(
        store(Buffer.alloc(10 * 1024 * 1024 + 1, 1)),
      ).rejects.toMatchObject({ response: { errorCode: 'FILE_TOO_LARGE' } });
      expect(client.putObject).not.toHaveBeenCalled();
    });

    it('yuborish: faqat o‘z papkasidan, har safar yangi kalit; boshqa sotuvchiniki topilmaydi', async () => {
      const { svc, client } = make();
      client.statObject.mockImplementation((_b: string, key: string) =>
        key.startsWith('private-uploads/affiliate/77/')
          ? Promise.resolve({
              size: 10,
              etag: 'e1',
              metaData: {
                'content-type': 'application/pdf',
                'elchi-name': Buffer.from('maqom.pdf').toString('base64url'),
              },
            })
          : Promise.reject(
              Object.assign(new Error('yo‘q'), { code: 'NotFound' }),
            ),
      );
      const documentId = `${ID36}.pdf`;
      const deadline = Date.now() + 10_000;
      const one = await svc.commitAffiliateDocument({
        affiliateId: '77',
        documentId,
        deadline,
      });
      const two = await svc.commitAffiliateDocument({
        affiliateId: '77',
        documentId,
        deadline,
      });
      expect(one).toMatchObject({
        fileName: 'maqom.pdf',
        contentType: 'application/pdf',
        size: 10,
      });
      expect(one.objectKey).toMatch(
        /^private\/affiliate\/77\/[0-9a-f-]{36}\.pdf$/,
      );
      expect(one.objectKey).not.toBe(two.objectKey);
      expect(client.copyObject).toHaveBeenCalledTimes(2);
      // vaqtinchalik nusxa o‘chirilmaydi — qayta urinish ishlaydi
      expect(client.removeObject).not.toHaveBeenCalled();
      for (const bad of [
        { affiliateId: '78', documentId, deadline },
        { affiliateId: '77', documentId: `../78/${documentId}`, deadline },
        { affiliateId: '77', documentId: 'doc-1', deadline },
        // gateway kutib bo‘lgan (504) — kechikkan buyruq nusxa qoldirmaydi
        { affiliateId: '77', documentId, deadline: Date.now() - 1 },
        { affiliateId: '77', documentId } as never,
      ])
        await expect(svc.commitAffiliateDocument(bad)).rejects.toMatchObject({
          response: { errorCode: 'DOCUMENT_NOT_FOUND' },
        });
    });

    it('o‘chirish faqat o‘z yopiq papkasidan; o‘qish yuborilmagan fayldan emas', async () => {
      const { svc, client } = make();
      await svc.removeAffiliateDocument({
        affiliateId: '77',
        objectKey: `private/affiliate/77/${ID36}.pdf`,
      });
      expect(client.removeObject).toHaveBeenCalledTimes(1);
      for (const objectKey of [
        `private/affiliate/78/${ID36}.pdf`,
        `private/wholesaler/77/${ID36}.pdf`,
        `private/affiliate/77/../78/${ID36}.pdf`,
        'creatives/1/x.png',
      ])
        await expect(
          svc.removeAffiliateDocument({ affiliateId: '77', objectKey }),
        ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.removeObject).toHaveBeenCalledTimes(1);
      await expect(
        svc.get({ objectKey: `private-uploads/affiliate/77/${ID36}.pdf` }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('BE-25 qaytarish rasmi: tur bosh baytlardan, 5 MB, yopiq kalit; boshqa kalit o‘chirilmaydi', async () => {
    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.alloc(4),
      Buffer.from('WEBPVP8 '),
    ]);
    expect(photoType(webp)).toBe('image/webp');
    expect(photoType(Buffer.from('%PDF-1.7 hujjat'))).toBeNull();
    const svc = new PrivateFileService(config as never);
    const client = {
      putObject: jest.fn(async () => undefined),
      removeObject: jest.fn(async () => undefined),
    };
    (svc as unknown as { client: unknown }).client = client;
    const stored = await svc.storeReturnPhoto({
      returnId: '3',
      base64: webp.toString('base64'),
      deadline: Date.now() + 5_000,
    });
    expect(stored).toMatchObject({ contentType: 'image/webp', size: 16 });
    expect(stored.objectKey).toMatch(
      /^private\/returns\/3\/[0-9a-f-]{36}\.webp$/,
    );
    await expect(
      svc.storeReturnPhoto({
        returnId: '3',
        base64: Buffer.from('<html>').toString('base64'),
        deadline: Date.now() + 5_000,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ errorCode: 'FILE_TYPE_INVALID' }),
    });
    await expect(
      svc.storeReturnPhoto({
        returnId: '3',
        base64: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64'),
        deadline: Date.now() + 5_000,
      }),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      svc.storeReturnPhoto({
        returnId: '../1',
        base64: 'AA==',
        deadline: Date.now() + 5_000,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // chaqiruvchi kutishni to‘xtatgan: navbatda kechikkani yozilmaydi, yozilayotganda kechikkani o‘chiriladi
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64');
    client.putObject.mockClear();
    await expect(
      svc.storeReturnPhoto({
        returnId: '3',
        base64: jpg,
        deadline: Date.now() - 1,
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(client.putObject).not.toHaveBeenCalled();
    client.putObject.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(undefined), 30)),
    );
    await expect(
      svc.storeReturnPhoto({
        returnId: '3',
        base64: jpg,
        deadline: Date.now() + 10,
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(client.removeObject).toHaveBeenCalledTimes(1);
    await svc.removeReturnPhoto({ objectKey: stored.objectKey });
    expect(client.removeObject).toHaveBeenCalledTimes(2);
    for (const objectKey of [
      'private/wholesaler/15/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.pdf',
      'products/1.jpg',
    ])
      await expect(svc.removeReturnPhoto({ objectKey })).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });

  describe('BE-25 13-tur: qabul aktiga e’tiroz fayllari', () => {
    const pdf = Buffer.from('%PDF-1.7\nnamuna');
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
    ]);
    const make = () => {
      const svc = new PrivateFileService(config as never);
      const client = {
        putObject: jest.fn(async () => undefined),
        removeObject: jest.fn(async () => undefined),
        statObject: jest.fn(),
        getObject: jest.fn(),
      };
      (svc as unknown as { client: unknown }).client = client;
      return { svc, client };
    };
    const store = (
      svc: PrivateFileService,
      body: Buffer,
      fileName: string,
      over: Record<string, unknown> = {},
    ) =>
      svc.storeInboundDisputeFile({
        shipmentId: '14',
        fileName,
        base64: body.toString('base64'),
        deadline: Date.now() + 5_000,
        ...over,
      } as never);

    it('tur bosh baytlardan (nom va kengaytma hisobga olinmaydi), kalit postavka papkasida, yopiq; nom tozalanadi', async () => {
      const { svc, client } = make();
      const scan = await store(svc, pdf, 'scan.png');
      expect(scan).toMatchObject({
        fileName: 'scan.pdf',
        contentType: 'application/pdf',
        size: pdf.length,
      });
      expect(INBOUND_DISPUTE_FILE_KEY.exec(scan.objectKey)?.[1]).toBe('14');
      expect(scan.objectKey).toMatch(
        /^private\/inbound-disputes\/14\/[0-9a-f-]{36}\.pdf$/,
      );
      expect(client.putObject).toHaveBeenCalledWith(
        'marketplace-media',
        scan.objectKey,
        pdf,
        pdf.length,
        { 'Content-Type': 'application/pdf' },
      );
      expect(await store(svc, jpg, 'qopqoq.jpeg')).toMatchObject({
        fileName: 'qopqoq.jpg',
        contentType: 'image/jpeg',
      });
      expect(await store(svc, png, 'yuk-xati')).toMatchObject({
        fileName: 'yuk-xati.png',
        contentType: 'image/png',
      });
      // yo‘l, yo‘nalish (bidi) va boshqaruv belgilari
      expect((await store(svc, pdf, '../../x.html')).fileName).toBe('x.pdf');
      expect((await store(svc, pdf, 'akt\u202Egpj.exe')).fileName).toBe(
        'aktgpj.pdf',
      );
      expect(
        (await store(svc, pdf, '\u2066yuk\u2069 \u200exati\u200f.pdf'))
          .fileName,
      ).toBe('yuk xati.pdf');
      expect((await store(svc, pdf, 'Акт қабул.pdf')).fileName).toBe(
        'Акт қабул.pdf',
      );
      expect((await store(svc, pdf, '')).fileName).toBe('hujjat.pdf');
      expect(documentName('a'.repeat(400), '.pdf')).toHaveLength(154);
      expect(client.removeObject).not.toHaveBeenCalled();
    });

    it('xatolar — hammasi 400 (413 emas), MinIO ga yozilmaydi: bo‘sh, 10 MB dan katta, GIF/HTML, postavka ID si', async () => {
      const { svc, client } = make();
      await expect(store(svc, Buffer.alloc(0), 'a.pdf')).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          errorCode: 'FILE_REQUIRED',
          message: 'Fayl tanlanmagan',
        }),
      });
      const big = Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]);
      await expect(store(svc, big, 'a.pdf')).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          errorCode: 'FILE_TOO_LARGE',
          message: 'Fayl 10 MB dan katta',
        }),
      });
      // aynan 10 MB — o‘tadi
      const exact = Buffer.concat([
        pdf,
        Buffer.alloc(10 * 1024 * 1024 - pdf.length),
      ]);
      await expect(store(svc, exact, 'a.pdf')).resolves.toMatchObject({
        size: 10 * 1024 * 1024,
      });
      client.putObject.mockClear();
      for (const body of [
        Buffer.from('GIF89a......'),
        Buffer.from('<html><body>'),
      ])
        await expect(store(svc, body, 'a.jpg')).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            errorCode: 'FILE_TYPE_INVALID',
            message: 'Faqat PDF, JPG yoki PNG',
          }),
        });
      for (const shipmentId of ['0', '../1', 'x', '', '12345678901234567890'])
        await expect(
          store(svc, pdf, 'a.pdf', { shipmentId }),
        ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.putObject).not.toHaveBeenCalled();
    });

    it('muddat: navbatda kechikkani yozilmaydi (503), yozilayotganda kechikkani o‘chiriladi; MinIO xatosi — o‘chirib 503', async () => {
      const { svc, client } = make();
      await expect(
        store(svc, pdf, 'a.pdf', { deadline: Date.now() - 1 }),
      ).rejects.toMatchObject({ status: 503 });
      await expect(
        store(svc, pdf, 'a.pdf', { deadline: undefined }),
      ).rejects.toMatchObject({ status: 503 });
      expect(client.putObject).not.toHaveBeenCalled();
      client.putObject.mockImplementationOnce(
        () =>
          new Promise((resolve) => setTimeout(() => resolve(undefined), 30)),
      );
      await expect(
        store(svc, pdf, 'a.pdf', { deadline: Date.now() + 10 }),
      ).rejects.toMatchObject({ status: 503 });
      expect(client.removeObject).toHaveBeenCalledTimes(1);
      const [, lateKey] = client.removeObject.mock.calls[0] as unknown as [
        string,
        string,
      ];
      expect(INBOUND_DISPUTE_FILE_KEY.test(lateKey)).toBe(true);
      client.putObject.mockRejectedValueOnce(new Error('MinIO o‘chiq'));
      await expect(store(svc, pdf, 'a.pdf')).rejects.toMatchObject({
        status: 503,
      });
      expect(client.removeObject).toHaveBeenCalledTimes(2);
    });

    it('o‘chirish va o‘qish: faqat e’tiroz kaliti (boshqa yopiq papka — o‘chirilmaydi); ixtiyoriy kalit o‘qilmaydi', async () => {
      const { svc, client } = make();
      const key =
        'private/inbound-disputes/14/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.jpg';
      await expect(
        svc.removeInboundDisputeFile({ objectKey: key }),
      ).resolves.toEqual({ removed: true });
      expect(client.removeObject).toHaveBeenCalledWith(
        'marketplace-media',
        key,
      );
      for (const objectKey of [
        'private/wholesaler/15/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.pdf',
        'private/returns/3/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.jpg',
        'private/inbound-disputes/14/../15/x.pdf',
        'products/1.jpg',
      ])
        await expect(
          svc.removeInboundDisputeFile({ objectKey }),
        ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.removeObject).toHaveBeenCalledTimes(1);

      client.statObject.mockResolvedValue({
        size: pdf.length,
        etag: 'e',
        metaData: { 'content-type': 'application/pdf' },
      });
      const { Readable } = await import('node:stream');
      client.getObject.mockResolvedValue(Readable.from([pdf]));
      await expect(svc.get({ objectKey: key })).resolves.toEqual({
        contentType: 'application/pdf',
        size: pdf.length,
        base64: pdf.toString('base64'),
      });
      for (const objectKey of [
        'private/inbound-disputes/14/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.gif',
        'private/inbound-disputes/../wholesaler/x.pdf',
        'creatives/1/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.png',
      ])
        await expect(svc.get({ objectKey })).rejects.toBeInstanceOf(
          BadRequestException,
        );
    });
  });
  describe('BE-57: imzolangan OT-akt skani', () => {
    const pdf = Buffer.from('%PDF-1.7\nimzoli');
    const make = () => {
      const svc = new PrivateFileService(config as never);
      const client = {
        putObject: jest.fn(async () => undefined),
        removeObject: jest.fn(async () => undefined),
        statObject: jest.fn(),
        getObject: jest.fn(),
      };
      (svc as unknown as { client: unknown }).client = client;
      return { svc, client };
    };
    const store = (
      svc: PrivateFileService,
      body: Buffer,
      over: Record<string, unknown> = {},
    ) =>
      svc.storeWholesalerReturnActFile({
        actId: '1',
        fileName: 'OT-000001 imzo.png',
        base64: body.toString('base64'),
        deadline: Date.now() + 5_000,
        ...over,
      } as never);

    it('kalit akt papkasida, tur baytlardan, nom tozalanadi; o‘qish ro‘yxatida', async () => {
      const { svc, client } = make();
      const scan = await store(svc, pdf);
      expect(scan).toMatchObject({
        fileName: 'OT-000001 imzo.pdf',
        contentType: 'application/pdf',
        size: pdf.length,
      });
      expect(WHOLESALER_RETURN_ACT_FILE_KEY.exec(scan.objectKey)?.[1]).toBe(
        '1',
      );
      expect(client.putObject).toHaveBeenCalledWith(
        'marketplace-media',
        scan.objectKey,
        pdf,
        pdf.length,
        { 'Content-Type': 'application/pdf' },
      );
      client.statObject.mockResolvedValue({
        size: pdf.length,
        etag: 'e',
        metaData: { 'content-type': 'application/pdf' },
      });
      const { Readable } = await import('node:stream');
      client.getObject.mockResolvedValue(Readable.from([pdf]));
      await expect(svc.get({ objectKey: scan.objectKey })).resolves.toEqual({
        contentType: 'application/pdf',
        size: pdf.length,
        base64: pdf.toString('base64'),
      });
    });

    it('akt ID si, bo‘sh, katta, GIF — 400; kech — 503; MinIO ga yozilmaydi', async () => {
      const { svc, client } = make();
      for (const [body, over] of [
        [pdf, { actId: '0' }],
        [pdf, { actId: '../1' }],
        [Buffer.alloc(0), {}],
        [Buffer.from('GIF89a\x01\x00', 'latin1'), {}],
      ] as Array<[Buffer, Record<string, unknown>]>)
        await expect(store(svc, body, over)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      await expect(
        store(svc, pdf, { deadline: Date.now() - 1 }),
      ).rejects.toMatchObject({ status: 503 });
      expect(client.putObject).not.toHaveBeenCalled();
    });

    it('o‘chirish faqat OT-akt kaliti; e’tiroz kaliti bu yo‘l bilan o‘chirilmaydi', async () => {
      const { svc, client } = make();
      const key =
        'private/wholesaler-return-acts/1/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.pdf';
      await expect(
        svc.removeWholesalerReturnActFile({ objectKey: key }),
      ).resolves.toEqual({ removed: true });
      for (const objectKey of [
        'private/inbound-disputes/14/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.pdf',
        'private/wholesaler-return-acts/1/../2/x.pdf',
        'private/wholesaler-return-acts/0/0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.pdf',
      ])
        await expect(
          svc.removeWholesalerReturnActFile({ objectKey }),
        ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.removeObject).toHaveBeenCalledTimes(1);
    });
  });

  describe('BE-80: YaTT operator guvohnomasi', () => {
    const make = () => {
      const svc = new PrivateFileService(config as never);
      const client = {
        putObject: jest.fn(async () => undefined),
        removeObject: jest.fn(async () => undefined),
        statObject: jest.fn(),
        getObject: jest.fn(),
      };
      (svc as unknown as { client: unknown }).client = client;
      return { svc, client };
    };
    const pdf = Buffer.from('%PDF-1.4 guvohnoma').toString('base64');
    const input = (over: Record<string, unknown> = {}) => ({
      operatorId: '41',
      fileName: 'C:\\hujjat\\guvohnoma.html',
      base64: pdf,
      deadline: Date.now() + 5_000,
      ...over,
    });

    it('operator papkasiga, tur va kengaytma baytlardan; boshqa tur, bo‘sh, ID siz yoki kechikkan — saqlanmaydi', async () => {
      const { svc, client } = make();
      const file = await svc.storeOperatorDocument(input());
      expect(file).toMatchObject({
        objectKey: expect.stringMatching(
          /^private\/operator-applications\/41\/[0-9a-f-]{36}\.pdf$/,
        ),
        fileName: 'guvohnoma.pdf',
        contentType: 'application/pdf',
      });
      expect(client.putObject).toHaveBeenCalledTimes(1);
      for (const [over, status] of [
        [{ base64: Buffer.from('<html>').toString('base64') }, 400],
        [{ base64: '' }, 400],
        [{ operatorId: '0' }, 400],
        [{ operatorId: '41/../42' }, 400],
        [{ deadline: Date.now() - 1 }, 503],
      ] as const)
        await expect(
          svc.storeOperatorDocument(input(over)),
        ).rejects.toMatchObject({ status });
      expect(client.putObject).toHaveBeenCalledTimes(1);
    });

    it('o‘chirish faqat operator arizasi kaliti bilan', async () => {
      const { svc, client } = make();
      const id = '0f0e8f3a-1b2c-4d5e-8f90-a1b2c3d4e5f6';
      await expect(
        svc.removeOperatorDocument({
          objectKey: `private/operator-applications/41/${id}.pdf`,
        }),
      ).resolves.toEqual({ removed: true });
      for (const objectKey of [
        `private/wholesaler/41/${id}.pdf`,
        `private/operator-applications/41/../42/${id}.pdf`,
        `private/operator-applications/0/${id}.pdf`,
      ])
        await expect(
          svc.removeOperatorDocument({ objectKey }),
        ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.removeObject).toHaveBeenCalledTimes(1);
    });
  });

  describe('BE-144: admin yuklagan mahsulot sertifikati', () => {
    const make = () => {
      const svc = new PrivateFileService(config as never);
      const client = {
        putObject: jest.fn(async () => undefined),
        removeObject: jest.fn(async () => undefined),
        statObject: jest.fn(),
        getObject: jest.fn(),
      };
      (svc as unknown as { client: unknown }).client = client;
      return { svc, client };
    };
    const pdf = Buffer.from('%PDF-1.4 sertifikat').toString('base64');
    const input = (over: Record<string, unknown> = {}) => ({
      wholesalerId: '5',
      fileName: 'sertifikat.html',
      base64: pdf,
      deadline: Date.now() + 5_000,
      ...over,
    });

    it('optovik yopiq papkasiga, tur baytlardan; boshqa tur, ID siz yoki kechikkan — saqlanmaydi; o‘chirish faqat shu papkadan', async () => {
      const { svc, client } = make();
      const file = await svc.storeProductCertificate(input());
      expect(file).toMatchObject({
        objectKey: expect.stringMatching(
          /^private\/wholesaler\/5\/[0-9a-f-]{36}\.pdf$/,
        ),
        fileName: 'sertifikat.pdf',
        contentType: 'application/pdf',
      });
      for (const [over, status] of [
        [{ base64: Buffer.from('<html>').toString('base64') }, 400],
        [{ wholesalerId: '5/../6' }, 400],
        [{ deadline: Date.now() - 1 }, 503],
      ] as const)
        await expect(
          svc.storeProductCertificate(input(over)),
        ).rejects.toMatchObject({ status });
      expect(client.putObject).toHaveBeenCalledTimes(1);
      await expect(
        svc.removeProductCertificate({ objectKey: file.objectKey }),
      ).resolves.toEqual({ removed: true });
      await expect(
        svc.removeProductCertificate({
          objectKey: file.objectKey.replace(
            'private/wholesaler',
            'private/affiliate',
          ),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.removeObject).toHaveBeenCalledTimes(1);
    });
  });
});
