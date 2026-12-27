import crypto from 'node:crypto';

export async function createEmbedding(text, options = {}) {
  const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('Embedding provider is not configured.');
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? Number(process.env.OPENAI_TIMEOUT_MS || 20_000);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(options.url || 'https://api.openai.com/v1/embeddings', {
      method: 'POST', signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: options.model || process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small', input: text.slice(0, 18000) }),
    });
    if (!response.ok) throw new Error(`Embedding request failed (${response.status}).`);
    const payload = await response.json();
    const vector = payload?.data?.[0]?.embedding;
    if (!isVector(vector)) throw new Error('Embedding provider returned an invalid vector.');
    return vector;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Embedding request timed out.');
    throw error;
  } finally { clearTimeout(timeout); }
}

const MAX_EMBEDDING_INPUT_CHARS = 18_000;

function documentPrefix(doc) {
  return `Document ID: ${doc.id || ''}\nFilename: ${doc.filename || ''}`;
}

function* splitValue(value, limit) {
  const text = String(value ?? '');
  if (!text) { yield ''; return; }
  let part = '';
  for (const character of text) {
    if (part.length + character.length > limit && part) { yield part; part = ''; }
    part += character;
  }
  if (part) yield part;
}

function* rawTextLines(rawText) {
  const text = String(rawText || '');
  let kind = 'document';
  let reference = 'document';
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(start, end).replace(/\r$/, '');
    const sheet = line.match(/^--- Sheet (.*?) ---$/);
    const page = line.match(/^--- (?:Image )?Page (\d+)(?:\s|\])/i);
    if (sheet) { kind = 'sheet'; reference = sheet[1]; }
    else if (page) { kind = 'page'; reference = page[1]; }
    else if (line.trim()) yield { kind, reference, line };
    start = newline < 0 ? text.length : newline + 1;
  }
}

export function* embeddingChunksForDocument(doc, maxChars = MAX_EMBEDDING_INPUT_CHARS) {
  if (!Number.isInteger(maxChars) || maxChars < 512 || maxChars > MAX_EMBEDDING_INPUT_CHARS) throw new Error(`Embedding chunk size must be from 512 to ${MAX_EMBEDDING_INPUT_CHARS} characters.`);
  const identity = documentPrefix(doc);
  const invoices = doc.invoices || (doc.invoice ? [doc.invoice] : []);

  for (const [invoiceIndex, invoice] of invoices.entries()) {
    const source = invoice.source || {};
    const base = {
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate,
      supplierName: invoice.supplierName,
      customerName: invoice.customerName,
      currency: invoice.currency,
      subtotal: invoice.subtotal,
      tax: invoice.tax,
      total: invoice.total,
      source: { kind: source.kind, sheet: source.sheet, headerRow: source.headerRow, pages: source.pages },
    };
    const rows = Array.isArray(source.rows) ? source.rows : [];
    const hasInvoiceFields = Object.entries(base).some(([key, value]) => key !== 'source' && value != null && value !== '');
    if (hasInvoiceFields) {
      const invoiceChunk = (rowGroup) => `${identity}\nInvoice ${invoiceIndex + 1} structured fields: ${JSON.stringify({
        ...base,
        ...(rowGroup.length ? { source: { ...base.source, rows: rowGroup } } : {}),
      })}`;
      if (!rows.length) {
        const chunk = invoiceChunk([]);
        if (chunk.length > maxChars) throw new Error(`Structured invoice ${invoiceIndex + 1} exceeds the embedding input limit.`);
        yield chunk;
      } else {
        let rowGroup = [];
        for (const row of rows) {
          const candidate = [...rowGroup, row];
          if (invoiceChunk(candidate).length > maxChars) {
            if (!rowGroup.length) throw new Error(`Structured invoice ${invoiceIndex + 1} exceeds the embedding input limit.`);
            yield invoiceChunk(rowGroup);
            rowGroup = [row];
            if (invoiceChunk(rowGroup).length > maxChars) throw new Error(`Structured invoice ${invoiceIndex + 1} exceeds the embedding input limit.`);
          } else rowGroup = candidate;
        }
        if (rowGroup.length) yield invoiceChunk(rowGroup);
      }
    }

    const items = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
    for (const [itemIndex, item] of items.entries()) {
      if (![item.description, item.quantity, item.unitPrice, item.amount].some((value) => value != null && value !== '')) continue;
      const itemRecord = { invoiceNumber: invoice.invoiceNumber, itemIndex: itemIndex + 1, description: item.description, quantity: item.quantity, unitPrice: item.unitPrice, amount: item.amount, source: item.source || null };
      const serialized = JSON.stringify(itemRecord);
      const prefix = `${identity}\nInvoice ${invoiceIndex + 1} line item `;
      if (prefix.length + serialized.length <= maxChars) {
        yield `${prefix}${serialized}`;
      } else {
        const { description, ...itemFields } = itemRecord;
        const itemPrefix = `${prefix}${JSON.stringify(itemFields)} descriptionPart=`;
        const valueLimit = maxChars - itemPrefix.length;
        if (valueLimit < 64) throw new Error(`Line item ${itemIndex + 1} has too much structured metadata for one embedding chunk.`);
        for (const part of splitValue(description, valueLimit)) yield `${itemPrefix}${JSON.stringify(part)}`;
      }
    }
  }

  let activeReference = null;
  let prefix = '';
  let chunkBody = '';
  for (const sectionLine of rawTextLines(doc.rawText)) {
    const reference = sectionLine.kind === 'sheet' ? `sheet=${sectionLine.reference}` : sectionLine.kind === 'page' ? `page=${sectionLine.reference}` : 'source=document';
    if (reference !== activeReference) {
      if (chunkBody) yield `${prefix}${chunkBody}`;
      activeReference = reference;
      prefix = `${identity}\nRaw extracted text ${reference}\n`;
      chunkBody = '';
    }
    const match = sectionLine.line.match(/^Row (\d+):\s?(.*)$/);
    const rowLabel = match ? `row ${match[1]}: ` : '';
    const bodyLimit = maxChars - prefix.length - rowLabel.length - 2;
    if (bodyLimit < 64) throw new Error('Document identity leaves no room for raw text in the embedding input.');
    for (const part of splitValue(match?.[2] ?? sectionLine.line, bodyLimit)) {
      const next = chunkBody ? `${chunkBody}\n${rowLabel}${part}` : `${rowLabel}${part}`;
      if (prefix.length + next.length > maxChars && chunkBody) {
        yield `${prefix}${chunkBody}`;
        chunkBody = `${rowLabel}${part}`;
      } else chunkBody = next;
    }
  }
  if (chunkBody) yield `${prefix}${chunkBody}`;
}

