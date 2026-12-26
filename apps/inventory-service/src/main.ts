import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { appLogger, RmqQueue, rmqServer } from '@app/common';
import { InventoryModule } from './inventory.module';

async function bootstrap() {
  const app = await NestFactory.create(InventoryModule, {
    logger: appLogger('inventory-service'), // BE-73
  });
  const config = app.get(ConfigService);

  app.connectMicroservice(
    rmqServer([config.get<string>('RABBITMQ_URL')!], RmqQueue.INVENTORY),
  );
  await app.startAllMicroservices();
  // Hybrid app'da lifecycle hook'lar (@Cron, onModuleInit) faqat init'da
  // ishga tushadi — connectMicroservice ularni chaqirmaydi.
  await app.init();

  Logger.log(
    `📦 inventory-service RMQ tinglayapti (${RmqQueue.INVENTORY})`,
    'Bootstrap',
  );
}

bootstrap();
