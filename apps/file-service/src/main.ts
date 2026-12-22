import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { appLogger, RmqQueue, rmqServer } from '@app/common';
import { FileServiceModule } from './file-service.module';

async function bootstrap() {
  const app = await NestFactory.create(FileServiceModule, {
    logger: appLogger('file-service'), // BE-73
  });
  const config = app.get(ConfigService);

  app.connectMicroservice(
    rmqServer([config.getOrThrow<string>('RABBITMQ_URL')], RmqQueue.FILE),
  );
  await app.startAllMicroservices();
  // Hybrid app'da lifecycle hook'lar (@Cron, onModuleInit) faqat init'da
  // ishga tushadi — connectMicroservice ularni chaqirmaydi.
  await app.init();

  Logger.log(`🗂️ file-service RMQ tinglayapti (${RmqQueue.FILE})`, 'Bootstrap');
}

bootstrap();
