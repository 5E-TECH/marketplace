import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { catchError, Observable, throwError } from 'rxjs';
import {
  ErrorCode,
  RETURN_DEFECT_PHOTO_MAX,
  RETURN_PHOTO_MAX,
} from '@app/common';

/** Multer xatolari (inglizcha, kodsiz) frontend kutadigan kod va matn bilan. */
@Injectable()
export class PhotoTooLargeInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next
      .handle()
      .pipe(
        catchError((error: unknown) =>
          throwError(() => translate(error, RETURN_PHOTO_MAX)),
        ),
      );
  }
}

/** BE-25 (FE-18 §3.3): brak aktiga rasmlar — xuddi shunday, chegarasi `RETURN_DEFECT_PHOTO_MAX`. */
@Injectable()
export class DefectPhotoTooLargeInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next
      .handle()
      .pipe(
        catchError((error: unknown) =>
          throwError(() => translate(error, RETURN_DEFECT_PHOTO_MAX)),
        ),
      );
  }
}

function translate(error: unknown, max: number): unknown {
  if (error instanceof PayloadTooLargeException)
    return new PayloadTooLargeException({
      message: 'Rasm 5 MB dan katta',
      errorCode: ErrorCode.FILE_TOO_LARGE,
    });
  if (
    error instanceof BadRequestException &&
    /^(Too many files|Unexpected field)/.test(error.message)
  )
    return new BadRequestException({
      message: `\`files\` maydonida ${max} tagacha rasm yuboriladi`,
      errorCode: ErrorCode.FILE_REQUIRED,
    });
  return error;
}
