import { Global, Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { configuration } from './configuration';
import { validateEnv } from './env.validation';

/**
 * Global configuration module.
 *
 * - `validate: validateEnv` runs the Zod schema against process.env at boot;
 *   invalid/missing env causes the application to fail fast (Req 1.1, 1.7, 21.1, 22.1).
 * - `load: [configuration]` exposes a strongly-typed `AppConfig` tree.
 * - Marked `@Global` so `ConfigService` is injectable everywhere without re-import.
 */
@Global()
@Module({
  imports: [
    NestConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      load: [configuration],
    }),
  ],
})
export class ConfigModule {}
