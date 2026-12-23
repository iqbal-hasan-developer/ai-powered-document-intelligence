import { performance } from 'node:perf_hooks';
import { extractInvoice } from '../server/extract.js';

const cases = [
  { text: 'Invoice No: AC-1029\nDate: 2026-12-20\nSupplier: Northwind Office Ltd\nTotal: 105.00\nCurrency: USD', expected: { invoiceNumber: 'AC-1029', invoiceDate: '2026-12-20', supplierName: 'Northwind Office Ltd', total: '105.00', currency: 'USD' } },
  { text: 'Invoice #: INV/44\nInvoice Date: 12/21/2026\nVendor: Red Maple Supply\nSubtotal: 80.00\nTax: 6.40\nGrand Total: 86.40\nCurrency CAD', expected: { invoiceNumber: 'INV/44', invoiceDate: '12/21/2026', supplierName: 'Red Maple Supply', subtotal: '80.00', tax: '6.40', total: '86.40', currency: 'CAD' } },
  { text: 'Invoice number: B-77\nSupplier: Example Studio\nAmount Due: 20.00\nCurrency: EUR', expected: { invoiceNumber: 'B-77', supplierName: 'Example Studio', total: '20.00', currency: 'EUR' } },
  { text: 'Invoice No: X9\nDate: 2026-12-23\nFrom: Cedar & Stone\nTotal: 1200.00\nCurrency: GBP', expected: { invoiceNumber: 'X9', invoiceDate: '2026-12-23', supplierName: 'Cedar & Stone', total: '1200.00', currency: 'GBP' } },
];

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
console.log(JSON.stringify({ dataset: 'synthetic labeled invoice snippets', documents: cases.length, labeledFields: total, exactFieldAccuracy: Number((correct / total).toFixed(4)), meanExtractionTimeMs: Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(3)), note: 'Not a production accuracy estimate; run against a representative labeled holdout set before making deployment claims.' }, null, 2));
