import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { appLogger, RmqQueue, rmqServer } from '@app/common';
import { CatalogModule } from './catalog.module';

async function bootstrap() {
  const app = await NestFactory.create(CatalogModule, {
    logger: appLogger('catalog-service'), // BE-73
  });
  const config = app.get(ConfigService);

  app.connectMicroservice(
    rmqServer([config.get<string>('RABBITMQ_URL')!], RmqQueue.CATALOG),
  );
  await app.startAllMicroservices();
  // CategorySeeder.onApplicationBootstrap() ishlashi uchun HTTP app contextini
  // ham init qilish kerak. Aks holda RMQ ko‘tariladi, lekin seed hook chaqirilmaydi.
  await app.init();

  Logger.log(
    `📦 catalog-service RMQ tinglayapti (${RmqQueue.CATALOG})`,
    'Bootstrap',
  );
}

bootstrap();
