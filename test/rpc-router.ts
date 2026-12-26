import { HttpException } from '@nestjs/common';
import { RmqRecord } from '@nestjs/microservices';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { defer, from, lastValueFrom, Observable } from 'rxjs';
import { RpcHttpExceptionFilter } from '@app/common';

/**
 * Servislararo integratsiya testlari uchun RMQ o‘rniga: so‘rov haqiqiy `@MessagePattern` handleriga to‘g‘ridan-to‘g‘ri
 * boradi, yuklama, javob va xato RMQ dagidek JSON orqali o‘tadi. Controllerlar keyin ham qo‘shiladi (`add`) — bir-birini
 * chaqiradigan servislar uchun.
 */
export class RpcRouter {
  private readonly filter = new RpcHttpExceptionFilter();
  private readonly handlers = new Map<string, (data: unknown) => unknown>();

  add(...controllers: object[]): this {
    for (const controller of controllers) {
      const proto = Object.getPrototypeOf(controller) as Record<
        string,
        (data: unknown) => unknown
      >;
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const patterns = Reflect.getMetadata(PATTERN_METADATA, proto[name]) as
          Array<{ cmd?: string }> | undefined;
        for (const { cmd } of patterns ?? [])
          if (cmd)
            this.handlers.set(cmd, (data) =>
              proto[name].call(controller, data),
            );
      }
    }
    return this;
  }

  on(cmd: string, handler: (data: never) => unknown): this {
    this.handlers.set(cmd, handler as (data: unknown) => unknown);
    return this;
  }

  send(pattern: { cmd: string }, payload: unknown): Observable<unknown> {
    // RMQ klienti yozuvdan (`RmqRecordBuilder`) faqat `data` ni yuboradi
    const data = payload instanceof RmqRecord ? payload.data : payload;
    return defer(() =>
      from(
        (async () => {
          const handler = this.handlers.get(pattern.cmd);
          if (!handler) throw new Error(`kutilmagan so‘rov: ${pattern.cmd}`);
          try {
            return json(await handler(json(data)));
          } catch (error) {
            if (!(error instanceof HttpException)) throw error;
            return lastValueFrom(this.filter.catch(error, {} as never));
          }
        })(),
      ),
    );
  }
}

const json = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));
