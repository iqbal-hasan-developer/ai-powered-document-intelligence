import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { createWorker } from 'tesseract.js';

const supported = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff', '.xls', '.xlsx', '.csv']);
const runFile = promisify(execFile);
export function isSupported(filename) { return supported.has(path.extname(filename).toLowerCase()); }

export async function readDocument(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ext === '.pdf') {
    const parsed = await pdfParse(await fs.readFile(file.path));
    if (parsed.text.trim()) return parsed.text;
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-pdf-'));
    const worker = await createWorker('eng');
    const pages = [];
    try {
      const binary = process.env.POPPLER_PATH ? path.join(process.env.POPPLER_PATH, process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm') : (process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm');
      for (let page = 1; page <= parsed.numpages; page += 1) {
        const prefix = path.join(tempDir, `page-${page}`);
        try {
          await runFile(binary, ['-f', String(page), '-l', String(page), '-singlefile', '-png', '-r', '180', file.path, prefix], { timeout: 30000, windowsHide: true });
        } catch (error) {
          if (error.code === 'ENOENT') throw new Error('Scanned PDF OCR needs Poppler (pdftoppm). Install Poppler or set POPPLER_PATH to its bin folder.');
          throw error;
        }
        const result = await worker.recognize(`${prefix}.png`);
        pages.push(result.data.text);
      }
      return pages.join('\n\n');
    } finally {
      await worker.terminate();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }
  if (['.jpg', '.jpeg', '.png', '.tif', '.tiff'].includes(ext)) {
    const worker = await createWorker('eng');
    try {
      const result = await worker.recognize(file.path);
      return result.data.text;
    } finally {
      await worker.terminate();
    }
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./spreadsheet-worker.js', import.meta.url), {
      workerData: { path: file.path }, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
    });
    const timeout = setTimeout(() => { void worker.terminate(); reject(new Error('Spreadsheet parsing timed out.')); }, 15000);
    worker.once('message', (result) => {
      clearTimeout(timeout);
      if (result.error) reject(new Error(`Could not read spreadsheet: ${result.error}`));
      else resolve(result);
    });
    worker.once('error', (error) => { clearTimeout(timeout); reject(error); });
    worker.once('exit', (code) => { if (code !== 0) { clearTimeout(timeout); reject(new Error(`Spreadsheet parser exited with code ${code}.`)); } });
  });
}

const fieldMatchers = {
  invoiceNumber: [/\b(?:invoice|inv)[\s#:-]*(?:no\.?|number|#)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9\/-]{1,30})/i],
  invoiceDate: [/\b(?:invoice\s*)?date\s*[:#-]?\s*(\d{1,4}[\/-]\d{1,2}[\/-]\d{1,4}|\w+\s+\d{1,2},?\s+\d{4})/i],
  subtotal: [/\bsubtotal\s*[:$ ]\s*([\d,]+\.\d{2})/i],
  tax: [/\b(?:tax|vat|gst)\s*[:$ ]\s*([\d,]+\.\d{2})/i],
  total: [/\b(?:amount\s+due|grand\s+total|invoice\s+total|total)\s*[:$ ]\s*([\d,]+\.\d{2})/i],
  currency: [/\b(USD|EUR|GBP|CAD|AUD|BDT|INR|JPY)\b/i],
};

function capture(text, patterns) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function partyName(text, label) {
  const match = text.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*[:\\-]\\s*([^\\n\\r]{2,90})`, 'i'));
  return match?.[1]?.trim() ?? null;
}

export function extractInvoice(text, rows = []) {
  const result = Object.fromEntries(Object.entries(fieldMatchers).map(([key, patterns]) => [key, capture(text, patterns)]));
  result.supplierName = partyName(text, '(?:supplier|vendor|from)');
  result.customerName = partyName(text, '(?:customer|bill\\s*to|client)');
  const aliases = {
    invoiceNumber: ['invoice', 'invoice no', 'invoice number', 'invoice #', 'inv no', 'inv number'],
    invoiceDate: ['date', 'invoice date'], supplierName: ['supplier', 'vendor', 'from'],
    customerName: ['customer', 'client', 'bill to'], subtotal: ['subtotal', 'sub total'],
    tax: ['tax', 'vat', 'gst'], total: ['total', 'grand total', 'amount due', 'invoice total'], currency: ['currency'],
  };
  const cleanHeader = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9# ]/g, '').replace(/\s+/g, ' ').trim();
  for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
    const header = rows[index].map(cleanHeader);
    const mapped = Object.fromEntries(Object.entries(aliases).map(([key, names]) => [key, header.findIndex((cell) => names.includes(cell))]));
    if (!Object.values(mapped).some((column) => column >= 0)) continue;
    const row = rows[index + 1] || [];
    for (const [key, column] of Object.entries(mapped)) {
      if (column < 0 || row[column] == null || row[column] === '') continue;
      result[key] = String(row[column]).trim();
    }
    break;
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  result.lineItems = lines.filter((line) => /\b\d+(?:\.\d{2})\s*$/.test(line) && !/subtotal|tax|total|amount due/i.test(line)).slice(0, 30).map((line) => ({ description: line, amount: line.match(/[\d,]+\.\d{2}\s*$/)?.[0]?.trim() ?? null }));
  return result;
}

export function normalizeInvoice(value) {
  const keys = ['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency'];
  const invoice = Object.fromEntries(keys.map((key) => [key, value?.[key] == null || value[key] === '' ? null : String(value[key])]));
  invoice.lineItems = Array.isArray(value?.lineItems) ? value.lineItems.map((line) => ({
    description: line?.description == null ? null : String(line.description),
    amount: line?.amount == null ? null : String(line.amount),
  })) : [];
  return invoice;
}

export async function extractWithLLM(text, rows = []) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { data: extractInvoice(text, rows), method: 'rules' };
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Extract invoice data as JSON with invoiceNumber, invoiceDate, supplierName, customerName, subtotal, tax, total, currency, and lineItems. Return null for missing fields. Never guess or calculate a missing value. Keep amounts as strings.' },
        { role: 'user', content: text.slice(0, 30000) },
      ],
    }),
  });
  if (!response.ok) throw new Error(`LLM request failed (${response.status})`);
  const payload = await response.json();
  return { data: normalizeInvoice(JSON.parse(payload.choices[0].message.content)), method: 'llm' };
}
