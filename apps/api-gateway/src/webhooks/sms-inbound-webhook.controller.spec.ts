import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { MARKETING_CONSENT_RPC, signHmacSha256 } from '@app/common';
import { SmsInboundWebhookController } from './sms-inbound-webhook.controller';

const SECRET = 'sms-inbound-secret-123';

/** BE-108 [taklif]: SMS provayderi mijoz javobi → lead-service (STOP — obunadan chiqish). */
describe('SmsInboundWebhookController', () => {
  const setup = (secret: string | undefined = SECRET) => {
    const send = jest.fn(() => of({ unsubscribed: true }));
    const controller = new SmsInboundWebhookController(
      { send } as never,
      new ConfigService({ SMS_INBOUND_WEBHOOK_SECRET: secret }),
    );
    const post = (body: unknown, signature?: string) => {
      const raw = JSON.stringify(body);
      return controller.receive(
        { rawBody: Buffer.from(raw), body } as never,
        signature ?? signHmacSha256(raw, SECRET),
      );
    };
    return { send, post };
  };

  it('imzoli javob — faqat raqam va matn lead-service ga', async () => {
    const { send, post } = setup();
    await expect(
      post({ from: '+998901234567', text: 'STOP', operator: 'x' }),
    ).resolves.toMatchObject({ unsubscribed: true });
    expect(send).toHaveBeenCalledWith(
      { cmd: MARKETING_CONSENT_RPC.SMS_INBOUND },
      { from: '+998901234567', text: 'STOP' },
    );
  });

  it('imzo yo‘q, noto‘g‘ri yoki kalit sozlanmagan — 401, lead-service ga bormaydi', async () => {
    const { send, post } = setup();
    await expect(
      post({ from: '+998901234567', text: 'STOP' }, 'deadbeef'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      setup('').post({ from: '+998901234567', text: 'STOP' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(send).not.toHaveBeenCalled();
  });

  it('tana noto‘g‘ri — 400', async () => {
    const { post } = setup();
    await expect(post({ text: 'STOP' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
