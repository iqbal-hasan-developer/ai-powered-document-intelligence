import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { PDFParse } from 'pdf-parse';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { decimalString, normalizeDate } from './normalization.js';

const runFile = promisify(execFile);
const MAX_PDF_PAGES = Number(process.env.MAX_PDF_PAGES || 100);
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

async function withTimeout(promise, timeoutMs, message, onTimeout) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => { void onTimeout?.(); reject(new Error(message)); }, timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function createOcrWorker() {
  const pending = createWorker('eng');
  return withTimeout(pending, OCR_TIMEOUT_MS, 'OCR worker initialization timed out. Check local Tesseract language data/network setup.', () => { void pending.then((worker) => worker.terminate()).catch(() => {}); });
}

async function recognize(worker, image) {
  const result = await withTimeout(worker.recognize(image), OCR_TIMEOUT_MS, 'OCR recognition timed out.', () => worker.terminate());
  const confidence = Number.isFinite(result.data.confidence) ? Math.max(0, Math.min(100, result.data.confidence)) : null;
  return { text: normalizeText(result.data.text), confidence };
}

async function preprocessImage(input, page = 0) {
  return sharp(input, { page, pages: 1, limitInputPixels: MAX_IMAGE_PIXELS })
    .rotate()
    .resize({ width: 2800, height: 2800, fit: 'inside', withoutEnlargement: true })
    .greyscale()
    .normalize()
    .withMetadata({ density: 300 })
    .png()
    .toBuffer();
}

function popplerBinary() {
  const name = process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm';
  return process.env.POPPLER_PATH ? path.join(process.env.POPPLER_PATH, name) : name;
}

async function renderPdfPage(filePath, pageNumber, bounds, tempDir) {
  const dpi = Number(process.env.PDF_OCR_DPI || 150);
  const pixels = bounds.widthPoints * bounds.heightPoints * (dpi / 72) ** 2;
  if (!bounds.widthPoints || !bounds.heightPoints || pixels > MAX_IMAGE_PIXELS) {
    throw new Error(`Page ${pageNumber} exceeds the configured OCR pixel limit.`);
  }
  const prefix = path.join(tempDir, `page-${pageNumber}`);
  try {
    await runFile(popplerBinary(), ['-f', String(pageNumber), '-l', String(pageNumber), '-singlefile', '-png', '-r', String(dpi), filePath, prefix], { timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024 });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Scanned PDF OCR requires Poppler (pdftoppm). Install Poppler or set POPPLER_PATH.');
    throw new Error(`Could not render PDF page ${pageNumber}: ${error.message}`);
  }
  return `${prefix}.png`;
}

async function readPdf(file) {
  const buffer = new Uint8Array(await fs.readFile(file.path));
  const parser = new PDFParse({ data: buffer });
  let worker;
  let tempDir;
  const ocrDeadline = Date.now() + MAX_DOCUMENT_OCR_MS;
  try {
    const info = await withTimeout(parser.getInfo(), PDF_TIMEOUT_MS, `PDF metadata parsing timed out after ${PDF_TIMEOUT_MS} ms.`);
    if (info.total > MAX_PDF_PAGES) throw new Error(`PDF has ${info.total} pages; configured maximum is ${MAX_PDF_PAGES}.`);
    const [parsed, pageInfo] = await Promise.all([
      withTimeout(parser.getText({ pageJoiner: '' }), PDF_TIMEOUT_MS, `PDF text extraction timed out after ${PDF_TIMEOUT_MS} ms.`),
      withTimeout(parser.getInfo({ parsePageInfo: true }), PDF_TIMEOUT_MS, `PDF page metadata parsing timed out after ${PDF_TIMEOUT_MS} ms.`),
    ]);
    const pages = parsed.pages.map((page, index) => ({
      page: page.num,
      digitalText: normalizeText(page.text),
      text: normalizeText(page.text),
      source: normalizeText(page.text) ? 'digital' : 'empty',
      confidence: null,
      error: null,
      widthPoints: pageInfo.pages?.[index]?.width || 612,
      heightPoints: pageInfo.pages?.[index]?.height || 792,
    }));
    for (const page of pages) {
      if (page.error || usableDigitalText(page.digitalText)) continue;
      if (Date.now() >= ocrDeadline) {
        page.source = 'error';
        page.error = `Document OCR exceeded the ${MAX_DOCUMENT_OCR_MS} ms total time limit.`;
        continue;
      }
      if (!worker) worker = await createOcrWorker();
      if (!tempDir) tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-pdf-'));
      try {
        const renderedPath = await renderPdfPage(file.path, page.page, page, tempDir);
        const image = await preprocessImage(renderedPath);
        const ocr = await recognize(worker, image);
        page.ocrText = ocr.text;
        page.confidence = ocr.confidence;
        page.text = [page.digitalText, ocr.text].filter(Boolean).join('\n');
        page.source = page.digitalText ? 'digital+ocr' : 'ocr';
      } catch (error) {
        page.source = page.digitalText ? 'digital+ocr_error' : 'error';
        page.error = error.message;
      }
    }
    const text = pages.map((page) => `--- Page ${page.page} [${page.source}] ---\n${page.text}`).join('\n\n');
    return { kind: 'pdf', text, pages: pages.map(({ widthPoints: _w, heightPoints: _h, ...page }) => page), sheets: [], metadata: { pageCount: info.total, pdfInfo: info.info || null, pdfMetadata: info.metadata || null } };
  } finally {
    if (worker) await worker.terminate().catch(() => {});
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
    await parser.destroy().catch(() => {});
  }
}

