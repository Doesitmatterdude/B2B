import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import type { AppConfig } from './config/configuration';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ZodValidationPipe } from './common/pipes/zod-validation.pipe';
import { JsonLogger } from './common/observability/json.logger';
import { PrismaService } from './prisma/prisma.service';

/**
 * API bootstrap (design "Project Structure" — `main.ts`). Configures:
 *  - `helmet` security headers (HSTS/CSP defaults) and `cookie-parser` so the
 *    httpOnly refresh cookie + CSRF double-submit cookie are readable (Req 1.13)
 *  - the global {@link ZodValidationPipe} (shared `@bls/shared` schemas) and the
 *    global {@link AllExceptionsFilter} (RFC 7807 problem+json, design Error
 *    Handling)
 *  - CORS from validated config and the `/api/v1` global prefix (design API)
 *  - graceful shutdown hooks so Prisma/queues close cleanly on SIGTERM
 */
async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule, { bufferLogs: false });

  // Structured JSON logging with request/trace-id correlation (task 30.5).
  app.useLogger(new JsonLogger());

  const config = app.get(ConfigService) as ConfigService<AppConfig, true>;

  // Security middleware.
  app.use(helmet());
  app.use(cookieParser());

  // Global validation + error rendering.
  app.useGlobalPipes(new ZodValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter());

  // CORS (credentials enabled so the refresh cookie is accepted cross-origin).
  app.enableCors({
    origin: config.get('corsOrigins', { infer: true }),
    credentials: true,
  });

  // Versioned API prefix.
  app.setGlobalPrefix('api/v1');

  // Graceful shutdown: close Nest (and Prisma) on process termination signals.
  app.enableShutdownHooks();
  const prisma = app.get(PrismaService);
  await prisma.enableShutdownHooks(app);

  const port = config.get('port', { infer: true });
  await app.listen(port);
  logger.log(`BLS API listening on port ${port} (prefix /api/v1)`);
}

void bootstrap();
