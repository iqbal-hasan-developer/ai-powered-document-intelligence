import test from 'node:test';
import assert from 'node:assert/strict';
import { createComparison } from '../server/comparison.js';

const invoice = (overrides = {}) => ({ invoiceNumber: 'INV-800', supplierName: 'Northwind Supply', customerName: 'Harbor Office', invoiceDate: '2026-12-18', currency: 'USD', subtotal: '100.00', tax: '5.00', total: '105.00', lineItems: [{ description: 'Paper', amount: '100.00' }], ...overrides });
const document = (id, filename, values = [invoice()], sourceType = filename.endsWith('.pdf') ? 'pdf' : 'spreadsheet') => ({ id, filename, documentType: sourceType, invoices: values });

test('compares matching PDF records and preserves document and page provenance', () => {
  const left = document('pdf-a', 'a.pdf', [invoice({ source: { kind: 'pdf', pages: [1, 2] } })]);
  const right = document('pdf-b', 'b.pdf', [invoice({ source: { kind: 'pdf', page: 3 } })]);
  const result = createComparison({ type: 'pdf-pdf', leftDocuments: [left], rightDocuments: [right] });
  assert.equal(result.matchedRecords.length, 1);
  assert.equal(result.matchedRecords[0].severity, 'info');
  assert.deepEqual(result.matchedRecords[0].left.source, { kind: 'pdf', pages: [1, 2] });
  assert.equal(result.matchedRecords[0].fields.find((field) => field.field === 'total').status, 'match');
});

test('reports conflicting totals, missing fields, and line item differences', () => {
  const left = document('pdf-a', 'a.pdf', [invoice({ total: '105.00', lineItems: [{ description: 'Paper', amount: '100.00' }, { description: 'Pens', amount: '5.00' }] })]);
  const right = document('pdf-b', 'b.pdf', [invoice({ total: '106.00', customerName: null, lineItems: [{ description: 'Paper', amount: '101.00' }] })]);
  const record = createComparison({ type: 'pdf-pdf', leftDocuments: [left], rightDocuments: [right] }).matchedRecords[0];
  assert.equal(record.fields.find((field) => field.field === 'total').status, 'conflict');
  assert.equal(record.fields.find((field) => field.field === 'customerName').status, 'missing');
  assert.equal(record.fields.find((field) => field.field === 'lineItems').status, 'conflict');
  assert.equal(record.severity, 'error');
});

test('matches PDF invoices to spreadsheet records by number and supplier and keeps sheet-row provenance', () => {
  const pdf = document('pdf', 'invoice.pdf', [invoice({ source: { kind: 'pdf', page: 2 } })]);
  const sheet = document('sheet', 'invoices.xlsx', [invoice({ source: { kind: 'spreadsheet', sheet: 'December', rows: [8, 9] } })]);
  const result = createComparison({ type: 'pdf-spreadsheet', leftDocuments: [pdf], rightDocuments: [sheet] });
  assert.equal(result.matchingStrategy.startsWith('Prefer normalized invoice number'), true);
  assert.equal(result.matchedRecords[0].matchingStrategy, 'invoice number and supplier');
  assert.deepEqual(result.matchedRecords[0].right.source, { kind: 'spreadsheet', sheet: 'December', rows: [8, 9] });
});

test('compares multiple PDF records with invoice rows from multiple worksheet sources', () => {
  const pdf = document('pdf', 'batch.pdf', [invoice({ invoiceNumber: 'INV-A' }), invoice({ invoiceNumber: 'INV-B' })]);
  const sheet = document('sheet', 'batch.xlsx', [
    invoice({ invoiceNumber: 'INV-A', source: { kind: 'spreadsheet', sheet: 'North', rows: [4] } }),
    invoice({ invoiceNumber: 'INV-B', source: { kind: 'spreadsheet', sheet: 'South', rows: [12] } }),
  ]);
  const result = createComparison({ type: 'pdf-spreadsheet', leftDocuments: [pdf], rightDocuments: [sheet] });
  assert.equal(result.matchedRecords.length, 2);
  assert.deepEqual(result.matchedRecords.map((item) => item.right.source.sheet).sort(), ['North', 'South']);
  assert.deepEqual(result.matchedRecords.map((item) => item.right.source.rows[0]).sort((a, b) => a - b), [4, 12]);
});

test('reports PDF-to-spreadsheet financial conflicts at field level', () => {
  const pdf = document('pdf', 'invoice.pdf', [invoice()]);
  const sheet = document('sheet', 'invoice.csv', [invoice({ total: '104.00' })]);
  const result = createComparison({ type: 'pdf-spreadsheet', leftDocuments: [pdf], rightDocuments: [sheet] });
  const total = result.matchedRecords[0].fields.find((field) => field.field === 'total');
  assert.equal(total.status, 'conflict');
  assert.equal(total.severity, 'error');
  assert.equal(result.severity, 'error');
});

