import { StreamService } from './stream.service';

/** BE-25 / FE-07 §2: «Balans harakatlari» sahifa filtri — kod → sahifa ID (faqat o‘z sahifasi). */
describe('StreamService.idByCode', () => {
  const make = (found: { id: string } | null) => {
    const findOne = jest.fn(async () => found);
    const service = new StreamService(
      { findOne } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, findOne };
  };

  it('o‘z sahifasi — ID; qidiruv kod va sotuvchi bo‘yicha', async () => {
    const { service, findOne } = make({ id: '32' });
    await expect(service.idByCode('42', 'k7m2qa')).resolves.toEqual({
      id: '32',
    });
    expect(findOne).toHaveBeenCalledWith({
      where: { code: 'k7m2qa', affiliateId: '42' },
      select: { id: true },
    });
  });

  it('boshqa sotuvchiniki yoki yo‘q kod — null', async () => {
    const { service } = make(null);
    await expect(service.idByCode('42', 'zzzzzz')).resolves.toEqual({
      id: null,
    });
  });

  it.each([
    [undefined, 'k7m2qa'],
    ['abc', 'k7m2qa'],
    ['0', 'k7m2qa'],
    ['42', undefined],
    ['42', ''],
    ['42', "k7'; --"],
    ['42', 12345],
  ])(
    'noto‘g‘ri kirish (%p, %p) — bazaga bormay null',
    async (affiliateId, code) => {
      const { service, findOne } = make({ id: '32' });
      await expect(service.idByCode(affiliateId, code)).resolves.toEqual({
        id: null,
      });
      expect(findOne).not.toHaveBeenCalled();
    },
  );
});
