import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  appLogger,
  RmqQueue,
  rmqServer,
  RpcHttpExceptionFilter,
} from '@app/common';
import { IdentityModule } from './identity.module';

async function bootstrap() {
  const app = await NestFactory.create(IdentityModule, {
    logger: appLogger('identity-service'), // BE-73
  });
  const config = app.get(ConfigService);

  const microservice = app.connectMicroservice(
    rmqServer([config.get<string>('RABBITMQ_URL')!], RmqQueue.IDENTITY),
  );
  microservice.useGlobalFilters(new RpcHttpExceptionFilter());
  await app.startAllMicroservices();
  // Seeder OnApplicationBootstrap uchun init ham kerak
  await app.init();

  Logger.log(
    `🔐 identity-service RMQ tinglayapti (${RmqQueue.IDENTITY})`,
    'Bootstrap',
  );
}

bootstrap();
