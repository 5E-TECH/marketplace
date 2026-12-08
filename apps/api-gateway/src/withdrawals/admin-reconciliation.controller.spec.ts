import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { of, throwError } from 'rxjs';
import {
  ELCHI_CHECK_RPC,
  ElchiCheckReason,
  FINANCE_RECONCILIATION_RPC,
  RemittanceExportFormat,
  RemittanceExportPart,
  RemittanceExportQueryDto,
  Role,
} from '@app/common';
import { AdminReconciliationController } from './admin-reconciliation.controller';

/** BE-46 TC3: Elchi bilan avtomatik tekshiruv — gateway yo‘llari moliyaga uzatadi va amallarni auditga yozadi. */
describe('AdminReconciliationController — Elchi tekshiruvi (BE-46)', () => {
  const financeSend = jest.fn();
  const identitySend = jest.fn(() => of(undefined));
  const controller = new AdminReconciliationController(
    { send: financeSend } as never,
    { send: identitySend } as never,
  );
  const user = { sub: '6', role: Role.FINANCE } as never;

  beforeEach(() => {
    financeSend.mockReset();
    identitySend.mockClear();
  });

  it('natija va ro‘yxat so‘rovlari moliyaga o‘zgarishsiz boradi', async () => {
    financeSend.mockReturnValueOnce(of({ id: '41' }));
    await expect(
      controller.elchiCheck({ date: '2026-12-03' }),
    ).resolves.toEqual({
      id: '41',
    });
    expect(financeSend).toHaveBeenLastCalledWith(
      { cmd: ELCHI_CHECK_RPC.GET },
      { date: '2026-12-03' },
    );
    financeSend.mockReturnValueOnce(of({ items: [] }));
    const query = { runId: '41', state: undefined, page: 2, limit: 50 };
    await controller.elchiCheckItems(query as never);
    expect(financeSend).toHaveBeenLastCalledWith(
      { cmd: ELCHI_CHECK_RPC.ITEMS },
      { query },
    );
  });

  it('qo‘lda ishga tushirish: kim ishga tushirgani moliyaga va auditga', async () => {
    financeSend.mockReturnValueOnce(of({ accepted: true }));
    await expect(
      controller.elchiCheckRun(user, '203.0.113.7'),
    ).resolves.toEqual({
      accepted: true,
    });
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: ELCHI_CHECK_RPC.RUN },
      { userId: '6' },
    );
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '6',
        action: 'finance.elchi-check.run',
        meta: { ip: '203.0.113.7' },
      }),
    );
  });

  it('farqni yopish: izoh moliyaga, audit — buyurtma, sabablar va izoh bilan', async () => {
    financeSend.mockReturnValueOnce(
      of({ id: '905', orderId: '1042', reasons: [ElchiCheckReason.STATUS] }),
    );
    await controller.elchiCheckResolve(
      '905',
      { comment: 'Elchi webhookni qayta yuboradi' },
      user,
      '203.0.113.7',
    );
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: ELCHI_CHECK_RPC.RESOLVE },
      { id: '905', comment: 'Elchi webhookni qayta yuboradi', userId: '6' },
    );
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '6',
        action: 'finance.elchi-check.resolve',
        entityType: 'ElchiCheckItem',
        entityId: '905',
        meta: {
          orderId: '1042',
          reasons: [ElchiCheckReason.STATUS],
          comment: 'Elchi webhookni qayta yuboradi',
          ip: '203.0.113.7',
        },
      },
    );
  });
});

