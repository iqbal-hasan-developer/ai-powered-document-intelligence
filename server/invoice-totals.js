import { decimalString } from './normalization.js';

const currency = '(?:USD|EUR|GBP|CAD|AUD|BDT|INR|JPY|₹|\\$|£|€|¥)';
const money = new RegExp('^(?:' + currency + '[ \\t]*)?(\\d[\\d,.]*)(?:[ \\t]*' + currency + ')?$', 'i');
const label = new RegExp('^(grand[ \\t]+total|invoice[ \\t]+total|gross[ \\t]+total|total[ \\t]+due|amount[ \\t]+due|balance[ \\t]+due|total)(?=\\s|:|$)(?:[ \\t]*\\(' + currency + '\\))?[ \\t]*[:#]?[ \\t]*(.*)$', 'i');

/** Select explicitly labelled invoice totals without confusing tax or subtotal. */
export function extractInvoiceTotal(text) {
  const lines = String(text).split(/\r?\n/).map((line) => line.trim());
  const totals = new Set();
  const due = new Set();
  for (let index = 0; index < lines.length; index++) {
    const match = lines[index].match(label);
    if (!match) continue;
    const raw = match[2].trim() || lines[index + 1] || '';
    const amount = raw.match(money)?.[1];
    const normalized = amount && decimalString(amount);
    if (!normalized) continue;
    if (/^(?:amount due|total due|balance due)$/i.test(match[1].replace(/\s+/g, ' '))) due.add(normalized);
    else totals.add(normalized);
  }
  if (totals.size > 1) return { total: null, uncertain: true };
  if (totals.size === 1) return { total: [...totals][0], uncertain: false };
  // A balance can differ from the invoice total after payment or credits.
  if (due.size > 1 || (due.size && /\b(?:payment received|paid to date|deposit paid|credit applied|balance due)\b/i.test(text))) return { total: null, uncertain: true };
  return { total: due.size === 1 ? [...due][0] : null, uncertain: false };
}
