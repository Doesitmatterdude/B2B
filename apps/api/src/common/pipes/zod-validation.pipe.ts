import {
  ArgumentMetadata,
  Injectable,
  PipeTransform,
} from '@nestjs/common';
import { ZodError, ZodSchema } from 'zod';
import { AppException } from '../errors/error-codes';

/**
 * Marker property: a DTO class may attach the Zod schema that validates it via a
 * static `zodSchema` field. The global {@link ZodValidationPipe} reads this so a
 * single global pipe can validate any annotated DTO without per-handler wiring.
 */
export interface ZodDtoStatic {
  zodSchema: ZodSchema;
}

function hasZodSchema(metatype: unknown): metatype is ZodDtoStatic {
  return (
    typeof metatype === 'function' &&
    'zodSchema' in (metatype as object) &&
    Boolean((metatype as unknown as ZodDtoStatic).zodSchema)
  );
}

/** Convert a ZodError into the `{ field: messages[] }` shape carried by problem+json. */
function fieldErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length ? issue.path.join('.') : '(root)';
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/**
 * Validation pipe backed by the shared `@bls/shared` Zod schemas (design
 * "Frontend Architecture" — same schemas validate API and forms, eliminating
 * drift).
 *
 * Two usages:
 *  - **Global** (registered in `main.ts`): for any handler argument whose DTO
 *    class exposes a static `zodSchema`, the value is parsed against it; all
 *    other arguments pass through untouched. This lets controllers that still
 *    parse inline (e.g. the auth controller) keep working.
 *  - **Per-parameter**: `@Body(new ZodValidationPipe(someSchema))` validates a
 *    single argument against an explicit schema.
 *
 * On failure it throws an {@link AppException} with code `VALIDATION_FAILED`
 * (HTTP 422) carrying per-field errors so the client can re-render the form
 * without discarding entered values (Req 8.8, 9.3, 11.3).
 */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema?: ZodSchema) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    const schema = this.schema ?? this.schemaFromMetadata(metadata);
    if (!schema) return value;

    try {
      return schema.parse(value);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new AppException('VALIDATION_FAILED', {
          detail: 'One or more fields are invalid.',
          errors: fieldErrors(err),
        });
      }
      throw err;
    }
  }

  /** Resolve a schema from a DTO class exposing a static `zodSchema`. */
  private schemaFromMetadata(metadata: ArgumentMetadata): ZodSchema | undefined {
    return hasZodSchema(metadata.metatype)
      ? metadata.metatype.zodSchema
      : undefined;
  }
}
