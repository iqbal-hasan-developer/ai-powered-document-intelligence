import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { extractInvoice, extractSpreadsheetInvoices, readDocument } from '../server/extract.js';

const cases = [
  { text: 'Invoice No: AC-1029\nDate: 2026-12-20\nSupplier: Northwind Office Ltd\nTotal: 105.00\nCurrency: USD', expected: { invoiceNumber: 'AC-1029', invoiceDate: '2026-12-20', supplierName: 'Northwind Office Ltd', total: '105.00', currency: 'USD' } },
  { text: 'Invoice #: INV/44\nInvoice Date: 12/21/2026\nVendor: Red Maple Supply\nSubtotal: 80.00\nTax: 6.40\nGrand Total: 86.40\nCurrency CAD', expected: { invoiceNumber: 'INV/44', invoiceDate: '2026-12-21', supplierName: 'Red Maple Supply', subtotal: '80.00', tax: '6.40', total: '86.40', currency: 'CAD' } },
  { text: 'Invoice number: B-77\nSupplier: Example Studio\nAmount Due: 20.00\nCurrency: EUR', expected: { invoiceNumber: 'B-77', supplierName: 'Example Studio', total: '20.00', currency: 'EUR' } },
  { text: 'Invoice No: X9\nDate: 2026-12-23\nFrom: Cedar & Stone\nTotal: 1200.00\nCurrency: GBP', expected: { invoiceNumber: 'X9', invoiceDate: '2026-12-23', supplierName: 'Cedar & Stone', total: '1200.00', currency: 'GBP' } },
];

async function main() {
  let correct = 0;
  let total = 0;
  const durations = [];
  for (const item of cases) {
    const start = performance.now();
    const output = extractInvoice(item.text);
    durations.push(performance.now() - start);
    for (const [key, expected] of Object.entries(item.expected)) {
      total += 1;
      if (output[key] === expected) correct += 1;
    }
  }
  const fixtureNames = ['digital.pdf', 'scanned.pdf', 'mixed.pdf', 'invoice.jpg', 'invoice.png', 'invoice.tiff', 'multipage.tiff', 'multiple.xlsx', 'multiple.xls', 'multiple.csv'];
  const pipeline = [];
  for (const filename of fixtureNames) {
    const start = performance.now();
    const content = await readDocument({ path: path.resolve('tests/fixtures', filename), originalname: filename });
    const invoices = content.kind === 'spreadsheet' ? extractSpreadsheetInvoices(content.sheets) : [];
    pipeline.push({ filename, kind: content.kind, elapsedMs: Number((performance.now() - start).toFixed(1)), pages: content.pages.length, sheets: content.sheets.length, invoiceRecords: invoices.length, extractedCharacters: content.text.length });
  }
  const mean = pipeline.reduce((sum, item) => sum + item.elapsedMs, 0) / pipeline.length;
  console.log(JSON.stringify({
    labeledTextBaseline: { dataset: '4 synthetic labeled invoice snippets', documents: cases.length, labeledFields: total, exactFieldAccuracy: Number((correct / total).toFixed(4)), meanExtractionTimeMs: Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(3)) },
    parserFixtures: { count: pipeline.length, meanEndToEndReadMs: Number(mean.toFixed(1)), documents: pipeline },
    note: 'Synthetic fixture performance and accuracy only. This is not a production accuracy, throughput, or scale estimate.',
  }, null, 2));
}

await main();
