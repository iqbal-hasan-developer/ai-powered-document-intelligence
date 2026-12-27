import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { readDocument, extractSpreadsheetInvoices, spreadsheetsWithoutInvoiceHeaders } from '../server/extract.js';

const cases = [
  ['invoice_01_standard.xlsx', 'BLUEPEAK OFFICE MART', 'Cedar Grove Consulting Ltd', 'BOM-2026-0418', '2026-11-08', 'USD', '156.50', '12.52', '169.02', 4],
  ['invoice_02_multisheet.xlsx', 'MAPLELINE INDUSTRIAL SUPPLIES', 'Harborlight Food Services', 'MIS-77824', '2026-12-02', 'EUR', '603.50', '60.35', '663.85', 6],
  ['invoice_03_legacy.xls', 'SUNRIDGE ELECTRONICS', 'Westfield Learning Academy', 'SRE-2026-00931', '2026-10-19', 'GBP', '310.90', '62.18', '373.08', 4],
  ['invoice_04_csv.csv', 'ORCHARD & STONE WHOLESALE', 'Meadowbrook Retail Group', 'OSW-CSV-2026-52', '2026-12-11', 'USD', '213.10', '15.98', '229.08', 4],
];
const fixture = (name) => path.resolve('tests/fixtures/spreadsheet-originals', name);
const calculatedAmounts = {
  'invoice_01_standard.xlsx': ['65.00', '25.50', '30.00', '36.00'],
  'invoice_02_multisheet.xlsx': ['115.00', '112.80', '104.70', '68.00', '90.00', '113.00'],
};
function checkInvoice(invoice, [, supplier, customer, number, date, currency, subtotal, tax, total, count]) {
  assert.deepEqual([invoice.supplierName, invoice.customerName, invoice.invoiceNumber, invoice.invoiceDate,
    invoice.currency, invoice.subtotal, invoice.tax, invoice.total, invoice.lineItems.length],
  [supplier, customer, number, date, currency, subtotal, tax, total, count]);
}

for (const entry of cases) {
  test(`extracts original ${entry[0]}`, async () => {
    const [name] = entry;
    const bytes = await fs.readFile(fixture(name));
    if (name.endsWith('.xls')) assert.equal(bytes.subarray(0, 8).toString('hex'), 'd0cf11e0a1b11ae1');
    if (name.endsWith('.csv')) assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
    const result = await readDocument({ path: fixture(name), originalname: name });
    const invoices = extractSpreadsheetInvoices(result.sheets);
    assert.equal(invoices.length, 1);
    checkInvoice(invoices[0], entry);
    if (calculatedAmounts[name]) {
      assert.deepEqual(invoices[0].lineItems.map((item) => item.amount), calculatedAmounts[name]);
      assert(invoices[0].lineItems.every((item) => item.source.amount.kind === 'calculated' && item.source.amount.state === 'formula_uncached'));
    }
    assert.deepEqual(spreadsheetsWithoutInvoiceHeaders(result.sheets), []);
    assert(invoices[0].lineItems.every((item) => item.source.sheet && item.source.row));
    if (name.includes('multisheet')) {
      assert.deepEqual(result.sheets.map((sheet) => sheet.name), ['Invoice', 'Summary', 'Notes']);
      assert.deepEqual(invoices[0].source.summarySheets, ['Summary']);
    }
    if (name.endsWith('.csv')) assert.deepEqual(invoices[0].lineItems.map((item) => item.amount), ['63.00', '81.60', '22.50', '46.00']);
    if (name.endsWith('.xls')) assert.deepEqual(invoices[0].lineItems.map((item) => item.amount), ['139.65', '59.50', '60.00', '51.75']);
  });
}

test('keeps malformed and missing spreadsheet values null', () => {
  const rows = [
    ['Invoice Number', 'TEST-1'], ['Invoice Date', '2026-02-31'], ['Currency', 'unknown'],
    ['Item', 'Quantity', 'Unit Price', 'Line Total'], ['Widget', 'bad', 'oops', null],
    ['Subtotal', 'invalid'], ['Total', 'invalid'],
  ].map((cells, i) => ({ rowNumber: i + 1, cells }));
  const [invoice] = extractSpreadsheetInvoices([{ name: 'Invoice', rows }]);
  assert.equal(invoice.invoiceDate, null);
  assert.equal(invoice.currency, null);
  assert.equal(invoice.total, null);
  assert.equal(invoice.subtotal, null);
  assert.equal(invoice.lineItems[0].quantity, null);
  assert.equal(invoice.lineItems[0].unitPrice, null);
  assert.equal(invoice.lineItems[0].amount, null);
});

