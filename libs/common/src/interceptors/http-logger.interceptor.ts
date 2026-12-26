import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { RequestContext } from '../context/request-context';
import { redactUrl } from '../security/redact-url';

/**
 * Har HTTP so'rov uchun bitta kirish log satri: metod, yo'l, status va
 * davomiylik. So'rov ID'sini `AppLogger` qo'shadi (BE-73). Xatolar
 * `AllExceptionsFilter`da alohida loglanadi.
 */
@Injectable()
export class HttpLoggerInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<{ method?: string; url?: string }>();
    const response = http.getResponse<{ statusCode?: number }>();
    const startedAt = Date.now();

    // Controller RMQ Observable'ini qaytarsa `tap` soket kontekstida ishlaydi — so'rovnikiga bog'lanadi
    const write = RequestContext.bind((status: number | string) => {
      const ms = Date.now() - startedAt;
      this.logger.log(
        `${request?.method} ${redactUrl(request?.url)} → ${status} (${ms}ms)`,
      );
    });

    return next.handle().pipe(
      tap({
        next: () => write(response?.statusCode ?? 200),
        error: (error: { status?: number; statusCode?: number }) =>
          write(error?.status ?? error?.statusCode ?? 500),
      }),
    );
  }
}
