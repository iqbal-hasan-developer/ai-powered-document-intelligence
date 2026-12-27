import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

async function freePort() {
  const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('browser review panel saves corrections, enforces override, and runs both comparison workflows', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-review-ui-'));
  const port = await freePort();
  const server = spawn(process.execPath, ['server/index.js'], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const browser = await chromium.launch({ headless: true });
  let logs = ''; server.stdout.on('data', (chunk) => { logs += chunk.toString(); }); server.stderr.on('data', (chunk) => { logs += chunk.toString(); });
  const context = await browser.newContext();
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (server.exitCode !== null) throw new Error(`API exited early: ${logs}`);
      try { ready = (await fetch(`${base}/api/health`)).ok; } catch {}
      if (ready) break;
      await delay(100);
    }
    assert(ready, `API did not start. ${logs}`);
    const page = await context.newPage();
    await page.goto(base, { waitUntil: 'networkidle' });
    const csv = `Invoice Number,Date,Supplier,Customer,Subtotal,Tax,Total,Currency\nUI-001,2026-12-18,Northwind,Harbor,100.00,5.00,105.00,USD\n`;
    await page.locator('input[type="file"]').setInputFiles([
      { name: 'ui-review.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
      { name: 'ui-pdf-a.pdf', mimeType: 'application/pdf', buffer: await fs.readFile(path.resolve('tests/fixtures/digital.pdf')) },
      { name: 'ui-pdf-b.pdf', mimeType: 'application/pdf', buffer: await fs.readFile(path.resolve('tests/fixtures/digital-multipage.pdf')) },
      { name: 'ui-sheet.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await fs.readFile(path.resolve('tests/fixtures/multiple.xlsx')) },
    ]);
    await page.getByText('ui-review.csv', { exact: true }).first().waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => document.body.innerText.includes('Pending'), null, { timeout: 15_000 });
    await page.getByText('ui-review.csv', { exact: true }).first().click();
    await page.getByLabel('Total', { exact: true }).fill('110.00');
    await page.getByRole('button', { name: 'Save review' }).click();
    await page.getByText(/Subtotal plus tax/, { exact: false }).waitFor({ timeout: 5_000 });
    await page.getByLabel('Review status').selectOption('reviewed');
    await page.getByRole('button', { name: 'Save review' }).click();
    await page.getByText(/Unresolved validation errors block reviewed status/).waitFor({ timeout: 5_000 });
    await page.getByLabel('Override reason').fill('Reviewed against the source');
    await page.getByLabel('Review status').selectOption('reviewed');
    await page.getByRole('button', { name: 'Save review' }).click();
    await page.getByRole('status').filter({ hasText: 'Review saved.' }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => document.querySelector('.review-controls select')?.value === 'reviewed', null, { timeout: 5_000 });
    await page.locator('.panel-head .close').click();
    await page.waitForFunction(async () => {
      const docs = await fetch('/api/documents').then((response) => response.json());
      return docs.length === 4 && docs.every((doc) => !['queued', 'processing'].includes(doc.status));
    }, null, { timeout: 15_000 });
    await page.getByText('ui-sheet.xlsx', { exact: true }).first().waitFor({ timeout: 5_000 });
    await page.getByRole('button', { name: 'Cross-check' }).click();
    await page.getByLabel('Comparison type').selectOption('pdf-pdf');
    await page.getByLabel('Reference PDF').selectOption({ label: 'ui-pdf-a.pdf' });
    await page.getByLabel('Compared PDF').selectOption({ label: 'ui-pdf-b.pdf' });
    await page.getByRole('button', { name: 'Run comparison' }).click();
    await page.getByRole('heading', { name: 'Comparison result' }).waitFor({ timeout: 5_000 });
    await page.getByLabel('Comparison type').selectOption('pdf-spreadsheet');
    await page.getByLabel('PDF document').selectOption({ label: 'ui-pdf-a.pdf' });
    await page.getByLabel('Spreadsheet').selectOption({ label: 'ui-sheet.xlsx' });
    await page.getByRole('button', { name: 'Run comparison' }).click();
    await page.getByRole('heading', { name: 'Comparison result' }).waitFor({ timeout: 5_000 });
  } finally {
    await context.close().catch(() => {}); await browser.close().catch(() => {});
    const exited = once(server, 'exit').catch(() => []); server.kill(); await Promise.race([exited, delay(1000)]);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
