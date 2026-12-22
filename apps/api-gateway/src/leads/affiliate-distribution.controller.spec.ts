import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { of } from 'rxjs';
import {
  LEAD_DISTRIBUTION_AUDIT,
  LEAD_DISTRIBUTION_RPC,
  Role,
  ROLES_KEY,
  StreamDistributionMode,
  UpdateLeadDistributionSettingsDto,
  UpdateStreamDistributionDto,
} from '@app/common';
import { AdminLeadDistributionController } from '../admin/admin-lead-distribution.controller';
import { AffiliateDistributionController } from './affiliate-distribution.controller';

const errorsOf = async <T extends object>(
  cls: new () => T,
  body: unknown,
): Promise<string[]> =>
  (await validate(plainToInstance(cls, body))).map((e) => e.property);

describe('BE-82 taqsimlash rejimlari — gateway', () => {
  describe('AffiliateDistributionController', () => {
    const lead = { send: jest.fn(() => of({})) };
    const controller = new AffiliateDistributionController(lead as never);
    beforeEach(() => lead.send.mockClear());

    it('faqat sotuvchi (AFFILIATE)', () => {
      expect(
        Reflect.getMetadata(ROLES_KEY, AffiliateDistributionController),
      ).toEqual([Role.AFFILIATE]);
    });

    it('sotuvchi ID si tokendan — sahifa va rejim bilan lead ga', async () => {
      await controller.get('42', '12');
      await controller.set('42', '12', {
        mode: StreamDistributionMode.SELECTED,
        operatorIds: ['41', '44'],
      });
      await controller.operators('42');
      expect(lead.send.mock.calls).toEqual([
        [
          { cmd: LEAD_DISTRIBUTION_RPC.STREAM_GET },
          { affiliateId: '42', streamId: '12' },
        ],
        [
          { cmd: LEAD_DISTRIBUTION_RPC.STREAM_SET },
          {
            affiliateId: '42',
            streamId: '12',
            mode: StreamDistributionMode.SELECTED,
            operatorIds: ['41', '44'],
          },
        ],
        [{ cmd: LEAD_DISTRIBUTION_RPC.OPERATORS }, { affiliateId: '42' }],
      ]);
    });

    it('DTO: rejim enum, operatorIds — musbat son ID lar, takrorsiz, ko‘pi bilan 20', async () => {
      expect(
        await errorsOf(UpdateStreamDistributionDto, { mode: 'ALL' }),
      ).toEqual([]);
      expect(
        await errorsOf(UpdateStreamDistributionDto, {
          mode: 'SELECTED',
          operatorIds: ['41', '44'],
        }),
      ).toEqual([]);
      for (const body of [
        { mode: 'NOBODY' },
        { mode: 'SELECTED', operatorIds: ['41', 'abc'] },
        { mode: 'SELECTED', operatorIds: ['41', '41'] },
        { mode: 'SELECTED', operatorIds: '41' },
        {
          mode: 'SELECTED',
          operatorIds: Array.from({ length: 21 }, (_, i) => String(i + 1)),
        },
      ])
        expect(
          (await errorsOf(UpdateStreamDistributionDto, body)).length,
        ).toBeGreaterThan(0);
    });
  });

  describe('AdminLeadDistributionController', () => {
    const lead = { send: jest.fn() };
    const identity = { send: jest.fn(() => of(true)) };
    const controller = new AdminLeadDistributionController(
      lead as never,
      identity as never,
    );
    const user = { sub: '1', role: Role.SUPERADMIN } as never;
    const roles = (method: keyof AdminLeadDistributionController) =>
      Reflect.getMetadata(
        ROLES_KEY,
        AdminLeadDistributionController.prototype[method],
      );
    beforeEach(() => {
      lead.send.mockReset();
      identity.send.mockClear();
    });

    it('o‘qish — admin va superadmin, o‘zgartirish — faqat superadmin', () => {
      expect(roles('getSettings')).toEqual([Role.ADMIN, Role.SUPERADMIN]);
      expect(roles('listOwn')).toEqual([Role.ADMIN, Role.SUPERADMIN]);
      expect(roles('setSettings')).toEqual([Role.SUPERADMIN]);
      expect(roles('setOwn')).toEqual([Role.SUPERADMIN]);
      expect(roles('removeOwn')).toEqual([Role.SUPERADMIN]);
    });

    it('sozlama o‘zgarishi auditga: eski va yangi qiymat', async () => {
      const before = { selectedFallbackMinutes: 10, ownModeEnabled: false };
      const after = { selectedFallbackMinutes: 15, ownModeEnabled: false };
      lead.send.mockReturnValue(of({ before, after }));
      expect(
        await controller.setSettings(
          user,
          { selectedFallbackMinutes: 15 },
          '10.0.0.1',
        ),
      ).toEqual(after);
      expect(lead.send).toHaveBeenCalledWith(
        { cmd: LEAD_DISTRIBUTION_RPC.SETTINGS_SET },
        {
          selectedFallbackMinutes: 15,
          ownModeEnabled: undefined,
          actorId: '1',
        },
      );
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          actorId: '1',
          action: LEAD_DISTRIBUTION_AUDIT.SETTINGS_UPDATE,
          entityType: LEAD_DISTRIBUTION_AUDIT.ENTITY,
          meta: { before, after, ip: '10.0.0.1' },
        }),
      );
    });

    it('operatorni biriktirish va olib tashlash — auditga', async () => {
      lead.send.mockReturnValueOnce(
        of({ operatorId: '46', affiliateId: '42' }),
      );
      await controller.setOwn(user, '46', { affiliateId: '42' }, '');
      lead.send.mockReturnValueOnce(of({ operatorId: '46' }));
      await controller.removeOwn(user, '46', '');
      expect(lead.send.mock.calls.map((c) => c[1])).toEqual([
        { operatorId: '46', affiliateId: '42', actorId: '1' },
        { operatorId: '46' },
      ]);
      expect(
        identity.send.mock.calls.map(
          (c) => (c as unknown[])[1] as { action: string; entityId: string },
        ),
      ).toEqual([
        expect.objectContaining({
          action: LEAD_DISTRIBUTION_AUDIT.OWN_SET,
          entityId: '46',
        }),
        expect.objectContaining({
          action: LEAD_DISTRIBUTION_AUDIT.OWN_REMOVE,
          entityId: '46',
        }),
      ]);
    });

    it('DTO: muddat 1–1440 butun son, OWN — boolean', async () => {
      expect(
        await errorsOf(UpdateLeadDistributionSettingsDto, {
          selectedFallbackMinutes: 30,
          ownModeEnabled: true,
        }),
      ).toEqual([]);
      for (const body of [
        { selectedFallbackMinutes: 0 },
        { selectedFallbackMinutes: 1441 },
        { selectedFallbackMinutes: 1.5 },
        { ownModeEnabled: 'yes' },
      ])
        expect(
          (await errorsOf(UpdateLeadDistributionSettingsDto, body)).length,
        ).toBeGreaterThan(0);
    });
  });
});
