import {
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  Role,
  ShopStatus,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_SERVICES_RPC,
  WholesalerServicesQueryDto,
} from '@app/common';
import { WholesalerServicesController } from './wholesaler-services.controller';

const user = { sub: '501', role: Role.WHOLESALER } as never;
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const query = (value: Record<string, unknown>) =>
  pipe.transform(value, {
    type: 'query',
    metatype: WholesalerServicesQueryDto,
  }) as Promise<WholesalerServicesQueryDto>;

/** BE-118 (OMB-9): xizmatlar ro‘yxati — optovik faqat JWT dan, filtr moliyaga o‘zgarmay ketadi. */
describe('BE-118 GET /wholesaler/services', () => {
  it('optovik JWT dan; holatidan qat’i nazar o‘qiydi; javob o‘zgarmay', async () => {
    const answer = { unitPrice: 50, amount: 50_000, items: [] };
    for (const status of [ShopStatus.ACTIVE, ShopStatus.SUSPENDED]) {
      const finance = { send: jest.fn(() => of(answer)) };
      const catalog = {
        send: jest.fn((pattern: { cmd: string }) => {
          expect(pattern.cmd).toBe(WHOLESALER_CABINET_RPC.ME);
          return of({ id: '15', status });
        }),
      };
      const controller = new WholesalerServicesController(
        catalog as never,
        finance as never,
      );
      await expect(
        controller.list(
          await query({ settlementId: '12', from: '2027-01-01', page: '2' }),
          user,
        ),
      ).resolves.toEqual(answer);
      expect(finance.send).toHaveBeenCalledWith(
        { cmd: WHOLESALER_SERVICES_RPC.LIST },
        {
          settlementId: '12',
          from: '2027-01-01',
          page: 2,
          wholesalerId: '15',
        },
      );
    }
  });

  it('optovik yozuvi yo‘q — 403, moliya so‘ralmaydi; so‘rovda wholesalerId yoki noto‘g‘ri qiymat — 400', async () => {
    const finance = { send: jest.fn() };
    const controller = new WholesalerServicesController(
      { send: () => throwError(() => new NotFoundException()) } as never,
      finance as never,
    );
    await expect(controller.list({}, user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(finance.send).not.toHaveBeenCalled();
    for (const bad of [
      { wholesalerId: '17' },
      { settlementId: '0' },
      { from: '01.01.2027' },
      { limit: '101' },
    ])
      await expect(query(bad)).rejects.toMatchObject({ status: 400 });
  });
});
