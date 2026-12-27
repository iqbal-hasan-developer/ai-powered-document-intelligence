import test from 'node:test';
import assert from 'node:assert/strict';
import { findDuplicateInvoices } from '../server/duplicates.js';

const doc = (id, invoice, filename = `${id}.pdf`) => ({ id, filename, documentType: filename.endsWith('.pdf') ? 'pdf' : 'spreadsheet', invoice, invoices: [invoice] });
const base = () => ({ invoiceNumber: 'INV-700', supplierName: 'Northwind', customerName: 'Harbor', invoiceDate: '2026-12-18', total: '100.00', currency: 'USD' });

test('finds exact duplicates and includes both document and source references', () => {
  const invoice = base(); const results = findDuplicateInvoices([doc('a', invoice), doc('b', { ...invoice, source: { sheet: 'Invoices', rows: [9] } }, 'b.xlsx')]);
  assert.equal(results.length, 1);
  assert.equal(results[0].type, 'exact');
  assert.deepEqual(results[0].documents.map((item) => item.documentId), ['a', 'b']);
  assert.deepEqual(results[0].documents[1].source, { sheet: 'Invoices', rows: [9] });
});

test('requires number, supplier, total, and currency evidence for exact classification', () => {
  const invoice = base();
  assert.equal(findDuplicateInvoices([doc('a', invoice), doc('b', { ...invoice })])[0].type, 'exact');
  for (const field of ['invoiceNumber', 'supplierName', 'total', 'currency']) {
    const incomplete = { ...invoice, [field]: null };
    const results = findDuplicateInvoices([doc('a', incomplete), doc('b', { ...incomplete })]);
    assert.equal(results[0]?.type, 'potential', `${field} should downgrade the candidate from exact`);
  }
  const missingSupplier = { ...invoice, supplierName: null };
  assert.equal(findDuplicateInvoices([doc('a', missingSupplier), doc('b', { ...missingSupplier })])[0].type, 'potential');
});

test('does not call invoices from different suppliers duplicates even when invoice numbers match', () => {
  assert.equal(findDuplicateInvoices([doc('a', base()), doc('b', { ...base(), supplierName: 'Different Co' })]).length, 0);
});

test('same invoice number with another known supplier is not a duplicate', () => {
  assert.deepEqual(findDuplicateInvoices([doc('a', base()), doc('b', { ...base(), supplierName: 'Other Supplier' })]), []);
});

test('does not use same supplier and amount alone, but flags a same-number different-date invoice as potential', () => {
  const one = base();
  assert.equal(findDuplicateInvoices([doc('a', one), doc('b', { invoiceNumber: 'INV-701', supplierName: 'Northwind', total: '100.00' })]).length, 0);
  const result = findDuplicateInvoices([doc('a', one), doc('b', { ...one, invoiceDate: '2026-12-19' })]);
  assert.equal(result[0].type, 'potential');
});

test('different invoice numbers, same supplier and amount, or different dates never become exact duplicates', () => {
  const original = base();
  const differentNumber = findDuplicateInvoices([doc('a', original), doc('b', { ...original, invoiceNumber: 'INV-701' })]);
  assert.equal(differentNumber.length, 0);
  const differentDate = findDuplicateInvoices([doc('a', original), doc('b', { ...original, invoiceDate: '2026-12-19' })]);
  assert.equal(differentDate[0].type, 'potential');
});

test('finds duplicates within one document but never compares a record with itself', () => {
  const invoice = base();
  const sameDocument = { ...doc('same', invoice, 'many.xlsx'), invoices: [invoice, { ...invoice }] };
  const withinDocument = findDuplicateInvoices([sameDocument]);
  assert.equal(withinDocument.length, 1);
  assert.equal(withinDocument[0].documents[0].ref, 'same:0');
  assert.equal(withinDocument[0].documents[1].ref, 'same:1');
  assert.deepEqual(findDuplicateInvoices([doc('same', invoice), doc('other', invoice)], { documentId: 'same' }).map((item) => item.documents.map((entry) => entry.documentId)), [['same', 'other']]);
});

test('finds same-worksheet and cross-worksheet duplicate rows once while preserving references', () => {
  const first = { ...base(), source: { kind: 'spreadsheet', sheet: 'January', row: 4 } };
  const second = { ...base(), source: { kind: 'spreadsheet', sheet: 'January', row: 5 } };
  const third = { ...base(), source: { kind: 'spreadsheet', sheet: 'February', row: 3 } };
  const document = { ...doc('sheet', first, 'duplicate-rows.xlsx'), invoices: [first, second, third] };
  const results = findDuplicateInvoices([document]);
  assert.equal(results.length, 3);
  assert.equal(new Set(results.map((item) => item.documents.map((record) => record.ref).sort().join('|'))).size, results.length);
  assert.deepEqual(results.map((item) => item.documents.map((record) => record.source.sheet)), [['January', 'January'], ['January', 'February'], ['January', 'February']]);
});

test('does not flag unrelated invoices', () => {
  assert.deepEqual(findDuplicateInvoices([doc('a', base()), doc('b', { ...base(), invoiceNumber: 'INV-999', supplierName: 'Contoso', total: '45.00' })]), []);
});
