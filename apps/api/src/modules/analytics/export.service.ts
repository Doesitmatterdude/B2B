import { Injectable } from '@nestjs/common';
import type { ExportFormat, Report } from '@bls/shared';

/**
 * Report export (Requirement 18.3). Generates a CSV file or a PDF file from the
 * generic {@link Report} contract.
 *
 * The CSV builder ({@link buildReportCsv}) and PDF builder ({@link buildReportPdf})
 * are PURE functions of `{ columns, rows }` with no I/O or framework
 * dependencies, so they are unit-testable in isolation (task 25.4) and reused by
 * the thin {@link ExportService} the controller injects.
 */

/** A rendered export: the bytes plus the HTTP metadata for the download. */
export interface ExportResult {
  filename: string;
  contentType: string;
  body: string | Buffer;
}

/**
 * RFC 4180 field escaping: wrap in double quotes and double any embedded quote
 * when the value contains a comma, quote, CR, or LF; otherwise emit as-is. Null
 * renders as an empty field.
 */
export function csvEscapeField(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Build the CSV body for a report: a header row of column labels followed by one
 * row per data row, each cell read by its column `key` (so cell order always
 * matches the header). Rows are joined with CRLF per RFC 4180.
 */
export function buildReportCsv(report: Report): string {
  const header = report.columns.map((c) => csvEscapeField(c.label)).join(',');
  const lines = report.rows.map((row) =>
    report.columns.map((c) => csvEscapeField(row[c.key] ?? null)).join(','),
  );
  return [header, ...lines].join('\r\n');
}

/** Escape a string for inclusion in a PDF text literal, restricted to ASCII. */
function escapePdfText(value: string): string {
  return value
    // Replace anything outside printable ASCII so byte offsets stay exact.
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Build a minimal, single-page PDF rendering the report title and table as
 * monospaced-style text lines. Object byte offsets for the xref table are
 * computed from the accumulating buffer length, so the produced file is a valid
 * PDF 1.4 document without any external dependency.
 */
export function buildReportPdf(report: Report): Buffer {
  const textLines: string[] = [report.title, `Generated: ${report.generatedAt}`, ''];
  textLines.push(report.columns.map((c) => c.label).join('  |  '));
  for (const row of report.rows) {
    textLines.push(
      report.columns
        .map((c) => {
          const v = row[c.key];
          return v === null || v === undefined ? '' : String(v);
        })
        .join('  |  '),
    );
  }

  const leading = 14;
  const top = 770;
  let content = `BT\n/F1 10 Tf\n${leading} TL\n50 ${top} Td\n`;
  textLines.forEach((line, i) => {
    const escaped = escapePdfText(line);
    content += i === 0 ? `(${escaped}) Tj\n` : `T*\n(${escaped}) Tj\n`;
  });
  content += 'ET';

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
      '/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });

  const xrefStart = Buffer.byteLength(pdf, 'latin1');
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${off.toString().padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return Buffer.from(pdf, 'latin1');
}

@Injectable()
export class ExportService {
  /** Render a report in the requested format with download metadata (Req 18.3). */
  export(report: Report, format: ExportFormat): ExportResult {
    const base = `${report.type}-${report.generatedAt.slice(0, 10)}`;
    if (format === 'pdf') {
      return {
        filename: `${base}.pdf`,
        contentType: 'application/pdf',
        body: buildReportPdf(report),
      };
    }
    return {
      filename: `${base}.csv`,
      contentType: 'text/csv; charset=utf-8',
      body: buildReportCsv(report),
    };
  }
}
