import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('keeps the document API contract for upload, multirow extraction, correction, search, and delete', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-api-'));
  const port = await freePort();
  const server = spawn(process.execPath, ['server/index.js'], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let logs = '';
  server.stdout.on('data', (chunk) => { logs += chunk.toString(); });
  server.stderr.on('data', (chunk) => { logs += chunk.toString(); });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (server.exitCode !== null) throw new Error(`API exited early: ${logs}`);
      try { ready = (await fetch(`${base}/api/health`)).ok; } catch {}
      if (ready) break;
      await delay(100);
    }
    assert(ready, `API did not start. ${logs}`);
    const form = new FormData();
    form.append('files', new Blob(['Invoice No,Date,Supplier,Customer,Subtotal,Tax,Total,Currency\nAPI-001,2026-12-18,Demo Vendor,Demo Buyer,100.00,5.00,105.00,USD\nAPI-002,2026-12-19,Other Vendor,Demo Buyer,50.00,5.00,55.00,USD\n'], { type: 'text/csv' }), 'api-invoices.csv');
    form.append('files', new Blob([await fs.readFile(path.resolve('tests/fixtures/corrupt.pdf'))], { type: 'application/pdf' }), 'corrupt.pdf');
    const uploaded = await fetch(`${base}/api/documents`, { method: 'POST', body: form });
    assert.equal(uploaded.status, 202);
    const [created, failedUpload] = await uploaded.json();
    assert(created.id);
    let document;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const response = await fetch(`${base}/api/documents/${created.id}`);
      document = await response.json();
      if (document.status === 'needs_review') break;
      await delay(100);
    }
    assert.equal(document.status, 'needs_review');
    assert.equal(document.processingStatus, 'completed');
    assert(document.processingHistory.some((item) => item.status === 'completed'));
    let failedDocument;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      failedDocument = await fetch(`${base}/api/documents/${failedUpload.id}`).then((response) => response.json());
      if (failedDocument.processingStatus === 'failed') break;
      await delay(100);
    }
    assert.equal(failedDocument.processingStatus, 'failed');
    assert.match(failedDocument.error, /valid and supported/);
    assert.equal((await fetch(`${base}/api/documents/${failedUpload.id}/reprocess`, { method: 'POST' })).status, 202);
    assert((await fetch(`${base}/api/documents/${failedUpload.id}`).then((response) => response.json())).processingHistory.some((item) => item.retry));
    assert.equal(document.invoice.invoiceNumber, 'API-001');
    assert.equal(document.invoices.length, 2);
    assert.equal(document.invoices[1].invoiceNumber, 'API-002');
    assert.equal(document.extractionMetadata.sheets[0].name, 'Sheet1');
    assert.equal(typeof document.rawText, 'string');
    const saved = await fetch(`${base}/api/documents/${created.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoiceIndex: 1, invoice: { total: '56.00' } }) });
    assert.equal(saved.status, 200);
    const corrected = await saved.json();
    assert.equal(corrected.invoice.invoiceNumber, 'API-001');
    assert.equal(corrected.invoices[1].total, '56.00');
    assert.equal(corrected.status, 'needs_review');
    const searched = await fetch(`${base}/api/documents?q=API-002&status=needs_review`).then((response) => response.json());
    assert.equal(searched.length, 1);
    assert.equal(searched[0].id, created.id);
    const pagedResponse = await fetch(`${base}/api/documents?invoiceNumber=API-002&page=1&limit=1`);
    assert.equal(pagedResponse.headers.get('x-total-count'), '1');
    assert.equal(pagedResponse.headers.get('x-search-mode'), 'keyword');
    assert.equal((await pagedResponse.json())[0].id, created.id);
    const semanticUnavailable = await fetch(`${base}/api/documents?q=API-002&searchMode=semantic`);
    assert.equal(semanticUnavailable.headers.get('x-search-mode'), 'keyword');
    assert.equal((await fetch(`${base}/api/documents?page=0`)).status, 400);
    assert.equal((await fetch(`${base}/api/documents?searchMode=unknown`)).status, 400);
    assert.equal((await fetch(`${base}/api/documents/${created.id}`, { method: 'DELETE' })).status, 204);
    assert.equal((await fetch(`${base}/api/documents/${failedUpload.id}`, { method: 'DELETE' })).status, 204);
    assert.equal((await fetch(`${base}/api/documents/${created.id}`)).status, 404);
    assert.equal(await fs.readdir(path.join(dataDir, 'uploads')).then((files) => files.length), 0);
  } finally {
    const exited = once(server, 'exit').catch(() => []);
    server.kill();
    await Promise.race([exited, delay(1000)]);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
