import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile, fork } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { PDFParse } from 'pdf-parse';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { runWithDeadline } from './deadline.js';
import { decimalString, normalizeDate } from './normalization.js';
import { amountCellInfo, resolveSpreadsheetAmount } from './spreadsheet-amounts.js';
import { extractInvoiceEntities } from './invoice-entities.js';
import { extractInvoiceTotal } from './invoice-totals.js';
import { extractOcrLineItems, normalizeOcrInvoiceText } from './ocr-invoice-text.js';
import { extractOcrEntities } from './ocr-invoice-entities.js';
import { extractOcrFinancials } from './ocr-invoice-financials.js';
import { extractOcrArticleRows } from './ocr-invoice-articles.js';

const runFile = promisify(execFile);
function configuredInteger(name, fallback, minimum, maximum) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`);
  return value;
}
const MAX_PDF_PAGES = configuredInteger('MAX_PDF_PAGES', 100, 1, 1000);
const PDF_TEXT_BATCH_PAGES = configuredInteger('PDF_TEXT_BATCH_PAGES', 25, 1, 100);
const MAX_PDF_TEXT_CHARS = configuredInteger('MAX_PDF_TEXT_CHARS', 10_000_000, 1000, 50_000_000);
const MAX_PDF_PROCESSING_MS = configuredInteger('MAX_PDF_PROCESSING_MS', 600_000, 1000, 1_800_000);
const MAX_IMAGE_PAGES = Number(process.env.MAX_IMAGE_PAGES || 20);
const MAX_IMAGE_PIXELS = Number(process.env.MAX_IMAGE_PIXELS || 40_000_000);
const MAX_DOCUMENT_OCR_MS = Number(process.env.MAX_DOCUMENT_OCR_MS || 300_000);
const MAX_SHEET_ROWS = Number(process.env.MAX_SHEET_ROWS || 20_000);
const MAX_SHEET_COLUMNS = Number(process.env.MAX_SHEET_COLUMNS || 100);
const MAX_SHEET_COUNT = Number(process.env.MAX_SHEET_COUNT || 50);
const OCR_TIMEOUT_MS = Number(process.env.OCR_TIMEOUT_MS || 120_000);
const PDF_TIMEOUT_MS = Number(process.env.PDF_TIMEOUT_MS || 90_000);
const SPREADSHEET_TIMEOUT_MS = Number(process.env.SPREADSHEET_TIMEOUT_MS || 15_000);

const supported = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff', '.xls', '.xlsx', '.csv']);
export function isSupported(filename) { return supported.has(path.extname(filename).toLowerCase()); }

export async function detectDocumentFormat(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  const handle = await fs.open(file.path, 'r');
  const buffer = Buffer.alloc(8192);
  let bytesRead;
  try { ({ bytesRead } = await handle.read(buffer, 0, buffer.length, 0)); }
  finally { await handle.close(); }
  const bytes = buffer.subarray(0, bytesRead);
  const starts = (...values) => values.every((value, index) => bytes[index] === value);
  let detected = null;
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') detected = '.pdf';
  else if (starts(0xff, 0xd8, 0xff)) detected = '.jpg';
  else if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) detected = '.png';
  else if (starts(0x49, 0x49, 0x2a, 0x00) || starts(0x4d, 0x4d, 0x00, 0x2a) || starts(0x49, 0x49, 0x2b, 0x00) || starts(0x4d, 0x4d, 0x00, 0x2b)) detected = '.tif';
  else if (starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) detected = '.xls';
  else if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06) || starts(0x50, 0x4b, 0x07, 0x08)) detected = '.xlsx';
  else if (ext === '.csv' && !bytes.includes(0)) {
    const printable = [...bytes].filter((byte) => byte === 9 || byte === 10 || byte === 13 || byte >= 32).length;
    if (bytes.length && printable / bytes.length > 0.95) detected = '.csv';
  }
  if (!detected) throw new Error('File signature is not a supported PDF, image, workbook, or text CSV.');
  const validExtensions = detected === '.jpg' ? ['.jpg', '.jpeg'] : detected === '.tif' ? ['.tif', '.tiff'] : [detected];
  if (!validExtensions.includes(ext)) throw new Error(`File content (${detected}) does not match its ${ext || 'missing'} filename extension.`);
  return detected;
}

function normalizeText(text) {
  return String(text || '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/\t/g, '  ').split('\n').map((line) => line.trimEnd()).join('\n').trim();
}

function usableDigitalText(text) {
  const tokens = text.match(/[\p{L}\p{N}]{2,}/gu) || [];
  return text.length >= 35 && tokens.length >= 5;
}

let nextOcrRequestId = 1;
function stopOcrProcess(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(escalate); resolve(); };
    child.once('exit', finish);
    const escalate = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 500);
    try { child.kill('SIGTERM'); } catch { finish(); }
  });
}

async function createOcrProcess(deadlineAt, now = () => performance.now()) {
  const script = fileURLToPath(new URL('./ocr-worker.js', import.meta.url));
  const child = fork(script, [], { execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true, serialization: 'advanced' });
  const ready = new Promise((resolve, reject) => {
    child.on('message', (message) => {
      if (message.type === 'ready') resolve();
      else if (message.type === 'startup_error') reject(new Error(message.error));
    });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`OCR worker process exited during startup (${code ?? 'terminated'}).`)));
  });
  try {
    await runWithDeadline(() => ready, { deadlineAt, timeoutMs: OCR_TIMEOUT_MS, label: 'OCR worker initialization', cancel: () => stopOcrProcess(child), now });
  } catch (error) {
    await stopOcrProcess(child);
    throw error;
  }
  return child;
}

async function requestOcr(child, message, deadlineAt, timeoutMs, label, now = () => performance.now()) {
  const id = nextOcrRequestId++;
  const response = new Promise((resolve, reject) => {
    const onMessage = (message) => {
      if (message.id !== id) return;
      child.off('message', onMessage);
      child.off('exit', onExit);
      if (message.error) reject(new Error(message.error));
      else resolve(message);
    };
    const onExit = () => { child.off('message', onMessage); reject(new Error('OCR worker process exited during processing.')); };
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.send({ ...message, id });
  });
  return runWithDeadline(() => response, { deadlineAt, timeoutMs, label, cancel: () => stopOcrProcess(child), now });
}

async function recognize(child, filePath, page, deadlineAt, now = () => performance.now(), includeHeader = false) {
  const result = await requestOcr(child, { type: 'recognize', path: filePath, page, includeHeader }, deadlineAt, OCR_TIMEOUT_MS, 'OCR recognition', now);
  const confidence = Number.isFinite(result.confidence) ? Math.max(0, Math.min(100, result.confidence)) : null;
  return { text: normalizeText(result.text), confidence, ...(result.headerOcr ? { headerOcr: result.headerOcr } : {}) };
}

function popplerBinary() {
  const name = process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm';
  return process.env.POPPLER_PATH ? path.join(process.env.POPPLER_PATH, name) : name;
}

async function renderPdfPage(filePath, pageNumber, bounds, tempDir, deadlineAt, now = performance.now) {
  const dpi = Number(process.env.PDF_OCR_DPI || 150);
  const pixels = bounds.widthPoints * bounds.heightPoints * (dpi / 72) ** 2;
  if (!bounds.widthPoints || !bounds.heightPoints || pixels > MAX_IMAGE_PIXELS) {
    throw new Error(`Page ${pageNumber} exceeds the configured OCR pixel limit.`);
  }
  const prefix = path.join(tempDir, `page-${pageNumber}`);
  const controller = new AbortController();
  try {
    await runWithDeadline((timeoutMs) => runFile(popplerBinary(), ['-f', String(pageNumber), '-l', String(pageNumber), '-singlefile', '-png', '-r', String(dpi), filePath, prefix], { timeout: timeoutMs, killSignal: 'SIGTERM', signal: controller.signal, windowsHide: true, maxBuffer: 1024 * 1024 }), {
      deadlineAt, timeoutMs: 30_000, label: `PDF page ${pageNumber} rendering`, cancel: () => controller.abort(), now,
    });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Scanned PDF OCR requires Poppler (pdftoppm). Install Poppler or set POPPLER_PATH.');
    if (error.code === 'ETIMEDOUT' || error.killed) {
      const timeoutError = new Error(`PDF page ${pageNumber} rendering timed out.`);
      timeoutError.code = 'OPERATION_TIMEOUT';
      throw timeoutError;
    }
    if (error.code === 'PROCESSING_DEADLINE' || error.code === 'OPERATION_TIMEOUT') throw error;
    throw new Error(`Could not render PDF page ${pageNumber}: ${error.message}`);
  }
  return `${prefix}.png`;
}

async function readPdf(file, options = {}) {
  const { onProgress } = options;
  const now = options.now || (() => performance.now());
  const startedAt = now();
  const processingDeadline = options.deadlineAt ?? startedAt + MAX_PDF_PROCESSING_MS;
  const ocrDeadline = Math.min(processingDeadline, options.ocrDeadlineAt ?? startedAt + MAX_DOCUMENT_OCR_MS);
  const readController = new AbortController();
  const source = await runWithDeadline(() => fs.readFile(file.path, { signal: readController.signal }), {
    deadlineAt: processingDeadline, timeoutMs: PDF_TIMEOUT_MS, label: 'PDF source read', cancel: () => readController.abort(), now,
  });
  const buffer = new Uint8Array(source);
  const parser = new PDFParse({ data: buffer });
  let ocrProcess;
  let tempDir;
  let parserDestroyed = false;
  const parse = (label, operation) => runWithDeadline(operation, {
    deadlineAt: processingDeadline, timeoutMs: PDF_TIMEOUT_MS, label,
    cancel: async () => { parserDestroyed = true; await parser.destroy().catch(() => {}); }, now,
  });
  try {
    const info = await parse('PDF metadata parsing', () => parser.getInfo());
    if (info.total > MAX_PDF_PAGES) throw new Error(`PDF has ${info.total} pages; configured maximum is ${MAX_PDF_PAGES}.`);
    onProgress?.({ phase: 'extracting_text', pagesCompleted: 0, pagesTotal: info.total });
    const pageInfo = await parse('PDF page metadata parsing', () => parser.getInfo({ parsePageInfo: true }));
    const pages = [];
    let extractedCharacters = 0;
    for (let firstPage = 1; firstPage <= info.total; firstPage += PDF_TEXT_BATCH_PAGES) {
      if (now() >= processingDeadline) { const error = new Error('PDF processing stopped at the document deadline.'); error.code = 'PROCESSING_DEADLINE'; throw error; }
      const requestedPages = Array.from({ length: Math.min(PDF_TEXT_BATCH_PAGES, info.total - firstPage + 1) }, (_, offset) => firstPage + offset);
      let parsed;
      try {
        parsed = await parse(`PDF text extraction for pages ${firstPage}-${requestedPages.at(-1)}`, () => parser.getText({ partial: requestedPages, pageJoiner: '' }));
      } catch (error) {
        if (error.code === 'OPERATION_TIMEOUT' || error.code === 'PROCESSING_DEADLINE') throw error;
        for (const pageNumber of requestedPages) {
          const bounds = pageInfo.pages?.[pageNumber - 1] || {};
          pages.push({ page: pageNumber, digitalText: '', text: '', source: 'error', confidence: null, error: `Text extraction failed for page ${pageNumber}.`, widthPoints: bounds.width || 612, heightPoints: bounds.height || 792 });
        }
        onProgress?.({ phase: 'extracting_text', pagesCompleted: Math.min(info.total, firstPage + requestedPages.length - 1), pagesTotal: info.total });
        continue;
      }
      const batch = new Map(parsed.pages.map((page) => [page.num, page]));
      for (const pageNumber of requestedPages) {
        const extracted = batch.get(pageNumber);
        const digitalText = normalizeText(extracted?.text);
        const bounds = pageInfo.pages?.[pageNumber - 1] || {};
        extractedCharacters += digitalText.length;
        if (extractedCharacters > MAX_PDF_TEXT_CHARS) throw new Error(`PDF extracted text exceeds the configured ${MAX_PDF_TEXT_CHARS}-character limit.`);
        pages.push({ page: pageNumber, digitalText, text: digitalText, source: extracted ? (digitalText ? 'digital' : 'empty') : 'error', confidence: null, error: extracted ? null : `Text extraction returned no result for page ${pageNumber}.`, widthPoints: bounds.width || 612, heightPoints: bounds.height || 792 });
      }
      onProgress?.({ phase: 'extracting_text', pagesCompleted: Math.min(info.total, firstPage + requestedPages.length - 1), pagesTotal: info.total });
    }
    for (const page of pages) {
      if (usableDigitalText(page.digitalText)) continue;
      if (now() >= ocrDeadline) { const error = new Error('PDF OCR stopped at the document OCR deadline.'); error.code = 'PROCESSING_DEADLINE'; throw error; }
      if (now() >= processingDeadline) { const error = new Error('PDF processing stopped at the document deadline.'); error.code = 'PROCESSING_DEADLINE'; throw error; }
      if (!ocrProcess) ocrProcess = await (options.createOcrProcess || createOcrProcess)(ocrDeadline, now);
      if (!tempDir) tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-pdf-'));
      try {
        const renderedPath = await (options.renderPdfPage || renderPdfPage)(file.path, page.page, page, tempDir, ocrDeadline, now);
        const ocr = await (options.recognize || recognize)(ocrProcess, renderedPath, 0, ocrDeadline, now);
        page.ocrText = ocr.text;
        page.confidence = ocr.confidence;
        page.text = [page.digitalText, ocr.text].filter(Boolean).join('\n');
        page.source = page.digitalText ? 'digital+ocr' : 'ocr';
        page.error = null;
        extractedCharacters += ocr.text.length;
        if (extractedCharacters > MAX_PDF_TEXT_CHARS) {
          const limitError = new Error(`PDF extracted text exceeds the configured ${MAX_PDF_TEXT_CHARS}-character limit.`);
          limitError.code = 'PDF_TEXT_LIMIT';
          throw limitError;
        }
        onProgress?.({ phase: 'ocr', pagesCompleted: page.page, pagesTotal: info.total });
      } catch (error) {
        if (error.code === 'PDF_TEXT_LIMIT' || error.code === 'PROCESSING_DEADLINE' || error.code === 'OPERATION_TIMEOUT') throw error;
        page.source = page.digitalText ? 'digital+ocr_error' : 'error';
        page.error = error.message;
        onProgress?.({ phase: 'ocr', pagesCompleted: page.page, pagesTotal: info.total });
      }
    }
    const text = pages.map((page) => `--- Page ${page.page} [${page.source}] ---\n${page.text}`).join('\n\n');
    return { kind: 'pdf', text, pages: pages.map(({ widthPoints: _w, heightPoints: _h, ...page }) => page), sheets: [], metadata: { pageCount: info.total, digitalPages: pages.filter((page) => page.source === 'digital').length, ocrPages: pages.filter((page) => page.source === 'ocr').length, failedPages: pages.filter((page) => page.source === 'error' || page.source.endsWith('_error')).length, pdfInfo: info.info || null, pdfMetadata: info.metadata || null } };
  } finally {
    if (ocrProcess) await (options.stopOcrProcess || stopOcrProcess)(ocrProcess);
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
    if (!parserDestroyed) await parser.destroy().catch(() => {});
  }
}

async function readImage(file, detectedFormat) {
  const startedAt = performance.now();
  const ocrDeadline = startedAt + MAX_DOCUMENT_OCR_MS;
  const worker = await createOcrProcess(ocrDeadline);
  const extracted = [];
  let metadata;
  let pages;
  try {
    const metadataResult = await requestOcr(worker, { type: 'metadata', path: file.path }, ocrDeadline, OCR_TIMEOUT_MS, 'Image metadata parsing');
    metadata = metadataResult.metadata;
    pages = metadata.pages || 1;
    if (!metadata.width || !metadata.height) throw new Error('Image dimensions could not be read.');
    if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) throw new Error(`Image exceeds the ${MAX_IMAGE_PIXELS}-pixel per-page limit.`);
    if (pages > MAX_IMAGE_PAGES) throw new Error(`Image has ${pages} pages; configured maximum is ${MAX_IMAGE_PAGES}.`);
    if (metadata.width * metadata.height * pages > MAX_IMAGE_PIXELS * 3) throw new Error('Multipage image exceeds the configured aggregate pixel limit.');
    for (let page = 0; page < pages; page += 1) {
      try {
        const result = await recognize(worker, file.path, page, ocrDeadline, undefined, true);
        extracted.push({ page: page + 1, source: 'ocr', text: result.text, confidence: result.confidence, error: null, ...(result.headerOcr ? { headerOcr: result.headerOcr } : {}) });
      } catch (error) {
        if (error.code === 'PROCESSING_DEADLINE' || error.code === 'OPERATION_TIMEOUT') throw error;
        extracted.push({ page: page + 1, source: 'error', text: '', confidence: null, error: error.message });
      }
    }
  } finally { await stopOcrProcess(worker); }
  const text = extracted.map((page) => `--- Image page ${page.page} [ocr] ---\n${page.text}`).join('\n\n');
  return { kind: 'image', text, pages: extracted, sheets: [], metadata: { format: detectedFormat, width: metadata.width, height: metadata.height, pageCount: pages, orientation: metadata.orientation || null } };
}

function spreadsheetWorker(filePath, format) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./spreadsheet-worker.js', import.meta.url), {
      workerData: { path: filePath, format, maxRows: MAX_SHEET_ROWS, maxColumns: MAX_SHEET_COLUMNS, maxSheets: MAX_SHEET_COUNT },
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
    });
    let settled = false;
    const timeout = setTimeout(() => {
      void worker.terminate();
      settled = true;
      reject(new Error(`Spreadsheet parsing timed out after ${SPREADSHEET_TIMEOUT_MS} ms.`));
    }, SPREADSHEET_TIMEOUT_MS);
    worker.once('message', (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (result.error) reject(new Error(`Could not read spreadsheet: ${result.error}`));
      else resolve(result);
    });
    worker.once('error', (error) => { if (!settled) { settled = true; clearTimeout(timeout); reject(error); } });
    worker.once('exit', (code) => { if (!settled && code !== 0) { settled = true; clearTimeout(timeout); reject(new Error(`Spreadsheet parser exited with code ${code}.`)); } });
  });
}

export async function readDocument(file, options = {}) {
  const detected = await detectDocumentFormat(file);
  if (detected === '.pdf') return readPdf(file, options);
  if (['.jpg', '.png', '.tif'].includes(detected)) return readImage(file, detected);
  const result = await spreadsheetWorker(file.path, detected);
  const text = result.sheets.map((sheet) => `--- Sheet ${sheet.name} ---\n${sheet.rows.map((row) => `Row ${row.rowNumber}: ${row.cells.map((cell) => cell?.display ?? cell?.value ?? '').join(' | ')}`).join('\n')}`).join('\n\n');
  return { kind: 'spreadsheet', text, pages: [], sheets: result.sheets, metadata: { format: detected, sheetCount: result.sheets.length } };
}

const headerAliases = {
  invoiceNumber: ['invoice', 'invoice no', 'invoice number', 'invoice #', 'inv no', 'inv number', 'bill no', 'bill number', 'bill #'],
  invoiceDate: ['date', 'invoice date', 'bill date'],
  supplierName: ['supplier', 'supplier name', 'seller', 'seller name', 'vendor', 'vendor name', 'from', 'issued by', 'sold by', 'merchant'],
  customerName: ['customer', 'customer name', 'buyer', 'buyer name', 'bill to', 'billed to', 'invoice to', 'sold to', 'purchaser', 'client'],
  subtotal: ['subtotal', 'sub total', 'net amount', 'net total'],
  tax: ['tax', 'vat', 'gst', 'tax amount'],
  total: ['total', 'grand total', 'invoice total', 'amount due', 'gross total'],
  currency: ['currency', 'currency code'],
  description: ['description', 'item', 'item description', 'product', 'service'],
  quantity: ['quantity', 'qty', 'units'],
  unitPrice: ['unit price', 'unit cost', 'rate', 'price'],
  amount: ['amount', 'line total', 'line amount', 'extended amount'],
};

function normalizeHeader(value) {
  return String(value ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9# ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function cellText(cell) {
  if (cell == null) return '';
  if (typeof cell === 'object') return String(cell.type === 'd' ? cell.value ?? '' : cell.display ?? cell.value ?? '').trim();
  return String(cell).trim();
}

function sheetNumericText(cell) {
  if (cell && typeof cell === 'object' && cell.type === 'n' && typeof cell.value === 'number') return String(cell.value);
  return cellText(cell);
}

function sheetLineSource(sheet, row, columns) {
  const cells = row.cells || [];
  const at = (field) => columns[field] >= 0 ? cells[columns[field]] : null;
  const amount = amountCellInfo(at('amount'), at('quantity'), at('unitPrice'));
  return { sheet, row: row.rowNumber, ...(amount.state === 'value' ? {} : { amount }) };
}

function headerMap(cells) {
  const header = cells.map(cellText).map(normalizeHeader);
  const map = {};
  for (const [field, aliases] of Object.entries(headerAliases)) map[field] = header.findIndex((cell) => aliases.includes(cell));
  const invoiceFields = ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency'];
  const count = invoiceFields.filter((field) => map[field] >= 0).length;
  const itemFields = ['description', 'quantity', 'unitPrice', 'amount'].filter((field) => map[field] >= 0).length;
  return (count >= 2 && invoiceFields.some((field) => map[field] >= 0)) || (count >= 1 && itemFields >= 1) ? map : null;
}

function normalizeMoney(value) {
  return value == null || value === '' ? null : decimalString(value) ?? String(value).trim();
}

function normalizeLinePrice(value, source) {
  const normalized = normalizeMoney(value);
  const fraction = source?.articleCode && String(value).match(/^\d+\.(\d{3,})$/)?.[1];
  return fraction && normalized ? normalized.split('.')[0] + '.' + normalized.split('.')[1].padEnd(fraction.length, '0') : normalized;
}

function normalizeScalar(value) {
  return value == null || String(value).trim() === '' ? null : String(value).trim();
}

function invoiceFromValues(values, source) {
  return normalizeInvoice({
    invoiceNumber: normalizeScalar(values.invoiceNumber),
    invoiceDate: normalizeDate(values.invoiceDate),
    supplierName: normalizeScalar(values.supplierName),
    customerName: normalizeScalar(values.customerName),
    subtotal: normalizeMoney(values.subtotal),
    tax: normalizeMoney(values.tax),
    total: normalizeMoney(values.total),
    currency: normalizeScalar(values.currency)?.toUpperCase() ?? null,
    lineItems: values.lineItems || [],
    source,
  });
}

function extractLineItems(text) {
  const lines = String(text).split(/\r?\n/);
  const labeled = [];
  for (const line of lines) {
    const row = line.trim().match(/^\d+[.)]\s*(.+?)\s*\|\s*(?:qty|quantity)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*\|\s*unit price\s*[:=]?\s*([^|]+?)\s*\|\s*(?:line )?amount\s*[:=]?\s*([^|]+?)\s*$/i);
    if (row && decimalString(row[3]) != null && decimalString(row[4]) != null) {
      labeled.push({ description: row[1], quantity: row[2], unitPrice: normalizeMoney(row[3]), amount: normalizeMoney(row[4]) });
    }
  }
  if (labeled.length) return labeled;
  const headerIndex = lines.findIndex((line) => {
    const h = normalizeHeader(line);
    return /description|item/.test(h) && /qty|quantity/.test(h) && /price|rate/.test(h) && /amount|total/.test(h);
  });
  if (headerIndex < 0) return [];
  const items = [];
  for (const line of lines.slice(headerIndex + 1)) {
    if (/^\s*(?:sub\s*total|tax|gst|vat|grand total|total|amount due|invoice total)\b/i.test(line)) break;
    const parts = line.trim().split(/\s{2,}|\s*\|\s*/).filter(Boolean);
    let description, quantity, unitPrice, amount;
    if (parts.length >= 4) {
      [quantity, unitPrice, amount] = parts.slice(-3);
      description = parts.slice(0, -3).join(' ').replace(/^\d+[.)]?\s+/, '');
    } else {
      // Digital PDFs often collapse table columns to single spaces. Read the
      // numeric columns from the right so numbers inside descriptions survive.
      const row = line.trim().match(/^(?:\d+[.)]?\s+)?(.+?)\s+(\d+(?:\.\d+)?)\s+((?:₹|\$|£|€|¥|INR\s*)?\s*\d[\d,]*\.\d{2})\s+((?:₹|\$|£|€|¥|INR\s*)?\s*\d[\d,]*\.\d{2})$/i);
      if (!row) continue;
      [, description, quantity, unitPrice, amount] = row;
    }
    if (!/^\d+(?:\.\d+)?$/.test(quantity) || decimalString(unitPrice) == null || decimalString(amount) == null) continue;
    items.push({ description, quantity, unitPrice: normalizeMoney(unitPrice), amount: normalizeMoney(amount), source: null });
  }
  return items;
}

export function extractInvoice(text, legacyRows = [], { ocr = false, headerOcr = null } = {}) {
  const sourceText = normalizeText(ocr ? normalizeOcrInvoiceText(text) : text);
  const match = (pattern) => sourceText.match(pattern)?.[1]?.trim() ?? null;
  const lineMatch = (label, value = '[^\\r\\n]+') => match(new RegExp('^[\\t ]*(?:' + label + ')[\\t ]*(?:[:#-][\\t ]*|[\\t ]+)(' + value + ')[\\t ]*$', 'im'));
  const moneyValue = '(?:₹|\\$|£|€|¥|INR[\\t ]*)?[\\t ]*\\d[\\d,]*(?:\\.\\d+)?';
  const entities = ocr ? extractOcrEntities(sourceText, { headerOcr }) : extractInvoiceEntities(sourceText);
  const financials = ocr ? extractOcrFinancials(sourceText) : null;
  const totalResult = extractInvoiceTotal(sourceText);
  const articles = ocr ? extractOcrArticleRows(sourceText) : null;
  const ocrLines = ocr ? (articles.items.length ? articles : extractOcrLineItems(sourceText)) : null;
  const currencyCode = '(USD|EUR|GBP|CAD|AUD|BDT|INR|JPY)';
  const explicitCurrency = lineMatch('currency', '[A-Z]{3}') || (ocr
    ? sourceText.match(new RegExp('(?:total|amount due|balance due)[ \\t]*\\(' + currencyCode + '\\)', 'i'))?.[1]
    : sourceText.match(/\b(USD|EUR|GBP|CAD|AUD|BDT|INR|JPY)(?=\b|\d)/i)?.[1]) || null;
  const values = {
    invoiceNumber: lineMatch('invoice(?:[ \\t]+(?:number|no\\.?|#))?|inv(?:[ \\t]+(?:no\\.?|#))?|bill[ \\t]+(?:no\\.?|number|#)', '[A-Z0-9][A-Z0-9/-]{0,60}'),
    invoiceDate: lineMatch('(?:invoice[ \\t]+)?date'),
    supplierName: entities.supplierName,
    customerName: entities.customerName,
    subtotal: financials ? financials.subtotal : lineMatch('sub[ \\t]*total|net[ \\t]*amount', moneyValue),
    tax: financials ? financials.tax : lineMatch('(?:tax|vat|gst)(?:[ \\t]+amount)?(?:[ \\t]+at[ \\t]+\\d+(?:\\.\\d+)?%)?', moneyValue),
    total: financials ? financials.total : totalResult.total,
    currency: financials ? financials.currency || lineMatch('currency', '[A-Z]{3}') : explicitCurrency || (sourceText.includes('₹') ? 'INR' : null),
    lineItems: ocrLines ? ocrLines.items : extractLineItems(sourceText),
  };
  const invoice = invoiceFromValues(values, { kind: 'text' });
  if (!ocr && totalResult.uncertain) invoice.uncertainFields.push('total');
  if (ocr) {
    invoice.uncertainFields.push(...entities.uncertainFields, ...financials.uncertainFields, ...ocrLines.uncertainFields);
    if (headerOcr) {
      for (const field of ['supplierName', 'customerName']) if (!invoice[field]) invoice.uncertainFields.push(field);
    }
    if (!invoice.currency) invoice.uncertainFields.push('currency');
  }
  if (Array.isArray(legacyRows) && legacyRows.length) {
    const rows = legacyRows.map((cells, index) => ({ rowNumber: index + 1, cells: cells.map((value) => value == null ? null : { value, display: null }) }));
    const structured = extractSpreadsheetInvoices([{ name: 'spreadsheet', rows }])[0];
    if (structured) return normalizeInvoice({ ...invoice, ...structured });
  }
  return invoice;
}

function extractTabularInvoices(sheets) {
  const invoices = [];
  for (const sheet of sheets || []) {
    let columns = null;
    let headerRowNumber = null;
    let currentInvoice = null;
    const grouped = new Map();
    for (const row of sheet.rows || []) {
      const nextHeader = headerMap(row.cells || []);
      if (nextHeader) { columns = nextHeader; headerRowNumber = row.rowNumber; currentInvoice = null; continue; }
      if (!columns) continue;
      const cells = row.cells || [];
      const get = (key) => columns[key] < 0 ? null : cellText(cells[columns[key]]);
      const values = Object.fromEntries(Object.keys(headerAliases).map((key) => [key, get(key)]));
      if (!Object.values(values).some((value) => value)) continue;
      const hasItemColumns = columns.description >= 0;
      const invoiceFieldsPresent = ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency'].some((key) => values[key]);
      if (!invoiceFieldsPresent && !(hasItemColumns && currentInvoice)) continue;
      const invoiceNumber = values.invoiceNumber || currentInvoice?.invoiceNumber || null;
      const key = invoiceNumber ? `${invoiceNumber.toLowerCase()}|${(values.supplierName || currentInvoice?.supplierName || '').toLowerCase()}` : `${sheet.name}|row:${row.rowNumber}`;
      let record = grouped.get(key);
      if (!record) {
        record = { ...invoiceFromValues(values, { kind: 'spreadsheet', sheet: sheet.name, headerRow: headerRowNumber, rows: [] }), source: { kind: 'spreadsheet', sheet: sheet.name, headerRow: headerRowNumber, rows: [] } };
        grouped.set(key, record);
      } else {
        for (const field of ['invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency']) if (record[field] == null && values[field]) record[field] = invoiceFromValues({ [field]: values[field] }, record.source)[field];
      }
      record.source.rows.push(row.rowNumber);
      if (hasItemColumns && values.description) {
        const numeric = (field) => columns[field] < 0 ? null : sheetNumericText(cells[columns[field]]);
        record.lineItems.push({ description: values.description, quantity: normalizeScalar(numeric('quantity')), unitPrice: normalizeMoney(numeric('unitPrice')), amount: normalizeMoney(numeric('amount')), source: sheetLineSource(sheet.name, row, columns) });
      }
      currentInvoice = record;
    }
    invoices.push(...grouped.values());
  }
  return invoices;
}

const metadataFields = ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency'];

function itemHeader(cells) {
  const labels = cells.map(cellText).map(normalizeHeader);
  const columns = Object.fromEntries(['description', 'quantity', 'unitPrice', 'amount'].map((field) =>
    [field, labels.findIndex((label) => headerAliases[field].includes(label))]));
  return columns.description >= 0 && columns.quantity >= 0 && (columns.unitPrice >= 0 || columns.amount >= 0) ? columns : null;
}

function labelField(value) {
  const label = normalizeHeader(value);
  return metadataFields.find((field) => headerAliases[field].includes(label)) ?? null;
}

// Label/value metadata and a separate item table are common in formatted invoices.
// Collect labels independently of the item columns, including summary rows.
function extractLabeledSheet(sheet) {
  const rows = sheet.rows || [];
  const headerIndex = rows.findIndex((row) => itemHeader(row.cells || []));
  const values = {};
  const metadataRows = [];
  const scanLabels = (row) => {
    const cells = row.cells || [];
    let found = false;
    for (let i = 0; i < cells.length - 1; i++) {
      const field = labelField(cellText(cells[i]));
      if (!field) continue;
      const value = cellText(cells[i + 1]);
      if (!value || labelField(value)) continue;
      if (values[field] == null) values[field] = value;
      found = true;
      i++;
    }
    if (found) metadataRows.push(row.rowNumber);
  };
  if (headerIndex < 0) {
    rows.forEach(scanLabels);
    return values.invoiceNumber ? { values, items: [], metadataRows, sheet: sheet.name, summary: true } : null;
  }
  rows.slice(0, headerIndex).forEach(scanLabels);
  const columns = itemHeader(rows[headerIndex].cells || []);
  const items = [];
  let inSummary = false;
  for (const row of rows.slice(headerIndex + 1)) {
    const cells = row.cells || [];
    const first = cellText(cells[columns.description]);
    if (labelField(first)) inSummary = true;
    if (inSummary) { scanLabels(row); continue; }
    if (itemHeader(cells)) continue;
    const get = (field) => columns[field] < 0 ? null : normalizeScalar(sheetNumericText(cells[columns[field]]));
    const quantity = get('quantity');
    const unitPrice = get('unitPrice');
    const amount = get('amount');
    if (!first) continue;
    items.push({ description: first, quantity, unitPrice: normalizeMoney(unitPrice), amount: normalizeMoney(amount), source: sheetLineSource(sheet.name, row, columns) });
  }
  return { values, items, metadataRows, sheet: sheet.name, headerRow: rows[headerIndex].rowNumber, summary: false };
}

export function extractSpreadsheetInvoices(sheets) {
  const labeled = [];
  const tabular = [];
  for (const sheet of sheets || []) {
    // A horizontal invoice table has multiple metadata headings in one row.
    const hasTabularHeader = (sheet.rows || []).some((row) => {
      const labels = (row.cells || []).map(cellText).map(normalizeHeader).filter(Boolean);
      return labels.length >= 2 && labels.every((label) => Object.values(headerAliases).some((aliases) => aliases.includes(label))) && labels.filter((label) => labelField(label)).length >= 2;
    });
    if (hasTabularHeader) tabular.push(sheet);
    else {
      const parsed = extractLabeledSheet(sheet);
      if (parsed) labeled.push(parsed);
    }
  }
  const invoices = extractTabularInvoices(tabular);
  const primary = labeled.filter((part) => !part.summary && (part.items.length || part.values.invoiceNumber));
  for (const part of primary) {
    const source = { kind: 'spreadsheet', sheet: part.sheet, headerRow: part.headerRow, rows: part.items.map((item) => item.source.row), metadataRows: part.metadataRows };
    const invoice = invoiceFromValues({ ...part.values, lineItems: part.items }, source);
    const existing = invoices.find((other) => invoice.invoiceNumber && other.invoiceNumber?.toLowerCase() === invoice.invoiceNumber.toLowerCase() &&
      (!invoice.supplierName || !other.supplierName || invoice.supplierName.toLowerCase() === other.supplierName.toLowerCase()));
    if (!existing) invoices.push(invoice);
    else for (const field of metadataFields) if (existing[field] == null) existing[field] = invoice[field];
  }
  for (const part of labeled.filter((entry) => entry.summary)) {
    const summary = invoiceFromValues(part.values, null);
    const existing = invoices.find((invoice) => invoice.invoiceNumber && invoice.invoiceNumber.toLowerCase() === summary.invoiceNumber?.toLowerCase() &&
      (!summary.supplierName || !invoice.supplierName || summary.supplierName.toLowerCase() === invoice.supplierName.toLowerCase()));
    if (existing) {
      for (const field of metadataFields) if (existing[field] == null) existing[field] = summary[field];
      (existing.source.summarySheets ||= []).push(part.sheet);
    } else invoices.push({ ...summary, source: { kind: 'spreadsheet', sheet: part.sheet, rows: [], metadataRows: part.metadataRows } });
  }
  // Spreadsheet cells can contain placeholders or malformed numeric text.
  // Keep unavailable values null so validation can report missing fields.
  for (const invoice of invoices) {
    for (const field of ['subtotal', 'tax', 'total']) invoice[field] = decimalString(invoice[field]);
    invoice.currency = /^[A-Z]{3}$/.test(invoice.currency ?? '') ? invoice.currency : null;
    for (const [index, item] of invoice.lineItems.entries()) {
      item.unitPrice = decimalString(item.unitPrice);
      item.amount = decimalString(item.amount);
      if (item.quantity != null && !/^[-+]?\d+(?:\.\d+)?$/.test(item.quantity)) item.quantity = null;
      const missingInputs = resolveSpreadsheetAmount(item, invoice.currency);
      for (const field of missingInputs) invoice.uncertainFields.push(`lineItems.${index}.${field}`);
      if (['invalid_formula', 'unsupported_formula', 'invalid_value'].includes(item.source?.amount?.state)) {
        invoice.uncertainFields.push(`lineItems.${index}.amount`);
      }
    }
  }
  return invoices;
}

export function spreadsheetsWithoutInvoiceHeaders(sheets) {
  return (sheets || []).filter((sheet) => (sheet.rows || []).some((row) => row.cells?.some((cell) => cell && (cell.value != null || cell.formula))) && !(sheet.rows || []).some((row) => headerMap(row.cells || []) || itemHeader(row.cells || [])) && !extractLabeledSheet(sheet)?.values.invoiceNumber && !/^(notes|instructions|readme)$/i.test(sheet.name)).map((sheet) => sheet.name);
}

export function mergePageInvoices(pages) {
  const found = pages.filter((page) => page.text).map((page) => ({
    page: page.page,
    invoice: extractInvoice(page.text, [], { ocr: Boolean(page.source?.includes('ocr')), headerOcr: page.headerOcr }),
  }));
  const merged = normalizeInvoice({});
  for (const { page, invoice } of found) {
    for (const field of ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency']) if (merged[field] == null && invoice[field] != null) merged[field] = invoice[field];
    const offset = merged.lineItems.length;
    for (const field of invoice.uncertainFields) {
      const adjusted = field.replace(/^lineItems\.(\d+)\./, (_, index) => `lineItems.${Number(index) + offset}.`);
      if (!merged.uncertainFields.includes(adjusted)) merged.uncertainFields.push(adjusted);
    }
    for (const item of invoice.lineItems) merged.lineItems.push({ ...item, source: { ...(item.source || {}), page } });
  }
  const totals = new Set(found.map(({ invoice }) => invoice.total).filter((value) => value != null));
  if (totals.size > 1 || found.some(({ invoice }) => invoice.uncertainFields.includes('total'))) {
    merged.total = null;
    if (!merged.uncertainFields.includes('total')) merged.uncertainFields.push('total');
  }
  for (const field of ['subtotal', 'tax', 'currency']) {
    const values = new Set(found.map(({ invoice }) => invoice[field]).filter((value) => value != null));
    if (values.size > 1 || found.some(({ invoice }) => invoice.uncertainFields.includes(field) && invoice[field] != null)) {
      merged[field] = null;
      if (!merged.uncertainFields.includes(field)) merged.uncertainFields.push(field);
    } else if (values.size === 1) {
      merged.uncertainFields = merged.uncertainFields.filter((item) => item !== field);
    }
  }
  merged.source = { kind: 'document', pages: found.map(({ page }) => page) };
  return merged;
}

// Keep provider values and use only explicitly recognized source values for
// missing fields. An existing provider line-item list remains untouched.
export function fillMissingInvoiceFields(invoice, pages) {
  const local = mergePageInvoices(pages);
  const result = { ...invoice };
  const hasOcr = pages.some((page) => page.source?.includes('ocr'));
  if (hasOcr) {
    if (pages.some((page) => page.headerOcr?.source === 'image_header')) {
      for (const field of ['supplierName', 'customerName']) {
        result[field] = local[field];
        if (!local[field]) result.uncertainFields = [...new Set([...(result.uncertainFields || []), field])];
      }
    }
    // An OCR currency glyph alone is not reliable evidence of a currency.
    if (!local.currency) {
      result.currency = null;
      result.uncertainFields = [...new Set([...(result.uncertainFields || []), 'currency'])];
    }
    const descriptionFlags = (result.lineItems || []).map((_, index) => `lineItems.${index}.description`);
    result.uncertainFields = [...new Set([...(result.uncertainFields || []), ...descriptionFlags])];
    // Keep incomplete OCR article rows grounded in their observed columns.
    // A provider must not fill missing quantities or prices by calculation.
    if (local.lineItems.some((line) => line.source?.articleCode && (line.quantity == null || line.unitPrice == null))) {
      result.lineItems = local.lineItems;
      result.uncertainFields = [...new Set([
        ...result.uncertainFields.filter((field) => !field.startsWith('lineItems.')),
        ...local.uncertainFields.filter((field) => field.startsWith('lineItems')),
      ])];
    }
  }
  if (local.uncertainFields.includes('total')) {
    result.total = null;
    result.uncertainFields = [...new Set([...(result.uncertainFields || []), 'total'])];
  }
  for (const field of ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency']) {
    if (result[field] == null && local[field] != null) result[field] = local[field];
  }
  if (!result.lineItems?.length && local.lineItems.length) {
    result.lineItems = local.lineItems;
    result.uncertainFields = [...new Set([...(result.uncertainFields || []), ...local.uncertainFields.filter((field) => field.startsWith('lineItems'))])];
  }
  return normalizeInvoice(result);
}

export function normalizeInvoice(value) {
  const keys = ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency'];
  const invoice = Object.fromEntries(keys.map((key) => [key, value?.[key] == null || value[key] === '' ? null : String(value[key])]));
  invoice.invoiceDate = invoice.invoiceDate ? normalizeDate(invoice.invoiceDate) ?? invoice.invoiceDate : null;
  for (const field of ['subtotal', 'tax', 'total']) invoice[field] = invoice[field] ? normalizeMoney(invoice[field]) : null;
  invoice.currency = invoice.currency?.toUpperCase() ?? null;
  invoice.lineItems = Array.isArray(value?.lineItems) ? value.lineItems.map((line) => ({
    description: line?.description == null || line.description === '' ? null : String(line.description),
    quantity: line?.quantity == null || line.quantity === '' ? null : String(line.quantity),
    unitPrice: line?.unitPrice == null || line.unitPrice === '' ? null : normalizeLinePrice(line.unitPrice, line.source),
    amount: line?.amount == null || line.amount === '' ? null : line.source?.amount?.kind === 'calculated' && decimalString(line.amount) != null ? String(line.amount) : normalizeMoney(line.amount),
    ...(line?.source ? { source: line.source } : {}),
  })) : [];
  invoice.uncertainFields = Array.isArray(value?.uncertainFields) ? value.uncertainFields.map(String) : [];
  invoice.source = value?.source ?? null;
  for (const field of ['discount', 'additionalCharges']) {
    if (Object.hasOwn(value || {}, field)) invoice[field] = value[field] == null || value[field] === '' ? null : normalizeMoney(value[field]);
  }
  if (Array.isArray(value?.taxes)) invoice.taxes = value.taxes.map((tax) => ({ name: tax?.name == null ? null : String(tax.name), amount: tax?.amount == null || tax.amount === '' ? null : normalizeMoney(tax.amount) }));
  if (Array.isArray(value?.otherAdjustments)) invoice.otherAdjustments = value.otherAdjustments.map((adjustment) => ({
    description: adjustment?.description == null ? null : String(adjustment.description),
    amount: adjustment?.amount == null || adjustment.amount === '' ? null : normalizeMoney(adjustment.amount),
    scope: ['subtotal', 'total'].includes(adjustment?.scope) ? adjustment.scope : null,
  }));
  return invoice;
}

export async function extractWithLLM(text, { fetchImpl = fetch, timeoutMs = Number(process.env.OPENAI_TIMEOUT_MS || 20_000) } = {}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { data: extractInvoice(text), method: 'rules' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST', signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini', temperature: 0,
        response_format: { type: 'json_schema', json_schema: { name: 'invoice_extraction', strict: true, schema: {
          type: 'object', additionalProperties: false,
          properties: {
            invoiceNumber: { type: ['string', 'null'] }, invoiceDate: { type: ['string', 'null'] },
            supplierName: { type: ['string', 'null'] }, customerName: { type: ['string', 'null'] },
            subtotal: { type: ['string', 'null'] }, tax: { type: ['string', 'null'] }, total: { type: ['string', 'null'] },
            currency: { type: ['string', 'null'] }, uncertainFields: { type: 'array', items: { type: 'string' } },
            lineItems: { type: 'array', items: { type: 'object', additionalProperties: false,
              properties: { description: { type: ['string', 'null'] }, quantity: { type: ['string', 'null'] }, unitPrice: { type: ['string', 'null'] }, amount: { type: ['string', 'null'] } },
              required: ['description', 'quantity', 'unitPrice', 'amount'],
            } },
          },
          required: ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency', 'uncertainFields', 'lineItems'],
        } } },
        messages: [
          { role: 'system', content: 'Extract only invoice data supported by the source. Return one JSON object with invoiceNumber, invoiceDate, supplierName, customerName, subtotal, tax, total, currency, lineItems, and uncertainFields. Use null for missing scalar fields. Never guess, calculate, or copy nearby values into missing fields. Each line item has nullable description, quantity, unitPrice, and amount. List field names whose source text is ambiguous in uncertainFields. Do not return numeric confidence scores.' },
          { role: 'user', content: text.slice(0, 30000) },
        ],
      }),
    });
    if (!response.ok) throw new Error(`LLM request failed (${response.status}).`);
    const payload = await response.json();
    const raw = payload?.choices?.[0]?.message?.content;
    if (typeof raw !== 'string') throw new Error('LLM response did not contain JSON text.');
    const parsed = JSON.parse(raw);
    const scalarFields = ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency'];
    const badScalar = scalarFields.some((field) => parsed?.[field] != null && typeof parsed[field] !== 'string');
    const badUncertainty = parsed?.uncertainFields != null && (!Array.isArray(parsed.uncertainFields) || parsed.uncertainFields.some((field) => typeof field !== 'string'));
    const badLines = parsed?.lineItems != null && (!Array.isArray(parsed.lineItems) || parsed.lineItems.some((line) => !line || typeof line !== 'object' || Array.isArray(line) || ['description', 'quantity', 'unitPrice', 'amount'].some((field) => line[field] != null && typeof line[field] !== 'string')));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || badScalar || badUncertainty || badLines) throw new Error('LLM response did not match the invoice JSON shape.');
    return { data: normalizeInvoice(parsed), method: 'llm' };
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(`LLM request timed out after ${timeoutMs} ms.`);
    throw error;
  } finally { clearTimeout(timer); }
}
