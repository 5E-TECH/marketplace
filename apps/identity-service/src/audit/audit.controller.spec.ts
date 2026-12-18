import { AuditController } from './audit.controller';

describe('AuditController (C1.31)', () => {
  it('TC1/TC2/TC4: audit yozuvini actor+action+resource bilan yaratadi', async () => {
    const log = jest.fn((x: unknown) =>
      Promise.resolve({ id: '1', ...(x as object) }),
    );
    const ctrl = new AuditController({ log } as never, {} as never);

    await ctrl.log({
      actorId: '7',
      action: 'shop.approve',
      entityType: 'Shop',
      entityId: '9',
      meta: { ip: '1.2.3.4' },
    });

    expect(log).toHaveBeenCalledWith({
      actorId: '7',
      action: 'shop.approve',
      entityType: 'Shop',
      entityId: '9',
      meta: { ip: '1.2.3.4' },
    });
  });

  it('bo‘sh/qisman payload -> default (null) qiymatlar', async () => {
    const log = jest.fn((x: unknown) => Promise.resolve(x));
    const ctrl = new AuditController({ log } as never, {} as never);

    await ctrl.log({ action: 'user.block' } as never);

    expect(log).toHaveBeenCalledWith({
      actorId: null,
      action: 'user.block',
      entityType: null,
      entityId: null,
      meta: null,
    });
  });

  it('TC3: audit faqat qo‘shadi — update/delete pattern YO‘Q (immutable)', () => {
    const ctrl = new AuditController({ log: jest.fn() } as never, {} as never);
    // Controller faqat `log` beradi; o'zgartirish/o'chirish metodi yo'q.
    expect(typeof (ctrl as unknown as { log: unknown }).log).toBe('function');
    expect((ctrl as unknown as Record<string, unknown>).update).toBeUndefined();
    expect((ctrl as unknown as Record<string, unknown>).delete).toBeUndefined();
  });

  it('C6.3: list queryni activity log servicega uzatadi', async () => {
    const list = jest.fn().mockResolvedValue({ items: [], total: 0 });
    const ctrl = new AuditController(
      { list } as never,
      { find: jest.fn(async () => []) } as never,
    );
    const query = { actorId: '7', action: 'shop.suspend', page: 1, limit: 20 };

    await ctrl.list({ query });

    expect(list).toHaveBeenCalledWith(query);
  });

  it('BE-27: ro‘yxatda actorName — foydalanuvchi ismi; tizim amali va topilmagan foydalanuvchi — null', async () => {
    const list = jest.fn(async () => ({
      items: [
        { id: '3', actorId: '7', action: 'finance.setting.update' },
        { id: '2', actorId: null, action: 'system' },
        { id: '1', actorId: '99', action: 'user.block' },
      ],
      total: 3,
      page: 1,
      limit: 20,
      totalPages: 1,
    }));
    const find = jest.fn(async () => [{ id: '7', name: ' Nodira Karimova ' }]);
    const ctrl = new AuditController({ list } as never, { find } as never);

    const page = await ctrl.list({ query: { entityType: 'Product' } });

    expect(list).toHaveBeenCalledWith({ entityType: 'Product' });
    expect(find).toHaveBeenCalledTimes(1);
    expect(page.items.map((i) => i.actorName)).toEqual([
      'Nodira Karimova',
      null,
      null,
    ]);
    expect(page.total).toBe(3);
  });
});

describe('AuditController eksport (BE-79)', () => {
  const users = {
    find: jest.fn(async () => [{ id: '7', name: ' Nodira Karimova ' }]),
  };
  const item = (id: string, actorId: string | null) => ({
    id,
    createdAt: new Date('2026-12-19T05:04:03.000Z'),
    actorId,
    action: 'user.block',
    entityType: 'User',
    entityId: '15',
    meta: { phone: '+998901112233' },
  });

  it('TC1: soni — ekran filtri bilan, `until` gacha', async () => {
    const exportCount = jest.fn().mockResolvedValue(3);
    const ctrl = new AuditController({ exportCount } as never, users as never);
    const query = { action: 'user.block' };
    await expect(
      ctrl.exportCount({ query, until: '2026-12-19T10:00:00.000Z' }),
    ).resolves.toEqual({ rows: 3 });
    expect(exportCount).toHaveBeenCalledWith(
      query,
      new Date('2026-12-19T10:00:00.000Z'),
    );
    await expect(
      ctrl.exportCount({ query, until: 'yo‘q' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('bo‘lak: birinchisida sarlavha, ism ekrandagi kabi, telefon niqoblangan; to‘liq bo‘lak — keyingi kursor', async () => {
    const full = Array.from({ length: 1000 }, (_, i) =>
      item(String(2000 - i), i % 2 ? null : '7'),
    );
    const exportChunk = jest
      .fn()
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([item('5', '7')]);
    const ctrl = new AuditController({ exportChunk } as never, users as never);
    const first = await ctrl.exportChunk({
      query: {},
      until: '2026-12-19T10:00:00.000Z',
    });
    expect(first.lines).toHaveLength(1001);
    expect(first.lines[0]).toBe(
      'ID;Sana va vaqt (Toshkent);Kim;Kim ID si;Amal;Ob’ekt turi;Ob’ekt ID si;Tafsilot',
    );
    expect(first.lines[1]).toBe(
      '2000;2026-12-19 10:04:03;Nodira Karimova;7;user.block;User;15;"{""phone"":""****2233""}"',
    );
    expect(first.nextAfterId).toBe('1001');
    const next = await ctrl.exportChunk({
      query: {},
      until: '2026-12-19T10:00:00.000Z',
      afterId: '1001',
    });
    expect(exportChunk).toHaveBeenLastCalledWith(
      {},
      new Date('2026-12-19T10:00:00.000Z'),
      '1001',
      1000,
    );
    expect(next).toEqual({
      lines: [
        '5;2026-12-19 10:04:03;Nodira Karimova;7;user.block;User;15;"{""phone"":""****2233""}"',
      ],
      nextAfterId: null,
    });
  });
});
