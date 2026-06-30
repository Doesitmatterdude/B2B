import type { Report } from '@bls/shared';
import {
  buildReportCsv,
  csvEscapeField,
  ExportService,
} from './export.service';

/**
 * Unit tests for CSV report export (task 25.4, Req 18.3).
 *
 * These exercise the PURE {@link buildReportCsv} builder: the produced CSV rows
 * must match the report's data exactly — one header row of column labels and one
 * row per data row, cells ordered by column and read by each column `key`.
 */

/** A representative report mixing strings, numbers, nulls, and special chars. */
function sampleReport(): Report {
  return {
    type: 'worker-performance',
    title: 'Worker Performance',
    generatedAt: '2024-06-01T00:00:00.000Z',
    columns: [
      { key: 'worker', label: 'Worker' },
      { key: 'entries', label: 'Count Entries', numeric: true },
      { key: 'quantity', label: 'Items Counted', numeric: true },
    ],
    rows: [
      { worker: 'Asha', entries: 12, quantity: 340 },
      { worker: 'Ravi', entries: 7, quantity: 0 },
      { worker: 'Priya', entries: 0, quantity: 0 },
    ],
    chart: { kind: 'bar', xKey: 'worker', yKeys: ['entries'] },
  };
}

describe('buildReportCsv', () => {
  it('emits a header row of column labels followed by one row per data row', () => {
    const csv = buildReportCsv(sampleReport());
    const lines = csv.split('\r\n');

    expect(lines).toHaveLength(4); // header + 3 data rows
    expect(lines[0]).toBe('Worker,Count Entries,Items Counted');
    expect(lines[1]).toBe('Asha,12,340');
    expect(lines[2]).toBe('Ravi,7,0');
    expect(lines[3]).toBe('Priya,0,0');
  });

  it('orders cells by column key, independent of row property order', () => {
    const report = sampleReport();
    // Reverse the insertion order of the row's keys.
    report.rows = [{ quantity: 99, entries: 5, worker: 'Zed' }];

    const lines = buildReportCsv(report).split('\r\n');
    expect(lines[1]).toBe('Zed,5,99');
  });

  it('renders null and missing cells as empty fields', () => {
    const report = sampleReport();
    report.rows = [{ worker: 'Solo', entries: null } as never];

    const lines = buildReportCsv(report).split('\r\n');
    // entries is null, quantity key absent → both empty.
    expect(lines[1]).toBe('Solo,,');
  });

  it('produces exactly one CSV row per report row plus the header', () => {
    const report = sampleReport();
    const dataRowCount = report.rows.length;
    const lines = buildReportCsv(report).split('\r\n');
    expect(lines.length).toBe(dataRowCount + 1);
  });

  it('escapes commas, quotes, and newlines per RFC 4180', () => {
    const report = sampleReport();
    report.rows = [
      { worker: 'Doe, John', entries: 1, quantity: 2 },
      { worker: 'He said "hi"', entries: 3, quantity: 4 },
      { worker: 'line1\nline2', entries: 5, quantity: 6 },
    ];

    const csv = buildReportCsv(report);
    expect(csv).toContain('"Doe, John",1,2');
    expect(csv).toContain('"He said ""hi""",3,4');
    expect(csv).toContain('"line1\nline2",5,6');
  });
});

describe('csvEscapeField', () => {
  it('passes through plain values and blanks null/undefined', () => {
    expect(csvEscapeField('plain')).toBe('plain');
    expect(csvEscapeField(42)).toBe('42');
    expect(csvEscapeField(null)).toBe('');
    expect(csvEscapeField(undefined)).toBe('');
  });

  it('quotes and doubles embedded quotes only when needed', () => {
    expect(csvEscapeField('a,b')).toBe('"a,b"');
    expect(csvEscapeField('a"b')).toBe('"a""b"');
    expect(csvEscapeField('no-special')).toBe('no-special');
  });
});

describe('ExportService', () => {
  const service = new ExportService();

  it('renders CSV with a download filename derived from type + date', () => {
    const out = service.export(sampleReport(), 'csv');
    expect(out.contentType).toBe('text/csv; charset=utf-8');
    expect(out.filename).toBe('worker-performance-2024-06-01.csv');
    expect(typeof out.body).toBe('string');
    expect(out.body as string).toContain('Worker,Count Entries,Items Counted');
  });

  it('renders a valid PDF buffer for the pdf format', () => {
    const out = service.export(sampleReport(), 'pdf');
    expect(out.contentType).toBe('application/pdf');
    expect(out.filename).toBe('worker-performance-2024-06-01.pdf');
    expect(Buffer.isBuffer(out.body)).toBe(true);
    const body = out.body as Buffer;
    expect(body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(body.subarray(-5).toString('latin1')).toBe('%%EOF');
  });
});
