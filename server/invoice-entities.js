const supplierLabels = ['supplier name', 'seller name', 'vendor name', 'issued by', 'sold by', 'supplier', 'seller', 'vendor', 'merchant', 'from'];
const customerLabels = ['customer name', 'buyer name', 'billed to', 'bill to', 'invoice to', 'sold to', 'accounts payable', 'purchaser', 'customer', 'buyer', 'client'];
const allLabels = [...supplierLabels, ...customerLabels].sort((a, b) => b.length - a.length);
const labelPattern = new RegExp('^(' + allLabels.map((label) => label.replace(/ /g, '[ \\t-]+')).join('|') + ')(?:[ \\t]*[:#][ \\t]*|[ \\t]+|$)(.*)$', 'i');
const sectionEnd = /^(?:how to pay|payment(?: details| instructions| information)?|remittance(?: details| information)?|bank(?: details| information)?|pay to|footer)\s*(?:[:#-].*)?$/i;
const unrelated = /^(?:contact(?: person)?|attn|attention|ship(?:ping)? to|deliver(?:y)? to|remit(?: to)?|bank|iban|swift|account|tax authority|payment|processor|vat no|tax no)\b/i;
const companySuffix = /\b(?:ltd\.?|limited|inc\.?|incorporated|llc|llp|plc|gmbh|corp\.?|corporation|company|co\.)$/i;
const canonical = (value) => value.toLocaleLowerCase().replace(/\s+/g, ' ').trim();

function cleanName(raw) {
  if (!raw) return null;
  const name = raw.trim()
    .replace(/\s+\((?:fictional|fictional company)\)$/i, '')
    .replace(/,\s*\d+\s+[^,]+(?:,.*)?$/, '')
    .trim();
  if (name.length < 3 || name.length > 160 || unrelated.test(name) || /^(?:a fictional|not a real|this is|every name|sample file|invoice(?: number| no| date)?|due date|description|order reference|customer service)\b/i.test(name) || /@|https?:|\b(?:bank|payment processor|tax authority|remittance|sort code|account number)\b/i.test(name)) return null;
  if (/^\d|\b(?:street|road|avenue|postcode|postal code)\b.*\d/i.test(name) || !/[a-z\p{L}]/iu.test(name)) return null;
  return name;
}

function unique(values) {
  const distinct = new Map();
  for (const value of values.filter(Boolean)) if (!distinct.has(canonical(value))) distinct.set(canonical(value), value);
  return distinct.size === 1 ? [...distinct.values()][0] : null;
}

/** Identify parties from explicit roles or a corroborated invoice masthead. */
export function extractInvoiceEntities(text) {
  const lines = String(text).split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/^--- Page \d+ \[.*\] ---$/i.test(line));
  const cutoff = lines.findIndex((line) => sectionEnd.test(line));
  const body = cutoff < 0 ? lines : lines.slice(0, cutoff);
  const contacts = new Set(body.flatMap((line, index) => {
    const match = line.match(/^(?:contact(?: person)?|attn|attention|representative)\s*[:#]?\s*(.*)$/i);
    return match ? [canonical(match[1] || body[index + 1] || '')] : [];
  }));
  const suppliers = [];
  const customers = [];
  let hasSupplierLabel = false;
  let hasCustomerLabel = false;
  for (let index = 0; index < body.length; index++) {
    const match = body[index].match(labelPattern);
    if (!match) continue;
    // Metadata labels such as "Customer reference" are not party sections.
    if (/^(?:customer|buyer|supplier|vendor|seller)\s+(?:reference|ref\.?|number|no\.?|id|service|contact)\b/i.test(body[index])) continue;
    const label = canonical(match[1].replace(/-/g, ' '));
    const isSupplier = supplierLabels.includes(label);
    const value = match[2].trim() || body[index + 1];
    // A following label or section heading is never the value of an empty label.
    const candidate = value && !labelPattern.test(value) && !sectionEnd.test(value) ? cleanName(value) : null;
    const payableCandidate = label !== 'accounts payable' || (candidate && (match[2].trim() || companySuffix.test(candidate) || /^\d+\s+\p{L}/u.test(body[index + 2] || '')));
    const name = candidate && payableCandidate && !contacts.has(canonical(candidate)) ? candidate : null;
    if (isSupplier) { hasSupplierLabel = true; suppliers.push(name); }
    else { hasCustomerLabel = true; customers.push(name); }
  }

  let supplierName = unique(suppliers);
  const customerName = unique(customers);
  if (!hasSupplierLabel) {
    const marker = body.findIndex((line, index) => index < 12 && /^(?:tax\s+)?invoice$/i.test(line));
    if (marker >= 0) {
      // Consider only the compact masthead around the invoice title. Stop at
      // party, invoice metadata, shipping, and payment sections.
      const candidates = [];
      for (let index = 0; index < Math.min(body.length, marker + 4, 12); index++) {
        const line = body[index];
        if (index === marker) continue;
        if (labelPattern.test(line) || unrelated.test(line) || /^\b(?:invoice (?:number|no|date)|due date|order|payment|description)\b/i.test(line)) {
          if (index > marker) break;
          continue;
        }
        if (index !== 0 && index !== marker + 1) continue;
        const name = cleanName(line);
        if (!name || contacts.has(canonical(name)) || (customerName && canonical(name) === canonical(customerName))) continue;
        const nearby = body.slice(Math.max(0, index - 1), Math.min(body.length, index + 4));
        const firstWord = name.toLowerCase().match(/[a-z0-9]{4,}/)?.[0];
        const matchingContact = firstWord && nearby.some((item) => {
          const domain = item.match(/@[a-z0-9.-]+/i)?.[0].toLowerCase().replace(/[^a-z0-9]/g, '');
          return domain?.includes(firstWord);
        });
        const companyDescriptor = nearby.some((item) => /^a (?:fictional )?company$/i.test(item));
        if (matchingContact || (companySuffix.test(name) && customerName) || (index === 0 && companyDescriptor && customerName)) candidates.push(name);
      }
      supplierName = unique(candidates);
    }
  }
  // Conflicting role labels, including the same name assigned to both roles,
  // remain unresolved rather than guessing.
  if (supplierName && customerName && canonical(supplierName) === canonical(customerName)) return { supplierName: null, customerName: null };
  return { supplierName, customerName: hasCustomerLabel ? customerName : null };
}