test('reports unmatched records rather than inventing a match', () => {
  const left = document('pdf', 'invoice.pdf', [invoice()]);
  const right = document('sheet', 'rows.csv', [invoice({ invoiceNumber: 'OTHER-1', supplierName: 'Different supplier' })]);
  const result = createComparison({ type: 'pdf-spreadsheet', leftDocuments: [left], rightDocuments: [right] });
  assert.equal(result.matchedRecords.length, 0);
  assert.equal(result.unmatchedRecords.length, 2);
});

test('reports ambiguous identity matches and does not choose an arbitrary spreadsheet row', () => {
  const left = document('pdf', 'invoice.pdf', [invoice({ supplierName: 'Northwind' })]);
  const right = document('sheet', 'rows.xlsx', [invoice({ supplierName: 'Other supplier' }), invoice({ supplierName: 'Another supplier' })]);
  const result = createComparison({ type: 'pdf-spreadsheet', leftDocuments: [left], rightDocuments: [right] });
  assert.equal(result.matchedRecords.length, 0);
  assert.equal(result.ambiguousMatches.length, 1);
  assert.equal(result.ambiguousMatches[0].candidates.length, 2);
});

test('does not compare same-number invoices from different suppliers as versions', () => {
  const left = document('pdf-a', 'a.pdf', [invoice({ supplierName: 'Supplier A', total: '105.00' })]);
  const right = document('pdf-b', 'b.pdf', [invoice({ supplierName: 'Supplier B', total: '900.00' })]);
  const result = createComparison({ type: 'pdf-pdf', leftDocuments: [left], rightDocuments: [right] });
  assert.equal(result.matchedRecords.length, 0);
  assert.equal(result.ambiguousMatches.length, 1);
  assert.equal(result.ambiguousMatches[0].severity, 'warning');
  assert.equal(result.summary.conflicts, 0);
});

test('matches the same supplier conservatively across casing and whitespace, then reports genuine conflicts', () => {
  const left = document('pdf-a', 'a.pdf', [invoice({ supplierName: ' Northwind   Supply ', total: '105.00' })]);
  const right = document('pdf-b', 'b.pdf', [invoice({ supplierName: 'northwind supply', total: '106.00' })]);
  const result = createComparison({ type: 'pdf-pdf', leftDocuments: [left], rightDocuments: [right] });
  assert.equal(result.matchedRecords.length, 1);
  assert.equal(result.matchedRecords[0].fields.find((field) => field.field === 'total').status, 'conflict');
  assert.equal(result.summary.conflicts, 1);
});

test('does not match different invoice numbers for the same supplier and reports missing supplier identity as ambiguous', () => {
  const left = document('pdf-a', 'a.pdf', [invoice({ invoiceNumber: 'INV-800' })]);
  const differentNumber = document('pdf-b', 'b.pdf', [invoice({ invoiceNumber: 'INV-801' })]);
  const missingSupplier = document('pdf-c', 'c.pdf', [invoice({ supplierName: null, total: '105.00' })]);
  const notMatched = createComparison({ type: 'pdf-pdf', leftDocuments: [left], rightDocuments: [differentNumber] });
  assert.equal(notMatched.matchedRecords.length, 0);
  const uncertain = createComparison({ type: 'pdf-pdf', leftDocuments: [left], rightDocuments: [missingSupplier] });
  assert.equal(uncertain.matchedRecords.length, 0);
  assert.equal(uncertain.ambiguousMatches.length, 1);
  assert.match(uncertain.ambiguousMatches[0].explanation, /supplier identity is missing/);
});

test('reports ambiguous identity when multiple records satisfy matching keys', () => {
  const left = document('pdf-a', 'a.pdf', [invoice()]);
  const right = document('pdf-b', 'b.pdf', [invoice(), invoice({ source: { kind: 'spreadsheet', sheet: 'Second', row: 8 } })]);
  const result = createComparison({ type: 'pdf-pdf', leftDocuments: [left], rightDocuments: [right] });
  assert.equal(result.matchedRecords.length, 0);
  assert.equal(result.ambiguousMatches.length, 1);
  assert.equal(result.ambiguousMatches[0].candidates.length, 2);
});

test('rejects empty source groups and requests above the record cap', () => {
  assert.throws(() => createComparison({ type: 'pdf-pdf', leftDocuments: [], rightDocuments: [document('right', 'right.pdf')] }), /Both comparison sources/);
  assert.throws(() => createComparison({ type: 'pdf-pdf', leftDocuments: [document('left', 'left.pdf', Array(2).fill(null).map(() => invoice()))], rightDocuments: [document('right', 'right.pdf', [invoice()])], maxRecords: 2 }), /record limit/);
});