/** FE-19 §6: kun eksporti — fayl moliyadan, audit majburiy (yozilmasa fayl yo‘q), faqat API mijozidan. */
describe('AdminReconciliationController — kun eksporti (FE-19 §6)', () => {
  const financeSend = jest.fn();
  const identitySend = jest.fn();
  const controller = new AdminReconciliationController(
    { send: financeSend } as never,
    { send: identitySend } as never,
  );
  const user = { sub: '6', role: Role.FINANCE } as never;
  const query = {
    format: RemittanceExportFormat.CSV,
    parts: [
      RemittanceExportPart.ITEMS,
      RemittanceExportPart.TOTALS,
      RemittanceExportPart.DIFFS,
    ],
  };
  const csv = '\uFEFFKunlik sverka;13.01.2027\r\n';
  const file = {
    fileName: 'sverka_2027-01-13.csv',
    contentType: 'text/csv; charset=utf-8',
    base64: Buffer.from(csv, 'utf8').toString('base64'),
    rows: 16,
  };
  const panel = { headers: { 'x-requested-with': 'XMLHttpRequest' } } as never;
  const response = () => ({ setHeader: jest.fn() });

  beforeEach(() => {
    financeSend.mockReset();
    identitySend.mockReset();
  });

  it('fayl: nom, tur, Cache-Control; audit — kun, format, qismlar, qatorlar, IP', async () => {
    financeSend.mockReturnValueOnce(of(file));
    identitySend.mockReturnValueOnce(of(undefined));
    const res = response();
    const out = await controller.exportDay(
      '2027-01-13',
      query,
      user,
      '203.0.113.7',
      panel,
      res as never,
    );
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: FINANCE_RECONCILIATION_RPC.EXPORT },
      { day: '2027-01-13', format: 'csv', parts: ['items', 'totals', 'diffs'] },
    );
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '6',
        action: 'finance.reconciliation.export',
        entityType: 'RemittanceDay',
        entityId: '2027-01-13',
        meta: {
          day: '2027-01-13',
          format: 'csv',
          parts: ['items', 'totals', 'diffs'],
          rows: 16,
          ip: '203.0.113.7',
        },
      },
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(out).toBeInstanceOf(StreamableFile);
    expect(out.getHeaders()).toEqual({
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="sverka_2027-01-13.csv"',
      length: Buffer.byteLength(csv, 'utf8'),
    });
  });

  it('Authorization bilan (Swagger, token) — X-Requested-With shart emas', async () => {
    financeSend.mockReturnValueOnce(of({ ...file, rows: 0 }));
    identitySend.mockReturnValueOnce(of(undefined));
    await expect(
      controller.exportDay(
        '2027-01-13',
        query,
        user,
        '',
        { headers: { authorization: 'Bearer x' } } as never,
        response() as never,
      ),
    ).resolves.toBeInstanceOf(StreamableFile);
    expect(identitySend.mock.calls[0][1].meta.ip).toBeNull();
  });

  it('cookie bilan, sarlavhasiz (boshqa saytdan <img>, havola) — 403; moliya va audit chaqirilmaydi', async () => {
    for (const headers of [
      {},
      { 'x-requested-with': 'fetch' },
      { cookie: 'accessToken=x' },
    ])
      await expect(
        controller.exportDay(
          '2027-01-13',
          query,
          user,
          '203.0.113.7',
          { headers } as never,
          response() as never,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    expect(financeSend).not.toHaveBeenCalled();
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('moliya 400 (kelajak kun, chegara) — audit yozilmaydi, xabar o‘tadi', async () => {
    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 400,
        message: 'day: kelajakdagi kun bo‘lmaydi',
      })),
    );
    const error = await controller
      .exportDay(
        '2099-01-01',
        query,
        user,
        '203.0.113.7',
        panel,
        response() as never,
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as BadRequestException).message).toBe(
      'day: kelajakdagi kun bo‘lmaydi',
    );
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('audit yozilmadi (identity xato) — 503, fayl berilmaydi', async () => {
    financeSend.mockReturnValueOnce(of(file));
    identitySend.mockReturnValueOnce(
      throwError(() => ({ statusCode: 500, message: 'db down' })),
    );
    const res = response();
    await expect(
      controller.exportDay(
        '2027-01-13',
        query,
        user,
        '203.0.113.7',
        panel,
        res as never,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(res.setHeader).not.toHaveBeenCalled();
  });

  it('so‘rov: parts — vergul bilan ro‘yxat (takrorsiz), kamida bittasi, faqat items/totals/diffs; format — csv/pdf', async () => {
    const parse = async (raw: Record<string, unknown>) => {
      const dto = plainToInstance(RemittanceExportQueryDto, raw);
      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      return { dto, fields: errors.map((e) => e.property) };
    };
    const ok = await parse({ format: 'pdf', parts: 'diffs,items,diffs' });
    expect(ok.fields).toEqual([]);
    expect(ok.dto.parts).toEqual(['diffs', 'items']);
    expect(
      (await parse({ format: 'csv', parts: ['items', 'totals'] })).dto.parts,
    ).toEqual(['items', 'totals']);
    for (const parts of ['', ',', 'items,rows', undefined])
      expect((await parse({ format: 'csv', parts })).fields).toEqual(['parts']);
    for (const format of ['xlsx', 'CSV', undefined])
      expect((await parse({ format, parts: 'items' })).fields).toEqual([
        'format',
      ]);
  });

  it('cheklov: 10 so‘rov / daqiqa (PDF moliya servisida quriladi)', () => {
    const handler = AdminReconciliationController.prototype.exportDay;
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(10);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });
});
