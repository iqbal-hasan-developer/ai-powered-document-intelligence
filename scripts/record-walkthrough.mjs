import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const project = process.cwd();
const port = 3100;
const dataDir = path.join(project, 'tmp', 'walkthrough-data');
const videoDir = path.join(project, 'tmp', 'walkthrough-video');
const outputDir = path.join(project, 'artifacts');
const outputVideo = path.join(outputDir, 'document-intelligence-walkthrough.webm');
await fs.mkdir(outputDir, { recursive: true });
await fs.rm(dataDir, { recursive: true, force: true });
await fs.mkdir(videoDir, { recursive: true });

const server = spawn(process.execPath, ['server/index.js'], {
  cwd: project,
  env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OPENAI_API_KEY: '' },
  stdio: 'ignore',
  windowsHide: true,
});
let browser;
let context;
try {
  let healthy = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { healthy = (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch {}
    if (healthy) break;
    await delay(250);
  }
  if (!healthy) throw new Error('Local API did not become ready.');
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: videoDir, size: { width: 1440, height: 900 } } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  await page.locator('input[type="file"]').setInputFiles(path.join(project, 'samples', 'demo-invoice.csv'));
  await page.waitForTimeout(1800);
  await page.getByText('demo-invoice.csv').first().click();
  await page.waitForTimeout(900);
  await page.getByLabel('Total', { exact: true }).fill('210.00');
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Save review' }).click();
  await page.waitForTimeout(900);
  await page.getByPlaceholder('Search documents…').fill('BL-2026-014');
  await page.waitForTimeout(1100);
  await page.screenshot({ path: path.join(outputDir, 'walkthrough-preview.png') });
  await context.close();
  context = null;
  const videoPath = await page.video().path();
  await fs.rm(outputVideo, { force: true });
  await fs.copyFile(videoPath, outputVideo);
  console.log(`Walkthrough saved: ${path.relative(project, outputVideo)}`);
} finally {
  if (context) await context.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  server.kill();
}
