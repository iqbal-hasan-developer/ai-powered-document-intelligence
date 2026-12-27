import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { extractInvoice, extractSpreadsheetInvoices, readDocument } from '../server/extract.js';

const cases = [
  { text: 'Invoice No: AC-1029\nDate: 2026-12-20\nSupplier: Northwind Office Ltd\nTotal: 105.00\nCurrency: USD', expected: { invoiceNumber: 'AC-1029', invoiceDate: '2026-12-20', supplierName: 'Northwind Office Ltd', total: '105.00', currency: 'USD' } },
  { text: 'Invoice #: INV/44\nInvoice Date: 12/21/2026\nVendor: Red Maple Supply\nSubtotal: 80.00\nTax: 6.40\nGrand Total: 86.40\nCurrency CAD', expected: { invoiceNumber: 'INV/44', invoiceDate: '2026-12-21', supplierName: 'Red Maple Supply', subtotal: '80.00', tax: '6.40', total: '86.40', currency: 'CAD' } },
  { text: 'Invoice number: B-77\nSupplier: Example Studio\nAmount Due: 20.00\nCurrency: EUR', expected: { invoiceNumber: 'B-77', supplierName: 'Example Studio', total: '20.00', currency: 'EUR' } },
  { text: 'Invoice No: X9\nDate: 2026-12-23\nFrom: Cedar & Stone\nTotal: 1200.00\nCurrency: GBP', expected: { invoiceNumber: 'X9', invoiceDate: '2026-12-23', supplierName: 'Cedar & Stone', total: '1200.00', currency: 'GBP' } },
];
const fixtureNames = ['digital.pdf', 'scanned.pdf', 'mixed.pdf', 'invoice.jpg', 'invoice.png', 'invoice.tiff', 'multipage.tiff', 'multiple.xlsx', 'multiple.xls', 'multiple.csv'];

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(1));
}

async function main() {
  let correct = 0; let missing = 0; let incorrect = 0; let total = 0;
  const durations = [];
  for (const item of cases) {
    const start = performance.now();
    const output = extractInvoice(item.text);
    durations.push(performance.now() - start);
    for (const [key, expected] of Object.entries(item.expected)) {
      total += 1;
      if (output[key] === expected) correct += 1;
      else if (output[key] == null || output[key] === '') missing += 1;
      else incorrect += 1;
    }
  }
  const pipeline = [];
  for (const filename of fixtureNames) {
    const start = performance.now();
    try {
      const content = await readDocument({ path: path.resolve('tests/fixtures', filename), originalname: filename });
      const invoices = content.kind === 'spreadsheet' ? extractSpreadsheetInvoices(content.sheets) : [];
      pipeline.push({ filename, kind: content.kind, outcome: 'success', elapsedMs: Number((performance.now() - start).toFixed(1)), pages: content.pages.length, sheets: content.sheets.length, invoiceRecords: invoices.length, extractedCharacters: content.text.length });
    } catch (error) {
      pipeline.push({ filename, kind: path.extname(filename).slice(1), outcome: 'failure', elapsedMs: Number((performance.now() - start).toFixed(1)), error: error.message });
    }
  }
  const types = {};
  for (const item of pipeline) {
    const type = item.kind;
    types[type] ||= { fixtures: 0, success: 0, failure: 0, times: [] };
    const group = types[type]; group.fixtures += 1; group[item.outcome] += 1; group.times.push(item.elapsedMs);
  }
  const perType = Object.fromEntries(Object.entries(types).map(([type, group]) => [type, {
    fixtures: group.fixtures, success: group.success, failure: group.failure,
    successRate: Number((group.success / group.fixtures).toFixed(4)),
    timingMs: { mean: Number((group.times.reduce((sum, value) => sum + value, 0) / group.times.length).toFixed(1)), p50: percentile(group.times, 0.5), p95: percentile(group.times, 0.95) },
  }]));
  const allTimes = pipeline.map((item) => item.elapsedMs);
  console.log(JSON.stringify({
    dataset: { origin: 'synthetic; no production or employer documents', labeledSnippetCount: cases.length, labeledFieldCount: total, parserFixtureCount: pipeline.length, parserFixtureTypes: perType, limitations: ['small curated dataset', 'parser success is not field accuracy', 'not representative of production document diversity'] },
    labeledText: { dataset: '4 synthetic labeled invoice text snippets', documents: cases.length, labeledFields: total, correct, missing, incorrect, exactFieldAccuracy: Number((correct / total).toFixed(4)), meanExtractionTimeMs: Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(3)) },
    parserFixtures: { count: pipeline.length, success: pipeline.filter((item) => item.outcome === 'success').length, failure: pipeline.filter((item) => item.outcome === 'failure').length, successRate: Number((pipeline.filter((item) => item.outcome === 'success').length / pipeline.length).toFixed(4)), failureRate: Number((pipeline.filter((item) => item.outcome === 'failure').length / pipeline.length).toFixed(4)), timingMs: { mean: Number((allTimes.reduce((a, b) => a + b, 0) / allTimes.length).toFixed(1)), p50: percentile(allTimes, 0.5), p95: percentile(allTimes, 0.95) }, byType: perType, documents: pipeline },
    note: 'Synthetic fixture outcomes and timings only. Parser success does not establish field accuracy; timings are machine and cache dependent and are not a production throughput estimate.',
  }, null, 2));
}

await main();
