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

test('an OCR worker initialization timeout fails one job and the queue processes the next document', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-deadline-queue-'));
  const port = await freePort();
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: '', OCR_TIMEOUT_MS: '1', MAX_DOCUMENT_OCR_MS: '1000' },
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
      await delay(50);
    }
    assert(ready, `API did not start. ${logs}`);
    const form = new FormData();
    form.append('files', new Blob([await fs.readFile(path.resolve('tests/fixtures/scanned.pdf'))], { type: 'application/pdf' }), 'timeout-scan.pdf');
    form.append('files', new Blob(['Invoice No,Date,Supplier,Total\nAFTER-TIMEOUT,2026-12-24,Demo Vendor,30.00\n'], { type: 'text/csv' }), 'after-timeout.csv');
    const upload = await fetch(`${base}/api/documents`, { method: 'POST', body: form });
    assert.equal(upload.status, 202);
    const [timedOut, next] = await upload.json();
    let timedOutDoc; let nextDoc;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      timedOutDoc = await fetch(`${base}/api/documents/${timedOut.id}`).then((response) => response.json());
      nextDoc = await fetch(`${base}/api/documents/${next.id}`).then((response) => response.json());
      if (timedOutDoc.processingStatus === 'failed' && nextDoc.processingStatus === 'completed') break;
      await delay(50);
    }
    assert.equal(timedOutDoc.processingStatus, 'failed');
    assert.equal(timedOutDoc.processingProgress.phase, 'failed');
    assert.equal(nextDoc.processingStatus, 'completed');
    assert.equal(nextDoc.invoice.invoiceNumber, 'AFTER-TIMEOUT');
    assert.equal(server.exitCode, null);
  } finally {
    server.kill();
    await once(server, 'exit').catch(() => {});
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
