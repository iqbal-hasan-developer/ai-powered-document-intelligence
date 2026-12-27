import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { extractInvoice } from '../server/extract.js';

const images = [
  ['invoice_01_clean.png', 'RIVERSTONE OFFICE SUPPLIES', 'Harbour View Trading Ltd'],
  ['invoice_02_scanned.jpg', 'GREENFIELD PACKAGING CO.', 'Oak & Elm Catering Services'],
  ['invoice_03_multiline.png', 'NORTHSTAR IT SOLUTIONS', 'Brightpath Learning Centre'],
  ['invoice_04_lowcontrast.jpg', 'GREENFIELD PACKAGING CO.', 'Oak & Elm Catering Services'],
];

test('OCR role labels ignore references and preserve billing blocks', () => {
  for (const label of ['BILL TO', 'CUSTOMER', 'SOLD TO', 'INVOICE TO', 'BUYER', 'ACCOUNTS PAYABLE']) {
    for (const separator of [': ', '\n']) {
      const result = extractInvoice('Supplier: Example Supply Ltd\n' + label + separator + 'Harbor Goods Ltd\n12 Market Road\nCustomer reference: REF-1\nPayment details\nFrom: Example Bank', [], { ocr: true });
      assert.equal(result.supplierName, 'Example Supply Ltd', label);
      assert.equal(result.customerName, 'Harbor Goods Ltd', label);
    }
  }
  const missing = extractInvoice('INVOICE\nBILL TO\nShip to: Warehouse Ltd\nPayment details\nSupplier: Example Bank', [], { ocr: true, headerOcr: { source: 'image_header', text: 'INVOICE', confidence: 90 } });
  assert.equal(missing.supplierName, null);
  assert.equal(missing.customerName, null);
  assert(missing.uncertainFields.includes('supplierName'));
  assert(missing.uncertainFields.includes('customerName'));
  const weak = extractInvoice('Invoice number A-1\n12 Market Road\nVAT No: 123', [], { ocr: true, headerOcr: { source: 'image_header', text: 'EXAMPLE SUPPLY LTD\nINVOICE', confidence: 30 } });
  assert.equal(weak.supplierName, null);
});

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('original invoice images pass fresh upload, OCR, API and browser review', { timeout: 180000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-image-e2e-'));
  const port = await freePort();
  const api = 'http://127.0.0.1:' + port;
  const backend = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, OPENAI_API_KEY: '' },
    stdio: 'ignore', windowsHide: true,
  });
  let vite;
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      try { ready = (await fetch(api + '/api/health')).ok; } catch {}
      if (!ready) await delay(100);
    }
    assert(ready, 'API did not start');
    for (const [filename, supplier, customer] of images) {
      const bytes = await fs.readFile(new URL('./fixtures/invoice-images/' + filename, import.meta.url));
      const form = new FormData();
      form.append('files', new Blob([bytes], { type: filename.endsWith('.png') ? 'image/png' : 'image/jpeg' }), filename);
      const response = await fetch(api + '/api/documents', { method: 'POST', body: form });
      assert.equal(response.status, 202);
      const [created] = await response.json();
      let doc;
      for (let i = 0; i < 600; i++) {
        doc = await fetch(api + '/api/documents/' + created.id).then((r) => r.json());
        if (!['queued', 'processing'].includes(doc.processingStatus)) break;
        await delay(200);
      }
      assert.equal(doc.processingStatus, 'completed', filename);
      assert.equal(doc.invoice.supplierName, supplier, filename);
      assert.equal(doc.invoice.customerName, customer, filename);
      assert.equal(doc.extractionMetadata.pages[0].headerOcr.source, 'image_header');
      assert.deepEqual(doc.invoice.source.pages, [1]);
      assert(!doc.invoice.uncertainFields.includes('supplierName'));
      assert(!doc.invoice.uncertainFields.includes('customerName'));
    }
    vite = await createServer({ configFile: false, server: { host: '127.0.0.1', port: 0, proxy: { '/api': api } } });
    await vite.listen();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + vite.httpServer.address().port);
    for (const [filename, supplier, customer] of images) {
      await page.getByRole('button', { name: filename, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Document review' });
      assert.equal(await dialog.getByLabel('Supplier', { exact: true }).inputValue(), supplier);
      assert.equal(await dialog.getByLabel('Customer', { exact: true }).inputValue(), customer);
      await page.keyboard.press('Escape');
      if (await dialog.isVisible()) await dialog.getByRole('button', { name: /close/i }).click();
    }
  } finally {
    await browser?.close();
    await vite?.close();
    const exited = once(backend, 'exit').catch(() => {});
    backend.kill();
    await Promise.race([exited, delay(1500)]);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
