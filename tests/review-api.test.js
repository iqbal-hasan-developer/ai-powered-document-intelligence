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
  const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForDocument(base, id) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await fetch(`${base}/api/documents/${id}`);
    if (!response.ok) throw new Error(`Document fetch failed: ${response.status}`);
    const document = await response.json();
    if (!['queued', 'processing'].includes(document.status)) return document;
    await delay(100);
  }
  throw new Error('Document processing did not finish.');
}

test('API validates invoices, reports duplicates, persists comparisons, and enforces review overrides with correction history', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-review-api-'));
  const port = await freePort();
  const server = spawn(process.execPath, ['server/index.js'], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let logs = ''; server.stdout.on('data', (chunk) => { logs += chunk.toString(); }); server.stderr.on('data', (chunk) => { logs += chunk.toString(); });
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

    const csv = `Invoice Number,Date,Supplier,Customer,Subtotal,Tax,Total,Currency,Item,Quantity,Unit Price,Line Amount\nREVIEW-001,2026-12-18,Northwind Supply,Harbor Office,200.00,10.00,210.00,USD,Paper,2,100.00,200.00\n`;
    const form = new FormData();
    form.append('files', new Blob([csv], { type: 'text/csv' }), 'review-a.csv');
    form.append('files', new Blob([csv], { type: 'text/csv' }), 'review-b.csv');
    const pdfA = await fs.readFile(path.resolve('tests/fixtures/digital.pdf'));
    const pdfB = await fs.readFile(path.resolve('tests/fixtures/digital-multipage.pdf'));
    const spreadsheet = await fs.readFile(path.resolve('tests/fixtures/multiple.xlsx'));
    form.append('files', new Blob([pdfA], { type: 'application/pdf' }), 'invoice-a.pdf');
    form.append('files', new Blob([pdfB], { type: 'application/pdf' }), 'invoice-b.pdf');
    form.append('files', new Blob([spreadsheet], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'invoices.xlsx');
    const upload = await fetch(`${base}/api/documents`, { method: 'POST', body: form });
    assert.equal(upload.status, 202);
    const uploaded = await upload.json();
    const docs = await Promise.all(uploaded.map((item) => waitForDocument(base, item.id)));
    const [reviewA, reviewB, pdfDocA, pdfDocB, sheetDoc] = docs;
    assert.equal(reviewA.reviewStatus, 'pending');
    assert.equal(reviewA.storagePath, undefined);
    assert.equal(reviewA.documentType, 'spreadsheet');
    const pending = await fetch(`${base}/api/documents?reviewStatus=pending`).then((response) => response.json());
    assert(pending.some((doc) => doc.id === reviewA.id));
    assert.equal((await fetch(`${base}/api/documents?reviewStatus=unknown`)).status, 400);

    const validateResponse = await fetch(`${base}/api/documents/${reviewA.id}/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requiredFields: ['invoiceNumber', 'supplierName', 'total'], roundingTolerance: 0.03 }) });
    assert.equal(validateResponse.status, 200);
    const validation = await validateResponse.json();
    assert.equal(validation.documentId, reviewA.id);
    assert.equal(validation.summary.errors, 0);
    assert.equal(validation.invoiceResults[0].results.every((item) => 'sourceDocumentId' in item), true);
    const retrievedValidation = await fetch(`${base}/api/documents/${reviewA.id}/validation`).then((response) => response.json());
    assert.equal(retrievedValidation.generatedAt, validation.generatedAt);
    assert.equal((await fetch(`${base}/api/documents/bad/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
    assert.equal((await fetch(`${base}/api/documents/${reviewA.id}/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requiredFields: ['path'] }) })).status, 400);

    const duplicates = await fetch(`${base}/api/duplicates?documentId=${reviewA.id}`).then((response) => response.json());
    const exactDuplicate = duplicates.duplicates.find((item) => item.documents.some((source) => source.documentId === reviewA.id) && item.documents.some((source) => source.documentId === reviewB.id));
    assert(exactDuplicate);
    assert.equal(exactDuplicate.type, 'exact');

    const pdfComparisonResponse = await fetch(`${base}/api/comparisons/pdf-pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leftDocumentIds: [pdfDocA.id], rightDocumentIds: [pdfDocB.id] }) });
    assert.equal(pdfComparisonResponse.status, 201);
    const pdfComparison = await pdfComparisonResponse.json();
    assert.equal(pdfComparison.type, 'pdf-pdf');
    assert.equal(pdfComparison.sourceDocuments.length, 2);
    const sheetComparisonResponse = await fetch(`${base}/api/comparisons/pdf-spreadsheet`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pdfDocumentIds: [pdfDocA.id], spreadsheetDocumentIds: [sheetDoc.id] }) });
    assert.equal(sheetComparisonResponse.status, 201);
    const sheetComparison = await sheetComparisonResponse.json();
    assert.equal(sheetComparison.type, 'pdf-spreadsheet');
    const persisted = JSON.parse(await fs.readFile(path.join(dataDir, 'comparisons.json'), 'utf8'));
    assert(persisted.some((item) => item.id === sheetComparison.id));
    const retrievedComparison = await fetch(`${base}/api/comparisons/${sheetComparison.id}`).then((response) => response.json());
    assert.equal(retrievedComparison.id, sheetComparison.id);
    assert.equal((await fetch(`${base}/api/comparisons/not-a-comparison`)).status, 400);
    assert.equal((await fetch(`${base}/api/comparisons/pdf-pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leftDocumentIds: [reviewA.id], rightDocumentIds: [pdfDocA.id] }) })).status, 400);

    const enteringReview = await fetch(`${base}/api/documents/${reviewA.id}/review-status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewStatus: 'in_review' }) });
    assert.equal(enteringReview.status, 200);
    const correction = await fetch(`${base}/api/documents/${reviewA.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice: { total: '220.00' }, reason: 'Corrected from source image' }) });
    assert.equal(correction.status, 200);
    const incorrect = await correction.json();
    assert.equal(incorrect.reviewStatus, 'needs_attention');
    assert(incorrect.issues.some((item) => item.code === 'amount_mismatch'));
    assert.equal(incorrect.correctionHistory.at(-1).previousValue, '210.00');
    assert.equal(incorrect.correctionHistory.at(-1).updatedValue, '220.00');
    assert.equal(incorrect.correctionHistory.at(-1).reviewerId, null);
    const source = incorrect.invoice.lineItems[0].source;
    assert.deepEqual(source, { sheet: 'Sheet1', row: 2 });
    const lineCorrection = await fetch(`${base}/api/documents/${reviewA.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice: { lineItems: [{ description: 'Recycled paper', quantity: '2', unitPrice: '100.00', amount: '200.00' }] }, reason: 'Verified line against source' }) });
    assert.equal(lineCorrection.status, 200);
    const correctedLine = await lineCorrection.json();
    assert.deepEqual(correctedLine.invoice.lineItems[0].source, source);
    assert.equal(correctedLine.correctionHistory.find((item) => item.field === 'lineItems.0.description').previousValue, 'Paper');
    assert.equal(correctedLine.correctionHistory.find((item) => item.field === 'lineItems.0.description').updatedValue, 'Recycled paper');
    const emptySourceCorrection = await fetch(`${base}/api/documents/${reviewA.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice: { lineItems: [{ description: 'Recycled paper', quantity: '2', unitPrice: '100.00', amount: '200.00', source: {} }] } }) });
    assert.equal(emptySourceCorrection.status, 200);
    assert.deepEqual((await emptySourceCorrection.json()).invoice.lineItems[0].source, source);
    const modifiedSourceCorrection = await fetch(`${base}/api/documents/${reviewA.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice: { lineItems: [{ description: 'Recycled paper', source: { sheet: 'Other', row: 99 } }] } }) });
    assert.equal(modifiedSourceCorrection.status, 400);
    const rerun = await fetch(`${base}/api/documents/${reviewA.id}/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(rerun.status, 200);
    assert.equal((await rerun.json()).summary.errors, 1);
    assert.equal((await fetch(`${base}/api/documents/${reviewA.id}/review-status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewStatus: 'reviewed' }) })).status, 409);
    const override = await fetch(`${base}/api/documents/${reviewA.id}/review-status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewStatus: 'reviewed', overrideReason: 'Approved after manual source review' }) });
    assert.equal(override.status, 200);
    assert.equal((await override.json()).reviewStatus, 'reviewed');
    assert.equal((await fetch(`${base}/api/documents/${reviewA.id}/history`).then((response) => response.json())).reviewStatusHistory.at(-1).overrideReason, 'Approved after manual source review');

    const corrected = await fetch(`${base}/api/documents/${reviewA.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice: { total: '210.00' }, reason: 'Verified against source' }) });
    const fixed = await corrected.json();
    assert.equal(fixed.reviewStatus, 'pending');
    assert.equal(fixed.invoice.total, '210.00');
    assert.equal(fixed.correctionHistory.length, 3);
    const totalCorrection = fixed.correctionHistory.filter((item) => item.field === 'total').at(-1);
    assert.equal(totalCorrection.previousValue, '220.00');
    assert.equal(totalCorrection.updatedValue, '210.00');
    assert.equal(totalCorrection.reason, 'Verified against source');
    assert.equal((await fetch(`${base}/api/documents/${reviewB.id}`).then((response) => response.json())).invoice.total, '210.00');
    const reviewed = await fetch(`${base}/api/documents/${reviewA.id}/review-status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewStatus: 'reviewed' }) });
    assert.equal(reviewed.status, 200);
    assert.equal((await reviewed.json()).reviewStatus, 'reviewed');
  } finally {
    const exited = once(server, 'exit').catch(() => []); server.kill(); await Promise.race([exited, delay(1000)]);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
