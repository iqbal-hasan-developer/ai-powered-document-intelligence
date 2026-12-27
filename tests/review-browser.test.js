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

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('Save review persists corrections and status, reports validation errors, and survives refresh', { timeout: 60000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-review-browser-'));
  const port = await freePort();
  const api = `http://127.0.0.1:${port}`;
  const backend = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, OPENAI_API_KEY: '' },
    stdio: 'ignore', windowsHide: true,
  });
  let vite;
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      try { ready = (await fetch(`${api}/api/health`)).ok; } catch {}
      if (!ready) await delay(100);
    }
    assert(ready, 'API did not start');
    const csv = 'Invoice Number,Date,Supplier,Customer,Subtotal,Tax,Total,Currency,Item,Quantity,Unit Price,Line Amount\nREV-UI-1,2026-12-18,Northwind Supply,Harbor Office,200.00,10.00,210.00,USD,Paper,2,100.00,200.00\n';
    const form = new FormData();
    form.append('files', new Blob([csv], { type: 'text/csv' }), 'review-browser.csv');
    const uploaded = await fetch(`${api}/api/documents`, { method: 'POST', body: form }).then((r) => r.json());
    const id = uploaded[0].id;
    let document;
    for (let i = 0; i < 100; i++) {
      document = await fetch(`${api}/api/documents/${id}`).then((r) => r.json());
      if (document.processingStatus === 'completed') break;
      await delay(100);
    }
    assert.equal(document.processingStatus, 'completed');
    vite = await createServer({ configFile: false, server: { host: '127.0.0.1', port: 0, proxy: { '/api': api } } });
    await vite.listen();
    const url = `http://127.0.0.1:${vite.httpServer.address().port}`;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const requests = [];
    page.on('request', (request) => {
      if (request.method() === 'PATCH') requests.push({ url: request.url(), body: request.postDataJSON() });
    });
    await page.goto(url);
    await page.getByRole('button', { name: 'review-browser.csv', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Document review' });
    const status = dialog.getByLabel('Review status');
    const save = dialog.getByRole('button', { name: 'Save review' });
    assert.equal(await save.isDisabled(), true);
    await status.selectOption('in_review');
    await page.route('**/review-status', (route) => route.fulfill({ status: 503, json: { error: 'Review temporarily unavailable.' } }), { times: 1 });
    await save.click();
    await dialog.getByRole('alert').filter({ hasText: 'Review temporarily unavailable.' }).waitFor();
    assert.equal(await status.inputValue(), 'in_review');
    assert.equal(await save.isEnabled(), true);
    await page.route('**/review-status', async (route) => { await delay(350); await route.continue(); }, { times: 1 });
    const beforeRetry = requests.length;
    await save.click();
    const saving = dialog.getByRole('button', { name: 'Saving…' });
    await saving.waitFor();
    assert.equal(await saving.isDisabled(), true);
    await saving.evaluate((button) => { button.click(); button.click(); });
    await dialog.getByRole('status').filter({ hasText: 'Review saved.' }).waitFor();
    assert.equal(requests.length, beforeRetry + 1);
    assert.equal(await dialog.getByRole('button', { name: 'Saved' }).isDisabled(), true);
    assert.deepEqual(requests.at(-1).body, { reviewStatus: 'in_review' });
    assert(new URL(requests.at(-1).url).pathname.endsWith(`/documents/${id}/review-status`));
    await status.selectOption('needs_attention');
    assert.equal(await save.isEnabled(), true);
    await save.click();
    await dialog.getByRole('status').filter({ hasText: 'Review saved.' }).waitFor();
    await dialog.getByLabel('Total', { exact: true }).fill('220.00');
    await status.selectOption('reviewed');
    await save.click();
    await dialog.getByRole('alert').filter({ hasText: 'Unresolved validation errors' }).waitFor();
    assert.match(await dialog.getByRole('alert').innerText(), /differs from total|differs from total 220|Subtotal plus tax/i);
    assert.equal(requests.at(-2).body.invoice.total, '220.00');
    assert.equal(requests.at(-2).body.invoiceIndex, 0);
    assert.deepEqual(requests.at(-1).body, { reviewStatus: 'reviewed' });
    await dialog.getByLabel('Total', { exact: true }).fill('210.00');
    await page.route(`**/api/documents/${id}`, (route) => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 503, json: { error: 'Correction save failed.' } }) : route.continue(), { times: 1 });
    await save.click();
    await dialog.getByRole('alert').filter({ hasText: 'Correction save failed.' }).waitFor();
    assert.equal(await dialog.getByLabel('Total', { exact: true }).inputValue(), '210.00');
    assert.equal(await save.isEnabled(), true);
    await save.click();
    await dialog.getByRole('status').filter({ hasText: 'Review saved.' }).waitFor();
    assert.equal(await status.inputValue(), 'reviewed');
    await page.reload();
    await page.getByRole('button', { name: 'review-browser.csv', exact: true }).click();
    assert.equal(await dialog.getByLabel('Review status').inputValue(), 'reviewed');
    assert.equal(await dialog.getByRole('button', { name: 'Saved' }).isDisabled(), true);
    await dialog.getByText('in review', { exact: true }).waitFor();
    const stored = JSON.parse(await fs.readFile(path.join(dir, 'documents.json'), 'utf8')).find((doc) => doc.id === id);
    assert.equal(stored.reviewStatus, 'reviewed');
    assert.equal(stored.status, 'reviewed');
    assert.equal(stored.invoice.total, '210.00');
    assert.deepEqual(stored.reviewStatusHistory.map((entry) => entry.reviewStatus), ['in_review', 'needs_attention', 'reviewed']);
    assert(stored.correctionHistory.some((entry) => entry.field === 'total'));
  } finally {
    await browser?.close();
    await vite?.close();
    const exited = once(backend, 'exit').catch(() => []);
    backend.kill();
    await Promise.race([exited, delay(1000)]);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