async function readImage(file, detectedFormat) {
  const metadata = await sharp(file.path, { pages: -1, limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
  const pages = metadata.pages || 1;
  if (!metadata.width || !metadata.height) throw new Error('Image dimensions could not be read.');
  if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) throw new Error(`Image exceeds the ${MAX_IMAGE_PIXELS}-pixel per-page limit.`);
  if (pages > MAX_IMAGE_PAGES) throw new Error(`Image has ${pages} pages; configured maximum is ${MAX_IMAGE_PAGES}.`);
  if (metadata.width * metadata.height * pages > MAX_IMAGE_PIXELS * 3) throw new Error('Multipage image exceeds the configured aggregate pixel limit.');
  const worker = await createOcrWorker();
  const extracted = [];
  const ocrDeadline = Date.now() + MAX_DOCUMENT_OCR_MS;
  try {
    for (let page = 0; page < pages; page += 1) {
      if (Date.now() >= ocrDeadline) {
        extracted.push({ page: page + 1, source: 'error', text: '', confidence: null, error: `Document OCR exceeded the ${MAX_DOCUMENT_OCR_MS} ms total time limit.` });
        continue;
      }
      try {
        const input = await preprocessImage(file.path, page);
        const result = await recognize(worker, input);
        extracted.push({ page: page + 1, source: 'ocr', text: result.text, confidence: result.confidence, error: null });
      } catch (error) {
        extracted.push({ page: page + 1, source: 'error', text: '', confidence: null, error: error.message });
      }
    }
  } finally { await worker.terminate().catch(() => {}); }
  const text = extracted.map((page) => `--- Image page ${page.page} [ocr] ---\n${page.text}`).join('\n\n');
  return { kind: 'image', text, pages: extracted, sheets: [], metadata: { format: detectedFormat, width: metadata.width, height: metadata.height, pageCount: pages, orientation: metadata.orientation || null } };
}

function spreadsheetWorker(filePath) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./spreadsheet-worker.js', import.meta.url), {
      workerData: { path: filePath, maxRows: MAX_SHEET_ROWS, maxColumns: MAX_SHEET_COLUMNS, maxSheets: MAX_SHEET_COUNT },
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

export async function readDocument(file) {
  const detected = await detectDocumentFormat(file);
  if (detected === '.pdf') return readPdf(file);
  if (['.jpg', '.png', '.tif'].includes(detected)) return readImage(file, detected);
  const result = await spreadsheetWorker(file.path);
  const text = result.sheets.map((sheet) => `--- Sheet ${sheet.name} ---\n${sheet.rows.map((row) => `Row ${row.rowNumber}: ${row.cells.map((cell) => cell?.display ?? cell?.value ?? '').join(' | ')}`).join('\n')}`).join('\n\n');
  return { kind: 'spreadsheet', text, pages: [], sheets: result.sheets, metadata: { format: detected, sheetCount: result.sheets.length } };
}

const headerAliases = {
  invoiceNumber: ['invoice', 'invoice no', 'invoice number', 'invoice #', 'inv no', 'inv number', 'bill no', 'bill number', 'bill #'],
  invoiceDate: ['date', 'invoice date', 'bill date'],
  supplierName: ['supplier', 'supplier name', 'vendor', 'vendor name', 'from'],
  customerName: ['customer', 'customer name', 'buyer', 'buyer name', 'bill to', 'client'],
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
  if (typeof cell === 'object') return String(cell.display ?? cell.value ?? '').trim();
  return String(cell).trim();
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
  const headerIndex = lines.findIndex((line) => {
    const h = normalizeHeader(line);
    return /description|item/.test(h) && /qty|quantity/.test(h) && /price|rate/.test(h) && /amount|total/.test(h);
  });
  if (headerIndex < 0) return [];
  const items = [];
  for (const line of lines.slice(headerIndex + 1)) {
    if (/subtotal|tax|grand total|amount due|invoice total/i.test(line)) break;
    const parts = line.trim().split(/\s{2,}|\s*\|\s*/).filter(Boolean);
    if (parts.length < 4) continue;
    const quantity = parts.at(-3).replace(/,/g, '');
    const unitPrice = parts.at(-2);
    const amount = parts.at(-1);
    if (!/^\d+(?:\.\d+)?$/.test(quantity) || !/\d/.test(unitPrice) || !/\d/.test(amount)) continue;
    items.push({ description: parts.slice(0, -3).join(' '), quantity, unitPrice: normalizeMoney(unitPrice), amount: normalizeMoney(amount), source: null });
  }
  return items;
}

export function extractInvoice(text, legacyRows = []) {
  const sourceText = normalizeText(text);
  const match = (pattern) => sourceText.match(pattern)?.[1]?.trim() ?? null;
  const values = {
    invoiceNumber: match(/^\s*(?:invoice(?:\s+(?:number|no\.?|#))?|inv(?:\s+(?:no\.?|#))?|bill\s+(?:no\.?|number|#))\s*[:#-]\s*([A-Z0-9][A-Z0-9\/-]{1,30})\s*$/im),
    invoiceDate: match(/^\s*(?:invoice\s+)?date\s*[:#-]\s*([^\r\n]+)$/im),
    supplierName: match(/^\s*(?:supplier|vendor|from)\s*[:#-]\s*([^\r\n]+)$/im),
    customerName: match(/^\s*(?:customer|buyer|client|bill\s*to)\s*[:#-]\s*([^\r\n]+)$/im),
    subtotal: match(/^\s*(?:sub\s*total|net\s*amount)\s*[:$ ]\s*([\d,.()$£€-]+)\s*$/im),
    tax: match(/^\s*(?:tax|vat|gst)(?:\s+amount)?\s*[:$ ]\s*([\d,.()$£€-]+)\s*$/im),
    total: match(/^\s*(?:amount\s+due|grand\s+total|invoice\s+total|total)\s*[:$ ]\s*([\d,.()$£€-]+)\s*$/im),
    currency: match(/^\s*currency\s*[:#-]\s*([A-Z]{3})\s*$/im) || sourceText.match(/\b(USD|EUR|GBP|CAD|AUD|BDT|INR|JPY)\b/i)?.[1] || null,
    lineItems: extractLineItems(sourceText),
  };
  const invoice = invoiceFromValues(values, { kind: 'text' });
  if (Array.isArray(legacyRows) && legacyRows.length) {
    const rows = legacyRows.map((cells, index) => ({ rowNumber: index + 1, cells: cells.map((value) => value == null ? null : { value, display: null }) }));
    const structured = extractSpreadsheetInvoices([{ name: 'spreadsheet', rows }])[0];
    if (structured) return normalizeInvoice({ ...invoice, ...structured });
  }
  return invoice;
}

export function extractSpreadsheetInvoices(sheets) {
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
        record.lineItems.push({ description: values.description, quantity: normalizeScalar(values.quantity), unitPrice: normalizeMoney(values.unitPrice), amount: normalizeMoney(values.amount), source: { sheet: sheet.name, row: row.rowNumber } });
      }
      currentInvoice = record;
    }
    invoices.push(...grouped.values());
  }
  return invoices;
}

export function spreadsheetsWithoutInvoiceHeaders(sheets) {
  return (sheets || []).filter((sheet) => (sheet.rows || []).some((row) => row.cells?.some((cell) => cell && (cell.value != null || cell.formula))) && !(sheet.rows || []).some((row) => headerMap(row.cells || []))).map((sheet) => sheet.name);
}

export function mergePageInvoices(pages) {
  const found = pages.filter((page) => page.text).map((page) => ({ page: page.page, invoice: extractInvoice(page.text) }));
  const merged = normalizeInvoice({});
  for (const { page, invoice } of found) {
    for (const field of ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency']) if (merged[field] == null && invoice[field] != null) merged[field] = invoice[field];
    for (const item of invoice.lineItems) merged.lineItems.push({ ...item, source: { page } });
  }
  merged.source = { kind: 'document', pages: found.map(({ page }) => page) };
  return merged;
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
    unitPrice: line?.unitPrice == null || line.unitPrice === '' ? null : normalizeMoney(line.unitPrice),
    amount: line?.amount == null || line.amount === '' ? null : normalizeMoney(line.amount),
    ...(line?.source ? { source: line.source } : {}),
  })) : [];
  invoice.uncertainFields = Array.isArray(value?.uncertainFields) ? value.uncertainFields.map(String) : [];
  invoice.source = value?.source ?? null;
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
