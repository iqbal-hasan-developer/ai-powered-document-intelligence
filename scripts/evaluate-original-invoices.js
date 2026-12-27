import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

// This benchmark uses an isolated API data directory and the supplied originals.
const dataset = JSON.parse(await fs.readFile('evaluation/original-invoices.json', 'utf8'));
const fixtureDir = path.resolve('tests/fixtures/spreadsheet-originals');
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-evaluation-'));
const socket = net.createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const server = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: '' },
  stdio: 'ignore',
  windowsHide: true,
});
const base = `http://127.0.0.1:${port}`;
const results = [];
try {
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    try { ready = (await fetch(`${base}/api/health`)).ok; } catch {}
    if (!ready) await delay(100);
  }
  if (!ready) throw new Error('Evaluation API did not start.');
  const form = new FormData();
  for (const entry of dataset.documents) {
    form.append('files', new Blob([await fs.readFile(path.join(fixtureDir, entry.file))]), entry.file);
  }
  const started = performance.now();
  const response = await fetch(`${base}/api/documents`, { method: 'POST', body: form });
  if (response.status !== 202) throw new Error(`Upload returned HTTP ${response.status}.`);
  const uploads = await response.json();
  for (const entry of dataset.documents) {
    const upload = uploads.find((item) => item.filename === entry.file);
    if (!upload?.id) throw new Error(`Missing upload response for ${entry.file}.`);
    let doc;
    for (let i = 0; i < 300; i++) {
      const res = await fetch(`${base}/api/documents/${upload.id}`);
      if (!res.ok) throw new Error(`Document lookup returned HTTP ${res.status}.`);
      doc = await res.json();
      if (['completed', 'failed'].includes(doc.processingStatus)) break;
      await delay(100);
    }
    const invoice = doc?.invoice || {};
    const expected = entry.expected;
    const fields = Object.keys(expected).filter((key) => !['lineItemCount', 'lineAmounts'].includes(key));
    const correct = fields.filter((key) => invoice[key] === expected[key]);
    const countMatches = (invoice.lineItems?.length ?? 0) === expected.lineItemCount;
    const amountsMatch = !expected.lineAmounts || JSON.stringify((invoice.lineItems || []).map((item) => item.amount)) === JSON.stringify(expected.lineAmounts);
    const complete = doc?.processingStatus === 'completed' && doc.invoices?.length === 1;
    results.push({
      file: entry.file,
      processingStatus: doc?.processingStatus,
      labeledFields: fields.length,
      correctFields: correct.length,
      mismatchedFields: fields.filter((key) => !correct.includes(key)),
      lineItemCountMatches: countMatches,
      lineAmountsMatch: expected.lineAmounts ? amountsMatch : null,
      documentExtractionSuccess: complete && correct.length === fields.length && countMatches && amountsMatch,
      elapsedFromBatchUploadMs: Math.round(performance.now() - started),
    });
  }
  const labeledFields = results.reduce((sum, item) => sum + item.labeledFields, 0);
  const correctFields = results.reduce((sum, item) => sum + item.correctFields, 0);
  const successes = results.filter((item) => item.documentExtractionSuccess).length;
  console.log(JSON.stringify({
    scope: 'Four user-labeled original spreadsheet uploads; local extraction, no live provider',
    labeledFields, correctFields, exactFieldAccuracy: correctFields / labeledFields,
    documents: results.length, successes, failures: results.length - successes,
    documentExtractionSuccessRate: successes / results.length,
    documentExtractionFailureRate: (results.length - successes) / results.length,
    timingNote: 'Elapsed from batch upload start to observed terminal response, including queue wait and polling.',
    results,
    isolatedDataDirectory: dataDir,
  }, null, 2));
} finally {
  server.kill();
  if (server.exitCode == null && server.signalCode == null) await once(server, 'exit');
}
