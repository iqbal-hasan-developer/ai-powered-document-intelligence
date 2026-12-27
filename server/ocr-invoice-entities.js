import { extractInvoiceEntities } from './invoice-entities.js';

const legalName = /^([\p{L}][\p{L}\p{N}&.' -]{2,100}?\s(?:Ltd\.?|Limited|Inc\.?|LLC|LLP|PLC|GmbH|AB|Corp\.?|Co\.))(?=$|\s+(?:INVOICE\b|TAX INVOICE\b|[-–]|Phone\b))/iu;
const canonical = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const excluded = /\b(?:bank|banken|payment|processor|shipping|delivery|remittance|director|contact|tax authority)\b/i;
const titleWord = (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
function displayName(name) {
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().split(' ').map((word) => ({ ltd: 'Ltd', ab: 'AB', gmbh: 'GmbH', llc: 'LLC', inc: 'Inc' }[word] || titleWord(word))).join(' ');
}

function distance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (const [i, a] of [...left].entries()) {
    const current = [i + 1];
    for (const [j, b] of [...right].entries()) current.push(Math.min(current[j] + 1, previous[j + 1] + 1, previous[j] + (a === b ? 0 : 1)));
    previous = current;
  }
  return previous[right.length];
}

// A separate image header pass is useful when full-page OCR drops a
// colored masthead. Require both the title and independent page evidence.
function imageMastheadName(headerOcr, lines) {
  if (headerOcr?.source !== 'image_header' || !(headerOcr.confidence >= 65)) return null;
  const header = String(headerOcr.text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const first = header[0]?.replace(/\s+(?:tax\s+)?invoice\s*$/i, '').trim();
  const title = /^(?:tax\s+)?invoice$/i.test(header[1] || '') || /\s+(?:tax\s+)?invoice$/i.test(header[0] || '');
  const context = lines.slice(0, 16);
  const invoiceMetadata = context.some((line) => /\binvoice\s+(?:no\.?|number|date)\b/i.test(line));
  const tax = context.some((line) => /\b(?:vat|tax|gst)\s*(?:no\.?|number|id|registration)\b/i.test(line));
  const address = context.some((line) => /^\d{1,6}\s+\p{L}/u.test(line));
  if (!first || !title || !invoiceMetadata || !tax || !address) return null;
  if (first !== first.toUpperCase() || !/^[\p{L}][\p{L}\p{N} &'’.\-]{3,99}$/u.test(first) || first.split(/\s+/).length < 2) return null;
  if (excluded.test(first) || /\b(?:invoice|original|copy|stationery|printing|hardware|software|services|tax|bill|customer|supplier|seller|vendor)\b/i.test(first)) return null;
  return first;
}

/** Use billing and masthead context only for OCR pages with missing parties. */
export function extractOcrEntities(text, { headerOcr = null } = {}) {
  const explicit = extractInvoiceEntities(text);
  const lines = String(text).split('\n').map((line) => line.trim()).filter(Boolean);
  const uncertainFields = [];
  const billing = [];
  for (let i = 0; i < Math.min(lines.length, 18); i++) {
    const following = lines.slice(i + 1, i + 4).findIndex((line) => !/^invoice (?:no\.?|number|date)\b/i.test(line));
    if (following < 0 || !/^accounts payable\b/i.test(lines[i + 1 + following] || '')) continue;
    const name = lines[i].match(legalName)?.[1];
    if (name && !excluded.test(name) && lines.slice(i + 2, i + 7).some((line) => /\b(?:your VAT ID|customer no\.?|\d{4,6}\s+\p{L})/iu.test(line))) billing.push(displayName(name));
  }
  const uniqueBilling = [...new Map(billing.map((name) => [canonical(name), name])).values()];
  const customerName = explicit.customerName || (uniqueBilling.length === 1 ? uniqueBilling[0] : null);
  if (!customerName && uniqueBilling.length > 1) uncertainFields.push('customerName');
  if (!customerName && /^(?:customer|buyer|bill(?:ed)? to|invoice to|sold to|purchaser|client)\s*[:#]/im.test(text)) uncertainFields.push('customerName');
  const masthead = imageMastheadName(headerOcr, lines);
  if (masthead && customerName && canonical(masthead) === canonical(customerName)) {
    return { supplierName: null, customerName: null, uncertainFields: ['supplierName', 'customerName'] };
  }
  if (masthead && (!explicit.supplierName || canonical(explicit.supplierName) === canonical(masthead))) {
    return { supplierName: masthead, customerName, uncertainFields };
  }
  if (explicit.supplierName) return { ...explicit, customerName, uncertainFields };
  if (/^(?:supplier|seller|vendor|issued by|sold by|merchant|from)\s*[:#]/im.test(text)) {
    return { supplierName: null, customerName, uncertainFields: [...uncertainFields, 'supplierName'] };
  }

  const candidates = [];
  const header = lines.slice(0, 12);
  const contactDomains = header.flatMap((line) => [...line.matchAll(/@[a-z0-9.-]+(?:\.[a-z]{2,})?/gi)].map((match) => match[0].slice(1).split('.')[0].toLowerCase()));
  for (const [index, line] of header.entries()) {
    const cleaned = line.replace(/^[^\p{L}]+/u, '');
    const name = cleaned.match(legalName)?.[1];
    if (!name || excluded.test(name) || (customerName && canonical(name) === canonical(customerName))) continue;
    const near = header.slice(Math.max(0, index - 2), index + 5);
    const masthead = near.some((item) => /\b(?:invoice (?:no\.?|number|date)|(?:tax )?invoice$|phone|\d{2,5}\s+\p{L})/iu.test(item));
    const words = name.split(/\s+/);
    const domain = contactDomains.find((part) => {
      const [first, second] = part.split('-');
      return first.length >= 5 && distance(canonical(words[0]), first) <= 2 && (!second || canonical(words[1] || '').startsWith(second));
    });
    if (!masthead || (!domain && !customerName && !/\bINVOICE$/i.test(line))) continue;
    let candidate = displayName(name);
    if (domain && canonical(words[0]) !== domain.split('-')[0]) {
      candidate = [titleWord(domain.split('-')[0]), ...words.slice(1)].join(' ');
      uncertainFields.push('supplierName');
    }
    candidates.push(candidate);
  }
  const unique = [...new Map(candidates.map((name) => [canonical(name), name])).values()];
  if (unique.length > 1) uncertainFields.push('supplierName');
  const supplierName = unique.length === 1 ? unique[0] : null;
  if (supplierName && customerName && canonical(supplierName) === canonical(customerName)) return { supplierName: null, customerName: null, uncertainFields: ['supplierName', 'customerName'] };
  return { supplierName, customerName, uncertainFields: [...new Set(uncertainFields)] };
}
