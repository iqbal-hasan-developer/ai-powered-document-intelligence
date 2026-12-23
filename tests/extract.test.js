import test from 'node:test';
import assert from 'node:assert/strict';
import { extractInvoice } from '../server/extract.js';
import { validateInvoice } from '../server/validation.js';

test('extracts labeled invoice values and does not fill in unknowns', () => {
  const invoice = extractInvoice(`Invoice No: AC-1029\nDate: 2026-12-20\nSupplier: Northwind Office Ltd\nBill To: Contoso\nSubtotal: 100.00\nTax: 5.00\nTotal: 105.00\nCurrency: USD`);
  assert.equal(invoice.invoiceNumber, 'AC-1029');
  assert.equal(invoice.invoiceDate, '2026-12-20');
  assert.equal(invoice.supplierName, 'Northwind Office Ltd');
  assert.equal(invoice.customerName, 'Contoso');
  assert.equal(invoice.total, '105.00');
  assert.equal(invoice.currency, 'USD');
  assert.equal(invoice.lineItems.length, 0);
});

test('flags missing fields and arithmetic inconsistencies', () => {
  const issues = validateInvoice({ invoiceNumber: 'I-1', supplierName: 'Acme', subtotal: '100.00', tax: '5.00', total: '108.00', currency: 'USD' });
  assert(issues.some((issue) => issue.code === 'missing_field' && issue.field === 'invoiceDate'));
  assert(issues.some((issue) => issue.code === 'amount_mismatch' && issue.severity === 'error'));
});

test('flags duplicate supplier invoice numbers', () => {
  const docs = [{ id: 'other', filename: 'prior.csv', invoice: { invoiceNumber: 'I-9', supplierName: 'Acme' } }];
  const issues = validateInvoice({ invoiceNumber: 'i-9', supplierName: 'ACME' }, docs, 'current');
  assert(issues.some((issue) => issue.code === 'possible_duplicate'));
});

test('maps spreadsheet header rows into invoice fields', () => {
  const rows = [
    ['Invoice No', 'Date', 'Supplier', 'Subtotal', 'Tax', 'Total', 'Currency'],
    ['SMOKE-001', '2026-12-23', 'Demo Supplier', '100.00', '5.00', '105.00', 'USD'],
  ];
  const invoice = extractInvoice('Sheet: Sheet1\nInvoice No,Date,Supplier,Subtotal,Tax,Total,Currency\nSMOKE-001,2026-12-23,Demo Supplier,100.00,5.00,105.00,USD', rows);
  assert.equal(invoice.invoiceNumber, 'SMOKE-001');
  assert.equal(invoice.invoiceDate, '2026-12-23');
  assert.equal(invoice.supplierName, 'Demo Supplier');
  assert.equal(invoice.total, '105.00');
});

test('flags invalid amounts and values that conflict across matching invoice numbers', () => {
  const docs = [{ id: 'source-pdf', filename: 'invoice.pdf', invoice: { invoiceNumber: 'X-4', supplierName: 'Acme', total: '10.00' } }];
  const issues = validateInvoice({ invoiceNumber: 'X-4', supplierName: 'Acme', subtotal: 'not-money', total: '11.00' }, docs, 'source-xlsx');
  assert(issues.some((issue) => issue.code === 'invalid_numeric' && issue.field === 'subtotal'));
  assert(issues.some((issue) => issue.code === 'cross_document_mismatch' && issue.field === 'total'));
});
