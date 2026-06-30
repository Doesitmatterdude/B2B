import { type LoggerService, type LogLevel } from '@nestjs/common';
import { getRequestId } from './trace-context';

/** A single structured log record emitted as one JSON line. */
interface LogRecord {
  level: LogLevel;
  time: string;
  message: unknown;
  context?: string;
  requestId?: string;
  trace?: string;
}

/**
 * Structured JSON logger (task 30.5, observability).
 *
 * Emits one JSON object per line to stdout/stderr — the format expected by
 * Cloud Run / Cloud Logging and log shippers — instead of Nest's default
 * pretty-printed text. Each record carries the level, an ISO-8601 UTC
 * timestamp, the Nest context (module/provider name), the message, and the
 * current request/trace id (from {@link getRequestId}) so logs for a single
 * request can be correlated.
 *
 * Wired in `main.ts` via `app.useLogger(new JsonLogger())`.
 */
export class JsonLogger implements LoggerService {
  /** Test/override seam for the sink (defaults to process stdout/stderr). */
  constructor(
    private readonly write: (line: string) => void = (line) =>
      process.stdout.write(`${line}\n`),
  ) {}

  private emit(level: LogLevel, message: unknown, context?: string, trace?: string): void {
    const record: LogRecord = {
      level,
      time: new Date().toISOString(),
      message,
      ...(context ? { context } : {}),
      ...(getRequestId() ? { requestId: getRequestId() } : {}),
      ...(trace ? { trace } : {}),
    };
    this.write(JSON.stringify(record));
  }

  log(message: unknown, context?: string): void {
    this.emit('log', message, context);
  }
  error(message: unknown, trace?: string, context?: string): void {
    this.emit('error', message, context, trace);
  }
  warn(message: unknown, context?: string): void {
    this.emit('warn', message, context);
  }
  debug(message: unknown, context?: string): void {
    this.emit('debug', message, context);
  }
  verbose(message: unknown, context?: string): void {
    this.emit('verbose', message, context);
  }
}
