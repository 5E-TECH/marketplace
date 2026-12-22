import { MoreThanOrEqual, Repository } from 'typeorm';
import { Lead } from './entities';
import { FraudRules } from './fraud-settings';
import { deviceWindowStart, ipWindowStart, rateReview } from './lead-rules';

/**
 * Bir IP (BE-12) va bir qurilmadan (BE-53) oraliq ichidagi oldingi arizalar soni va qoida natijasi. Lid qabuli
 * tranzaksiyasi (qulf ostida) va captcha so‘rash qarori (BE-86) bitta hisobdan foydalanadi. `ip` yoki `deviceId`
 * yo‘q — o‘sha qoida qo‘llanmaydi.
 */
export async function countRecentLeads(
  leads: Repository<Lead>,
  input: {
    ip: string | null;
    deviceId: string | null;
    now: Date;
    rules: FraudRules;
  },
): Promise<{
  ipLeads: number;
  deviceLeads: number | null;
  review: ReturnType<typeof rateReview>;
}> {
  const { ip, deviceId, now, rules } = input;
  const ipLeads = ip
    ? await leads.count({
        where: {
          ip,
          createdAt: MoreThanOrEqual(
            ipWindowStart(now, rules.spamIpWindowMinutes),
          ),
        },
      })
    : 0;
  const deviceLeads = deviceId
    ? await leads.count({
        where: {
          deviceId,
          createdAt: MoreThanOrEqual(
            deviceWindowStart(now, rules.spamDeviceWindowMinutes),
          ),
        },
      })
    : null;
  return {
    ipLeads,
    deviceLeads,
    review: rateReview({
      ipLeads,
      ipMaxLeads: rules.spamIpMaxLeads,
      deviceLeads,
      deviceMaxLeads: rules.spamDeviceMaxLeads,
    }),
  };
}
