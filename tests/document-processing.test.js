import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { spawn } from 'node:child_process';
import PDFDocument from 'pdfkit';
import { once } from 'node:events';
import { detectDocumentFormat, extractSpreadsheetInvoices, readDocument, spreadsheetsWithoutInvoiceHeaders } from '../server/extract.js';
import { operationBudget, runWithDeadline } from '../server/deadline.js';

const fixture = (name) => ({ path: path.resolve('tests/fixtures', name), originalname: name });

function runNode(source, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      cwd: process.cwd(), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('exit', (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(`Child exited ${code}: ${stderr}`)));
  });
}

test('extracts digital PDF pages with order, metadata, and page boundaries', async () => {
  const result = await readDocument(fixture('digital-multipage.pdf'));
  assert.equal(result.kind, 'pdf');
  assert.equal(result.metadata.pageCount, 2);
  assert.deepEqual(result.pages.map((page) => page.page), [1, 2]);
  assert(result.pages[0].text.includes('PDF-001'));
  assert(result.pages[1].text.includes('PO-44'));
  assert(result.pages.every((page) => page.source === 'digital'));
});

test('OCRs a scanned PDF page and tags OCR source/confidence', async () => {
  // Other test files also render PDFs concurrently. Check cleanup in an
  // isolated temporary directory so their active render folders cannot race us.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-pdf-test-'));
  try {
    const source = `
      import { readDocument } from ${JSON.stringify(new URL('../server/extract.js', import.meta.url).href)};
      import fs from 'node:fs/promises';
      import os from 'node:os';
      const result = await readDocument(${JSON.stringify(fixture('scanned.pdf'))});
      console.log(JSON.stringify({ result, remaining: await fs.readdir(os.tmpdir()) }));
    `;
    const { result, remaining } = JSON.parse(await runNode(source, { TEMP: dir, TMP: dir, TMPDIR: dir }));
    assert.equal(result.pages.length, 1);
    assert.equal(result.pages[0].source, 'ocr');
    assert.match(result.pages[0].text, /SCAN-100/);
    assert(Number.isFinite(result.pages[0].confidence));
    assert.deepEqual(remaining.filter((name) => name.startsWith('ledgerline-pdf-')), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('uses digital extraction and OCR page by page for a mixed PDF', async () => {
  const result = await readDocument(fixture('mixed.pdf'));
  assert.deepEqual(result.pages.map((page) => page.page), [1, 2]);
  assert.equal(result.pages[0].source, 'digital');
  assert.equal(result.pages[1].source, 'ocr');
  assert.match(result.pages[0].text, /PDF-001/);
  assert.match(result.pages[1].text, /SCAN-100/);
});

test('renders and OCRs every page of a fully scanned multipage PDF in order', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-scanned-multipage-'));
  const pdfPath = path.join(tempDir, 'scanned-multipage.pdf');
  const doc = new PDFDocument({ size: 'LETTER', margin: 54 });
  const stream = (await import('node:fs')).createWriteStream(pdfPath);
  doc.pipe(stream);
  const scannedPage = path.resolve('tests/fixtures/scanned-page.png');
  doc.image(scannedPage, { fit: [500, 700] });
  doc.addPage().image(scannedPage, { fit: [500, 700] });
  doc.end();
  try {
    await once(stream, 'finish');
    const result = await readDocument({ path: pdfPath, originalname: 'scanned-multipage.pdf' });
    assert.equal(result.metadata.pageCount, 2);
    assert.deepEqual(result.pages.map((page) => page.page), [1, 2]);
    assert.deepEqual(result.pages.map((page) => page.source), ['ocr', 'ocr']);
    assert(result.pages.every((page) => Number.isFinite(page.confidence) && /SCAN-100/.test(page.text)));
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('PDF rendering uses the shorter OCR deadline and refuses to start after it expires', async () => {
  assert.deepEqual(operationBudget(1250, 10_000, 1000), { timeoutMs: 250, deadlineWins: true });
  assert.deepEqual(operationBudget(50_000, 8000, 1000), { timeoutMs: 8000, deadlineWins: false });
  let started = false;
  await assert.rejects(runWithDeadline(() => { started = true; }, { deadlineAt: 100, timeoutMs: 1000, label: 'fake OCR', now: () => 100 }), { code: 'PROCESSING_DEADLINE' });
  assert.equal(started, false);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-deadline-pdf-'));
  const pdfPath = path.join(tempDir, 'two-scanned-pages.pdf');
  const doc = new PDFDocument({ size: 'LETTER', margin: 54 });
  const stream = (await import('node:fs')).createWriteStream(pdfPath);
  doc.pipe(stream);
  const scannedPage = path.resolve('tests/fixtures/scanned-page.png');
  doc.image(scannedPage, { fit: [500, 700] });
  doc.addPage().image(scannedPage, { fit: [500, 700] });
  doc.end();
  let clock = 500;
  const rendered = [];
  const receivedDeadlines = [];
  const effectiveTimeouts = [];
  const render = async (_filePath, pageNumber, _bounds, _tempDir, deadlineAt, now) => {
    rendered.push(pageNumber);
    receivedDeadlines.push(deadlineAt);
    effectiveTimeouts.push(operationBudget(deadlineAt, 30_000, now()).timeoutMs);
    return 'unused.png';
  };
  try {
    await once(stream, 'finish');
    const result = await readDocument({ path: pdfPath, originalname: 'two-scanned-pages.pdf' }, {
      deadlineAt: 10_000,
      ocrDeadlineAt: 2_500,
      now: () => clock,
      createOcrProcess: async () => ({ testDouble: true }),
      renderPdfPage: render,
      recognize: async () => ({ text: 'placeholder', confidence: 50 }),
      stopOcrProcess: async () => {},
    });
    assert.deepEqual(result.pages.map((page) => page.page), [1, 2]);
    assert.deepEqual(rendered, [1, 2]);
    assert.deepEqual(receivedDeadlines, [2_500, 2_500]);
    assert.deepEqual(effectiveTimeouts, [2_000, 2_000]);

    clock = 3_000;
    let expiredRenderStarted = false;
    await assert.rejects(readDocument({ path: pdfPath, originalname: 'two-scanned-pages.pdf' }, {
      deadlineAt: 10_000,
      ocrDeadlineAt: 2_500,
      now: () => clock,
      renderPdfPage: async () => { expiredRenderStarted = true; return 'unused.png'; },
      createOcrProcess: async () => ({ testDouble: true }),
      stopOcrProcess: async () => {},
    }), { code: 'PROCESSING_DEADLINE' });
    assert.equal(expiredRenderStarted, false);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('a timed-out operation is cancelled before the caller receives its deadline error', async () => {
  let cancelled = false;
  await assert.rejects(runWithDeadline(() => new Promise(() => {}), {
    deadlineAt: performance.now() + 15,
    timeoutMs: 1000,
    label: 'controlled OCR',
    cancel: async () => { cancelled = true; },
  }), { code: 'PROCESSING_DEADLINE' });
  assert.equal(cancelled, true);
});

test('processes a generated 1000-page digital PDF in order with the configured large-PDF limit', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-large-pdf-'));
  const pdfPath = path.join(tempDir, 'synthetic-1000-pages.pdf');
  const doc = new PDFDocument({ size: 'LETTER', margin: 36, compress: true });
  const stream = (await import('node:fs')).createWriteStream(pdfPath);
  doc.pipe(stream);
  for (let page = 1; page <= 1000; page += 1) {
    if (page > 1) doc.addPage();
    const pageLabel = String(page).padStart(4, '0');
    doc.fontSize(8).text(`LARGE-PAGE-${pageLabel} Invoice Number INV-${pageLabel} Supplier Cedar Works Total 123.45 Currency USD`, 36, 36);
  }
  doc.end();
  try {
    await once(stream, 'finish');
    const source = `import { readDocument } from './server/extract.js'; const progress = []; const result = await readDocument({ path: ${JSON.stringify(pdfPath)}, originalname: 'synthetic-1000-pages.pdf' }, { onProgress: (value) => progress.push(value) }); process.stdout.write(JSON.stringify({ total: result.metadata.pageCount, pages: result.pages.map(({page,source,text,error}) => ({page,source,text,error})), lastProgress: progress.at(-1) }));`;
    const output = JSON.parse(await runNode(source, { MAX_PDF_PAGES: '1000', PDF_TEXT_BATCH_PAGES: '20', PDF_TIMEOUT_MS: '120000', MAX_PDF_PROCESSING_MS: '600000', MAX_PDF_TEXT_CHARS: '10000000' }));
    assert.equal(output.total, 1000);
    assert.equal(output.pages.length, 1000);
    const pageFailures = output.pages.filter((page, index) => page.page !== index + 1 || page.source !== 'digital' || page.error !== null).slice(0, 5);
    assert.deepEqual(pageFailures, []);
    assert.match(output.pages[0].text, /LARGE-PAGE-0001/);
    assert.match(output.pages.at(-1).text, /LARGE-PAGE-1000/);
    assert.deepEqual(output.lastProgress, { phase: 'extracting_text', pagesCompleted: 1000, pagesTotal: 1000 });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('processes a blank PDF page and rejects corrupt PDF bytes', async () => {
  const blank = await readDocument(fixture('empty.pdf'));
  assert.equal(blank.metadata.pageCount, 1);
  assert.equal(blank.pages[0].page, 1);
  await assert.rejects(readDocument(fixture('corrupt.pdf')), /signature|PDF|document/i);
});

test('rejects PDFs above the configured page cap', async () => {
  await assert.rejects(readDocument(fixture('too-many-pages.pdf')), /configured maximum is 100/);
});

for (const name of ['invoice.jpg', 'invoice.png', 'invoice.tiff']) {
  test(`runs real OCR on ${name}`, async () => {
    const result = await readDocument(fixture(name));
    assert.equal(result.kind, 'image');
    assert.match(result.text, /IMAGE-20[123]/);
    assert(Number.isFinite(result.pages[0].confidence));
  });
}

test('reads all pages from a multipage TIFF in source order', async () => {
  const result = await readDocument(fixture('multipage.tiff'));
  assert.equal(result.pages.length, 2);
  assert.match(result.pages[0].text, /TIFF-301/);
  assert.match(result.pages[1].text, /TIFF-302/);
});

test('reports poor OCR quality and rejects invalid image data', async () => {
  const result = await readDocument(fixture('poor-quality.png'));
  assert(Number.isFinite(result.pages[0].confidence));
  await assert.rejects(readDocument(fixture('invalid-image.png')), /signature/i);
});

for (const name of ['multiple.xlsx', 'multiple.xls', 'multiple.csv']) {
  test(`preserves sheets, rows, cached values, and all invoice rows in ${name}`, async () => {
    const result = await readDocument(fixture(name));
    assert.equal(result.kind, 'spreadsheet');
    assert(result.sheets.length >= 1);
    assert(result.sheets[0].rows.some((row) => row.rowNumber === 3));
    const invoices = extractSpreadsheetInvoices(result.sheets);
    assert(invoices.length >= 2);
    assert.equal(invoices[0].invoiceDate, name.endsWith('.csv') ? '2026-12-18' : '2026-12-18');
    assert.equal(invoices[0].invoiceNumber, name.endsWith('.csv') ? 'CSV-501' : 'XLSX-401');
    if (name.endsWith('.csv')) assert.equal(invoices[0].lineItems.length, 0);
    else {
      assert.equal(invoices[0].lineItems.length, 2);
      assert.equal(invoices[0].lineItems[0].description, 'Paper');
      assert.equal(invoices[0].lineItems[0].quantity, '2');
      assert.equal(invoices[0].lineItems[0].unitPrice, '10.00');
      assert.deepEqual(invoices[0].source.rows, [4, 5]);
      assert.equal(result.sheets.length, 2);
      assert.equal(result.sheets[0].name, 'Invoices');
      assert.equal(invoices[0].invoiceDate, '2026-12-18');
      assert.equal(invoices[0].total, '33.00');
      assert.equal(invoices[0].lineItems[1].quantity, null);
      assert.equal(invoices[0].lineItems[1].unitPrice, '10.00');
      assert(!result.sheets[0].rows.some((row) => row.rowNumber === 6));
      const formulaCell = result.sheets[0].rows.find((row) => row.rowNumber === 4).cells[6];
      assert.equal(formulaCell.formula, name.endsWith('.xlsx') ? 'E4+F4' : null);
      assert.equal(formulaCell.value, 33);
      assert.equal(invoices.find((invoice) => invoice.invoiceNumber === 'XLSX-402').total, '55.00');
      assert.equal(invoices.find((invoice) => invoice.invoiceNumber === 'XLSX-402').lineItems[0].unitPrice, null);
    }
  });
}

test('reports missing spreadsheet headers and fails corrupted workbook content', async () => {
  const result = await readDocument(fixture('missing-headers.xlsx'));
  assert.deepEqual(spreadsheetsWithoutInvoiceHeaders(result.sheets), ['Unmapped']);
  assert.deepEqual(extractSpreadsheetInvoices(result.sheets), []);
  await assert.rejects(readDocument(fixture('corrupt.xlsx')), /Could not read spreadsheet/i);
});

test('detects a misleading extension from actual file content', async () => {
  await assert.rejects(detectDocumentFormat({ ...fixture('invoice.png'), originalname: 'invoice.pdf' }), /does not match/i);
});
