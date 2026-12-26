import { Logger } from '@nestjs/common';
import type { Logger as TypeOrmLogger } from 'typeorm';
import { redactText } from '../logging/redact';

/**
 * BE-73: `logging: false` bo‘lsa ham TypeORM yiqilgan migratsiya xatosini to‘g‘ridan-to‘g‘ri `console.log` ga yozadi —
 * niqobsiz va JSON emas. Shu bitta xabar umumiy loggerga yo‘naltiriladi; qolganlari (so‘rovlar) avvalgidek yozilmaydi.
 */
export class RedactedTypeOrmLogger implements TypeOrmLogger {
  private readonly logger = new Logger('TypeORM');

  logMigration(message: string): void {
    // Migratsiya CLI da AppLogger o‘rnatilmagan — niqob shu yerda ham
    this.logger.error(redactText(message));
  }

  logQuery(): void {}
  logQueryError(): void {}
  logQuerySlow(): void {}
  logSchemaBuild(): void {}
  log(): void {}
}
