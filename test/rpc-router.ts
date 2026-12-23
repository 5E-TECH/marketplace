import { HttpException } from '@nestjs/common';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { defer, from, lastValueFrom, Observable } from 'rxjs';
import { RpcHttpExceptionFilter } from '@app/common';

export type RpcRouter = {
  send: (pattern: { cmd: string }, data: unknown) => Observable<unknown>;
};

/** RMQ o‘rniga: haqiqiy `@MessagePattern` handlerlariga yo‘naltirish; xato va javob RMQ dagidek JSON orqali o‘tadi. */
export function rpcRouter(...controllers: object[]): RpcRouter {
  const filter = new RpcHttpExceptionFilter();
  const handlers = new Map<string, (data: unknown) => unknown>();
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
          handlers.set(cmd, (data) => proto[name].call(controller, data));
    }
  }
  const json = (value: unknown) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  return {
    send: (pattern, data) =>
      defer(() =>
        from(
          (async () => {
            const handler = handlers.get(pattern.cmd);
            if (!handler) throw new Error(`kutilmagan so‘rov: ${pattern.cmd}`);
            try {
              return json(await handler(json(data)));
            } catch (error) {
              if (!(error instanceof HttpException)) throw error;
              return lastValueFrom(filter.catch(error, {} as never));
            }
          })(),
        ),
      ),
  };
}
