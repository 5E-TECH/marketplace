import { BadRequestException } from '@nestjs/common';
import { AffiliateStreamStatus } from '@app/common';
import { AdminStreamListService } from './admin-stream-list.service';
import { AdminStreamService } from './admin-stream.service';
import {
  changePayload,
  limitOf,
  listQuery,
  pageOf,
  reasonOf,
} from './admin-stream.payload';

/** Bazaga tegsa — test yiqiladi: yuklama SQL dan oldin tekshirilishi kerak. */
const untouchable = () => {
  const fail = jest.fn(() => {
    throw new Error('bazaga so‘rov ketmasligi kerak');
  });
  return { transaction: fail, query: fail, getRepository: fail };
};
const messages = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(BadRequestException);
    return ((err as BadRequestException).getResponse() as { message: string[] })
      .message;
  }
  throw new Error('400 kutilgan edi');
};

describe('BE-55 admin sahifa RPC yuklamalari', () => {
  it('sabab: qirqiladi, 1..500 belgi (TC2)', () => {
    expect(reasonOf('  Aldovli reklama ')).toBe('Aldovli reklama');
    expect(reasonOf('x'.repeat(500))).toHaveLength(500);
    for (const bad of [undefined, null, '', '   ', 42, {}])
      expect(messages(() => reasonOf(bad))).toEqual(['reason sabab majburiy']);
    expect(messages(() => reasonOf('x'.repeat(501)))).toEqual([
      'reason 500 belgidan oshmasin',
    ]);
    expect(messages(() => reasonOf('a\u0000b'))).toEqual([
      'reason da NUL belgisi bo‘lmasin',
    ]);
  });

  it('STOP/RESUME: actorId, streamId — bigint ID; overrideFraud — faqat mantiqiy', () => {
    expect(
      changePayload({ actorId: '7', streamId: '3301', reason: ' Sabab ' }),
    ).toEqual({
      actorId: '7',
      streamId: '3301',
      reason: 'Sabab',
      overrideFraud: false,
    });
    expect(
      changePayload({
        actorId: '7',
        streamId: '1',
        reason: 'r',
        overrideFraud: true,
      }).overrideFraud,
    ).toBe(true);
    for (const bad of [
      undefined,
      'x',
      { streamId: '1', reason: 'r' },
      { actorId: '7', streamId: '0', reason: 'r' },
      { actorId: '7', streamId: 'abc', reason: 'r' },
      { actorId: 7, streamId: '1', reason: 'r' },
      { actorId: '7', streamId: '99999999999999999999', reason: 'r' },
      { actorId: '7', streamId: '1', reason: 'r', overrideFraud: 'true' },
    ])
      expect(() => changePayload(bad)).toThrow(BadRequestException);
  });

  it('LIST: filtrlar, sahifa ≥ 1, hajm 1..100 (sukut 1 va 20)', () => {
    expect(listQuery(undefined)).toEqual({
      affiliateId: undefined,
      productId: undefined,
      status: undefined,
      code: undefined,
      page: 1,
      limit: 20,
    });
    expect(
      listQuery({
        affiliateId: '42',
        productId: '501',
        status: 'STOPPED',
        code: 'k7Qm2x',
        page: 2,
        limit: 100,
      }),
    ).toEqual({
      affiliateId: '42',
      productId: '501',
      status: AffiliateStreamStatus.STOPPED,
      code: 'k7Qm2x',
      page: 2,
      limit: 100,
    });
    expect(pageOf('3')).toBe(3);
    expect(limitOf(1)).toBe(1);
    for (const bad of [
      [],
      { affiliateId: 'x' },
      { productId: '-1' },
      { status: 'DELETED' },
      { code: 'k7Qm2' },
      { code: 'k7Qm2x!' },
      { page: 0 },
      { page: 1.5 },
      { page: true },
      { limit: 0 },
      { limit: 101 },
      { limit: 'abc' },
    ])
      expect(() => listQuery(bad)).toThrow(BadRequestException);
  });

  it('noto‘g‘ri yuklama bazaga yetmaydi (stop, resume, list, get)', async () => {
    const db = untouchable();
    const view = new AdminStreamListService(
      db as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const admin = new AdminStreamService(
      db as never,
      { isBlocked: jest.fn() } as never,
      view,
    );
    await expect(
      admin.stop({ actorId: '7', streamId: '1', reason: ' ' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      admin.resume({ actorId: '7', streamId: 'x', reason: 'r' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(view.list({ limit: 500 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(view.get('1; DROP')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(db.transaction).not.toHaveBeenCalled();
  });
});
