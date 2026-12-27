import { of, throwError } from 'rxjs';
import { HttpException, HttpStatus } from '@nestjs/common';
import { PRODUCT_CERTIFICATE_RPC as RPC } from '@app/common';
import { AdminProductCertificateController } from './admin-product-certificate.controller';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64, 1)]);

function setup(opts: { setFails?: number } = {}) {
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      switch (pattern.cmd) {
        case RPC.OWNER:
          return of({ productId: data.productId, wholesalerId: '5' });
        case RPC.SET:
          return opts.setFails
            ? throwError(() => new HttpException('rad', opts.setFails!))
            : of({ certificate: {}, replaced: 0 });
        case RPC.REMOVE:
          return of({ removed: 1, fileName: 'eski.pdf' });
        case RPC.GET:
          return of({
            documentId: '77',
            productId: '12',
            wholesalerId: '5',
            fileName: 'sertifikat.pdf',
            contentType: 'application/pdf',
            size: PDF.length,
            uploadedAt: '2026-12-27T10:00:00.000Z',
          });
        case 'catalog.product.admin-get':
          return of({ id: '12', shopId: '5', name: 'Termos' });
        default:
          return of(null);
      }
    }),
  };
  const identity = { send: jest.fn(() => of([])) };
  const files = {
    send: jest.fn((pattern: { cmd: string }, _data?: unknown) =>
      pattern.cmd === RPC.STORE_FILE
        ? of({
            objectKey:
              'private/wholesaler/5/00000000-0000-0000-0000-000000000077.pdf',
            fileName: 'sertifikat.pdf',
            contentType: 'application/pdf',
            size: PDF.length,
          })
        : of({ removed: true }),
    ),
  };
  const links = {
    sign: jest.fn(({ id }: { id: string }) => ({
      url: `/api/v1/signed-files/${id}.sig`,
      expiresAt: '2026-12-27T10:10:00.000Z',
    })),
  };
  const controller = new AdminProductCertificateController(
    catalog as never,
    identity as never,
    files as never,
    links as never,
  );
  return { controller, catalog, identity, files, links };
}

const admin = { sub: '1', role: 'ADMIN' } as never;
const upload = {
  originalname: 'sertifikat.pdf',
  buffer: PDF,
} as Express.Multer.File;
const cmds = (mock: jest.Mock) =>
  mock.mock.calls.map(([p]: [{ cmd: string }]) => p.cmd);
const auditActions = (identity: { send: jest.Mock }) =>
  identity.send.mock.calls
    .filter(([p]: [{ cmd: string }]) => p.cmd === 'identity.audit.log')
    .map(([, d]: [unknown, { action: string; meta: unknown }]) => [
      d.action,
      d.meta,
    ]);

describe('BE-144: admin mahsulot sertifikati (gateway)', () => {
  it('yuklash: optovik papkasiga, catalog yozuvi, javob — mahsulot va certificate {name, url, uploadedAt}, audit', async () => {
    const { controller, catalog, files, identity } = setup();
    const res = await controller.upload(
      '12',
      { note: 'muddati 2027' },
      upload,
      admin,
      '10.0.0.1',
    );
    expect(res).toMatchObject({
      id: '12',
      certificate: {
        name: 'sertifikat.pdf',
        url: '/api/v1/signed-files/77.sig',
        uploadedAt: '2026-12-27T10:00:00.000Z',
      },
    });
    const store = files.send.mock.calls[0] as unknown as [
      { cmd: string },
      { data: Record<string, unknown> },
    ];
    expect(store[0]).toEqual({ cmd: RPC.STORE_FILE });
    expect(store[1].data).toMatchObject({
      wholesalerId: '5',
      fileName: 'sertifikat.pdf',
    });
    expect(cmds(catalog.send)).toEqual(
      expect.arrayContaining([RPC.OWNER, RPC.SET, RPC.GET]),
    );
    expect(
      catalog.send.mock.calls.find(([p]) => p.cmd === RPC.SET)![1],
    ).toMatchObject({ productId: '12', actorId: '1' });
    expect(auditActions(identity)).toEqual([
      [
        'product.certificate',
        { fileName: 'sertifikat.pdf', note: 'muddati 2027', ip: '10.0.0.1' },
      ],
    ]);
  });

  it('fayl yo‘q yoki turi noto‘g‘ri — 400, hech narsa saqlanmaydi', async () => {
    const { controller, files } = setup();
    await expect(
      controller.upload('12', {}, undefined, admin, ''),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.upload(
        '12',
        {},
        { originalname: 'a.html', buffer: Buffer.from('<html>') } as never,
        admin,
        '',
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(files.send).not.toHaveBeenCalled();
  });

  it('catalog aniq rad etsa (403) — saqlangan fayl o‘chiriladi; noma’lum natijada (504) tegilmaydi', async () => {
    const rejected = setup({ setFails: HttpStatus.FORBIDDEN });
    await expect(
      rejected.controller.upload('12', {}, upload, admin, ''),
    ).rejects.toMatchObject({ status: 403 });
    await new Promise((r) => setImmediate(r));
    expect(cmds(rejected.files.send)).toEqual([
      RPC.STORE_FILE,
      RPC.REMOVE_FILE,
    ]);
    const unknown = setup({ setFails: HttpStatus.GATEWAY_TIMEOUT });
    await expect(
      unknown.controller.upload('12', {}, upload, admin, ''),
    ).rejects.toMatchObject({ status: 504 });
    await new Promise((r) => setImmediate(r));
    expect(cmds(unknown.files.send)).toEqual([RPC.STORE_FILE]);
  });

  it('olib tashlash: catalog REMOVE, audit faqat olib tashlanganda', async () => {
    const { controller, catalog, identity } = setup();
    await controller.remove('12', admin, '10.0.0.2');
    expect(cmds(catalog.send)[0]).toBe(RPC.REMOVE);
    expect(auditActions(identity)).toEqual([
      ['product.certificate.delete', { fileName: 'eski.pdf', ip: '10.0.0.2' }],
    ]);
  });
});
