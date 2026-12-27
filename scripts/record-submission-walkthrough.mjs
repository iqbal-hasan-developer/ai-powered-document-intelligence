import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

// Requires a current production build. Uses existing fixtures and an isolated store.
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-walkthrough-'));
const socket = net.createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: '' },
  stdio: 'ignore',
  windowsHide: true,
});
let browser;
let context;
try {
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    try { ready = (await fetch(`${base}/api/health`)).ok; } catch {}
    if (!ready) await delay(100);
  }
  if (!ready) throw new Error('Walkthrough API did not start.');
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: dataDir, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  await page.goto(base);
  const pause = () => page.waitForTimeout(2600);
  const upload = async (file) => {
    await page.locator('input[type="file"]').setInputFiles(path.resolve(file));
    const name = path.basename(file);
    let document;
    for (let i = 0; i < 300; i++) {
      const docs = await fetch(`${base}/api/documents?q=${encodeURIComponent(name)}`).then((r) => r.json());
      document = docs.find((item) => item.filename === name);
      if (['completed', 'failed'].includes(document?.processingStatus)) break;
      await delay(100);
    }
    if (document?.processingStatus !== 'completed') throw new Error(`Processing failed for ${name}.`);
    await page.getByRole('button', { name, exact: true }).click();
    await pause();
    const calculated = page.getByText('Calculated from quantity × unit price', { exact: true }).first();
    if (await calculated.count()) {
      await calculated.scrollIntoViewIfNeeded();
      await pause();
    }
    await page.getByRole('button', { name: 'Close document review' }).click();
    return document;
  };
  await pause();
  const pdf = await upload('tests/fixtures/digital.pdf');
  await upload('tests/fixtures/scanned.pdf');
  const sheet = await upload('tests/fixtures/spreadsheet-originals/invoice_01_standard.xlsx');
  const correction = await upload('samples/demo-invoice.csv');
  await page.getByRole('button', { name: correction.filename, exact: true }).click();
  const invoice = correction.invoice;
  if (invoice.subtotal == null || invoice.tax == null) throw new Error('Correction fixture lacks subtotal or tax.');
  await page.getByLabel('Total', { exact: true }).fill((Number(invoice.subtotal) + Number(invoice.tax)).toFixed(2));
  await page.getByRole('button', { name: 'Save review' }).click();
  await page.getByRole('status').filter({ hasText: 'Review saved.' }).waitFor();
  await pause();
  await page.getByRole('button', { name: 'Close document review' }).click();
  await page.getByRole('button', { name: 'Cross-check' }).click();
  const compare = page.getByRole('dialog', { name: 'Compare invoice records' });
  await compare.getByLabel('Comparison type').selectOption('pdf-spreadsheet');
  await compare.getByLabel('PDF document').selectOption(pdf.id);
  await compare.getByLabel('Spreadsheet').selectOption(sheet.id);
  await compare.getByRole('button', { name: 'Run comparison' }).click();
  await compare.getByText('Comparison result', { exact: true }).waitFor();
  await pause();
  await compare.getByRole('button', { name: 'Close comparison' }).click();
  await page.getByLabel('Search documents').fill(sheet.invoice.invoiceNumber);
  await pause();
  const video = page.video();
  await context.close();
  context = null;
  const output = path.resolve(process.env.WALKTHROUGH_OUTPUT || 'artifacts/ledgerline-submission-walkthrough.webm');
  await fs.copyFile(await video.path(), output, constants.COPYFILE_EXCL);
  console.log(`Recorded ${output}. The PDF and spreadsheet fixtures have different identities; the comparison correctly reports unmatched records.`);
} finally {
  if (context) await context.close().catch(() => {});
  await browser?.close();
  server.kill();
  if (server.exitCode == null && server.signalCode == null) await once(server, 'exit');
}
