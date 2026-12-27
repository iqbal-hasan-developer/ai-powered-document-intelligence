import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import PDFDocument from 'pdfkit';
import { extractInvoice, fillMissingInvoiceFields, mergePageInvoices } from '../server/extract.js';
import { validateInvoice } from '../server/validation.js';

const items = [
  ['A4 copier paper, 75 gsm, ream of 500', '20', '285.00', '5700.00'],
  ['Ballpoint pens, blue, box of 50', '4', '420.00', '1680.00'],
  ['Lever-arch files, A4, pack of 10', '3', '899.00', '2697.00'],
  ['Whiteboard markers, assorted, pack of 4', '6', '160.00', '960.00'],
  ['Desk organiser, mesh, black', '5', '349.00', '1745.00'],
  ['Sticky notes, 76 x 76 mm, pack of 12', '8', '240.00', '1920.00'],
];
const labeled = [
  'Supplier: Larkfield Stationers', 'Customer: Example Traders',
  'Invoice number: INV-2026-0142', 'Invoice date: 18 September 2026',
  'Due date: 18 October 2026', 'Currency: INR', 'Subtotal: ₹14,702.00',
  'GST: ₹2,646.36', 'GST rate: 18%', 'Total: ₹17,348.36', 'Line items:',
  ...items.map(([description, qty, price, amount], index) => `${index + 1}. ${description} | Qty ${qty} | Unit price ₹${price} | Amount ₹${amount}`),
].join('\n');
const pdfLines = [
  'Larkfield Stationers', 'accounts@larkfield.example', 'Tax no.: SPECIMEN-TAX-0001',
  'TAX INVOICE', 'Invoice no. INV-2026-0142', 'Invoice date 18 September 2026',
  'Due date 18 October 2026', 'BILL TO', 'Example Traders',
  '# Description Qty Unit price Amount',
  ...items.map(([description, qty, price, amount], index) => `${index + 1} ${description} ${qty} INR${price} INR${amount}`),
  'Subtotal INR14,702.00', 'GST at 18% INR2,646.36', 'Total due INR17,348.36',
].join('\n');

function checkInvoice(invoice) {
  assert.equal(invoice.invoiceNumber, 'INV-2026-0142');
  assert.equal(invoice.invoiceDate, '2026-09-18');
  assert.equal(invoice.supplierName, 'Larkfield Stationers');
  assert.equal(invoice.customerName, 'Example Traders');
  assert.equal(invoice.currency, 'INR');
  assert.equal(invoice.subtotal, '14702.00');
  assert.equal(invoice.tax, '2646.36');
  assert.equal(invoice.total, '17348.36');
  assert.deepEqual(invoice.lineItems.map(({ description, quantity, unitPrice, amount }) => [description, quantity, unitPrice, amount]), items);
  assert.equal(invoice.lineItems.reduce((sum, item) => sum + Number(item.amount), 0), 14702);
  assert.equal(Math.round((Number(invoice.subtotal) + Number(invoice.tax)) * 100), 1734836);
  assert.deepEqual(validateInvoice(invoice), []);
}

test('extracts the labeled fixture and the digital PDF layout without inventing values', () => {
  checkInvoice(extractInvoice(labeled));
  const pages = [{ page: 1, text: pdfLines }];
  checkInvoice(mergePageInvoices(pages));
  const filled = fillMissingInvoiceFields({ supplierName: 'Provider value', lineItems: [] }, pages);
  assert.equal(filled.supplierName, 'Provider value');
  assert.equal(filled.total, '17348.36');
  assert.equal(filled.lineItems[0].source.page, 1);
  assert.equal(extractInvoice('Unrelated text').supplierName, null);
  checkInvoice(mergePageInvoices([{ page: 1, text: pdfLines.replace('Example Traders', 'Example Traders (fictional)') + '\nSPECIMEN - fictional document' }]));
});

test('persists and exposes the digital invoice with completed processing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-invoice-'));
  const portServer = net.createServer();
  portServer.listen(0, '127.0.0.1');
  await once(portServer, 'listening');
  const port = portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
  const server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, OPENAI_API_KEY: '' },
    stdio: 'ignore', windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      try { ready = (await fetch(`${base}/api/health`)).ok; } catch {}
      if (!ready) await delay(100);
    }
    assert(ready, 'API did not start');
    const pdf = new PDFDocument({ margin: 36, size: 'A4' });
    const chunks = [];
    pdf.on('data', (chunk) => chunks.push(chunk));
    const finished = once(pdf, 'end');
    pdf.fontSize(9).text(pdfLines, { lineBreak: true });
    pdf.end();
    await finished;
    const form = new FormData();
    form.append('files', new Blob([Buffer.concat(chunks)], { type: 'application/pdf' }), 'invoice.pdf');
    const upload = await fetch(`${base}/api/documents`, { method: 'POST', body: form });
    assert.equal(upload.status, 202);
    const [created] = await upload.json();
    let result;
    for (let i = 0; i < 100; i++) {
      result = await fetch(`${base}/api/documents/${created.id}`).then((response) => response.json());
      if (['completed', 'failed'].includes(result.processingStatus)) break;
      await delay(100);
    }
    assert.equal(result.status, 'needs_review');
    assert.equal(result.processingStatus, 'completed');
    assert.equal(result.processingHistory.at(-1).status, 'completed');
    assert.equal(result.extractionMethod, 'rules');
    assert.equal(result.extractionMetadata.pages[0].source, 'digital');
    assert.equal(result.validationResults.summary.errors, 0);
    assert.equal(result.validationResults.summary.warnings, 0);
    checkInvoice(result.invoice);
    const stored = JSON.parse(await fs.readFile(path.join(dir, 'documents.json'), 'utf8')).find((doc) => doc.id === created.id);
    checkInvoice(stored.invoice);
    assert.equal(stored.processingStatus, 'completed');
    assert.deepEqual(stored.invoice, result.invoice);
    assert.deepEqual(result.invoice.source.pages, [1]);
  } finally {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('repairs a stale processing badge when the last event confirms completion', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-status-'));
  try {
    await fs.writeFile(path.join(dir, 'documents.json'), JSON.stringify([
      { id: 'completed', status: 'processing', processingStatus: 'completed', processingHistory: [{ status: 'completed' }] },
      { id: 'interrupted', status: 'processing', processingStatus: 'processing', processingHistory: [{ status: 'processing' }] },
    ]));
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', "import { recoverInterruptedDocuments } from './server/store.js'; await recoverInterruptedDocuments();"], {
      env: { ...process.env, DATA_DIR: dir },
    });
    const stored = JSON.parse(await fs.readFile(path.join(dir, 'documents.json'), 'utf8'));
    assert.equal(stored[0].status, 'needs_review');
    assert.equal(stored[0].processingStatus, 'completed');
    assert.equal(stored[1].status, 'failed');
    assert.equal(stored[1].processingStatus, 'failed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
