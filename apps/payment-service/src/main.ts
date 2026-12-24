import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { appLogger, RmqQueue, rmqServer } from '@app/common';
import { PaymentModule } from './payment.module';

async function bootstrap() {
  const app = await NestFactory.create(PaymentModule, {
    logger: appLogger('payment-service'), // BE-73
  });
  const config = app.get(ConfigService);
  app.connectMicroservice(
    rmqServer([config.get<string>('RABBITMQ_URL')!], RmqQueue.PAYMENT),
  );
  await app.startAllMicroservices();
  // Hybrid app'da lifecycle hook'lar (@Cron, onModuleInit) faqat init'da
  // ishga tushadi — connectMicroservice ularni chaqirmaydi.
  await app.init();
  Logger.log(
    `💳 payment-service RMQ tinglayapti (${RmqQueue.PAYMENT})`,
    'Bootstrap',
  );
}

bootstrap();
