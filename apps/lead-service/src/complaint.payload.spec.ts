import { BadRequestException } from '@nestjs/common';
import { ComplaintMeasure, ComplaintSource } from '@app/common';
import { closePayload, createPayload, listPayload } from './complaint.payload';

/** BE-67: RPC yuklamalari — mikroservisda ValidationPipe yo‘q, xato SQL gacha 400 bo‘ladi (Postgres siz). */
describe('BE-67 shikoyat yuklamalari', () => {
  const bad = (fn: () => unknown) => expect(fn).toThrow(BadRequestException);

  it('CREATE: lid yoki buyurtma — bittasi, matn qirqiladi, manba ro‘yxatdan', () => {
    expect(
      createPayload({
        actorId: '41',
        source: ComplaintSource.OPERATOR_CALL,
        leadId: '1242',
        text: '  Aldovli reklama  ',
      }),
    ).toEqual({
      actorId: '41',
      source: ComplaintSource.OPERATOR_CALL,
      leadId: '1242',
      orderId: undefined,
      creativeId: undefined,
      text: 'Aldovli reklama',
    });
    const ok = { actorId: '41', source: 'SUPERVISOR', text: 'x' };
    bad(() => createPayload(ok)); // lid ham, buyurtma ham yo‘q
    bad(() => createPayload({ ...ok, leadId: '1', orderId: '2' }));
    bad(() => createPayload({ ...ok, leadId: '1', text: '   ' }));
    bad(() => createPayload({ ...ok, leadId: '1', text: 'a'.repeat(2001) }));
    bad(() => createPayload({ ...ok, leadId: '1', text: 'a\u0000b' }));
    bad(() => createPayload({ ...ok, leadId: '1', source: 'EMAIL' }));
    bad(() => createPayload({ ...ok, leadId: '1', creativeId: '-1' }));
    bad(() => createPayload({ ...ok, leadId: 'abc' }));
    bad(() => createPayload({ ...ok, actorId: undefined, leadId: '1' }));
    bad(() => createPayload('payload'));
  });

  it('CLOSE (TC4): izohsiz — 400; choralar takrorsiz, faqat ro‘yxatdagilar', () => {
    expect(
      closePayload({ id: '15', actorId: '7', comment: ' Asossiz ' }),
    ).toEqual({ id: '15', actorId: '7', comment: 'Asossiz', measures: [] });
    expect(
      closePayload({
        id: '15',
        actorId: '7',
        comment: 'x',
        measures: [
          ComplaintMeasure.REMOVE_CREATIVE,
          ComplaintMeasure.BLOCK_AFFILIATE,
        ],
      }).measures,
    ).toEqual([
      ComplaintMeasure.REMOVE_CREATIVE,
      ComplaintMeasure.BLOCK_AFFILIATE,
    ]);
    for (const comment of [undefined, null, '', '   ', 5, 'a'.repeat(1001)])
      bad(() => closePayload({ id: '15', actorId: '7', comment }));
    for (const measures of [
      'MISLEADING_AD',
      ['WARN'],
      [ComplaintMeasure.MISLEADING_AD, ComplaintMeasure.MISLEADING_AD],
    ])
      bad(() =>
        closePayload({ id: '15', actorId: '7', comment: 'x', measures }),
      );
  });

  it('LIST: holat, sotuvchi, kunlar (YYYY-MM-DD, from ≤ to), sahifa', () => {
    expect(
      listPayload({
        status: 'IN_REVIEW',
        affiliateId: '42',
        from: '2026-12-01',
        to: '2026-12-19',
        page: '2',
        limit: 50,
      }),
    ).toEqual({
      status: 'IN_REVIEW',
      affiliateId: '42',
      from: '2026-12-01',
      to: '2026-12-19',
      page: 2,
      limit: 50,
    });
    expect(listPayload(undefined)).toEqual({
      status: undefined,
      affiliateId: undefined,
      from: undefined,
      to: undefined,
      page: 1,
      limit: 20,
    });
    for (const q of [
      { status: 'OPEN' },
      { affiliateId: '0' },
      { from: '2026-12-01T00:00:00Z' },
      { from: '2026-12-19', to: '2026-12-01' },
      { limit: 0 },
      { page: -1 },
    ])
      bad(() => listPayload(q));
  });
});