export async function embedDocument(doc, generator = createEmbedding) {
  try {
    const hash = crypto.createHash('sha256');
    let chunkCount = 0;
    for (const input of embeddingChunksForDocument(doc)) {
      hash.update(input, 'utf8').update('\0');
      chunkCount += 1;
    }
    if (!chunkCount) { doc.embedding = null; doc.embeddingHash = null; return false; }
    const inputHash = hash.digest('hex');
    if (doc.embeddingHash === inputHash && isVector(doc.embedding)) return true;
    let sum = null; let count = 0;
    for (const input of embeddingChunksForDocument(doc)) {
      const vector = await generator(input);
      if (!isVector(vector)) throw new Error('Embedding provider returned an invalid vector.');
      if (!sum) sum = Array(vector.length).fill(0);
      if (sum.length !== vector.length) throw new Error('Embedding provider returned vectors with inconsistent dimensions.');
      for (let index = 0; index < vector.length; index += 1) sum[index] += vector[index];
      count += 1;
    }
    if (!count) throw new Error('No embedding chunks were generated.');
    doc.embedding = sum.map((value) => value / count);
    doc.embeddingHash = inputHash;
    return true;
  } catch (error) {
    doc.embedding = null;
    doc.embeddingHash = null;
    throw error;
  }
}

export function isVector(value) {
  return Array.isArray(value) && value.length > 0 && value.every((item) => Number.isFinite(item));
}

export function cosineSimilarity(left, right) {
  if (!isVector(left) || !isVector(right) || left.length !== right.length) return 0;
  let dot = 0; let leftNorm = 0; let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] ** 2;
    rightNorm += right[index] ** 2;
  }
  return leftNorm && rightNorm ? dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm)) : 0;
}

function matchesKeywords(doc, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const invoices = doc.invoices || [doc.invoice || {}];
  const haystack = [doc.filename, doc.documentType, doc.status, doc.processingStatus, doc.reviewStatus, doc.rawText,
    ...invoices.flatMap((invoice) => [invoice.invoiceNumber, invoice.supplierName, invoice.customerName, JSON.stringify(invoice)])]
    .filter(Boolean).join(' ').toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function rankSemanticDocuments(documents, queryEmbedding, query, threshold = 0.2) {
  if (!isVector(queryEmbedding)) return { mode: 'keyword', results: documents.filter((doc) => matchesKeywords(doc, query)).map((doc) => ({ doc, type: 'keyword', score: null })) };
  const results = [];
  for (const doc of documents) {
    if (isVector(doc.embedding) && doc.embedding.length === queryEmbedding.length) {
      const score = cosineSimilarity(queryEmbedding, doc.embedding);
      if (score > threshold) results.push({ doc, type: 'semantic', score });
    } else if (matchesKeywords(doc, query)) results.push({ doc, type: 'keyword', score: null });
  }
  results.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)
    || String(b.doc.uploadedAt || '').localeCompare(String(a.doc.uploadedAt || ''))
    || String(a.doc.id).localeCompare(String(b.doc.id)));
  return { mode: results.some((result) => result.type === 'keyword') ? 'mixed' : 'semantic', results };
}
