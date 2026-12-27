import { decimalString } from './normalization.js';
import { extractInvoiceTotal } from './invoice-totals.js';

const code = '(?:USD|EUR|GBP|CAD|AUD|BDT|INR|JPY)';
const number = '\\d[\\d,]*(?:\\.\\d+)?';
const label = '(?:sub[ \\t]*total|net[ \\t]+(?:total|amount)|(?:gst|vat|tax)(?:[ \\t]+(?:at[ \\t]+)?\\d+(?:\\.\\d+)?[ \\t]*%)?(?:[ \\t]*\\([^\\n)]{1,40}\\))?|grand[ \\t]+total|invoice[ \\t]+total|total[ \\t]+amount|total[ \\t]+due|amount[ \\t]+due|balance[ \\t]+due|total)';
const summary = new RegExp('^(' + label + ')(?:[ \\t]*\\((' + code + ')\\))?[ \\t]*[:#]?[ \\t]*(?:(' + code + '|[₹¥£€$])[ \\t]*)?(' + number + ')(?:[ \\t]*(' + code + '))?(?:[ \\t]+[\\d§:;|.])?$', 'i');
const embedded = new RegExp('(?<=[.!?])[ \\t]+(?=' + label + '[ \\t(])', 'gi');

/** Extract explicit summary amounts from an OCR parsing view. */
export function extractOcrFinancials(text) {
  const values = { subtotal: new Set(), tax: new Set(), currency: new Set() };
  const totalLines = [];
  for (const line of String(text).split(/\n/).flatMap((line) => line.split(embedded))) {
    const match = line.trim().match(summary);
    if (!match) continue;
    const [, labelText, parenthesizedCode, prefix, raw, suffix] = match;
    const amount = decimalString(raw);
    if (amount == null) continue;
    for (const candidate of [parenthesizedCode, prefix, suffix]) if (candidate && new RegExp('^' + code + '$', 'i').test(candidate)) values.currency.add(candidate.toUpperCase());
    if (/^(?:sub\s*total|net\s+(?:total|amount))$/i.test(labelText)) values.subtotal.add(amount);
    else if (/^(?:gst|vat|tax)\b/i.test(labelText)) values.tax.add(amount);
    else totalLines.push(`${/^total\s+amount$/i.test(labelText) ? 'Invoice total' : labelText} ${amount}`);
  }
  const uncertainFields = [];
  const single = (field) => {
    if (values[field].size > 1) uncertainFields.push(field);
    return values[field].size === 1 ? [...values[field]][0] : null;
  };
  const total = extractInvoiceTotal(totalLines.join('\n'));
  if (total.uncertain) uncertainFields.push('total');
  return { subtotal: single('subtotal'), tax: single('tax'), total: total.total, currency: single('currency'), uncertainFields };
}
