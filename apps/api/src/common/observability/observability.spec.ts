import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { JsonLogger } from './json.logger';
import {
  REQUEST_ID_HEADER,
  RequestIdMiddleware,
} from './request-id.middleware';
import { getRequestId } from './trace-context';

/**
 * Observability unit + smoke tests (task 30.5):
 *  - request/trace-id middleware: mint vs propagate, response header, async ctx
 *  - structured JSON logger: emits valid JSON with level/message/requestId
 *  - security-headers smoke: helmet wired in main.ts; nginx declares HSTS/CSP
 */

function fakeRes(): Response & { headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader: (k: string, v: string) => {
      headers[k.toLowerCase()] = v;
    },
  } as unknown as Response & { headers: Record<string, string> };
}

describe('RequestIdMiddleware (task 30.5)', () => {
  const mw = new RequestIdMiddleware();

  it('mints a fresh request id when none is provided and echoes it back', () => {
    const req = { headers: {} } as unknown as Request;
    const res = fakeRes();
    let seen: string | undefined;
    const next: NextFunction = () => {
      seen = getRequestId();
    };

    mw.use(req, res, next);

    expect(seen).toBeDefined();
    expect(res.headers[REQUEST_ID_HEADER]).toBe(seen);
    expect((req as Request & { requestId?: string }).requestId).toBe(seen);
  });

  it('propagates a well-formed inbound request id', () => {
    const inbound = 'edge-trace-1234';
    const req = { headers: { [REQUEST_ID_HEADER]: inbound } } as unknown as Request;
    const res = fakeRes();
    let seen: string | undefined;
    mw.use(req, res, () => (seen = getRequestId()));

    expect(seen).toBe(inbound);
    expect(res.headers[REQUEST_ID_HEADER]).toBe(inbound);
  });

  it('isolates the request id to its async context (undefined outside)', () => {
    expect(getRequestId()).toBeUndefined();
  });
});

describe('JsonLogger (task 30.5)', () => {
  it('emits one JSON line per record with level, message, and timestamp', () => {
    const lines: string[] = [];
    const logger = new JsonLogger((l) => lines.push(l));

    logger.log('hello', 'TestCtx');
    expect(lines).toHaveLength(1);
    const rec = JSON.parse(lines[0]);
    expect(rec.level).toBe('log');
    expect(rec.message).toBe('hello');
    expect(rec.context).toBe('TestCtx');
    expect(typeof rec.time).toBe('string');
    expect(() => new Date(rec.time).toISOString()).not.toThrow();
  });

  it('includes the request id when emitted within a trace context', () => {
    const lines: string[] = [];
    const logger = new JsonLogger((l) => lines.push(l));
    const mw = new RequestIdMiddleware();

    mw.use(
      { headers: { [REQUEST_ID_HEADER]: 'req-abc' } } as unknown as Request,
      fakeRes(),
      () => logger.error('boom', 'stack-trace', 'Ctx'),
    );

    const rec = JSON.parse(lines[0]);
    expect(rec.level).toBe('error');
    expect(rec.requestId).toBe('req-abc');
    expect(rec.trace).toBe('stack-trace');
  });
});

describe('Security headers smoke (task 30.5)', () => {
  const apiRoot = join(__dirname, '..', '..', '..');
  const repoRoot = join(apiRoot, '..', '..');

  it('helmet is wired in the API bootstrap (main.ts)', () => {
    const main = readFileSync(join(apiRoot, 'src', 'main.ts'), 'utf8');
    expect(main).toMatch(/import helmet from 'helmet'/);
    expect(main).toMatch(/app\.use\(helmet\(\)\)/);
  });

  it('nginx declares HSTS, CSP, and content-type/frame protections', () => {
    const conf = readFileSync(
      join(repoRoot, 'infra', 'nginx', 'conf.d', 'bls.conf'),
      'utf8',
    );
    expect(conf).toMatch(/add_header\s+Strict-Transport-Security/);
    expect(conf).toMatch(/add_header\s+Content-Security-Policy/);
    expect(conf).toMatch(/add_header\s+X-Content-Type-Options\s+"nosniff"/);
    expect(conf).toMatch(/add_header\s+X-Frame-Options\s+"DENY"/);
  });
});