test('rejects corrupt and unsupported spreadsheet files', async () => {
  await assert.rejects(readDocument({ path: path.resolve('tests/fixtures/corrupt.xlsx'), originalname: 'corrupt.xlsx' }), /spreadsheet|signature/i);
  await assert.rejects(readDocument({ path: fixture(cases[0][0]), originalname: 'wrong.xls' }), /does not match/i);
});

test('original uploads match API and browser review', { timeout: 90000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'spreadsheet-review-'));
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const api = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, OPENAI_API_KEY: '' }, stdio: 'ignore', windowsHide: true });
  let vite;
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      try { ready = (await fetch(`${api}/api/health`)).ok; } catch {}
      if (!ready) await delay(100);
    }
    assert(ready);
    const form = new FormData();
    for (const [name] of cases) form.append('files', new Blob([await fs.readFile(fixture(name))]), name);
    const response = await fetch(`${api}/api/documents`, { method: 'POST', body: form });
    assert.equal(response.status, 202);
    const uploaded = await response.json();
    assert.equal(uploaded.length, 4);
    const documents = [];
    for (const [index, entry] of cases.entries()) {
      let doc;
      for (let i = 0; i < 100; i++) {
        doc = await fetch(`${api}/api/documents/${uploaded[index].id}`).then((r) => r.json());
        if (['completed', 'failed'].includes(doc.processingStatus)) break;
        await delay(100);
      }
      assert.equal(doc.processingStatus, 'completed');
      assert.equal(doc.status, 'needs_review');
      assert.equal(doc.invoices.length, 1);
      checkInvoice(doc.invoice, entry);
      if (calculatedAmounts[entry[0]]) {
        assert.deepEqual(doc.invoice.lineItems.map((item) => item.amount), calculatedAmounts[entry[0]]);
        assert.equal(doc.validationResults.summary.errors, 0);
        assert.equal(doc.validationResults.summary.warnings, 0);
        assert(!doc.invoiceIssues.flat().some((issue) => issue.ruleId === 'subtotal_reconciliation_mismatch'));
      }
      documents.push(doc);
    }
    const list = await fetch(`${api}/api/documents`).then((r) => r.json());
    assert.equal(list.length, 4);
    vite = await createServer({ configFile: false, server: { host: '127.0.0.1', port: 0, proxy: { '/api': api } } });
    await vite.listen();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);
    for (const [index, entry] of cases.entries()) {
      await page.getByRole('button', { name: entry[0], exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Document review' });
      const fields = [['Supplier', 1], ['Customer', 2], ['Invoice number', 3], ['Invoice date', 4], ['Currency', 5], ['Subtotal', 6], ['Tax', 7], ['Total', 8]];
      for (const [label, position] of fields) assert.equal(await dialog.getByLabel(label, { exact: true }).inputValue(), entry[position]);
      assert.equal(await dialog.getByLabel('Description', { exact: true }).count(), documents[index].invoice.lineItems.length);
      if (calculatedAmounts[entry[0]]) {
        assert.equal(await dialog.getByText('Calculated from quantity × unit price', { exact: true }).count(), calculatedAmounts[entry[0]].length);
      }
      for (const [itemIndex, item] of documents[index].invoice.lineItems.entries()) {
        for (const [label, field] of [['Description', 'description'], ['Quantity', 'quantity'], ['Unit price', 'unitPrice'], ['Amount', 'amount']]) {
          assert.equal(await dialog.getByLabel(label, { exact: true }).nth(itemIndex).inputValue(), item[field] ?? '');
        }
      }
      await dialog.getByRole('button', { name: 'Close document review' }).click();
    }
  } finally {
    await browser?.close();
    await vite?.close();
    server.kill();
    await once(server, 'exit').catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }
});
