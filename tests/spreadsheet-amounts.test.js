import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { readDocument, extractSpreadsheetInvoices, normalizeInvoice } from '../server/extract.js';
import { calculatedLineAmount } from '../server/spreadsheet-amounts.js';
import { validateInvoice } from '../server/validation.js';
import { normalizeCorrection } from '../server/review.js';

test('reads blank, cached, uncached and unsupported XLSX amount cells without executing formulas', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sheet-amounts-'));
  try {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Invoice Number', 'TEST-1'], ['Currency', 'USD'], ['Subtotal', 20],
      ['Item', 'Quantity', 'Unit Price', 'Line Total'],
      ['Blank', 2, 3, null],
      ['Cached', 2, 4, null],
      ['Uncached', 3, 5, null],
      ['Missing quantity', null, 2, null],
      ['Missing price', 2, null, null],
      ['Unsupported', 2, 3, null],
      ['Invalid', 2, 3, null],
      ['Explicit zero', 2, 3, 0],
    ]);
    sheet.D6 = { t: 'n', f: 'B6*C6', v: 7 };
    sheet.D7 = { t: 'n', f: 'B7*C7' };
    sheet.D10 = { t: 'n', f: 'SUM(B10:C10)' };
    sheet.D11 = { t: 'e', f: '1/0', v: 7 };
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Invoice');
    const file = path.join(dir, 'cells.xlsx');
    await fs.writeFile(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
    const result = await readDocument({ path: file, originalname: 'cells.xlsx' });
    const [invoice] = extractSpreadsheetInvoices(result.sheets);
    const lines = invoice.lineItems;
    assert.deepEqual(lines.map((line) => line.source.amount?.state ?? 'value'), [
      'blank', 'formula_cached', 'formula_uncached', 'blank', 'blank',
      'unsupported_formula', 'invalid_formula', 'value',
    ]);
    assert.deepEqual(lines.map((line) => line.amount), ['6.00', '7.00', '15.00', null, null, '6.00', '6.00', '0.00']);
    assert.equal(lines[1].source.amount.kind, 'extracted');
    assert.equal(lines[2].source.amount.kind, 'calculated');
    assert.equal(lines[2].source.amount.cell, 'D7');
    assert.equal(lines[2].source.row, 7);
    assert.equal(lines[2].source.sheet, 'Invoice');
    assert(invoice.uncertainFields.includes('lineItems.3.quantity'));
    assert(invoice.uncertainFields.includes('lineItems.4.unitPrice'));
    assert(invoice.uncertainFields.includes('lineItems.5.amount'));
    assert(invoice.uncertainFields.includes('lineItems.6.amount'));
    assert(validateInvoice(invoice).some((issue) => issue.ruleId === 'subtotal_reconciliation_incomplete'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('rounds products to currency precision and preserves calculated provenance through normalization', () => {
  assert.equal(calculatedLineAmount('3', '0.335', 'USD'), '1.01');
  assert.equal(calculatedLineAmount('-3', '0.335', 'USD'), '-1.01');
  assert.equal(calculatedLineAmount('3', '0.5', 'JPY'), '2');
  assert.equal(calculatedLineAmount('3', '0.410', 'KWD'), '1.230');
  assert.equal(calculatedLineAmount(null, '3', 'USD'), null);
  const invoice = normalizeInvoice({ lineItems: [{ description: 'Item', quantity: '3', unitPrice: '0.5', amount: '2', source: { sheet: 'A', row: 4, amount: { kind: 'calculated', state: 'blank' } } }] });
  assert.equal(invoice.lineItems[0].amount, '2');
  const corrected = normalizeCorrection(invoice, { lineItems: [{ ...invoice.lineItems[0], amount: '3' }] });
  assert.equal(corrected.lineItems[0].source.amount.kind, 'manual');
});
