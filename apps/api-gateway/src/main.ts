import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { swaggerEnabled } from './swagger-enabled';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import {
  AllExceptionsFilter,
  appLogger,
  HttpLoggerInterceptor,
  TransformInterceptor,
} from '@app/common';
import { AppModule } from './app.module';
import { configureTrustProxy } from './trust-proxy';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger: appLogger('api-gateway'), // BE-73
  });
  const config = app.get(ConfigService);
  const port = config.get<number>('API_GATEWAY_PORT', 3000);
  const isProduction = config.get<string>('NODE_ENV') === 'production';

  // Caddy va storefront proksisi orqasida turamiz — haqiqiy mijoz IP'sini
  // `X-Forwarded-For`dan olamiz. Rate limiting va audit jurnali shu IP bo'yicha
  // ishlaydi. Nega bosqichlar soni emas — trust-proxy.ts da.
  configureTrustProxy(app);

  // Xavfsizlik sarlavhalari. Swagger UI o'z skript/uslublarini inline yuklaydi,
  // shuning uchun CSP'da 'unsafe-inline' ochiq — bu faqat API hostiga tegishli,
  // frontend uchun qat'iyroq CSP Caddy'da beriladi.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          ...(isProduction ? {} : { upgradeInsecureRequests: null }),
        },
      },
      crossOriginEmbedderPolicy: false,
      hsts: isProduction
        ? { maxAge: 31_536_000, includeSubDomains: true, preload: true }
        : false,
    }),
  );

  // Lokal developmentda bir xil Wi‑Fi'dagi frontend API'ga ulana oladi.
  // Productionda CORS_ORIGINS vergul bilan ajratilgan aniq domenlar bo'lishi kerak.
  const configuredOrigins = config
    .get<string>('CORS_ORIGINS', '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (isProduction && configuredOrigins.length === 0) {
    Logger.warn(
      'CORS_ORIGINS bo‘sh — productionda hech qaysi brauzer origin’i API’ga ulana olmaydi',
      'Bootstrap',
    );
  }
  app.enableCors({
    origin: configuredOrigins.length > 0 ? configuredOrigins : !isProduction,
    credentials: true,
    // Frontend xatoni log bilan solishtira olishi uchun ID'ni ochamiz.
    // `X-Labels-Skipped` — partiyada chiqmay qolgan yorliqlar (C1.45).
    // `Content-Disposition` — panel boshqa domenda, yuklanadigan fayl nomini o‘qisin (BE-25).
    exposedHeaders: ['X-Request-Id', 'X-Labels-Skipped', 'Content-Disposition'],
  });

  // API_CONTRACT.md §1.1 — barcha route /api/v1 prefiksi bilan
  app.setGlobalPrefix('api/v1');

  // Global: validatsiya, javob qobig'i, xato filtri
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalInterceptors(
    new HttpLoggerInterceptor(),
    new TransformInterceptor(),
  );
  app.useGlobalFilters(new AllExceptionsFilter());

  // Swagger — /api/docs. BE-26 (T8: «prod’da Swagger yopiq»): prod’da sukut bo‘yicha o‘chiq — `/api/docs` 404.
  // Ichki tarmoqda kerak bo‘lsa `SWAGGER_ENABLED=on` va Caddy’da tashqaridan yopiladi. Shartnoma fayli
  // (`docs/openapi.json`) bunga bog‘liq emas — `npm run contract:export` alohida yaratadi.
  if (swaggerEnabled(config)) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Elchi Marketplace API')
      .setDescription('Marketplace API — MVP (batafsil: docs/API_CONTRACT.md)')
      .setVersion('0.1')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  await app.listen(port, '0.0.0.0');
  Logger.log(
    `🚀 API Gateway: http://localhost:${port}/api/v1  (Swagger: /api/docs)`,
    'Bootstrap',
  );
}

bootstrap();
