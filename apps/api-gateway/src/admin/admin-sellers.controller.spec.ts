import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { of } from 'rxjs';
import {
  AdminSellersQueryDto,
  IDENTITY_AFFILIATE_RPC,
  Role,
  ROLES_KEY,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { AdminSellersController } from './admin-sellers.controller';

describe('BE-55: admin sotuvchilar yo‘llari', () => {
  it('TC4: faqat ADMIN va SUPERADMIN (nazoratchi va boshqalar — 403)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminSellersController)).toEqual([
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
  });

  it('karta `:id` — ParseLeadIdPipe (noto‘g‘ri ID bazaga yetmay 400)', () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      AdminSellersController,
      'card',
    ) as Record<string, { data?: string; pipes: unknown[] }>;
    const id = Object.values(args).find((arg) => arg.data === 'id');
    expect(id?.pipes).toEqual([ParseLeadIdPipe]);
    expect(() => new ParseLeadIdPipe().transform('U-42')).toThrow(
      BadRequestException,
    );
  });

  it('ro‘yxat servisga uzatiladi (identity sahifasi bo‘sh — boyitish yo‘q)', async () => {
    const identity = {
      send: jest.fn(() =>
        of({ items: [], total: 0, page: 1, limit: 20, totalPages: 0 }),
      ),
    };
    const lead = { send: jest.fn() };
    const finance = { send: jest.fn() };
    const controller = new AdminSellersController(
      identity as never,
      lead as never,
      finance as never,
    );
    const page = await controller.list({ search: 'Bobur' });
    expect(page).toMatchObject({ items: [], total: 0, unavailable: [] });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: IDENTITY_AFFILIATE_RPC.ADMIN_LIST },
      expect.objectContaining({ search: 'Bobur', page: 1, limit: 20 }),
    );
    expect(lead.send).not.toHaveBeenCalled();
  });

  it('so‘rov parametrlari (global ValidationPipe): holat, limit ≤ 100, qidiruv ≤ 100 (qirqiladi), sana formati', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const check = (query: Record<string, unknown>) =>
      pipe
        .transform(query, { type: 'query', metatype: AdminSellersQueryDto })
        .catch((e: unknown) => e);
    for (const bad of [
      { status: 'FROZEN' },
      { limit: '101' },
      { page: '0' },
      { search: 'x'.repeat(101) },
      { from: '18.12.2026', to: '2026-12-18' },
      { productId: 'abc' },
      { sort: 'name' },
    ])
      expect(await check(bad)).toBeInstanceOf(BadRequestException);
    expect(
      await check({
        search: '  Bobur ',
        status: 'HOLD',
        page: '2',
        limit: '50',
      }),
    ).toEqual({ search: 'Bobur', status: 'HOLD', page: 2, limit: 50 });
  });
});
