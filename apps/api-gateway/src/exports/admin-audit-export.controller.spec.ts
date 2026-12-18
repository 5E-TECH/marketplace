import { ConfigService } from '@nestjs/config';
import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  AuditExportRequestDto,
  REPORT_EXPORT_ACTION,
  REPORT_EXPORT_RPC,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminAuditExportController } from './admin-audit-export.controller';
import { ExportLinkService } from './export-link.service';

const exportsService = () =>
  new ExportLinkService(new ConfigService({ JWT_SECRET: 'test-secret' }));
const admin = { sub: '7', role: Role.ADMIN } as never;

async function text(file: { getStream(): NodeJS.ReadableStream }) {
  const parts: Buffer[] = [];
  for await (const part of file.getStream()) parts.push(Buffer.from(part));
  return Buffer.concat(parts).toString('utf8');
}

/** BE-79 (ADM-6): audit jurnali CSV — ekran filtri bilan (TC1), eksportning o‘zi auditda (TC3), faqat admin. */
describe('AdminAuditExportController (BE-79)', () => {
  function setup(
    identity: jest.Mock = jest.fn((pattern: { cmd: string }) => {
      if (pattern.cmd === REPORT_EXPORT_RPC.AUDIT_COUNT) return of({ rows: 2 });
      if (pattern.cmd === REPORT_EXPORT_RPC.AUDIT_CHUNK)
        return of({ lines: ['ID;Amal', '12;user.block'], nextAfterId: null });
      return of({ id: '99' });
    }),
  ) {
    return {
      identity,
      ctrl: new AdminAuditExportController(
        { send: identity } as never,
        exportsService(),
      ),
    };
  }

  it('T8: faqat ADMIN va SUPERADMIN (audit ekrani bilan bir rol)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminAuditExportController)).toEqual([
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
  });

  it('TC1: ekrandagi filtr identity ga o‘zgarmay boradi (bo‘sh qiymat — filtr yo‘q), rows — shu filtr soni', async () => {
    const { ctrl, identity } = setup();
    const accepted = await ctrl.export(
      {
        filters: {
          actorId: '15',
          action: 'user.block',
          entityType: '',
          dateFrom: '2026-12-01',
          dateTo: '2026-12-07',
        },
      } as never,
      admin,
      '10.0.0.1',
    );
    const [countCall] = identity.mock.calls;
    expect(countCall[0]).toEqual({ cmd: REPORT_EXPORT_RPC.AUDIT_COUNT });
    expect(countCall[1]).toEqual({
      query: {
        actorId: '15',
        action: 'user.block',
        dateFrom: '2026-12-01',
        dateTo: '2026-12-07',
      },
      until: expect.any(String),
    });
    expect(accepted).toMatchObject({
      rows: 2,
      file: `/api/v1/admin/audit/exports/${accepted.id}`,
    });

    const file = await ctrl.exportFile(accepted.id, admin);
    expect(await text(file)).toBe('\uFEFFID;Amal\r\n12;user.block\r\n');
    const chunkCall = identity.mock.calls.find(
      ([p]) => p.cmd === REPORT_EXPORT_RPC.AUDIT_CHUNK,
    );
    // fayl — so‘rovdagi filtr va vaqt bilan (keyin yozilgan yozuv, eksportning o‘z audit yozuvi ham, kirmaydi)
    expect(chunkCall?.[1]).toEqual({
      query: countCall[1].query,
      until: countCall[1].until,
      afterId: null,
    });
  });

  it('TC3: eksport auditga yoziladi — kim, filtr, qatorlar soni, IP', async () => {
    const { ctrl, identity } = setup();
    await ctrl.export(
      { filters: { action: 'shop.suspend' } } as never,
      admin,
      '10.0.0.1',
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '7',
        action: REPORT_EXPORT_ACTION.AUDIT,
        entityType: 'ActivityLog',
        entityId: null,
        meta: {
          filters: { action: 'shop.suspend' },
          rows: 2,
          ip: '10.0.0.1',
        },
      },
    );
  });

  it('audit yozilmasa — 503, chipta berilmaydi', async () => {
    const identity = jest.fn((pattern: { cmd: string }) =>
      pattern.cmd === REPORT_EXPORT_RPC.AUDIT_COUNT
        ? of({ rows: 1 })
        : throwError(() => new Error('identity yo‘q')),
    );
    await expect(
      setup(identity).ctrl.export({ filters: {} } as never, admin, ''),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('boshqa adminning yoki boshqa turdagi chiptasi — 404', async () => {
    const { ctrl } = setup();
    const accepted = await ctrl.export({ filters: {} } as never, admin, '');
    await expect(
      ctrl.exportFile(accepted.id, { sub: '8', role: Role.ADMIN } as never),
    ).rejects.toMatchObject({ status: 404 });
    const leads = exportsService().sign({
      kind: 'leads',
      userId: '7',
      filters: {},
      columns: [],
      until: new Date().toISOString(),
    });
    await expect(ctrl.exportFile(leads.id, admin)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('filtr ekran DTO si bilan tekshiriladi: sahifalash va noma’lum maydon — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const meta: ArgumentMetadata = {
      type: 'body',
      metatype: AuditExportRequestDto,
    };
    await expect(
      pipe.transform({ filters: { actorId: 'abc' } }, meta),
    ).rejects.toBeDefined();
    await expect(
      pipe.transform({ filters: { page: 2 } }, meta),
    ).rejects.toBeDefined();
    await expect(
      pipe.transform({ filters: { dateFrom: '2026-12-01' } }, meta),
    ).resolves.toMatchObject({ filters: { dateFrom: '2026-12-01' } });
  });
});
