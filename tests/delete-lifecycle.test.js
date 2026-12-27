import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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

async function getDocument(base, id) {
  const response = await fetch(`${base}/api/documents/${id}`);
  return { response, doc: response.ok ? await response.json() : null };
}

test('deletion rejects queued and processing documents and removes completed and failed records consistently', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-delete-'));
  const sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-delete-source-'));
  const providerShim = path.join(sourceDir, 'provider-shim.mjs');
  await fs.writeFile(providerShim, `const originalFetch = globalThis.fetch; globalThis.fetch = async (url, options) => { const address = String(url); if (!address.includes('api.openai.com/v1/')) return originalFetch(url, options); if (address.endsWith('/chat/completions')) { await new Promise((resolve) => setTimeout(resolve, 1400)); const invoice = { invoiceNumber: 'DELETE-PDF', invoiceDate: '2026-12-24', supplierName: 'Cedar Works', customerName: 'Harbor Office', subtotal: '100.00', tax: '5.00', total: '105.00', currency: 'USD', lineItems: [], uncertainFields: [] }; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(invoice) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }); } return new Response(JSON.stringify({ data: [{ embedding: [0.5, 0.5] }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }); };`, 'utf8');
  const port = await freePort();
  const server = spawn(process.execPath, ['--import', pathToFileURL(providerShim).href, 'server/index.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: 'test-key' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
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
    form.append('files', new Blob([await fs.readFile(path.resolve('tests/fixtures/digital.pdf'))], { type: 'application/pdf' }), 'delete-processing.pdf');
    form.append('files', new Blob(['Invoice No,Date,Supplier,Total\nDELETE-OK,2026-12-24,Demo Vendor,15.00\n'], { type: 'text/csv' }), 'delete-completed.csv');
    form.append('files', new Blob([await fs.readFile(path.resolve('tests/fixtures/corrupt.pdf'))], { type: 'application/pdf' }), 'delete-failed.pdf');
    const upload = await fetch(`${base}/api/documents`, { method: 'POST', body: form });
    assert.equal(upload.status, 202);
    const [processingUpload, completedUpload, failedUpload] = await upload.json();

    let processingDoc;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      processingDoc = (await getDocument(base, processingUpload.id)).doc;
      if (processingDoc?.processingStatus === 'processing') break;
      await delay(10);
    }
    assert.equal(processingDoc.processingStatus, 'processing');
    const queuedDoc = (await getDocument(base, completedUpload.id)).doc;
    assert.equal(queuedDoc.processingStatus, 'queued');

    const rejectedProcessingDelete = await fetch(`${base}/api/documents/${processingUpload.id}`, { method: 'DELETE' });
    assert.equal(rejectedProcessingDelete.status, 409);
    assert.match((await rejectedProcessingDelete.json()).error, /queued or processing/);
    const rejectedQueuedDelete = await fetch(`${base}/api/documents/${completedUpload.id}`, { method: 'DELETE' });
    assert.equal(rejectedQueuedDelete.status, 409);
    assert.equal((await fs.readdir(path.join(dataDir, 'uploads'))).length, 3);

    let completedDoc; let failedDoc;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      completedDoc = (await getDocument(base, completedUpload.id)).doc;
      failedDoc = (await getDocument(base, failedUpload.id)).doc;
      if (completedDoc?.processingStatus === 'completed' && failedDoc?.processingStatus === 'failed') break;
      await delay(50);
    }
    assert.equal(completedDoc.processingStatus, 'completed');
    assert.equal(failedDoc.processingStatus, 'failed');
    assert.equal((await getDocument(base, processingUpload.id)).doc.processingStatus, 'completed');

    for (const document of [processingUpload, completedUpload, failedUpload]) {
      assert.equal((await fetch(`${base}/api/documents/${document.id}`, { method: 'DELETE' })).status, 204);
      assert.equal((await getDocument(base, document.id)).response.status, 404);
    }
    await delay(100);
    for (const document of [processingUpload, completedUpload, failedUpload]) {
      assert.equal((await getDocument(base, document.id)).response.status, 404);
    }
    assert.equal((await fs.readdir(path.join(dataDir, 'uploads'))).length, 0);
  } finally {
    const exited = once(server, 'exit').catch(() => []);
    server.kill();
    await Promise.race([exited, delay(1000)]);
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.rm(sourceDir, { recursive: true, force: true });
  }
});
