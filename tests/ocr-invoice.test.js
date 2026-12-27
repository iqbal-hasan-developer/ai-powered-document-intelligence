import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { extractInvoice, fillMissingInvoiceFields, mergePageInvoices } from '../server/extract.js';
import { validateInvoice } from '../server/validation.js';

const read = (name) => fs.readFile(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
const scan = (text, page = 1) => ({ page, source: 'ocr', text });

test('recovers the stored FileDone OCR invoice without altering source text or inventing descriptions', async () => {
  const text = await read('filedone-ocr');
  const page = scan(text);
  const invoice = mergePageInvoices([page]);
  assert.equal(page.text, text);
  assert.match(page.text, /INV-2026\.0142/);
  assert.equal(invoice.supplierName, 'Larkfield Stationers');
  assert.equal(invoice.customerName, 'Example Traders');
  assert.equal(invoice.invoiceNumber, 'INV-2026-0142');
  assert.equal(invoice.invoiceDate, '2026-09-18');
  assert.deepEqual([invoice.subtotal, invoice.tax, invoice.total], ['14702.00', '2646.36', '17348.36']);
  assert.equal(invoice.currency, null);
  assert(invoice.uncertainFields.includes('currency'));
  assert.deepEqual(invoice.lineItems.map((line) => [line.quantity, line.unitPrice, line.amount]), [
    ['20', '285.00', '5700.00'], ['4', '420.00', '1680.00'], ['3', '899.00', '2697.00'],
    ['6', '160.00', '960.00'], ['5', '349.00', '1745.00'], ['8', '240.00', '1920.00'],
  ]);
  assert.match(invoice.lineItems[0].description, /^Ad copier paper/);
  for (const [index, line] of invoice.lineItems.entries()) {
    assert.deepEqual(line.source, { page: 1 });
    assert(invoice.uncertainFields.includes(`lineItems.${index}.description`));
  }
  const issues = validateInvoice(invoice);
  assert(!issues.some((issue) => issue.severity === 'error'));
  assert(issues.some((issue) => issue.field === 'currency'));
  assert(issues.some((issue) => issue.field === 'lineItems.0.description'));
  assert.deepEqual(invoice.source.pages, [1]);
});

test('keeps the three digital invoice regressions unchanged', async () => {
  for (const [name, expected] of [['filedone', '17348.36'], ['fynepdf', '7168.78'], ['northwind', '111.45']]) {
    const text = await read(`${name}-entities`);
    assert.equal(mergePageInvoices([{ page: 1, source: 'digital', text }]).total, expected);
  }
});

test('handles missing and incorrect OCR symbols without inferring currency', () => {
  for (const symbol of ['', '¥', '£', '₹']) {
    const text = `Invo1ce no. AB-2026.1234\nInvoice date 18 September 2026\n: Subtotal ${symbol}100.00\nG5T 20.00\n5 Total due ${symbol}120.00`;
    const invoice = mergePageInvoices([scan(text)]);
    assert.equal(invoice.invoiceNumber, 'AB-2026-1234');
    assert.equal(invoice.invoiceDate, '2026-09-18');
    assert.deepEqual([invoice.subtotal, invoice.tax, invoice.total], ['100.00', '20.00', '120.00']);
    assert.equal(invoice.currency, null);
    assert(invoice.uncertainFields.includes('currency'));
  }
  const explicit = mergePageInvoices([scan('Currency: USD\nTotal 120.00')]);
  assert.equal(explicit.currency, 'USD');
  assert.equal(extractInvoice('Invoice no. AB-2026.1234').invoiceNumber, null);
  assert.equal(mergePageInvoices([scan('Invoice no. AB-2026/1234\nTotal 120.00')]).invoiceNumber, 'AB-2026/1234');
});

test('handles wrapped fields and flags conflicting or missing evidence', () => {
  const invoice = mergePageInvoices([scan('Invoice no.\nAB-2026.1234\nInvoice date\n18 September 2026\nSubtotal\n100.00\nTax 20.00\nTotal 120.00\nGrand Total 130.00')]);
  assert.equal(invoice.invoiceNumber, 'AB-2026-1234');
  assert.equal(invoice.invoiceDate, '2026-09-18');
  assert.equal(invoice.subtotal, '100.00');
  assert.equal(invoice.total, null);
  assert(invoice.uncertainFields.includes('total'));
  const missing = mergePageInvoices([scan('100.00\n20.00\n120.00')]);
  assert.deepEqual([missing.subtotal, missing.tax, missing.total], [null, null, null]);
  const wrapped = mergePageInvoices([scan('Description Qty Unit price Amount\n1 Paper\n2 10.00 20.00\n2 Missing digits 3 4.00\nTotal 20.00')]);
  assert.equal(wrapped.lineItems.length, 1);
  assert(invoice.uncertainFields.includes('total'));
  assert(wrapped.uncertainFields.includes('lineItems'));
});

test('does not accept a provider currency derived only from an OCR glyph', async () => {
  const pages = [scan(await read('filedone-ocr'))];
  const result = fillMissingInvoiceFields({ currency: 'JPY', lineItems: [] }, pages);
  assert.equal(result.currency, null);
  assert(result.uncertainFields.includes('currency'));
});
