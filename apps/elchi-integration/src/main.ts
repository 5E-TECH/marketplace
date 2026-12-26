import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { appLogger, RmqQueue, rmqServer } from '@app/common';
import { ElchiIntegrationModule } from './elchi-integration.module';

async function bootstrap() {
  const app = await NestFactory.create(ElchiIntegrationModule, {
    logger: appLogger('elchi-integration'), // BE-73
  });
  const config = app.get(ConfigService);

  app.connectMicroservice(
    rmqServer(
      [config.getOrThrow<string>('RABBITMQ_URL')],
      RmqQueue.INTEGRATION,
    ),
  );
  await app.startAllMicroservices();
  // Hybrid app'da lifecycle hook'lar (@Cron, onModuleInit) faqat init'da
  // ishga tushadi — connectMicroservice ularni chaqirmaydi.
  await app.init();

  Logger.log(
    `🔗 elchi-integration RMQ tinglayapti (${RmqQueue.INTEGRATION})`,
    'Bootstrap',
  );
}

void bootstrap();
