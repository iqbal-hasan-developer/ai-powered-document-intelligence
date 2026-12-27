import { normalizeInvoice } from './extract.js';

export const reviewStatuses = new Set(['pending', 'in_review', 'reviewed', 'needs_attention']);
export const editableInvoiceFields = new Set(['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency', 'lineItems', 'discount', 'additionalCharges', 'taxes', 'otherAdjustments']);

function sameValue(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export function correctionChanges(previousInvoice, nextInvoice) {
  const changes = [];
  for (const field of editableInvoiceFields) {
    if (field === 'lineItems' || field === 'taxes') continue;
    const before = previousInvoice?.[field] ?? null;
    const after = nextInvoice?.[field] ?? null;
    if (!sameValue(before, after)) changes.push({ field, previousValue: before, updatedValue: after });
  }
  for (const [field, keys] of [['lineItems', ['description', 'quantity', 'unitPrice', 'amount']], ['taxes', ['name', 'amount']], ['otherAdjustments', ['description', 'amount', 'scope']]]) {
    const beforeRows = previousInvoice?.[field] || []; const afterRows = nextInvoice?.[field] || [];
    for (let index = 0; index < Math.max(beforeRows.length, afterRows.length); index += 1) {
      if (!beforeRows[index] || !afterRows[index]) {
        const safeValue = (item) => item ? Object.fromEntries(keys.map((key) => [key, item[key] ?? null])) : null;
        changes.push({ field: `${field}.${index}`, previousValue: safeValue(beforeRows[index]), updatedValue: safeValue(afterRows[index]) });
        continue;
      }
      for (const key of keys) {
        const before = beforeRows[index][key] ?? null; const after = afterRows[index][key] ?? null;
        if (!sameValue(before, after)) changes.push({ field: `${field}.${index}.${key}`, previousValue: before, updatedValue: after });
      }
    }
  }
  return changes;
}

export function normalizeCorrection(currentInvoice, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Provide an invoice object.');
  const unsupported = Object.keys(patch).filter((field) => !editableInvoiceFields.has(field));
  if (unsupported.length) throw new Error(`Unsupported invoice field: ${unsupported[0]}.`);
  if (patch.lineItems != null && (!Array.isArray(patch.lineItems) || patch.lineItems.length > 500)) throw new Error('lineItems must be an array with at most 500 entries.');
  if (patch.taxes != null && (!Array.isArray(patch.taxes) || patch.taxes.length > 50)) throw new Error('taxes must be an array with at most 50 entries.');
  if (patch.otherAdjustments != null && (!Array.isArray(patch.otherAdjustments) || patch.otherAdjustments.length > 100)) throw new Error('otherAdjustments must be an array with at most 100 entries.');
  const currentLines = Array.isArray(currentInvoice?.lineItems) ? currentInvoice.lineItems : [];
  const suppliedLines = patch.lineItems || [];
  const claimed = new Set();
  for (const item of suppliedLines) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each line item must be an object.');
    if (Object.keys(item).some((field) => !['description', 'quantity', 'unitPrice', 'amount', 'source'].includes(field))) throw new Error('Line items can only update description, quantity, unit price, and amount.');
    const submittedSource = item.source;
    const hasSource = submittedSource && typeof submittedSource === 'object' && !Array.isArray(submittedSource) && Object.keys(submittedSource).length > 0;
    if (hasSource && !currentLines.some((line) => sameValue(line?.source, submittedSource))) throw new Error('Line-item provenance is read-only.');
  }
  for (const item of patch.taxes || []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each tax entry must be an object.');
    if (Object.keys(item).some((field) => !['name', 'amount'].includes(field))) throw new Error('Tax entries can only update name and amount.');
  }
  for (const item of patch.otherAdjustments || []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each other adjustment must be an object.');
    if (Object.keys(item).some((field) => !['description', 'amount', 'scope'].includes(field))) throw new Error('Other adjustments can only update description, amount, and scope.');
    if (item.scope != null && !['subtotal', 'total'].includes(item.scope)) throw new Error('Adjustment scope must be subtotal or total.');
  }
  const lineMatches = new Map();
  for (const [newIndex, item] of suppliedLines.entries()) {
    const suppliedSource = item.source && typeof item.source === 'object' && !Array.isArray(item.source) && Object.keys(item.source).length ? item.source : null;
    if (!suppliedSource) continue;
    const matches = currentLines.map((line, oldIndex) => ({ line, oldIndex })).filter(({ line, oldIndex }) => !claimed.has(oldIndex) && sameValue(line?.source, suppliedSource));
    if (matches.length === 1) {
      lineMatches.set(newIndex, matches[0].oldIndex);
      claimed.add(matches[0].oldIndex);
    }
  }
  const score = (left, right) => ['description', 'quantity', 'unitPrice', 'amount'].reduce((total, field) => {
    const a = left?.[field]; const b = right?.[field];
    return total + (a != null && a !== '' && b != null && b !== '' && String(a).trim().toLocaleLowerCase() === String(b).trim().toLocaleLowerCase() ? 1 : 0);
  }, 0);
  // Match only mutually unique best candidates. This preserves edited rows while
  // leaving ambiguous/new rows without source data instead of guessing.
  let madeMatch = true;
  while (madeMatch) {
    madeMatch = false;
    const incoming = suppliedLines.map((item, newIndex) => ({ item, newIndex })).filter(({ newIndex }) => !lineMatches.has(newIndex));
    const old = currentLines.map((line, oldIndex) => ({ line, oldIndex })).filter(({ oldIndex }) => !claimed.has(oldIndex));
    const incomingBest = new Map(); const oldBest = new Map();
    for (const { item, newIndex } of incoming) {
      const ranked = old.map(({ line, oldIndex }) => ({ oldIndex, score: score(item, line) })).filter(({ score: value }) => value > 0).sort((a, b) => b.score - a.score);
      if (ranked.length && (ranked.length === 1 || ranked[0].score > ranked[1].score)) incomingBest.set(newIndex, ranked[0]);
    }
    for (const { line, oldIndex } of old) {
      const ranked = incoming.map(({ item, newIndex }) => ({ newIndex, score: score(item, line) })).filter(({ score: value }) => value > 0).sort((a, b) => b.score - a.score);
      if (ranked.length && (ranked.length === 1 || ranked[0].score > ranked[1].score)) oldBest.set(oldIndex, ranked[0]);
    }
    for (const [newIndex, candidate] of incomingBest) {
      if (oldBest.get(candidate.oldIndex)?.newIndex !== newIndex) continue;
      lineMatches.set(newIndex, candidate.oldIndex);
      claimed.add(candidate.oldIndex);
      madeMatch = true;
    }
  }
  const lineItems = suppliedLines.map((item, newIndex) => {
    const oldIndex = lineMatches.get(newIndex);
    const source = oldIndex == null ? null : currentLines[oldIndex]?.source;
    if (!source) {
      const { source: _ignoredSource, ...safeItem } = item;
      return safeItem;
    }
    const amountChanged = !sameValue(item.amount, currentLines[oldIndex]?.amount);
    const nextSource = amountChanged && source.amount
      ? { ...source, amount: { ...source.amount, kind: 'manual', method: null } }
      : source;
    return { ...item, source: nextSource };
  });
  const { lineItems: _ignoredLineItems, ...invoicePatch } = patch;
  return normalizeInvoice({ ...currentInvoice, ...invoicePatch, ...(Object.hasOwn(patch, 'lineItems') ? { lineItems } : {}) });
}

export function validationSummary(invoiceResults = []) {
  const all = invoiceResults.flatMap((result) => result.results || []);
  return { total: all.length, errors: all.filter((issue) => issue.severity === 'error').length, warnings: all.filter((issue) => issue.severity === 'warning').length, info: all.filter((issue) => issue.severity === 'info').length, canReview: !all.some((issue) => issue.severity === 'error') };
}
