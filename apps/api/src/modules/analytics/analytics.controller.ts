import {
  Controller,
  Get,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  exportFormat,
  reportType,
  type Report,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { AppException } from '../../common/errors/error-codes';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { AnalyticsService } from './analytics.service';
import { ExportService } from './export.service';

/**
 * Analytics & reporting controller (design API row `analytics`; Req 18). Thin by
 * design — it parses the `:type`/`fmt` params with the shared `@bls/shared`
 * enums and delegates report assembly to {@link AnalyticsService} and rendering
 * to {@link ExportService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 2.6); the
 * service re-checks the `REPORT_VIEW` capability and Postgres RLS scopes reads to
 * the Operator Tenant (tenant-only Admin policy → aggregates across all clients).
 */
@Controller('reports')
@Roles('ADMIN')
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly exporter: ExportService,
  ) {}

  /**
   * GET /reports/:type/export?fmt=csv|pdf — download a report as a CSV or PDF
   * file (Req 18.3). Declared before `:type` so the more specific path wins.
   */
  @Get(':type/export')
  async export(
    @CurrentUser() principal: AuthPrincipal,
    @Param('type') type: string,
    @Query('fmt') fmt: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const parsedType = this.parseType(type);
    const parsedFmt = exportFormat.safeParse((fmt ?? 'csv').toLowerCase());
    if (!parsedFmt.success) {
      throw new AppException('VALIDATION_FAILED', {
        detail: "Query 'fmt' must be 'csv' or 'pdf'.",
      });
    }

    const report = await this.analytics.getReport(principal, parsedType);
    const out = this.exporter.export(report, parsedFmt.data);

    res
      .status(200)
      .setHeader('Content-Type', out.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${out.filename}"`,
    );
    res.send(out.body);
  }

  /** GET /reports/:type — a chart-ready report payload (Req 18.1). */
  @Get(':type')
  getReport(
    @CurrentUser() principal: AuthPrincipal,
    @Param('type') type: string,
  ): Promise<Report> {
    return this.analytics.getReport(principal, this.parseType(type));
  }

  /** Validate the `:type` path param against the shared report-type enum. */
  private parseType(type: string) {
    const parsed = reportType.safeParse(type);
    if (!parsed.success) {
      throw new AppException('VALIDATION_FAILED', {
        detail: `Unknown report type '${type}'.`,
      });
    }
    return parsed.data;
  }
}
