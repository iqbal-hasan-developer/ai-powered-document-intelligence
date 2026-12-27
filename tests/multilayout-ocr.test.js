import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mergePageInvoices, extractInvoice, fillMissingInvoiceFields } from '../server/extract.js';
import { validateInvoice } from '../server/validation.js';

const fixture = (name) => fs.readFile(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const pages = async (name) => JSON.parse(await fixture(name + '-ocr.json'));
const scan = (text) => [{ page: 1, source: 'ocr', text }];
const fields = (invoice) => [invoice.supplierName, invoice.customerName, invoice.invoiceNumber, invoice.invoiceDate,
  invoice.subtotal, invoice.tax, invoice.total, invoice.currency];

test('FileDone scanned baseline retains all fields and six rows', async () => {
  const invoice = mergePageInvoices(scan(await fixture('filedone-ocr.txt')));
  assert.deepEqual(fields(invoice), ['Larkfield Stationers', 'Example Traders', 'INV-2026-0142', '2026-09-18', '14702.00', '2646.36', '17348.36', null]);
  assert.equal(invoice.lineItems.length, 6);
  assert(invoice.uncertainFields.includes('currency'));
});

test('Parseur retains page order, code columns, zero VAT and the incomplete continuation', async () => {
  const input = await pages('parseur');
  const invoice = mergePageInvoices(input);
  assert.deepEqual(fields(invoice), ['Lindqvist Packaging AB', 'Northgate Food Products GmbH', 'LP-2026-3012', '2026-09-21', '45078.62', '0.00', '45078.62', 'EUR']);
  assert.equal(invoice.lineItems.length, 18);
  assert.deepEqual(invoice.lineItems[0].source, { position: '010', articleCode: '5¢-403015', unit: 'pcs', page: 1 });
  assert.equal(invoice.lineItems[0].unitPrice, '0.4929');
  assert.equal(invoice.lineItems[8].unitPrice, '0.4840');
  const last = invoice.lineItems[17];
  assert.deepEqual([last.quantity, last.unitPrice, last.amount], [null, null, '3248.76']);
  assert.equal(last.source.page, 2);
  assert.equal(last.source.position, '180');
  assert(invoice.uncertainFields.includes('lineItems.17.quantity'));
  assert(!invoice.lineItems.some((line) => /carried (?:forward|over)/i.test(line.description)));
  assert(!validateInvoice(invoice).some((issue) => issue.ruleId === 'missing_tax'));
  assert(!invoice.uncertainFields.includes('currency'));
});

test('PDFOps recognizes the masthead, currency, percentage VAT and unnumbered rows', async () => {
  const invoice = mergePageInvoices(await pages('pdfops'));
  assert.deepEqual(fields(invoice), ['Larkfield Packaging Ltd', 'Fernhill Catering Co.', 'LF-20481', '2026-10-14', '130.40', '26.08', '156.48', 'GBP']);
  assert.deepEqual(invoice.lineItems.map((line) => [line.quantity, line.unitPrice, line.amount]), [
    ['4', '18.50', '74.00'], ['12', '2.25', '27.00'], ['3', '9.80', '29.40'],
  ]);
  assert(invoice.lineItems.every((line) => line.source.page === 1));
});

test('conflicts and ambiguous parties remain unconfirmed; payment and carry lines are not totals', () => {
  const invoice = mergePageInvoices(scan('Supplier: Alpha Ltd\nSeller: Beta Ltd\nBuyer: One Ltd\nCustomer: Two Ltd\nCarried forward 500.00\nTotal amount EUR 100.00\nGrand total EUR 120.00\nPayment terms: transfer 900.00'));
  assert.equal(invoice.supplierName, null);
  assert.equal(invoice.customerName, null);
  assert.equal(invoice.total, null);
  assert(invoice.uncertainFields.includes('total'));
  assert(invoice.uncertainFields.includes('supplierName'));
  assert(invoice.uncertainFields.includes('customerName'));
  assert.equal(mergePageInvoices(scan('Total due ¥120.00')).currency, null);
  assert.equal(mergePageInvoices(scan('VAT 0 % (reverse charge) EUR 0.00')).tax, '0.00');
});

test('digital paths retain the three existing layouts', async () => {
  for (const [name, total] of [['filedone', '17348.36'], ['fynepdf', '7168.78'], ['northwind', '111.45']]) {
    assert.equal(extractInvoice(await fixture(name + '-entities.txt')).total, total);
  }
});

test('provider output cannot invent missing OCR article columns or resolve conflicting totals', async () => {
  const input = await pages('parseur');
  const result = fillMissingInvoiceFields({ lineItems: [{ description: 'Top film', quantity: '12', unitPrice: '270.73', amount: '3248.76' }] }, input);
  assert.equal(result.lineItems.length, 18);
  assert.equal(result.lineItems[17].quantity, null);
  assert.equal(result.lineItems[17].unitPrice, null);
  assert(result.uncertainFields.includes('lineItems.17.quantity'));
  const conflict = fillMissingInvoiceFields({ total: '100.00' }, scan('Total 100.00\nGrand total 120.00'));
  assert.equal(conflict.total, null);
  assert(conflict.uncertainFields.includes('total'));
});
