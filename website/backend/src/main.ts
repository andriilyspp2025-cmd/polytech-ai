import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { config } from './config';
import { SecurityHeadersMiddleware } from './common/security-headers.middleware';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.use(cookieParser());
  app.use(new SecurityHeadersMiddleware().use.bind(new SecurityHeadersMiddleware()));
  app.enableCors({ origin: config.frontendOrigin, credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  await app.listen(config.port);
  console.log(`[polytech-ai-backend] listening on :${config.port} (access: @${config.auth.allowedDomains.join(', @')} only)`);
  console.log(`[privacy] retention_days=${config.privacy.retentionDays} logBodies=${config.privacy.logBodies} logQueries=${config.privacy.logQueries}`);
}

bootstrap();
