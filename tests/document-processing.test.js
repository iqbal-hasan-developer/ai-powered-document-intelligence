import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { detectDocumentFormat, extractSpreadsheetInvoices, readDocument, spreadsheetsWithoutInvoiceHeaders } from '../server/extract.js';

const fixture = (name) => ({ path: path.resolve('tests/fixtures', name), originalname: name });

test('extracts digital PDF pages with order, metadata, and page boundaries', async () => {
  const result = await readDocument(fixture('digital-multipage.pdf'));
  assert.equal(result.kind, 'pdf');
  assert.equal(result.metadata.pageCount, 2);
  assert.deepEqual(result.pages.map((page) => page.page), [1, 2]);
  assert(result.pages[0].text.includes('PDF-001'));
  assert(result.pages[1].text.includes('PO-44'));
  assert(result.pages.every((page) => page.source === 'digital'));
});

test('OCRs a scanned PDF page and tags OCR source/confidence', async () => {
  const before = new Set((await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('ledgerline-pdf-')));
  const result = await readDocument(fixture('scanned.pdf'));
  assert.equal(result.pages.length, 1);
  assert.equal(result.pages[0].source, 'ocr');
  assert.match(result.pages[0].text, /SCAN-100/);
  assert(Number.isFinite(result.pages[0].confidence));
  const after = new Set((await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('ledgerline-pdf-')));
  assert.deepEqual([...after].filter((name) => !before.has(name)), []);
});

test('uses digital extraction and OCR page by page for a mixed PDF', async () => {
  const result = await readDocument(fixture('mixed.pdf'));
  assert.deepEqual(result.pages.map((page) => page.page), [1, 2]);
  assert.equal(result.pages[0].source, 'digital');
  assert.equal(result.pages[1].source, 'ocr');
  assert.match(result.pages[0].text, /PDF-001/);
  assert.match(result.pages[1].text, /SCAN-100/);
});

test('processes a blank PDF page and rejects corrupt PDF bytes', async () => {
  const blank = await readDocument(fixture('empty.pdf'));
  assert.equal(blank.metadata.pageCount, 1);
  assert.equal(blank.pages[0].page, 1);
  await assert.rejects(readDocument(fixture('corrupt.pdf')), /signature|PDF|document/i);
});

test('rejects PDFs above the configured page cap', async () => {
  await assert.rejects(readDocument(fixture('too-many-pages.pdf')), /configured maximum is 100/);
});

for (const name of ['invoice.jpg', 'invoice.png', 'invoice.tiff']) {
  test(`runs real OCR on ${name}`, async () => {
    const result = await readDocument(fixture(name));
    assert.equal(result.kind, 'image');
    assert.match(result.text, /IMAGE-20[123]/);
    assert(Number.isFinite(result.pages[0].confidence));
  });
}

test('reads all pages from a multipage TIFF in source order', async () => {
  const result = await readDocument(fixture('multipage.tiff'));
  assert.equal(result.pages.length, 2);
  assert.match(result.pages[0].text, /TIFF-301/);
  assert.match(result.pages[1].text, /TIFF-302/);
});

test('reports poor OCR quality and rejects invalid image data', async () => {
  const result = await readDocument(fixture('poor-quality.png'));
  assert(Number.isFinite(result.pages[0].confidence));
  await assert.rejects(readDocument(fixture('invalid-image.png')), /signature/i);
});

for (const name of ['multiple.xlsx', 'multiple.xls', 'multiple.csv']) {
  test(`preserves sheets, rows, cached values, and all invoice rows in ${name}`, async () => {
    const result = await readDocument(fixture(name));
    assert.equal(result.kind, 'spreadsheet');
    assert(result.sheets.length >= 1);
    assert(result.sheets[0].rows.some((row) => row.rowNumber === 3));
    const invoices = extractSpreadsheetInvoices(result.sheets);
    assert(invoices.length >= 2);
    assert.equal(invoices[0].invoiceDate, name.endsWith('.csv') ? '2026-12-18' : '2026-12-18');
    assert.equal(invoices[0].invoiceNumber, name.endsWith('.csv') ? 'CSV-501' : 'XLSX-401');
    if (name.endsWith('.csv')) assert.equal(invoices[0].lineItems.length, 0);
    else {
      assert.equal(invoices[0].lineItems.length, 2);
      assert.equal(invoices[0].lineItems[0].description, 'Paper');
      assert.equal(invoices[0].lineItems[0].quantity, '2');
      assert.equal(invoices[0].lineItems[0].unitPrice, '10.00');
      assert.deepEqual(invoices[0].source.rows, [4, 5]);
      assert.equal(result.sheets.length, 2);
      assert.equal(result.sheets[0].name, 'Invoices');
      assert.equal(invoices[0].invoiceDate, '2026-12-18');
      assert.equal(invoices[0].total, '33.00');
      assert.equal(invoices[0].lineItems[1].quantity, null);
      assert.equal(invoices[0].lineItems[1].unitPrice, '10.00');
      assert(!result.sheets[0].rows.some((row) => row.rowNumber === 6));
      const formulaCell = result.sheets[0].rows.find((row) => row.rowNumber === 4).cells[6];
      assert.equal(formulaCell.formula, name.endsWith('.xlsx') ? 'E4+F4' : null);
      assert.equal(formulaCell.value, 33);
      assert.equal(invoices.find((invoice) => invoice.invoiceNumber === 'XLSX-402').total, '55.00');
      assert.equal(invoices.find((invoice) => invoice.invoiceNumber === 'XLSX-402').lineItems[0].unitPrice, null);
    }
  });
}

test('reports missing spreadsheet headers and fails corrupted workbook content', async () => {
  const result = await readDocument(fixture('missing-headers.xlsx'));
  assert.deepEqual(spreadsheetsWithoutInvoiceHeaders(result.sheets), ['Unmapped']);
  assert.deepEqual(extractSpreadsheetInvoices(result.sheets), []);
  await assert.rejects(readDocument(fixture('corrupt.xlsx')), /Could not read spreadsheet/i);
});

test('detects a misleading extension from actual file content', async () => {
  await assert.rejects(detectDocumentFormat({ ...fixture('invoice.png'), originalname: 'invoice.pdf' }), /does not match/i);
});
