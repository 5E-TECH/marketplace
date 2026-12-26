import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { of, throwError } from 'rxjs';
import { CreateDeliveryTestDto, Role, ROLES_KEY } from '@app/common';
import { AdminDeliveryTestsController } from './admin-delivery-tests.controller';

describe('BE-102: yetkazish rejimi sinovi (gateway)', () => {
  const test = {
    id: '7',
    productId: '501',
    modeA: 'PARTIAL',
    modeB: 'FREE',
    startsAt: '2027-01-10T00:00:00.000Z',
    endsAt: '2027-02-10T00:00:00.000Z',
    pagesA: 5,
    pagesB: 5,
  };

  it('faqat ADMIN va SUPERADMIN', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminDeliveryTestsController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
  });

  it('yaratish va to‘xtatish lead-service ga, keyin audit; audit xatosi javobni buzmaydi', async () => {
    const lead = { send: jest.fn(() => of(test)) };
    const identity = {
      send: jest.fn(() => throwError(() => new Error('identity yo‘q'))),
    };
    const ctrl = new AdminDeliveryTestsController(
      lead as never,
      identity as never,
    );
    const dto = {
      productId: '501',
      modeA: 'PARTIAL',
      modeB: 'FREE',
      startsAt: '2027-01-10T00:00:00+05:00',
      endsAt: '2027-02-10T00:00:00+05:00',
    } as CreateDeliveryTestDto;
    await expect(ctrl.create('9', dto, '1.2.3.4')).resolves.toBe(test);
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: 'lead.delivery-test.create' },
      { actorId: '9', dto },
    );
    expect(identity.send).toHaveBeenLastCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '9',
        action: 'delivery-test.create',
        entityType: 'DeliveryTest',
        entityId: '7',
      }),
    );
    await expect(ctrl.stop('9', '7', '')).resolves.toBe(test);
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: 'lead.delivery-test.stop' },
      { id: '7', actorId: '9' },
    );
    await ctrl.report('7');
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: 'lead.delivery-test.report' },
      { id: '7' },
    );
    await ctrl.list('501');
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: 'lead.delivery-test.list' },
      { query: { productId: '501' } },
    );
  });

  it('tana tekshiruvi: rejim ro‘yxatdan, vaqt ISO, mahsulot ID si son', async () => {
    const errors = async (body: Record<string, unknown>) =>
      (await validate(plainToInstance(CreateDeliveryTestDto, body))).map(
        (e) => e.property,
      );
    const ok = {
      productId: '501',
      modeA: 'PARTIAL',
      modeB: 'FREE',
      startsAt: '2027-01-10T00:00:00+05:00',
      endsAt: '2027-02-10T00:00:00+05:00',
    };
    expect(await errors(ok)).toEqual([]);
    expect(
      await errors({ ...ok, modeA: 'FAST', endsAt: 'ertaga', productId: 'x' }),
    ).toEqual(expect.arrayContaining(['modeA', 'endsAt', 'productId']));
  });
});
